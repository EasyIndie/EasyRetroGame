#!/usr/bin/env node
/**
 * 浏览器端性能基准（指标化对比）。
 *
 * 目的：把"感觉有点卡 / 有点延迟"变成数字，并且能在改动前后直接对比。
 *
 * 采集：
 *   - FPS、帧耗时 p50/p95/p99、丢帧
 *   - 分段耗时 p95：模拟 / 渲染 / 音频
 *   - 音频：目标延迟、欠载次数、已播放帧数
 *   - 渲染后端（WebGL2 / Canvas2D）、缩放倍数
 *
 * 用法：
 *   pnpm bench:browser                  # 默认 mock 内核 × 3 分钟
 *   pnpm bench:browser --core quicknes --seconds 20
 *   pnpm bench:browser --json            # 只输出 JSON（供脚本对比）
 *
 * 产物：benchmarks/<timestamp>-<core>.json（不入库，见 .gitignore）
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, webkit } from '@playwright/test'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../../..')
/** 仓库自带的最小测试 ROM（无版权争议、可复现）：内置游戏已移除，门禁改用这份 */
const FIXTURE_ROM = join(ROOT, 'fixtures/open/minimal-nrom.nes')

const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 ? argv[index + 1] : fallback
}
const core = flag('core', 'mock')
const seconds = Number(flag('seconds', '10'))
const baseUrl = flag('url', 'http://127.0.0.1:5173')
const jsonOnly = argv.includes('--json')

const pct = (samples, p) => {
  if (samples.length === 0) return Number.NaN
  const sorted = [...samples].sort((a, b) => a - b)
  const rank = p * (sorted.length - 1)
  const lower = Math.floor(rank)
  const upper = Math.ceil(rank)
  const weight = rank - lower
  return sorted[lower] * (1 - weight) + sorted[upper] * weight
}

/** 从页面里读 HUD + 采集高频帧耗时样本 */
async function measure(page, durationMs) {
  return page.evaluate(async (ms) => {
    const samples = []
    let frames = 0
    const started = performance.now()
    await new Promise((done) => {
      const tick = () => {
        samples.push(performance.now())
        frames += 1
        if (performance.now() - started < ms) requestAnimationFrame(tick)
        else done()
      }
      requestAnimationFrame(tick)
    })
    const intervals = samples.slice(1).map((value, index) => value - samples[index])
    const read = (testId) => document.querySelector(`[data-testid="${testId}"]`)?.textContent ?? ''
    return {
      intervals,
      rafFrames: frames,
      hud: {
        fps: read('hud-fps'),
        dropped: read('hud-dropped'),
        stage: read('hud-stage'),
        audioLatency: read('hud-audio-latency'),
        audioLevel: read('hud-audio'),
        backend: read('hud'),
      },
    }
  }, durationMs)
}

async function runOne(browserType, browserName, opts) {
  const browser = await browserType.launch(opts)
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  // HUD 指标挂在开发者模式后面（默认关闭），基准采集必须显式打开
  await page.addInitScript(() => {
    globalThis.localStorage.setItem('erg.devmode', '1')
  })
  const consoleErrors = []
  page.on('pageerror', (error) => consoleErrors.push(error.message))
  await page.goto(`${baseUrl}/?core=${core}`)
  // 内置游戏已移除：上传仓库自带的最小测试 ROM 后再测（指标与具体 ROM 无关）
  await page.setInputFiles('[data-testid=rom-input]', FIXTURE_ROM)
  await page.getByTestId('ready-single').click()
  await page.getByTestId('start').click()
  await page.getByTestId('hud-status').waitFor({ state: 'visible' })
  await page.waitForTimeout(1500) // 预热，避开启动抖动

  const raw = await measure(page, seconds * 1000)
  const memory = await page.evaluate(() => {
    const perf = performance
    const mem = perf.memory
    return mem
      ? {
          usedMb: +(mem.usedJSHeapSize / 1048576).toFixed(1),
          limitMb: +(mem.jsHeapSizeLimit / 1048576).toFixed(1),
        }
      : null
  })

  await browser.close()

  const intervals = raw.intervals
  const fps = intervals.length > 0 ? 1000 / (intervals.reduce((a, b) => a + b, 0) / intervals.length) : 0
  const stage = raw.hud.stage.match(/模拟\s([\d.]+)\s\/\s渲染\s([\d.]+)\s\/\s音频\s([\d.]+)/)
  return {
    browser: browserName,
    core,
    fps: +fps.toFixed(1),
    frameMs: {
      p50: +pct(intervals, 0.5).toFixed(2),
      p95: +pct(intervals, 0.95).toFixed(2),
      p99: +pct(intervals, 0.99).toFixed(2),
    },
    stageP95: stage ? { emulate: +stage[1], render: +stage[2], audio: +stage[3] } : null,
    droppedFrames: Number(raw.hud.dropped) || 0,
    audioLatencyMs: Number.parseFloat(raw.hud.audioLatency) || 0,
    audioLevel: raw.hud.audioLevel,
    backend: raw.hud.backend.includes('canvas2d') ? 'canvas2d' : 'webgl2',
    memory,
    consoleErrors: consoleErrors.slice(0, 3),
  }
}

const results = []
results.push(await runOne(chromium, 'chromium', { channel: 'chromium' }))
results.push(await runOne(webkit, 'webkit', {}))

if (jsonOnly) {
  console.log(JSON.stringify(results, null, 2))
} else {
  console.log(`\nEasyRetroGame · 浏览器性能基准（core=${core}, ${seconds}s/浏览器）\n`)
  const header = [
    '浏览器',
    '后端',
    'FPS',
    '帧p50',
    '帧p95',
    '帧p99',
    '模拟p95',
    '渲染p95',
    '音频p95',
    '音频延迟',
    '丢帧',
    '内存',
  ]
  const rows = results.map((item) => [
    item.browser,
    item.backend,
    String(item.fps),
    `${item.frameMs.p50}ms`,
    `${item.frameMs.p95}ms`,
    `${item.frameMs.p99}ms`,
    item.stageP95 ? `${item.stageP95.emulate}ms` : '-',
    item.stageP95 ? `${item.stageP95.render}ms` : '-',
    item.stageP95 ? `${item.stageP95.audio}ms` : '-',
    `${item.audioLatencyMs}ms`,
    String(item.droppedFrames),
    item.memory ? `${item.memory.usedMb}MB` : '-',
  ])
  const widths = header.map((title, index) =>
    Math.max(title.length * 2, ...rows.map((row) => row[index].length)),
  )
  const line = (cells) => cells.map((cell, index) => cell.padEnd(widths[index])).join('  ')
  console.log(line(header))
  console.log(widths.map((width) => '-'.repeat(width)).join('  '))
  for (const row of rows) console.log(line(row))
  console.log('')
}

const dir = join(ROOT, 'benchmarks')
mkdirSync(dir, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const file = join(dir, `${stamp}-${core}.json`)
writeFileSync(file, `${JSON.stringify({ core, seconds, baseUrl, results }, null, 2)}\n`)
console.log(`结果已写入 ${file.replace(`${ROOT}/`, '')}`)
