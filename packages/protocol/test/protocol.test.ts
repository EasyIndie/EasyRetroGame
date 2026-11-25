import { describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION } from '../src/index.ts'

describe('protocol', () => {
  it('版本号是正整数且已冻结', () => {
    expect(Number.isInteger(PROTOCOL_VERSION)).toBe(true)
    expect(PROTOCOL_VERSION).toBe(1)
  })
})
