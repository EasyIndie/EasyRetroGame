#!/usr/bin/env node
/**
 * 内核性能微基准（Node 24 原生运行 TS，无需编译）。
 *
 * 目的有两个：
 *   1. 性能预算：runFrame p95 ≤ 8ms（中端笔记本一帧预算 16.7ms 的一半留给渲染/音频/网络）；
 *   2. 闸门数据：serialize/deserialize p95 ≤ 2ms 才允许考虑 rollback（ADR 0002 第 25 步）。
 *
 * 用法：pnpm bench
 */
import { CoreRunner } from './core-runner.mjs'
import { testRomDescriptor } from '../../../scripts/make-test-rom.mjs'
import { percentile } from '../../telemetry/src/index.ts'

const FRAME_BUDGET_MS = 8
const SNAPSHOT_BUDGET_MS = 2

const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 ? Number(argv[index + 1]) : Number(fallback)
}

const warmupFrames = flag('warmup', 120)
const runFrames = flag('frames', 600)
const snapshotIterations = flag('snapshots', 200)

const now = () => performance.now()

function report(label, samples, budgetMs) {
  const p50 = percentile(samples, 0.5)
  const p95 = percentile(samples, 0.95)
  const p99 = percentile(samples, 0.99)
  const max = Math.max(...samples)
  const ok = budgetMs === undefined || p95 <= budgetMs
  const budget = budgetMs === undefined ? '' : ` (预算 p95 ≤ ${budgetMs}ms)`
  console.log(
    `  ${ok ? '✓' : '✗'} ${label.padEnd(14)} p50=${p50.toFixed(3)}ms p95=${p95.toFixed(3)}ms p99=${p99.toFixed(3)}ms max=${max.toFixed(3)}ms${budget}`,
  )
  return ok
}

export async function runBenchmark({ quiet = false } = {}) {
  const manifest = JSON.parse(
    (await import('node:fs')).readFileSync(
      new URL('../../emulator-core/cores/manifest.json', import.meta.url),
      'utf8',
    ),
  )
  const core = manifest.cores.quicknes
  if (!core) throw new Error('manifest 中没有 quicknes')

  const runner = await CoreRunner.load({ coreId: 'quicknes', buildId: core.buildId })
  const rom = testRomDescriptor()
  const av = runner.loadRom(rom.rom)

  if (!quiet) {
    console.log(
      `▶ bench · QuickNES buildId=${core.buildId} · ${av.baseWidth}x${av.baseHeight} @ ${av.fps}fps / ${av.sampleRate}Hz`,
    )
    console.log(
      `  warmup=${warmupFrames} frames · measure=${runFrames} frames · snapshots=${snapshotIterations}`,
    )
  }

  for (let frame = 0; frame < warmupFrames; frame += 1) runner.runFrame()

  const frameTimes = []
  for (let frame = 0; frame < runFrames; frame += 1) {
    runner.setInput(0, frame % 30 < 15 ? (1 << 0) | (1 << 7) : 0)
    const started = now()
    runner.runFrame()
    frameTimes.push(now() - started)
  }

  const serializeTimes = []
  const deserializeTimes = []
  const state = runner.serialize()
  for (let index = 0; index < snapshotIterations; index += 1) {
    const startedSerialize = now()
    runner.serialize()
    serializeTimes.push(now() - startedSerialize)

    const startedDeserialize = now()
    runner.deserialize(state)
    deserializeTimes.push(now() - startedDeserialize)
  }

  runner.destroy()

  const results = {
    frame: { p50: percentile(frameTimes, 0.5), p95: percentile(frameTimes, 0.95) },
    snapshot: {
      bytes: state.byteLength,
      serializeP95: percentile(serializeTimes, 0.95),
      deserializeP95: percentile(deserializeTimes, 0.95),
    },
    ok: {
      frame: percentile(frameTimes, 0.95) <= FRAME_BUDGET_MS,
      snapshot: percentile(serializeTimes, 0.95) <= SNAPSHOT_BUDGET_MS,
    },
  }

  if (!quiet) {
    console.log('')
    report('runFrame', frameTimes, FRAME_BUDGET_MS)
    report('serialize', serializeTimes, SNAPSHOT_BUDGET_MS)
    report('deserialize', deserializeTimes, SNAPSHOT_BUDGET_MS)
    console.log(`  state size = ${(state.byteLength / 1024).toFixed(1)}KB`)
    console.log(`\n  理论帧率上限 ≈ ${(1000 / percentile(frameTimes, 0.95)).toFixed(0)}fps（按 p95）`)
    console.log(
      `  rollback 可行性：${results.ok.snapshot ? '可行（快照 < 2ms）' : '不可行（MVP 只做延迟锁步）'}`,
    )
  }

  return results
}

if (process.argv[1]?.endsWith('bench-core.ts')) {
  const results = await runBenchmark()
  process.exit(results.ok.frame && results.ok.snapshot ? 0 : 1)
}
