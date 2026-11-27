/**
 * 同源广播传输（BroadcastChannel）：用于**本机双标签/双窗口**联机与验收。
 *
 * 定位：
 *  - 不是生产链路（生产用 WebRTC P2P）；
 *  - 但能在没有 STUN/TURN、甚至浏览器禁用 WebRTC 的环境里，验证
 *    "协议 → 锁步引擎 → 会话 → 界面"整条链路是否真的通；
 *  - 与 WebRTC 实现同一 `Transport` 接口，可无缝替换。
 *
 * 用法：页面加 `?transport=broadcast`，两端各自创建（频道名需一致）。
 */
import type { Transport } from '@erg/protocol'

export const TRANSPORT_KIND = 'broadcast' as const

export interface BroadcastTransportOptions {
  /** 频道标识：通常用房间码，保证同房间的两端互相可见 */
  channel: string
  /** 本端标识（用于过滤自己发出的消息） */
  selfId: string
}

export function createBroadcastTransport(options: BroadcastTransportOptions): Transport & {
  readonly peerCount: number
} {
  const name = `erg-netplay-${options.channel}`
  const channel = new BroadcastChannel(name)
  const handlers = new Set<(payload: string) => void>()
  const peers = new Set<string>()
  let closed = false

  channel.onmessage = (event: MessageEvent) => {
    const data = event.data as { from?: string; kind?: string; payload?: string } | null
    if (!data || typeof data !== 'object') return
    if (data.from === options.selfId) return
    if (data.kind === 'hello' && data.from) {
      peers.add(data.from)
      // 回礼，让对端也能发现我们
      channel.postMessage({ from: options.selfId, kind: 'hello' })
      return
    }
    if (data.kind === 'bye' && data.from) {
      peers.delete(data.from)
      return
    }
    if (data.kind === 'data' && typeof data.payload === 'string') {
      for (const handler of handlers) handler(data.payload)
    }
  }

  // 宣告自己存在
  channel.postMessage({ from: options.selfId, kind: 'hello' })

  return {
    kind: TRANSPORT_KIND,
    get peerCount() {
      return peers.size
    },

    send(payload: string) {
      if (closed) throw new Error('传输已关闭')
      channel.postMessage({ from: options.selfId, kind: 'data', payload })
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
      try {
        channel.postMessage({ from: options.selfId, kind: 'bye' })
      } catch {
        // 忽略
      }
      channel.close()
      handlers.clear()
    },
  }
}
