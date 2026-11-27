import { describe, expect, it } from 'vitest'
import { createLoopbackPair } from '../src/index.ts'

describe('loopback transport', () => {
  it('a 发出的消息同步到达 b，且顺序保持', () => {
    const { a, b } = createLoopbackPair()
    const received: string[] = []
    b.onMessage((payload) => received.push(payload))
    a.send('one')
    a.send('two')
    expect(received).toEqual(['one', 'two'])
  })

  it('双向独立', () => {
    const { a, b } = createLoopbackPair()
    const atA: string[] = []
    a.onMessage((payload) => atA.push(payload))
    b.send('back')
    expect(atA).toEqual(['back'])
  })

  it('退订后不再收到消息', () => {
    const { a, b } = createLoopbackPair()
    let count = 0
    const off = b.onMessage(() => {
      count += 1
    })
    a.send('1')
    off()
    a.send('2')
    expect(count).toBe(1)
  })

  it('关闭后静默丢弃，不抛错（与 WebRTC onclose 行为一致）', () => {
    const { a, b } = createLoopbackPair()
    let count = 0
    b.onMessage(() => {
      count += 1
    })
    b.close()
    expect(() => a.send('x')).not.toThrow()
    expect(count).toBe(0)
  })
})
