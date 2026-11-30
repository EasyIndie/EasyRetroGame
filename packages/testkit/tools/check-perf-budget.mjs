#!/usr/bin/env node
/**
 * 性能预算门禁（真内核 + 真浏览器）。
 *
 * 为什么必须有这道门禁：
 *   我们改过的东西里，有一半的"手感变差"是悄悄发生的 —— HUD 每帧 setState 把主线程压垮、
 *   渲染器每帧多一次 CPU 转换、音频滑移逻辑算错导致频繁 underrun。这些都不会让测试失败，
 *   只会让 60fps 变成 45fps。等用户说"有点卡"时已经过去好几个版本了。
 *
 * 判据（数值只在这里定义一次；改动需要 review，见 AGENTS.md 红线 3）：
 *   - FPS ≥ 52          慢机器上允许掉，但低于 52 说明有真问题（内核实测 runFrame 0.14ms）
 *   - 帧间隔 p95 ≤ 24ms  60fps 的 1.44 倍：偶发一帧抖动可以，持续抖动不行
 *   - 模拟 p95 ≤ 4ms     真内核跑一帧的预算上限（当前实测 0.2~1ms）
 *   - 无 underrun 暴涨   音频补静音的 tick 占运行时长 < 2%（会听出断续）
 *   - JS 堆 < 512MB      内存泄漏会让长局越来越卡
 *   - 无页面异常         一个未捕获异常就足以毁掉这一局
 *
 * 用法：
 *   node packages/testkit/tools/check-perf-budget.mjs            # 自动 build + 起服务 + 跑 12s
 *   ERG_SKIP_BUILD=1 node ...                                     # 复用 dist
 *   ERG_PERF_SECONDS=20 node ...                                  # 跑久一点（排查用）
 */
