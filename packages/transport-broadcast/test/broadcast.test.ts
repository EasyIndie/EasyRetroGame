import { describe, expect, it } from 'vitest'
import { TRANSPORT_KIND, createBroadcastTransport } from '../src/index.ts'

/** 最小 BroadcastChannel 替身：同 name 的实例互相投递 */
class FakeBroadcastChannel {
  static channels = new Map<string, Set<FakeBroadcastChannel>>()
  onmessage: ((event: { data: unknown }) => void) | null = null
  constructor(readonly name: string) {
    const set = FakeBroadcastChannel.channels.get(name) ?? new Set()
    set.add(this)
    FakeBroadcastChannel.channels.set(name, set)
  }
  postMessage(data: unknown): void {
    for (const peer of FakeBroadcastChannel.channels.get(this.name) ?? []) {
      if (peer === this) continue
      // 异步投递，贴近真实行为
      queueMicrotask(() => peer.onmessage?.({ data }))
    }
  }
  close(): void {
    FakeBroadcastChannel.channels.get(this.name)?.delete(this)
  }
}

describe('broadcast transport', () => {
  it('同频道两端可互发消息，且能过滤自己发出的消息', async () => {
    const original = globalThis.BroadcastChannel
    // @ts-expect-error 测试替身
    globalThis.BroadcastChannel = FakeBroadcastChannel
    try {
      const a = createBroadcastTransport({ channel: 'ROOM1', selfId: 'a' })
      const b = createBroadcastTransport({ channel: 'ROOM1', selfId: 'b' })
      const received: string[] = []
      b.onMessage((payload) => received.push(payload))
      const echo: string[] = []
      a.onMessage((payload) => echo.push(payload))

      a.send('hello-from-a')
      await Promise.resolve()
      await Promise.resolve()
      expect(received).toEqual(['hello-from-a'])
      expect(echo).toEqual([]) // 自己发的不回显

      a.close()
      b.close()
    } finally {
      globalThis.BroadcastChannel = original
    }
  })

  it('识别对端数量（hello 握手）', async () => {
    const original = globalThis.BroadcastChannel
    // @ts-expect-error 测试替身
    globalThis.BroadcastChannel = FakeBroadcastChannel
    try {
      const a = createBroadcastTransport({ channel: 'ROOM2', selfId: 'a' })
      const b = createBroadcastTransport({ channel: 'ROOM2', selfId: 'b' })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      expect(a.peerCount + b.peerCount).toBeGreaterThan(0)
      a.close()
      b.close()
    } finally {
      globalThis.BroadcastChannel = original
    }
  })

  it('关闭后发送抛错', () => {
    const original = globalThis.BroadcastChannel
    // @ts-expect-error 测试替身
    globalThis.BroadcastChannel = FakeBroadcastChannel
    try {
      const a = createBroadcastTransport({ channel: 'ROOM3', selfId: 'a' })
      a.close()
      expect(() => a.send('x')).toThrow()
    } finally {
      globalThis.BroadcastChannel = original
    }
  })

  it('传输标识为 broadcast（与 webrtc 区分）', () => {
    expect(TRANSPORT_KIND).toBe('broadcast')
  })
})
