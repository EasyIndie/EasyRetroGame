/**
 * 内存传输：两个端点同步投递。用于单元测试与单机双人（不需要网络栈）。
 * 这是验证帧同步引擎确定性的主要工具，其消息顺序语义必须与 WebRTC 传输等价。
 */
import type { Transport } from '@erg/netplay'

type Handler = (payload: Uint8Array) => void

interface Endpoint {
  transport: Transport
  deliver(payload: Uint8Array): void
}

function createEndpoint(kind: string): Endpoint {
  const handlers = new Set<Handler>()
  let closed = false

  const transport: Transport = {
    kind,
    send() {
      // 发送方不直接投递：真正投递由 createLoopbackPair 接到对端 deliver
      throw new Error('loopback endpoint is not wired')
    },
    onMessage(handler) {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
    close() {
      closed = true
      handlers.clear()
    },
  }

  return {
    transport,
    deliver(payload) {
      if (closed) return
      for (const handler of handlers) handler(payload)
    },
  }
}

export interface LoopbackPair {
  a: Transport
  b: Transport
}

/** 返回一对互连端点：a.send 同步送达 b，b.send 同步送达 a。 */
export function createLoopbackPair(): LoopbackPair {
  const a = createEndpoint('loopback:a')
  const b = createEndpoint('loopback:b')

  const aTransport: Transport = { ...a.transport, send: (payload) => b.deliver(payload) }
  const bTransport: Transport = { ...b.transport, send: (payload) => a.deliver(payload) }

  return { a: aTransport, b: bTransport }
}
