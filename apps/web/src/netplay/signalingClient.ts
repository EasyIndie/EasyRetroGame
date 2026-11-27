/**
 * 信令客户端（浏览器侧）。
 *
 * 只做三件事：连 WS、说协议、把房间/信令事件转给上层。
 * 断开后自动重试（指数退避，最多 5 次）。
 */
import {
  PROTOCOL_VERSION,
  type PeerSummary,
  type RoomMessage,
  type ServerMessage,
  type SignalPayload,
  type Slot,
  decode,
  encode,
} from '@erg/protocol'

export interface SignalingEvents {
  onOpen?(): void
  onRoom?(room: RoomMessage): void
  onStart?(payload: { startFrame: number; inputDelay: number; players: 1 | 2 }): void
  onSignal?(from: string, payload: SignalPayload): void
  onReject?(code: string, detail: string): void
  onBye?(peerId: string, reason: string): void
  onClose?(): void
  onError?(message: string): void
}

export interface SignalingClient {
  readonly peerId: string
  join(options: { room: string; peer: PeerSummary; create: boolean }): void
  setReady(ready: boolean): void
  sendSignal(to: string, payload: SignalPayload): void
  leave(): void
  readonly room: RoomMessage | null
  readonly slot: Slot | null
}

export function resolveSignalingUrl(): string {
  const override = new URLSearchParams(globalThis.location?.search ?? '').get('signal')
  if (override) return override
  // 默认：与页面同主机，端口 8787（开发环境）；生产由反向代理同域 /signal 提供
  const protocol = globalThis.location?.protocol === 'https:' ? 'wss:' : 'ws:'
  const host = globalThis.location?.hostname ?? '127.0.0.1'
  return `${protocol}//${host}:8787`
}

export function createSignalingClient(events: SignalingEvents, url = resolveSignalingUrl()): SignalingClient {
  const peerId = `peer-${Math.random().toString(36).slice(2, 10)}`
  let socket: WebSocket | null = null
  let room: RoomMessage | null = null
  let slot: Slot | null = null
  let pendingHello: { room: string; peer: PeerSummary; create: boolean } | null = null
  let retries = 0
  let closedByUser = false

  const dispatch = (message: ServerMessage): void => {
    switch (message.t) {
      case 'room':
        room = message
        slot = message.slots[peerId] ?? null
        events.onRoom?.(message)
        return
      case 'start':
        events.onStart?.({
          startFrame: message.startFrame,
          inputDelay: message.inputDelay,
          players: message.players,
        })
        return
      case 'signal':
        if (message.from) events.onSignal?.(message.from, message.data)
        return
      case 'reject':
        events.onReject?.(message.code, message.detail)
        return
      case 'bye':
        events.onBye?.(message.peerId, message.reason)
        return
      default:
        return
    }
  }

  const connect = (): void => {
    try {
      socket = new WebSocket(url)
    } catch {
      events.onError?.('无法连接信令服务器')
      return
    }

    socket.onopen = () => {
      retries = 0
      events.onOpen?.()
      if (pendingHello) {
        socket?.send(
          encode({
            t: 'hello',
            v: PROTOCOL_VERSION,
            room: pendingHello.room,
            peer: { ...pendingHello.peer, peerId },
            create: pendingHello.create,
          }),
        )
      }
    }

    socket.onmessage = (event) => {
      if (typeof event.data !== 'string') return
      try {
        dispatch(decode(event.data) as ServerMessage)
      } catch (error) {
        events.onError?.(error instanceof Error ? error.message : '消息解析失败')
      }
    }

    socket.onclose = () => {
      events.onClose?.()
      if (closedByUser || !pendingHello || retries >= 5) return
      retries += 1
      setTimeout(connect, Math.min(4000, 300 * 2 ** retries))
    }

    socket.onerror = () => {
      events.onError?.('信令连接异常')
    }
  }

  connect()

  return {
    peerId,
    get room() {
      return room
    },
    get slot() {
      return slot
    },
    join(options) {
      pendingHello = options
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(
          encode({
            t: 'hello',
            v: PROTOCOL_VERSION,
            room: options.room,
            peer: { ...options.peer, peerId },
            create: options.create,
          }),
        )
      }
    },
    setReady(ready) {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(encode({ t: 'ready', v: PROTOCOL_VERSION, ready }))
      }
    },
    sendSignal(to, payload) {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(encode({ t: 'signal', v: PROTOCOL_VERSION, to, data: payload }))
      }
    },
    leave() {
      closedByUser = true
      try {
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(encode({ t: 'bye', v: PROTOCOL_VERSION, peerId, reason: 'left' }))
        }
        socket?.close()
      } catch {
        // 忽略
      }
    },
  }
}
