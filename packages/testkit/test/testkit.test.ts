import { describe, expect, it } from 'vitest'
import { framesToMs, isFrameAddressed, msToFrames } from '../src/index.ts'

describe('testkit', () => {
  it('帧与毫秒可近似往返', () => {
    expect(msToFrames(framesToMs(600))).toBe(600)
  })

  it('输入脚本必须严格按帧递增，防止回放静默走错分支', () => {
    expect(
      isFrameAddressed([
        { frame: 0, bits: 0 },
        { frame: 10, bits: 1 },
      ]),
    ).toBe(true)
    expect(
      isFrameAddressed([
        { frame: 10, bits: 0 },
        { frame: 10, bits: 1 },
      ]),
    ).toBe(false)
    expect(
      isFrameAddressed([
        { frame: 10, bits: 0 },
        { frame: 5, bits: 1 },
      ]),
    ).toBe(false)
  })
})
