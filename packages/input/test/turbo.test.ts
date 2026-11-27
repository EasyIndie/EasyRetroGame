import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TURBO_CONFIG,
  DEFAULT_TURBO_HZ,
  TURBO_HZ_OPTIONS,
  actualTurboHz,
  applyTurbo,
  hasTurbo,
  turboConfigFromHz,
  turboPulseSequence,
} from '../src/index.ts'
import { encodeButtons } from '../src/profile.ts'

describe('turbo · 频率换算', () => {
  it('默认 15Hz → 开 2 帧 / 关 2 帧', () => {
    expect(DEFAULT_TURBO_HZ).toBe(15)
    expect(DEFAULT_TURBO_CONFIG).toEqual({ onFrames: 2, offFrames: 2 })
  })

  it('各档位换算符合 60fps 下的帧数约束', () => {
    expect(turboConfigFromHz(10)).toEqual({ onFrames: 3, offFrames: 3 })
    expect(turboConfigFromHz(15)).toEqual({ onFrames: 2, offFrames: 2 })
    expect(turboConfigFromHz(20)).toEqual({ onFrames: 1, offFrames: 2 })
    expect(turboConfigFromHz(30)).toEqual({ onFrames: 1, offFrames: 1 })
  })

  it('实际频率与目标频率偏差 < 15%', () => {
    for (const hz of TURBO_HZ_OPTIONS) {
      const actual = actualTurboHz(turboConfigFromHz(hz))
      expect(Math.abs(actual - hz) / hz).toBeLessThan(0.15)
    }
  })

  it('非法频率回退默认档', () => {
    expect(turboConfigFromHz(0)).toEqual(turboConfigFromHz(DEFAULT_TURBO_HZ))
    expect(turboConfigFromHz(Number.NaN)).toEqual(turboConfigFromHz(DEFAULT_TURBO_HZ))
  })

  it('周期至少 2 帧（否则等于常按，没有连发效果）', () => {
    const config = turboConfigFromHz(120)
    expect(config.onFrames + config.offFrames).toBeGreaterThanOrEqual(2)
  })
})

describe('turbo · 脉冲行为', () => {
  it('默认 15Hz：开2关2 循环', () => {
    expect(turboPulseSequence(8)).toEqual([true, true, false, false, true, true, false, false])
  })

  it('10Hz 比 15Hz 慢（按住的帧更多、松开更久）', () => {
    const slow = turboPulseSequence(12, turboConfigFromHz(10))
    const fast = turboPulseSequence(12, turboConfigFromHz(15))
    const countOn = (seq: boolean[]) => seq.filter(Boolean).length
    expect(countOn(slow)).toBeLessThanOrEqual(countOn(fast) + 1)
    // 10Hz 周期 6 帧，15Hz 周期 4 帧
    expect(slow.slice(0, 6)).toEqual([true, true, true, false, false, false])
    expect(fast.slice(0, 4)).toEqual([true, true, false, false])
  })

  it('20Hz（开1关2）比 15Hz 触发更频繁', () => {
    const seq = turboPulseSequence(9, turboConfigFromHz(20))
    expect(seq).toEqual([true, false, false, true, false, false, true, false, false])
  })

  it('turbo 位不会泄漏到输出，普通按键不受影响', () => {
    const out = applyTurbo(encodeButtons(['right', 'b', 'x']), 0)
    expect(out & encodeButtons(['x'])).toBe(0)
    expect(out & encodeButtons(['right'])).toBe(encodeButtons(['right']))
    expect(out & encodeButtons(['b'])).toBe(encodeButtons(['b']))
  })

  it('关断帧里连发键为 0，但普通按键仍在', () => {
    const out = applyTurbo(encodeButtons(['right', 'x']), 3) // 默认配置第 3 帧为关断
    expect(out & encodeButtons(['b'])).toBe(0)
    expect(out & encodeButtons(['right'])).toBe(encodeButtons(['right']))
  })

  it('连发跳跃与连发射击互相独立', () => {
    const jumpOn = applyTurbo(encodeButtons(['y']), 0)
    expect(jumpOn & encodeButtons(['a'])).toBe(encodeButtons(['a']))
    expect(jumpOn & encodeButtons(['b'])).toBe(0)
  })

  it('未按连发键时行为与普通输入完全一致', () => {
    const bits = encodeButtons(['left', 'a'])
    for (const frame of [0, 1, 2, 3, 77, 12345]) expect(applyTurbo(bits, frame)).toBe(bits)
  })

  it('同一帧号结果恒定（回放/联机确定性）', () => {
    const bits = encodeButtons(['x'])
    for (const frame of [0, 1, 2, 3, 7, 99, 1000])
      expect(applyTurbo(bits, frame)).toBe(applyTurbo(bits, frame))
  })

  it('hasTurbo 判断', () => {
    expect(hasTurbo(encodeButtons(['x']))).toBe(true)
    expect(hasTurbo(encodeButtons(['y']))).toBe(true)
    expect(hasTurbo(encodeButtons(['b']))).toBe(false)
  })
})
