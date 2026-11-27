import { describe, expect, it } from 'vitest'
import {
  framesFromAudioClock,
  initialFramesDone,
  isAudioClockTrustworthy,
  shouldUseAudioPacing,
} from '../src/pacing.ts'

const SPF = 800 // 48000 / 60

describe('framesFromAudioClock', () => {
  it('按已播放采样折算目标帧，并只补差额', () => {
    expect(framesFromAudioClock({ playedFrames: 48000, samplesPerFrame: SPF, framesDone: 55 })).toBe(4)
    expect(framesFromAudioClock({ playedFrames: 48000, samplesPerFrame: SPF, framesDone: 60 })).toBe(0)
  })

  it('单 tick 上限防止暴追（长时间挂起后）', () => {
    const frames = framesFromAudioClock({
      playedFrames: 48000 * 10,
      samplesPerFrame: SPF,
      framesDone: 0,
      maxFramesPerTick: 4,
    })
    expect(frames).toBe(4)
  })

  it('已经追上时不补帧（绝不"超产"）', () => {
    expect(framesFromAudioClock({ playedFrames: 8000, samplesPerFrame: SPF, framesDone: 20 })).toBe(0)
  })

  it('非法采样率或未开播时返回 0', () => {
    expect(framesFromAudioClock({ playedFrames: 48000, samplesPerFrame: 0, framesDone: 0 })).toBe(0)
    expect(framesFromAudioClock({ playedFrames: 0, samplesPerFrame: SPF, framesDone: 0 })).toBe(0)
  })

  it('连续调用会逐步追上，且总量等于目标帧数', () => {
    let framesDone = 0
    const played = 48000 // 60 帧
    let ticks = 0
    while (ticks < 1000) {
      const frames = framesFromAudioClock({ playedFrames: played, samplesPerFrame: SPF, framesDone })
      if (frames === 0) break
      framesDone += frames
      ticks += 1
    }
    expect(framesDone).toBe(60)
    expect(ticks).toBe(15) // 每 tick 最多 4 帧 → 15 次追上
  })
})

describe('shouldUseAudioPacing', () => {
  it('只有音频 running 且有采样率信息时才用音频驱动', () => {
    expect(shouldUseAudioPacing({ contextState: 'running', samplesPerFrame: SPF })).toBe(true)
    expect(shouldUseAudioPacing({ contextState: 'suspended', samplesPerFrame: SPF })).toBe(false)
    expect(shouldUseAudioPacing({ contextState: undefined, samplesPerFrame: SPF })).toBe(false)
    expect(shouldUseAudioPacing({ contextState: 'running', samplesPerFrame: 0 })).toBe(false)
  })
})

describe('initialFramesDone', () => {
  it('对齐到已播放帧号，避免启动暴追', () => {
    expect(initialFramesDone(48000, SPF)).toBe(60)
    expect(initialFramesDone(0, SPF)).toBe(0)
    expect(initialFramesDone(48000, 0)).toBe(0)
  })
})

describe('isAudioClockTrustworthy', () => {
  it('正常实时音频时钟（±5%）可信', () => {
    expect(isAudioClockTrustworthy({ playedDelta: 4800, elapsedMs: 100, sampleRate: 48000 })).toBe(true)
    expect(isAudioClockTrustworthy({ playedDelta: 4500, elapsedMs: 100, sampleRate: 48000 })).toBe(true)
  })

  it('时钟跑得明显偏快（headless 常见）不可信', () => {
    expect(isAudioClockTrustworthy({ playedDelta: 12000, elapsedMs: 100, sampleRate: 48000 })).toBe(false)
  })

  it('时钟几乎不动（设备卡死/静音）不可信', () => {
    expect(isAudioClockTrustworthy({ playedDelta: 10, elapsedMs: 500, sampleRate: 48000 })).toBe(false)
  })

  it('计数回退直接判不可信', () => {
    expect(isAudioClockTrustworthy({ playedDelta: -100, elapsedMs: 100, sampleRate: 48000 })).toBe(false)
  })

  it('样本不足时先按可信处理，避免刚启动就抖动切换', () => {
    expect(isAudioClockTrustworthy({ playedDelta: 0, elapsedMs: 0, sampleRate: 48000 })).toBe(true)
    expect(isAudioClockTrustworthy({ playedDelta: 0, elapsedMs: 1, sampleRate: 48000 })).toBe(true)
  })
})
