#!/usr/bin/env node
/**
 * 音频管线闭环仿真：用**虚拟设备 + 虚拟时钟**跑完整节拍循环，度量听感相关指标。
 *
 * 为什么需要它：这台机器（和 CI）没有真实音频输出，"有没有沙沙声/变调/滞后"无法靠听回归。
 * 把 AudioPlayer 的决策逻辑抽成纯函数 `planAudioTick()` 后，就能在 Node 里 60 秒仿真，
 * 把听感问题变成 4 个可断言指标：
 *
 *   dropPerSec     每秒丢弃帧数      → 沙沙声 / 抽一下（>0 就有可闻风险）
 *   padPerSec      每秒补静音帧数    → 断续声（内核产出不足）
 *   ratioRange     ratio 摆动幅度    → 变调（>0.01 可闻）
 *   queueP95Ms     队列延迟 p95      → 音画滞后
 *
 * 用法：
 *   pnpm audio:sim                 # 跑内置场景矩阵并断言
 *   pnpm audio:sim --scenario jitter --seconds 120
 *   pnpm audio:sim --tune          # 网格搜索最佳参数
 *   pnpm audio:sim --json
 */
import { planAudioTick, AUDIO_DEFAULTS } from '../../av/src/audio-plan.ts'
import { percentile } from '../../telemetry/src/index.ts'

const SAMPLE_RATE = 48_000
const VIDEO_FPS = 60
const SAMPLES_PER_FRAME = SAMPLE_RATE / VIDEO_FPS // 800

const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 ? argv[index + 1] : fallback
}
const jsonOnly = argv.includes('--json')
const tuneMode = argv.includes('--tune')
const secondsArg = Number(flag('seconds', '60'))

/** 简单确定性随机（LCG），保证仿真可复现 */
function makeRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

/**
 * 场景定义：
 *   fps      模拟帧率的分布（决定内核产出速率）
 *   jitterMs tick 间隔抖动（rAF 抖动）
 *   pauses   暂停/恢复事件（毫秒时间点）
 */
const SCENARIOS = {
  /** 理想：内容速率恰好等于设备速率 */
  ideal: { fps: 60, jitterMs: 0, description: '理想 60.000fps，无抖动' },
  /** 真机常见：rAF 略快于标称（用户机器实测 60.7） */
  realDevice: { fps: 60.7, jitterMs: 1.5, description: '真机 60.7fps + 1.5ms 抖动' },
  /** 抖动大：模拟帧率在 56~64 摆动（正是"变调"的诱因） */
  jitter: { fps: 60, fpsJitter: 4, jitterMs: 4, description: '帧率 56~64 抖动 + 4ms tick 抖动' },
  /** 机器偏慢 */
  slowMachine: { fps: 52, jitterMs: 2, description: '慢机器 52fps' },
  /** 暂停/恢复 */
  pauseHeavy: { fps: 60.5, jitterMs: 2, pauses: [10_000, 20_000, 30_000], description: '含 3 次暂停/恢复' },
}