import { execFileSync, spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { connect as netConnect } from 'node:net'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../../..')
/** 仓库自带的最小测试 ROM（无版权争议、可复现）：内置游戏已移除，门禁改用这份 */
const FIXTURE_ROM = join(ROOT, 'fixtures/open/minimal-nrom.nes')
const PORT = Number(process.env.ERG_PERF_PORT ?? 4183)
const SECONDS = Number(process.env.ERG_PERF_SECONDS ?? 12)

/** 预算：唯一真源。改这里等于改产品承诺，需要 review。 */
export const BUDGET = {
  minFps: 52,
  maxFrameP95Ms: 24,
  maxEmulateP95Ms: 4,
  maxAudioShortageRatio: 0.02,
  maxHeapMb: 512,
}

if (!process.env.ERG_SKIP_BUILD) {
  execFileSync('pnpm', ['--filter', '@erg/web', 'build'], { cwd: ROOT, stdio: 'inherit' })
}

const server = spawn(process.execPath, [join(ROOT, 'apps/server/src/main.ts')], {
  cwd: ROOT,
  stdio: 'ignore',
  detached: true,
  env: { ...process.env, ERG_PORT: String(PORT) },
})
server.unref()

const failures = []
const checks = []
const record = (name, ok, detail) => {
  checks.push({ name, ok, detail })
  if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ''}`)
}

const browser = await chromium.launch({ channel: 'chromium' })
try {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const up = await new Promise((done) => {
      const socket = netConnect({ port: PORT, host: '127.0.0.1' }, () => {
        socket.end()
        done(true)
      })
      socket.on('error', () => done(false))
    })
    if (up) break
    await new Promise((r) => setTimeout(r, 250))
  }

  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    ignoreHTTPSErrors: true,
  })
  await page.addInitScript(() => {
    // HUD 指标在开发者模式后面；门禁需要它才能读到分段耗时
    globalThis.localStorage.setItem('erg.devmode', '1')
  })
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  await page.goto(`https://127.0.0.1:${PORT}/`)
  await page.setInputFiles('[data-testid=rom-input]', FIXTURE_ROM)
  await page.getByTestId('ready-single').click()
  await page.getByTestId('player').waitFor({ timeout: 30_000 })
  await page.getByTestId('start').click()
  await page.getByTestId('hud-status').waitFor({ timeout: 30_000 })
  await page.waitForTimeout(1500) // 预热：避开启动抖动

  // 用 rAF 采样帧间隔（页面自己的 HUD 每 250ms 才更新，粒度不够）
  const raw = await page.evaluate(async (ms) => {
    const stamps = []
    const started = performance.now()
    await new Promise((done) => {
      const tick = () => {
        stamps.push(performance.now())
        if (performance.now() - started < ms) requestAnimationFrame(tick)
        else done()
      }
      requestAnimationFrame(tick)
    })
    const text = (testId) => document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? ''
    const stage = text('hud-stage').match(/([\d.]+)\s*\/\s*([\d.]+)\s*\/\s*([\d.]+)/)
    const memory = performance.memory
    return {
      intervals: stamps.slice(1).map((value, index) => value - stamps[index]),
      fps: Number(text('hud-fps')) || 0,
      dropped: Number(text('hud-dropped')) || 0,
      shortage: Number(text('hud-audio-shortage')) || 0,
      stage: stage ? { emulate: Number(stage[1]), render: Number(stage[2]), audio: Number(stage[3]) } : null,
      heapMb: memory ? +(memory.usedJSHeapSize / 1048576).toFixed(1) : null,
    }
  }, SECONDS * 1000)

  const pct = (samples, p) => {
    if (samples.length === 0) return Number.NaN
    const sorted = [...samples].sort((a, b) => a - b)
    const rank = p * (sorted.length - 1)
    const lower = Math.floor(rank)
    const upper = Math.ceil(rank)
    return sorted[lower] * (1 - (rank - lower)) + sorted[upper] * (rank - lower)
  }

  const measuredFps =
    raw.intervals.length > 0 ? 1000 / (raw.intervals.reduce((a, b) => a + b, 0) / raw.intervals.length) : 0
  const frameP95 = pct(raw.intervals, 0.95)
  const shortageRatio = raw.shortage / (SECONDS * 60)

  record(`FPS ≥ ${BUDGET.minFps}`, measuredFps >= BUDGET.minFps, `${measuredFps.toFixed(1)} fps`)
  record(
    `帧间隔 p95 ≤ ${BUDGET.maxFrameP95Ms}ms`,
    Number.isFinite(frameP95) && frameP95 <= BUDGET.maxFrameP95Ms,
    `${frameP95.toFixed(1)} ms`,
  )
  if (raw.stage) {
    record(
      `模拟 p95 ≤ ${BUDGET.maxEmulateP95Ms}ms（真内核）`,
      raw.stage.emulate <= BUDGET.maxEmulateP95Ms,
      `${raw.stage.emulate} ms`,
    )
    record('渲染 p95 ≤ 8ms', raw.stage.render <= 8, `${raw.stage.render} ms`)
  } else {
    record('HUD 分段耗时可读（否则本门禁少了两个判据）', false, '没有读到 hud-stage')
  }
  record(
    `音频补静音比例 < ${(BUDGET.maxAudioShortageRatio * 100).toFixed(0)}%（断续的直接指标）`,
    shortageRatio < BUDGET.maxAudioShortageRatio,
    `${raw.shortage} 次 / ${SECONDS}s`,
  )
  if (raw.heapMb !== null) {
    record(`JS 堆 < ${BUDGET.maxHeapMb}MB`, raw.heapMb < BUDGET.maxHeapMb, `${raw.heapMb} MB`)
  }
  record('运行期间无页面异常', pageErrors.length === 0, pageErrors.slice(0, 2).join(' / '))
  record('没有连续丢帧（丢帧数 < 10）', raw.dropped < 10, `${raw.dropped} 帧`)
} finally {
  await browser.close()
  try {
    process.kill(-server.pid, 'SIGTERM')
  } catch {
    // 已退出
  }
}

for (const check of checks) {
  console.log(`  ${check.ok ? '✓' : '✗'} ${check.name}${check.detail ? ` (${check.detail})` : ''}`)
}

if (failures.length > 0) {
  console.error(`\n性能预算门禁失败（${failures.length} 项）：\n  - ${failures.join('\n  - ')}`)
  process.exit(1)
}
console.log(`\n性能预算门禁通过（${checks.length} 项，真内核 × ${SECONDS}s）`)
