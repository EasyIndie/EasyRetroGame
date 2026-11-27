import { describe, expect, it } from 'vitest'
import { AUDIO_DEFAULTS, planAudioTick } from '../src/audio-plan.ts'

const SAMPLE_RATE = 48_000
const VIDEO_FPS = 60
const SPF = SAMPLE_RATE / VIDEO_FPS // 800

function baseInput(overrides = {}) {
  return {
    dtMs: 1000 / VIDEO_FPS,
    sampleRate: SAMPLE_RATE,
    framesEmulated: 1,
    samplesPerFrame: SPF,
    ringLevel: SPF * 2,
    ratio: 1,
    targetQueueFrames: SPF * 3,
    queueFrames: SPF * 3,
    framesDue: 0,
    totalFramesEmulated: 600,
    totalElapsedMs: 10_000,
    ratioUpdatedAtMs: 0,
    nowMs: 10_000,
    videoFps: VIDEO_FPS,
    ...overrides,
  }
}

describe('planAudioTick', () => {
  it('输出量由墙钟决定（= sampleRate × dt），与模拟帧数无关', () => {
    const a = planAudioTick(baseInput({ framesEmulated: 1 }))
    expect(a.outputFrames).toBe(800)
    expect(planAudioTick(baseInput({ framesEmulated: 0 })).outputFrames).toBe(800)
  })

  it('ratio=1 且缓冲充足时不补静音、不丢弃', () => {
    const plan = planAudioTick(baseInput())
    expect(plan.padFrames).toBe(0)
    expect(plan.ringDrop).toBe(0)
    expect(plan.queueSkip).toBe(0)
  })

  it('环形缓冲不足时补静音，而不是少推（少推会让队列下滑）', () => {
    const plan = planAudioTick(baseInput({ ringLevel: 0 }))
    expect(plan.outputFrames).toBe(800)
    expect(plan.padFrames).toBe(800)
  })

  it('缓冲高于目标时调小 ratio（消耗更多输入），方向不能反', () => {
    // 反复给高水位，ratio 必须单调下降
    let ratio = 1
    for (let index = 0; index < 50; index += 1) {
      ratio = planAudioTick(baseInput({ ratio, ringLevel: SPF * 6 })).ratio
    }
    expect(ratio).toBeLessThan(1)
  })

  it('缓冲低于目标时调大 ratio，方向不能反', () => {
    let ratio = 1
    for (let index = 0; index < 50; index += 1) {
      ratio = planAudioTick(baseInput({ ratio, ringLevel: 0, ringTargetVideoFrames: 4 })).ratio
    }
    expect(ratio).toBeGreaterThan(1)
  })

  it('死区内不动 ratio（避免对 ±1 帧的天然振荡做出反应 → 变调）', () => {
    const plan = planAudioTick(baseInput({ ratio: 0.99, ringLevel: SPF * 2 + SPF * 0.5 }))
    expect(plan.ratioUpdated).toBe(false)
    expect(plan.ratio).toBe(0.99)
  })

  it('每个 tick 的 ratio 变化受 slew 限制（避免音调跳变）', () => {
    const plan = planAudioTick(baseInput({ ratio: 1, ringLevel: SPF * 20 }))
    expect(Math.abs(plan.ratio - 1)).toBeLessThanOrEqual(AUDIO_DEFAULTS.ratioSlewPerTick + 1e-9)
  })

  it('ratio 被钳制在 ±2%（稳态）', () => {
    let ratio = 1
    for (let index = 0; index < 2000; index += 1) {
      ratio = planAudioTick(baseInput({ ratio, ringLevel: SPF * 8 })).ratio
    }
    expect(ratio).toBeGreaterThanOrEqual(1 - AUDIO_DEFAULTS.ratioClamp)
    expect(ratio).toBeLessThanOrEqual(1 + AUDIO_DEFAULTS.ratioClamp)
  })

  it('环形缓冲严重积压时小步丢弃（不是一次清空）', () => {
    const plan = planAudioTick(baseInput({ ringLevel: SPF * 12 }))
    expect(plan.ringDrop).toBeGreaterThan(0)
    expect(plan.ringDrop).toBeLessThan(SPF * 12)
  })

  it('队列严重超标时一次性修剪回目标', () => {
    const plan = planAudioTick(baseInput({ queueFrames: SPF * 20 }))
    expect(plan.reason).toBe('queue-trim')
    expect(plan.queueSkip).toBe(SPF * 20 - SPF * 3)
  })

  it('dt 为 0 时不推送（idle）', () => {
    const plan = planAudioTick(baseInput({ dtMs: 0 }))
    expect(plan.reason).toBe('idle')
    expect(plan.outputFrames).toBe(0)
  })
})
