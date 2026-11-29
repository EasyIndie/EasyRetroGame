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
import { retryDelayMs, shouldRetry } from './reconnect.ts'

export interface SignalingEvents {
  onOpen?(): void
  onRoom?(room: RoomMessage): void
  onStart?(payload: { startFrame: number; inputDelay: number; players: 1 | 2 }): void
  onSignal?(from: string, payload: SignalPayload): void
  onRelay?(from: string, payload: string): void
  onRtt?(rttMs: number): void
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
  sendRelay(to: string, payload: string): void
  sendPing(): void
  leave(): void
  readonly room: RoomMessage | null
  readonly slot: Slot | null
}

export function resolveSignalingUrl(): string {
  const override = new URLSearchParams(globalThis.location?.search ?? '').get('signal')
  if (override) return override
  // 默认走**同源** /signal：https 页面不能直连 ws://（混合内容会被浏览器拦截）。
  // 开发环境由 Vite 代理转发到 ws://127.0.0.1:8787；生产由反向代理做同样的事。
  const protocol = globalThis.location?.protocol === 'https:' ? 'wss:' : 'ws:'
  const host = globalThis.location?.host ?? '127.0.0.1:5173'
  return `${protocol}//${host}/signal`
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
      case 'pong':
        events.onRtt?.(Math.max(0, Date.now() - message.at))
        return
      case 'relay':
        if (message.from) events.onRelay?.(message.from, message.payload)
        return
      case 'signal': {
        ;(globalThis as unknown as { __sigLog?: string[] }).__sigLog ??= []
        ;(globalThis as unknown as { __sigLog?: string[] }).__sigLog!.push(`recv:${message.data.kind}`)
        if (message.from) events.onSignal?.(message.from, message.data)
        return
      }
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
      // 重连策略见 reconnect.ts（纯函数，有单测）：用户主动关闭 / 没进过房 / 超过上限都不重连
      if (!shouldRetry({ closedByUser, hasPendingHello: pendingHello !== null, retries })) return
      retries += 1
      setTimeout(connect, retryDelayMs(retries))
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
      ;(globalThis as unknown as { __sigLog?: string[] }).__sigLog ??= []
      ;(globalThis as unknown as { __sigLog?: string[] }).__sigLog!.push(
        `send:${payload.kind}:${socket?.readyState === 1 ? 'open' : String(socket?.readyState)}`,
      )
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(encode({ t: 'signal', v: PROTOCOL_VERSION, to, data: payload }))
      }
    },
    sendPing() {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(encode({ t: 'ping', v: PROTOCOL_VERSION, id: 1, at: Date.now() }))
      }
    },
    sendRelay(to, payload) {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(encode({ t: 'relay', v: PROTOCOL_VERSION, to, payload }))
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
