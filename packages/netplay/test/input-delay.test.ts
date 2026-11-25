import { describe, expect, it } from 'vitest'
import { computeInputDelay } from '../src/index.ts'

const frameMs = 1000 / 60.0988

describe('computeInputDelay', () => {
  it('同城（RTT 10ms，无抖动）压到下限 2 帧', () => {
    expect(computeInputDelay({ rttMs: 10, jitterMs: 0, frameMs })).toBe(2)
  })

  it('跨城（RTT 60ms，抖动 10ms）取 4 帧', () => {
    // (30 + 20) / 16.6396 = 3.005 -> ceil = 4（向上取整是为了覆盖抖动尾部）
    expect(computeInputDelay({ rttMs: 60, jitterMs: 10, frameMs })).toBe(4)
  })

  it('高抖动会被抬高，但不超过 12 帧上限', () => {
    expect(computeInputDelay({ rttMs: 200, jitterMs: 60, frameMs })).toBe(12)
  })

  it('非法帧长直接报错，而不是悄悄返回默认值', () => {
    expect(() => computeInputDelay({ rttMs: 10, jitterMs: 0, frameMs: 0 })).toThrow()
  })
})
