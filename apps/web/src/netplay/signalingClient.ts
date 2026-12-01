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
  type PeerRole,
  type RoomTarget,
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
  join(options: {
    room: string
    peer: PeerSummary
    create: boolean
    /** 建房时房主要玩的游戏（服务端据此生成房间目标） */
    target?: RoomTarget
    /** 以观众身份加入：不占玩家位、不影响开局判定 */
    role?: PeerRole
  }): void
  setReady(ready: boolean): void
  /** 换游戏（房主）或声明"我的 ROM 换成了这一份"（受邀方） */
  pick(target: RoomTarget): void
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

/**
 * 同一个房间的身份必须**稳定**（按标签页）：
 *
 * 之前每次构造客户端都随机生成 peerId，于是"换 ROM 重建客户端""网络抖动后重连"
 * 在服务端眼里都是**又来了一个人** —— 两个人就坐满的房间会判成"房间已满"，
 * 而且旧连接的准备状态还挂在那里，把人卡在大厅。
 *
 * 放在 sessionStorage（而不是 localStorage）：两个标签页应该是两个玩家。
 */
export function stablePeerId(room: string): string {
  const key = `erg.peer.${room}`
  try {
    const existing = globalThis.sessionStorage?.getItem(key)
    if (existing) return existing
    const created = `peer-${Math.random().toString(36).slice(2, 10)}`
    globalThis.sessionStorage?.setItem(key, created)
    return created
  } catch {
    // 隐私模式下 sessionStorage 可能直接抛异常：退化成随机 id（重连会退化成新人）
    return `peer-${Math.random().toString(36).slice(2, 10)}`
  }
}

export function createSignalingClient(events: SignalingEvents, url = resolveSignalingUrl()): SignalingClient {
  let peerId = `peer-${Math.random().toString(36).slice(2, 10)}`
  let socket: WebSocket | null = null
  let room: RoomMessage | null = null
  let slot: Slot | null = null
  type HelloOptions = {
    room: string
    peer: PeerSummary
    create: boolean
    target?: RoomTarget
    role?: PeerRole
  }
  let pendingHello: HelloOptions | null = null

  /**
   * 组装 hello。
   *
   * 必须是**同一个**构造函数：socket 常常在 `join()` 之后才连上，
   * 那时会走"连上后补发 pendingHello"的路径。早期这条路径手写了一遍消息体，
   * 结果 target/role 只在不补发的那条路上存在 —— 观众于是被服务端当成玩家拒掉。
   */
  const buildHello = (options: HelloOptions, id: string) => ({
    t: 'hello' as const,
    v: PROTOCOL_VERSION,
    room: options.room,
    peer: { ...options.peer, peerId: id },
    create: options.create,
    ...(options.target ? { target: options.target } : {}),
    ...(options.role ? { role: options.role } : {}),
  })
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
      if (pendingHello) socket?.send(encode(buildHello(pendingHello, peerId)))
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
    get peerId() {
      return peerId
    },
    get room() {
      return room
    },
    get slot() {
      return slot
    },
    join(options) {
      // 进房间时才定身份：同一个房间用同一个 peerId（见 stablePeerId 注释）
      peerId = stablePeerId(options.room)
      pendingHello = options
      if (socket?.readyState === WebSocket.OPEN) socket.send(encode(buildHello(options, peerId)))
    },
    pick(target) {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(encode({ t: 'pick', v: PROTOCOL_VERSION, target }))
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
