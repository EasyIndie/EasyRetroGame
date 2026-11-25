import { describe, expect, it } from 'vitest'
import { AUDIO_BUFFER_FRAMES, AUDIO_SAMPLE_RATE, FRAME_DURATION_MS, TARGET_FPS } from '../src/index.ts'

describe('av', () => {
  it('NES NTSC 帧时长在 16.6~16.7ms 之间', () => {
    expect(FRAME_DURATION_MS).toBeGreaterThan(16.6)
    expect(FRAME_DURATION_MS).toBeLessThan(16.7)
  })

  it('帧率与帧时长互为倒数', () => {
    expect(TARGET_FPS * FRAME_DURATION_MS).toBeCloseTo(1000, 6)
  })

  it('音频参数锁定在 48kHz / 3 帧缓冲', () => {
    expect(AUDIO_SAMPLE_RATE).toBe(48_000)
    expect(AUDIO_BUFFER_FRAMES).toBe(3)
  })
})
