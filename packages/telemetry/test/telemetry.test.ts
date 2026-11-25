import { describe, expect, it } from 'vitest'
import { percentile } from '../src/index.ts'

describe('percentile', () => {
  it('p50/p95 与实际排序一致', () => {
    const values = [16, 17, 18, 20, 30]
    expect(percentile(values, 0.5)).toBe(18)
    expect(percentile(values, 0.95)).toBeCloseTo(28, 6)
  })

  it('极值端点', () => {
    expect(percentile([5], 1)).toBe(5)
    expect(percentile([1, 2], 0)).toBe(1)
  })

  it('空数据返回 NaN，非法 p 抛错', () => {
    expect(percentile([], 0.5)).toBeNaN()
    expect(() => percentile([1], 1.1)).toThrow()
  })
})
