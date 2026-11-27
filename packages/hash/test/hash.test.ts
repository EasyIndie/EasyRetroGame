import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { sha256Hex, sha256HexOf } from '../src/index.ts'

const reference = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex')

describe('sha256Hex', () => {
  it('与 Node crypto 结果一致（多种长度，覆盖填充边界）', () => {
    for (const length of [0, 1, 2, 3, 55, 56, 57, 63, 64, 65, 127, 128, 1000, 100_000]) {
      const data = new Uint8Array(length)
      for (let index = 0; index < length; index += 1) data[index] = (index * 31 + 7) & 0xff
      expect(sha256Hex(data)).toBe(reference(data))
    }
  })

  it('已知向量：abc', () => {
    const bytes = new TextEncoder().encode('abc')
    expect(sha256Hex(bytes)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('已知向量：空输入', () => {
    expect(sha256Hex(new Uint8Array(0))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
  })

  it('sha256HexOf 等价于拼接后哈希', () => {
    const a = new Uint8Array([1, 2, 3])
    const b = new Uint8Array([4, 5])
    const merged = new Uint8Array([1, 2, 3, 4, 5])
    expect(sha256HexOf(a, b)).toBe(sha256Hex(merged))
  })

  it('输出恒为 64 位小写 hex', () => {
    const hex = sha256Hex(new Uint8Array([9, 9, 9]))
    expect(hex).toMatch(/^[0-9a-f]{64}$/)
  })
})
