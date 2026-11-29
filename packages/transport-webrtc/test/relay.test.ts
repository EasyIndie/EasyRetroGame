import { describe, expect, it, vi } from 'vitest'
import { RELAY_TRANSPORT_KIND, createRelayTransport } from '../src/relay.ts'

/**
 * 中继传输（WebRTC 打不通时的降级路径）。
 *
 * 这条路径通常不会在开发机上被走到（局域网 P2P 往往直接通），
 * 但它是"任何网络都能和朋友开一局"的兜底 —— 恰恰最需要单测。
 * 这里用一个假的 RelayChannel 模拟服务端转发。
 */
function createFakeChannel() {
  const sent: { to: string; payload: string }[] = []
  let relayHandler: ((from: string, payload: string) => void) | null = null
  return {
    sent,
    channel: {
      send: (to: string, payload: string) => sent.push({ to, payload }),
      onRelay: (handler: (from: string, payload: string) => void) => {
        relayHandler = handler
        return () => {
          relayHandler = null
        }
      },
    },
    /** 模拟"从服务端收到某个对端的包" */
    receive: (from: string, payload: string) => relayHandler?.(from, payload),
    get subscribed(): boolean {
      return relayHandler !== null
    },
  }
}

describe('中继传输', () => {
  it('标识为 relay（联机状态条与延迟估算据此区分 P2P/中继）', () => {
    const fake = createFakeChannel()
    const transport = createRelayTransport({ channel: fake.channel, to: 'p2' })
    expect(transport.kind).toBe(RELAY_TRANSPORT_KIND)
    expect(transport.kind).toBe('relay')
  })

  it('发送时带上对端 id（服务端只按 to 转发，不解析内容）', () => {
    const fake = createFakeChannel()
    const transport = createRelayTransport({ channel: fake.channel, to: 'p2' })

    transport.send('{"t":"input"}')
    expect(fake.sent).toEqual([{ to: 'p2', payload: '{"t":"input"}' }])
  })

  it('只把目标对端的包交给上层（别的房间/别人的包会被丢掉）', () => {
    const fake = createFakeChannel()
    const transport = createRelayTransport({ channel: fake.channel, to: 'p2' })
    const received: string[] = []
    transport.onMessage((payload) => received.push(payload))

    fake.receive('p2', 'from-p2')
    fake.receive('p3', 'from-p3')
    expect(received).toEqual(['from-p2'])
  })

  it('多个订阅者都能收到；取消订阅后不再收到', () => {
    const fake = createFakeChannel()
    const transport = createRelayTransport({ channel: fake.channel, to: 'p2' })
    const first: string[] = []
    const second: string[] = []
    const offFirst = transport.onMessage((payload) => first.push(payload))
    transport.onMessage((payload) => second.push(payload))

    fake.receive('p2', 'a')
    offFirst()
    fake.receive('p2', 'b')

    expect(first).toEqual(['a'])
    expect(second).toEqual(['a', 'b'])
  })

  it('关闭后退订并清空处理器；再发消息抛错（不静默丢包）', () => {
    const fake = createFakeChannel()
    const transport = createRelayTransport({ channel: fake.channel, to: 'p2' })
    const handler = vi.fn()
    transport.onMessage(handler)

    transport.close()
    expect(fake.subscribed).toBe(false)

    fake.receive('p2', 'late')
    expect(handler).not.toHaveBeenCalled()
    expect(() => transport.send('x')).toThrow('中继传输已关闭')
  })

  it('重复关闭是幂等的（对局退出路径可能调用两次）', () => {
    const fake = createFakeChannel()
    const transport = createRelayTransport({ channel: fake.channel, to: 'p2' })
    transport.close()
    expect(() => transport.close()).not.toThrow()
  })
})
