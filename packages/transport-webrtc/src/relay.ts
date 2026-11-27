/**
 * 中继传输：通过信令服务器的 WebSocket 转发游戏数据。
 *
 * 为什么需要它：WebRTC 在对称 NAT / 企业网 / 屏蔽 mDNS 的局域网里常常打不通，
 * 而 MVP 的目标是"任何网络都能和朋友开一局"。中继的优势与代价：
 *   ✔ 一定能连上（不需要打洞、不需要 TURN）
 *   ✔ 带宽极小：输入包约 60B × 60Hz ≈ 3.6KB/s/人
 *   ✘ 多一跳服务器，延迟 = 双方到服务器的往返（局域网内几乎无感）
 *
 * 定位：**WebRTC 失败时的自动降级**，不是默认路径。
 */
import type { Transport } from '@erg/protocol'

export const RELAY_TRANSPORT_KIND = 'relay' as const

export interface RelayChannel {
  send(to: string, payload: string): void
  onRelay(handler: (from: string, payload: string) => void): () => void
}

export interface RelayTransportOptions {
  channel: RelayChannel
  /** 对端 peerId */
  to: string
}

export function createRelayTransport(options: RelayTransportOptions): Transport & {
  readonly kind: typeof RELAY_TRANSPORT_KIND
} {
  const handlers = new Set<(payload: string) => void>()
  let closed = false

  const off = options.channel.onRelay((from, payload) => {
    if (from !== options.to) return
    for (const handler of handlers) handler(payload)
  })

  return {
    kind: RELAY_TRANSPORT_KIND,

    send(payload: string) {
      if (closed) throw new Error('中继传输已关闭')
      options.channel.send(options.to, payload)
    },

    onMessage(handler) {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },

    close() {
      if (closed) return
      closed = true
      off()
      handlers.clear()
    },
  }
}
