import { describe, expect, it } from 'vitest'
import { MAX_INPUT_DELAY, MIN_INPUT_DELAY, recommendInputDelay } from '../src/lockstep.ts'

describe('recommendInputDelay', () => {
  it('同城（RTT 10ms，无抖动）压到下限', () => {
    expect(recommendInputDelay({ rttMs: 10 })).toBe(MIN_INPUT_DELAY)
  })

  it('跨城（RTT 60ms，抖动 10ms）= ceil((30+20)/16.7) = 3 帧', () => {
    // 单程 30ms ≈ 1.8 帧，加 2σ 抖动 20ms ≈ 1.2 帧 → 3 帧刚好覆盖
    expect(recommendInputDelay({ rttMs: 60, jitterMs: 10 })).toBe(3)
  })

  it('高抖动会被抬高，但不超过上限', () => {
    expect(recommendInputDelay({ rttMs: 200, jitterMs: 60 })).toBe(MAX_INPUT_DELAY)
  })

  it('抖动越大延迟越大（单调）', () => {
    const base = recommendInputDelay({ rttMs: 40, jitterMs: 0 })
    const jittery = recommendInputDelay({ rttMs: 40, jitterMs: 30 })
    expect(jittery).toBeGreaterThanOrEqual(base)
  })

  it('极低 RTT 也不会低于下限（否则抖动即卡帧）', () => {
    expect(recommendInputDelay({ rttMs: 0, jitterMs: 0 })).toBe(MIN_INPUT_DELAY)
  })
})
