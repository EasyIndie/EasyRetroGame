#!/usr/bin/env node
/**
 * 正式版界面门禁：断言"只有玩家相关内容"。
 *
 * 为什么要有这一步：开发版与正式版是同一套代码，`SHOW_METRICS` / `SHOW_TEST_TOOLS`
 * 这类开关一旦写错（或有人图省事绕过），发布出去的页面上就会出现
 * FPS、desync、内核构建号、"用测试 ROM 试玩"——玩家看不懂，也会误导。
 * 视觉回归靠人眼不可靠，这里用构建产物做机器判定。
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
  record('没有「开发」标签', (await count('dev-badge')) === 0)
  record('没有测试 ROM 入口', (await count('load-test-rom')) === 0)
  record('没有内核/构建信息', (await count('build-meta')) === 0)

  const text = await page.locator('body').innerText()
  for (const word of ['FPS', 'desync', 'RTT', '卡顿', '内核 mock', 'quicknes']) {
    record(`首页不含调试信息「${word}」`, !text.includes(word), text.slice(0, 80))
  }

  // ?core=mock 在正式版必须被忽略（否则发布版会出现伪造画面）
  const body = await page.textContent('body')
  record('正式版忽略 ?core=mock', !(body ?? '').includes('mock'))

  await page.close()
} finally {
  await browser.close()
  try {
    process.kill(-preview, 'SIGTERM')
  } catch {
    // 预览进程可能已经退出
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