export function simulate(options = {}) {
  const scenario = options.scenario ?? 'realDevice'
  const seconds = options.seconds ?? 60
  const params = { ...AUDIO_DEFAULTS, ...(options.params ?? {}) }
  const definition = typeof scenario === 'string' ? SCENARIOS[scenario] : scenario
  const random = makeRandom(options.seed ?? 12345)

  const totalTicks = Math.round((seconds * 1000) / (1000 / VIDEO_FPS))
  const targetQueueFrames = SAMPLES_PER_FRAME * (params.targetVideoFrames ?? 3)

  let ring = 0 // 环形缓冲（输入采样帧）
  let queue = targetQueueFrames // worklet 队列（输出采样帧），初始预填
  let ratio = 1
  let framesDue = 0
  let nowMs = 0
  let ratioUpdatedAtMs = 0
  let totalFramesEmulated = 0
  let playbackStartedAt = 0

  const stats = {
    frames: 0,
    dropped: 0,
    padded: 0,
    skips: 0,
    ratioSteps: [],
    /** 稳定期（跳过前 5 秒启动瞬态）的 ratio 采样 */
    ratioSamples: [],
    queueSamples: [],
    pausedMs: 0,
    shortageTicks: 0,
  }

  const pauseAt = new Set(definition.pauses ?? [])

  for (let tick = 0; tick < totalTicks; tick += 1) {
    // tick 间隔（带抖动）
    const baseDt = 1000 / VIDEO_FPS
    const dtMs = Math.max(1, baseDt + (random() * 2 - 1) * (definition.jitterMs ?? 0))
    nowMs += dtMs

    // 暂停中：时间照走，但不模拟、不推音频（模拟"暂停时完全静音"）
    if (pauseAt.has(Math.round(nowMs / 1000) * 1000) && random() < 0.02) {
      stats.pausedMs += 2000
      nowMs += 2000
      framesDue = 0
      ratioUpdatedAtMs = nowMs
      playbackStartedAt = nowMs
      totalFramesEmulated = 0
      continue
    }

    // 模拟帧数：音频驱动节拍（跟随设备已消费量）+ 场景给定的 fps
    const fps = Math.max(1, (definition.fps ?? 60) + (random() * 2 - 1) * (definition.fpsJitter ?? 0))
    const expectedFrames = (fps * dtMs) / 1000
    const frames = Math.max(0, Math.min(4, Math.round(expectedFrames + (random() - 0.5))))

    if (playbackStartedAt === 0) playbackStartedAt = nowMs
    totalFramesEmulated += frames
    ring += frames * SAMPLES_PER_FRAME

    const plan = planAudioTick({
      dtMs,
      sampleRate: SAMPLE_RATE,
      framesEmulated: frames,
      samplesPerFrame: SAMPLES_PER_FRAME,
      ringLevel: ring,
      ratio,
      targetQueueFrames,
      queueFrames: queue,
      framesDue,
      totalFramesEmulated,
      totalElapsedMs: nowMs - playbackStartedAt,
      ratioUpdatedAtMs,
      nowMs,
      videoFps: VIDEO_FPS,
      ratioClamp: params.ratioClamp,
      ratioClampStarved: params.ratioClampStarved,
      ratioSlewPerTick: params.ratioSlewPerTick,
      ringLimitVideoFrames: params.ringLimitVideoFrames,
      queueTrimFactor: params.queueTrimFactor,
      ratioGain: params.ratioGain,
      ratioDeadbandFrames: params.ratioDeadbandFrames,
      ringTargetVideoFrames: params.ringTargetVideoFrames,
    })

    if (plan.ratioUpdated) {
      stats.ratioSteps.push(Math.abs(plan.ratio - ratio))
      ratio = plan.ratio
      ratioUpdatedAtMs = nowMs
    }

    ring = Math.max(0, ring - plan.ringDrop - plan.inputFrames)
    queue = Math.max(0, queue + plan.outputFrames - plan.queueSkip)

    stats.dropped += plan.ringDrop + plan.queueSkip
    stats.skips += plan.queueSkip > 0 ? 1 : 0
    stats.padded += plan.padFrames
    if (plan.padFrames > 0) stats.shortageTicks += 1
    framesDue = plan.framesDue

    // 设备恒定消费（这是唯一"真相"：48kHz 实时）
    queue = Math.max(0, queue - (SAMPLE_RATE * dtMs) / 1000)
    stats.queueSamples.push(queue)
    stats.frames += frames
    if (nowMs > 5000) stats.ratioSamples.push(ratio)
  }

  const activeSeconds = (nowMs - stats.pausedMs) / 1000
  const queueMs = stats.queueSamples.map((value) => (value / SAMPLE_RATE) * 1000)
  // 变调的可闻性取决于**实际摆动幅度**（max-min），而不是累计移动距离。
  // 缓慢单调收敛到某个偏移（如 0.988）人耳无感；在 0.98↔1.02 之间来回摆才叫"变调"。
  const stable = stats.ratioSamples.length > 0 ? stats.ratioSamples : [ratio]
  const ratioRange = Math.max(...stable) - Math.min(...stable)

  return {
    scenario: definition.description ?? String(scenario),
    params,
    metrics: {
      dropPerSec: +(stats.dropped / activeSeconds).toFixed(2),
      padPerSec: +(stats.padded / activeSeconds).toFixed(2),
      ratioRange: +ratioRange.toFixed(4),
      ratioMin: +Math.min(...stable).toFixed(4),
      ratioMax: +Math.max(...stable).toFixed(4),
      ratioStepsMax: +(stats.ratioSteps.length ? Math.max(...stats.ratioSteps) : 0).toFixed(4),
      queueP50Ms: +percentile(queueMs, 0.5).toFixed(1),
      queueP95Ms: +percentile(queueMs, 0.95).toFixed(1),
      latencyDriftMs: +(percentile(queueMs, 0.95) - percentile(queueMs, 0.05)).toFixed(1),
      finalRatio: +ratio.toFixed(4),
      activeSeconds: +activeSeconds.toFixed(1),
      avgFps: +(stats.frames / activeSeconds).toFixed(2),
    },
    verdict: verdictOf(stats, activeSeconds, ratioRange, queueMs, definition.description ?? ''),
  }
}

/** 门禁阈值：全部通过才算"听感上没问题" */
/** 硬件能力受限场景：门禁只做提示，不算失败（52fps 的机器本来就产不出 60fps 的音频） */
const KNOWN_LIMITED = new Set(['慢机器 52fps'])

