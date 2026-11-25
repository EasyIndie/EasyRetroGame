import { describe, expect, it } from 'vitest'
import { createLoopbackPair } from '../src/index.ts'

describe('loopback transport', () => {
  it('a 发出的消息同步到达 b，且顺序保持', () => {
    const { a, b } = createLoopbackPair()
    const received: number[][] = []
    b.onMessage((payload) => received.push(Array.from(payload)))
    a.send(new Uint8Array([1, 2, 3]))
    a.send(new Uint8Array([4]))
    expect(received).toEqual([[1, 2, 3], [4]])
  })

  it('双向独立', () => {
    const { a, b } = createLoopbackPair()
    const atA: number[][] = []
    a.onMessage((payload) => atA.push(Array.from(payload)))
    b.send(new Uint8Array([9]))
    expect(atA).toEqual([[9]])
  })

  it('退订后不再收到消息', () => {
    const { a, b } = createLoopbackPair()
    let count = 0
    const off = b.onMessage(() => {
      count += 1
    })
    a.send(new Uint8Array([1]))
    off()
    a.send(new Uint8Array([2]))
    expect(count).toBe(1)
  })

  it('关闭后静默丢弃，不抛错（与 WebRTC onclose 行为一致）', () => {
    const { a, b } = createLoopbackPair()
    let count = 0
    b.onMessage(() => {
      count += 1
    })
    b.close()
    expect(() => a.send(new Uint8Array([1]))).not.toThrow()
    expect(count).toBe(0)
  })
})
