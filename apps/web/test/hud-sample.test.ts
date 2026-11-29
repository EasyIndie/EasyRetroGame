import { describe, expect, it } from 'vitest'
import { STAGE_SAMPLE_LIMIT, emptyHud, p95, pushSample } from '../src/player/hud-sample.ts'

/**
 * HUD 采样（纯逻辑）。
 *
 * HUD 是玩家判断"卡不卡"的唯一依据，也是我们排查线上问题的窗口；
 * 它的滑窗与百分位算错，会让"看起来正常"和"实际 30fps"同时存在。
 */
describe('滑窗采样', () => {
  it('超过窗口长度后挤掉最旧的样本（不然开局抖动会永远挂在 HUD 上）', () => {
    const samples: number[] = []
    for (let index = 0; index < STAGE_SAMPLE_LIMIT + 50; index += 1) pushSample(samples, index)
    expect(samples.length).toBe(STAGE_SAMPLE_LIMIT)
    expect(samples[0]).toBe(50)
    expect(samples.at(-1)).toBe(STAGE_SAMPLE_LIMIT + 49)
  })
})

describe('p95', () => {
  it('空样本返回 0（HUD 上不显示 NaN）', () => {
    expect(p95([])).toBe(0)
  })

  it('单个样本就是它自己', () => {
    expect(p95([4])).toBe(4)
  })

  it('接近最大值但不被单个离群值带飞（这是 p95 而不是 max 的意义）', () => {
    const samples = Array.from({ length: 100 }, (_, index) => index)
    samples.push(1000) // 一次卡顿
    const value = p95(samples)
    expect(value).toBeGreaterThan(90)
    expect(value).toBeLessThan(1000)
  })

  it('单调不减：样本变大，p95 不会变小', () => {
    const small = p95([1, 2, 3, 4, 5])
    const big = p95([10, 20, 30, 40, 50])
    expect(big).toBeGreaterThan(small)
  })
})

describe('初始快照', () => {
  it('所有字段都是可显示的值（没有 undefined），音频比默认 1.000', () => {
    const hud = emptyHud()
    for (const [key, value] of Object.entries(hud)) {
      expect(value, key).not.toBeUndefined()
    }
    expect(hud.audioRatio).toBe(1)
    expect(hud.backend).toBe('-')
    expect(hud.pacing).toBe('clock')
  })
})