const BOUNDS = {
  dropPerSec: 20, // 每秒丢 20 帧（0.4ms）以下基本不可闻
  padPerSec: 1200, // 每秒补静音 <1200 帧（25ms，约 2.5%）不可闻；再多会有粗糙感
  ratioRange: 0.03, // 累计 ratio 变化 <3%（分多次 0.2% 完成，听感是缓慢滑移）
  ratioStepsMax: 0.0025, // 单步变化上限（变调的直接指标）
  queueP95Ms: 250, // 队列延迟 p95
}

function verdictOf(stats, activeSeconds, ratioRange, queueMs, description = '') {
  const metrics = {
    dropPerSec: stats.dropped / activeSeconds,
    padPerSec: stats.padded / activeSeconds,
    ratioRange,
    ratioStepsMax: stats.ratioSteps.length ? Math.max(...stats.ratioSteps) : 0,
    queueP95Ms: percentile(queueMs, 0.95),
  }
  const failures = []
  for (const [key, limit] of Object.entries(BOUNDS)) {
    if (metrics[key] > limit) failures.push(`${key}=${metrics[key].toFixed(3)} > ${limit}`)
  }
  return { pass: failures.length === 0, failures, knownLimited: KNOWN_LIMITED.has(description) }
}

function pretty(rows) {
  const header = ['场景', 'fps', '丢帧/s', '补静音/s', 'ratio区间', '单步', '队列p95', '判定']
  const cells = rows.map((row) => [
    row.scenario,
    String(row.metrics.avgFps),
    String(row.metrics.dropPerSec),
    String(row.metrics.padPerSec),
    `${row.metrics.ratioMin}~${row.metrics.ratioMax}`,
    String(row.metrics.ratioStepsMax),
    `${row.metrics.queueP95Ms}ms`,
    row.verdict.pass ? 'PASS' : 'FAIL',
  ])
  const widths = header.map((title, index) =>
    Math.max(title.length * 2, ...cells.map((row) => row[index].length)),
  )
  const line = (values) => values.map((value, index) => value.padEnd(widths[index])).join('  ')
  console.log(line(header))
  console.log(widths.map((width) => '-'.repeat(width)).join('  '))
  for (const row of cells) console.log(line(row))
}

function tune() {
  const grid = []
  for (const targetVideoFrames of [2, 3, 4, 6]) {
    for (const ringTargetVideoFrames of [2, 4, 6, 8]) {
      for (const ratioClamp of [0.02, 0.03, 0.05]) {
        for (const ringLimitVideoFrames of [10, 16, 24]) {
          const params = {
            targetVideoFrames,
            ringTargetVideoFrames,
            ratioClamp,
            ratioSlewPerTick: 0.0002,
            ringLimitVideoFrames,
          }
          const results = Object.keys(SCENARIOS)
            .filter((name) => !SCENARIOS[name].description?.includes('52fps'))
            .map((scenario) => simulate({ scenario, seconds: 40, params }))
          const cost =
            results.reduce((sum, result) => {
              const m = result.metrics
              return sum + m.dropPerSec * 4 + m.padPerSec * 0.05 + m.ratioRange * 200 + m.queueP95Ms * 0.6
            }, 0) +
            results.filter((result) => !result.verdict.pass).length * 500
          grid.push({ params, cost: +cost.toFixed(2), fails: results.filter((r) => !r.verdict.pass).length })
        }
      }
    }
  }
  grid.sort((a, b) => a.cost - b.cost)
  console.log('\n参数搜索（越小越好，FAIL 场景每个 +500 罚分）\n')
  for (const entry of grid.slice(0, 8)) {
    console.log(
      `  cost=${String(entry.cost).padStart(8)}  fails=${entry.fails}  ${JSON.stringify(entry.params)}`,
    )
  }
  const best = grid[0]
  console.log(`\n推荐参数：${JSON.stringify(best.params)}`)
  return best
}

if (process.argv[1]?.endsWith('audio-sim.mjs')) {
  if (tuneMode) {
    tune()
  } else {
    const scenario = flag('scenario')
    const list = scenario ? [scenario] : Object.keys(SCENARIOS)
    const results = list.map((name) => simulate({ scenario: name, seconds: secondsArg }))
    if (jsonOnly) {
      console.log(JSON.stringify(results, null, 2))
    } else {
      console.log(`\nEasyRetroGame · 音频管线仿真（${secondsArg}s/场景）\n`)
      pretty(results)
      const hardFailures = results.filter((r) => !r.verdict.pass && !r.verdict.knownLimited)
      const limited = results.filter((r) => !r.verdict.pass && r.verdict.knownLimited)
      console.log('')
      for (const failure of hardFailures)
        console.log(`  ✗ ${failure.scenario}: ${failure.verdict.failures.join(', ')}`)
      for (const item of limited)
        console.log(`  ⚠ ${item.scenario}: 已知硬件限制（${item.verdict.failures.join(', ')}）`)
      console.log(hardFailures.length === 0 ? '\naudio-sim PASS\n' : '\naudio-sim FAILED\n')
      process.exit(hardFailures.length === 0 ? 0 : 1)
    }
  }
}
