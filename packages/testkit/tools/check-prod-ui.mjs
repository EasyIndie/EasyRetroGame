#!/usr/bin/env node
/**
 * 正式版界面门禁：断言"只有玩家相关内容"。
 *
 * 现在是**运行时开发者模式**（跟 Chrome 类似，默认关闭），所以这里断言两件事：
 *   1. 默认（没开开发者模式）的正式版只有玩家内容：没有 FPS / desync / 内核构建号、
 *      `?core=mock` 不生效；
 *   2. 快捷键打开后这些东西**立刻**出现（而不是靠重新构建），关掉后又消失，
 *      且状态刷新后保持 —— 否则"线上排查时打不开开发者模式"等于没有这个功能。
 *
 * 用法：
 *   node packages/testkit/tools/check-prod-ui.mjs        # 自动 build + preview + 断言
 *   ERG_SKIP_BUILD=1 node ...                            # 复用已有 dist
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

// eslint 的 Node 环境未声明全局 fetch（Node 18+ 才有）；本脚本按需显式取用
const fetchUrl = globalThis.fetch

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../../..')
const PORT = Number(process.env.ERG_PREVIEW_PORT ?? 4179)

const failures = []
const checks = []
const record = (name, ok, detail) => {
  checks.push({ name, ok, detail })
  if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ''}`)
}

if (!process.env.ERG_SKIP_BUILD) {
  execFileSync('pnpm', ['--filter', '@erg/web', 'build'], { cwd: ROOT, stdio: 'inherit' })
}
if (!existsSync(resolve(ROOT, 'apps/web/dist/index.html'))) {
  console.error('缺少 apps/web/dist/index.html（先执行 pnpm --filter @erg/web build）')
  process.exit(1)
}

const preview = spawn(
  'pnpm',
  ['--filter', '@erg/web', 'exec', 'vite', 'preview', '--port', String(PORT), '--strictPort'],
  { cwd: ROOT, stdio: 'ignore', detached: true },
)
preview.unref()

const base = `http://127.0.0.1:${PORT}`
const browser = await chromium.launch({ channel: 'chromium' })
try {
  // 等预览服务器就绪
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetchUrl(base)
      if (response.ok) break
    } catch {
      // 还没起来
    }
    await new Promise((r) => setTimeout(r, 250))
  }

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  await page.goto(`${base}/?core=mock`)
  await page.waitForTimeout(600)

  const count = (testId) => page.locator(`[data-testid="${testId}"]`).count()

  record('首页存在', (await count('home')) === 1)
  record('没有「开发者」标签', (await count('dev-badge')) === 0)
  record('没有测试 ROM 入口', (await count('load-test-rom')) === 0)
  record('没有内核/构建信息', (await count('build-meta')) === 0)

  const text = await page.locator('body').innerText()
  for (const word of ['FPS', 'desync', 'RTT', '卡顿', '内核 mock', 'quicknes']) {
    record(`首页不含调试信息「${word}」`, !text.includes(word), text.slice(0, 80))
  }

  // ?core=mock 在默认状态下必须被忽略（否则一个 URL 就能让发布版出现伪造画面）
  const body = await page.textContent('body')
  record('默认忽略 ?core=mock', !(body ?? '').includes('mock'))

  // 页面上没有开发者模式开关：只留键盘快捷键
  record('页面上没有开发者模式开关', (await page.getByRole('switch').count()) === 0)

  // 快捷键打开运行时开发者模式：调试信息应该立刻出现
  const shortcut = 'Control+Alt+Shift+KeyD'
  await page.keyboard.press(shortcut)
  await page.waitForTimeout(300)
  record('打开后出现「开发者」标签', (await count('dev-badge')) === 1)
  record('打开后显示内核标识', (await count('build-meta')) === 1)
  record('打开后显示开发者工具条', (await count('dev-tools')) === 1)

  // 刷新后保持（存 localStorage），不需要重新构建
  await page.reload()
  await page.waitForTimeout(500)
  record('刷新后开发者模式保持开启', (await count('dev-badge')) === 1)

  // 关掉：回到干净的玩家界面
  await page.keyboard.press(shortcut)
  await page.waitForTimeout(300)
  record('关闭后「开发者」标签消失', (await count('dev-badge')) === 0)
  record('关闭后内核标识消失', (await count('build-meta')) === 0)

  // ?dev=0 也能关（远程指导别人关掉时用）
  await page.goto(`${base}/?dev=1`)
  await page.waitForTimeout(400)
  record('?dev=1 可直接打开', (await count('dev-badge')) === 1)
  await page.goto(`${base}/?dev=0`)
  await page.waitForTimeout(400)
  record('?dev=0 可直接关闭', (await count('dev-badge')) === 0)

  await page.close()
} finally {
  await browser.close()
  try {
    process.kill(-preview.pid, 'SIGTERM')
  } catch {
    // 预览进程可能已经退出
  }
  // pnpm 会再套一层 node：整组杀掉，否则 4179 会一直挂着（下次跑起不来）
  try {
    execFileSync('pkill', ['-f', `vite preview --port ${PORT}`], { stdio: 'ignore' })
  } catch {
    // 没有匹配进程
  }
}

for (const check of checks) {
  console.log(
    `  ${check.ok ? '✓' : '✗'} ${check.name}${check.detail && !check.ok ? ` (${check.detail})` : ''}`,
  )
}

if (failures.length > 0) {
  console.error(`\n正式版界面门禁失败（${failures.length} 项）：\n  - ${failures.join('\n  - ')}`)
  process.exit(1)
}
console.log(`\n正式版界面门禁通过（${checks.length} 项）`)
