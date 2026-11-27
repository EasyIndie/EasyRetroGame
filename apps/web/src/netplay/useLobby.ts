import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PeerSummary, RoomMessage, SignalPayload, Slot } from '@erg/protocol'
import { generateRoomCode, comparePeerIdentity } from '@erg/protocol'
import { createSignalingClient } from './signalingClient.ts'

export type LobbyPhase = 'idle' | 'connecting' | 'waiting' | 'ready' | 'starting' | 'error'

export interface LobbyState {
  phase: LobbyPhase
  roomCode: string
  peerId: string
  slot: Slot | null
  /** 所有玩家的槽位（peerId → 0=P1 / 1=P2） */
  slots: Record<string, Slot>
  isHost: boolean
  peers: PeerSummary[]
  message: string | undefined
  /** 复制到剪贴板的邀请链接 */
  inviteUrl: string
  /** 到信令服务器的 RTT（毫秒，用于估计中继模式的端到端延迟） */
  rttMs: number
  /** 每个人的准备状态（peerId → 是否已准备） */
  ready: Record<string, boolean>
  /** 自己是否已准备 */
  selfReady: boolean
  /** 对端（邀请方或受邀方）是否已准备 */
  peerReady: boolean
  /** 对局开始参数（由服务端下发） */
  start: { startFrame: number; inputDelay: number; players: 1 | 2 } | undefined
}

export interface UseLobbyOptions {
  coreId: string
  coreBuildId: string
  romSha1: string
  /** ROM 文件名（写进邀请链接，让受邀方知道该找哪个文件） */
  romName?: string
  /** 内置免费游戏 id：邀请链接带上它，受邀方无需任何文件即可加入 */
  gameId?: string
  displayName: string
  /** URL 里已有的房间码（加入者） */
  initialRoom?: string
}

export interface UseLobbyResult extends LobbyState {
  createRoom(): void
  joinRoom(code: string): void
  setReady(ready: boolean): void
  leave(): void
  /** 注册信令回调（WebRTC 用） */
  onSignal(handler: (from: string, payload: SignalPayload) => void): () => void
  sendSignal(to: string, payload: SignalPayload): void
  /** 交给传输层用的信令通道 */
  signalingChannel(to: string): {
    send(payload: SignalPayload): void
    onSignal(handler: (payload: SignalPayload) => void): () => void
  }
  /** 中继通道（WebRTC 打不通时的降级路径） */
  relayChannel(to: string): {
    send(to: string, payload: string): void
    onRelay(handler: (from: string, payload: string) => void): () => void
  }
}

/**
 * 邀请链接：房间码 + ROM 指纹（本机有同一份 → 零点击进大厅）+ 文件名（帮助对方找文件）。
 * 只带"指纹"和"文件名"，**不**带任何内容 —— 见 ADR 0003。
 */
export function inviteLink(code: string, sha1: string, name?: string, gameId?: string): string {
  const params = new URLSearchParams({ room: code, rom: sha1 })
  if (name) params.set('name', name)
  if (gameId) params.set('game', gameId)
  return `${globalThis.location?.origin ?? ''}/?${params.toString()}`
}

export function useLobby(options: UseLobbyOptions): UseLobbyResult {
  const relayHandlers = useRef(new Set<(from: string, payload: string) => void>())

  const [state, setState] = useState<LobbyState>({
    phase: 'idle',
    roomCode: options.initialRoom ?? '',
    peerId: '',
    slot: null,
    slots: {},
    isHost: false,
    peers: [],
    inviteUrl: '',
    rttMs: 0,
    ready: {},
    selfReady: false,
    peerReady: false,
    message: undefined,
    start: undefined,
  })

  const clientRef = useRef<ReturnType<typeof createSignalingClient> | null>(null)
  const signalHandlers = useRef(new Set<(from: string, payload: SignalPayload) => void>())

  const selfSummary = useMemo<PeerSummary>(
    () => ({
      peerId: '',
      displayName: options.displayName,
      romSha1: options.romSha1,
      coreId: options.coreId,
      coreBuildId: options.coreBuildId,
    }),
    [options.coreBuildId, options.coreId, options.displayName, options.romSha1],
  )

  const ensureClient = useCallback(() => {
    if (clientRef.current) return clientRef.current
    const client = createSignalingClient({
      onOpen: () => setState((previous) => (previous.phase === 'connecting' ? previous : { ...previous })),
      onRoom: (room: RoomMessage) => {
        const host = room.host === room.you
        setState((previous) => ({
          ...previous,
          phase: room.state === 'playing' ? 'starting' : room.peers.length >= 2 ? 'ready' : 'waiting',
          roomCode: room.room,
          peerId: room.you,
          slot: room.slots[room.you] ?? null,
          slots: room.slots,
          isHost: host,
          peers: room.peers,
          ready: room.ready ?? {},
          selfReady: room.ready?.[room.you] ?? false,
          peerReady: Object.entries(room.ready ?? {}).some(([peerId, value]) => peerId !== room.you && value),
          message: undefined,
          // 邀请链接带 ROM 指纹：受邀方若本机已有同一份 ROM，可零点击直接进大厅
          inviteUrl: inviteLink(room.room, options.romSha1, options.romName, options.gameId),
        }))
      },
      onStart: (start) =>
        setState((previous) => ({
          ...previous,
          phase: 'starting',
          start,
          message: undefined,
        })),
      onSignal: (from, payload) => {
        for (const handler of signalHandlers.current) handler(from, payload)
      },
      onRtt: (rtt) =>
        setState((previous) => ({
          ...previous,
          rttMs: previous.rttMs === 0 ? rtt : Math.round(previous.rttMs * 0.7 + rtt * 0.3),
        })),
      onRelay: (from, payload) => {
        for (const handler of relayHandlers.current) handler(from, payload)
      },
      onReject: (code, detail) =>
        setState((previous) => ({ ...previous, phase: 'error', message: `${detail}（${code}）` })),
      onBye: (peerId, reason) =>
        setState((previous) => ({
          ...previous,
          peers: previous.peers.filter((peer) => peer.peerId !== peerId),
          message: reason === 'left' ? '对端已离开' : `对端断开：${reason}`,
        })),
      onError: (message) => setState((previous) => ({ ...previous, message })),
    })
    clientRef.current = client
    return client
  }, [])

  const inviteFor = useCallback(
    (code: string) => inviteLink(code, options.romSha1, options.romName, options.gameId),
    [options.gameId, options.romName, options.romSha1],
  )

  const createRoom = useCallback(() => {
    const client = ensureClient()
    const code = generateRoomCode()
    setState((previous) => ({
      ...previous,
      phase: 'connecting',
      roomCode: code,
      isHost: true,
      inviteUrl: inviteFor(code),
    }))
    client.join({ room: code, peer: selfSummary, create: true })
  }, [ensureClient, inviteFor, selfSummary])

  const joinRoom = useCallback(
    (code: string) => {
      const client = ensureClient()
      setState((previous) => ({
        ...previous,
        phase: 'connecting',
        roomCode: code,
        isHost: false,
        inviteUrl: inviteFor(code),
      }))
      client.join({ room: code, peer: selfSummary, create: false })
    },
    [ensureClient, inviteFor, selfSummary],
  )

  // 准备状态不在本地"假装"已完成：等服务端广播回来（否则 UI 会先变成已准备，
  // 万一请求失败就与实际不符）。点击后立刻给一点反馈靠 disabled 状态表达。
  const setReady = useCallback((ready: boolean) => {
    clientRef.current?.setReady(ready)
  }, [])

  const leave = useCallback(() => {
    clientRef.current?.leave()
    clientRef.current = null
    setState((previous) => ({
      ...previous,
      phase: 'idle',
      peers: [],
      slot: null,
      slots: {},
      ready: {},
      selfReady: false,
      peerReady: false,
      start: undefined,
      message: undefined,
    }))
  }, [])

  const onSignal = useCallback((handler: (from: string, payload: SignalPayload) => void) => {
    signalHandlers.current.add(handler)
    return () => {
      signalHandlers.current.delete(handler)
    }
  }, [])

  const sendSignal = useCallback((to: string, payload: SignalPayload) => {
    clientRef.current?.sendSignal(to, payload)
  }, [])

  const signalingChannel = useCallback(
    (to: string) => ({
      send: (payload: SignalPayload) => clientRef.current?.sendSignal(to, payload),
      onSignal: (handler: (payload: SignalPayload) => void) => {
        const wrapped = (from: string, payload: SignalPayload) => {
          if (from === to) handler(payload)
        }
        signalHandlers.current.add(wrapped)
        return () => {
          signalHandlers.current.delete(wrapped)
        }
      },
    }),
    [],
  )

  // 受邀者：URL 带房间码时自动加入（不需要再点一次"加入"）。
  // 不用 ref 去重：StrictMode 会"挂载→卸载→再挂载"，去重反而让第二次挂载不加入 → 进不了房间。
  // 每次挂载都新建客户端并加入，旧客户端在清理时已 leave，服务端只会看到一条有效连接。
  useEffect(() => {
    const code = options.initialRoom
    if (!code || code.length !== 6) return
    joinRoom(code)
  }, [joinRoom, options.initialRoom])

  // 注意：清理时必须把引用置空。React StrictMode 会"挂载→卸载→再挂载"，
  // 若只 leave() 不清引用，第二次挂载会拿到已关闭的客户端 → 之后所有 join 都发不出去
  // （表现为"信令连接异常"，受邀者永远进不了房间）。
  const relayChannel = useCallback(
    (to: string) => ({
      send: (target: string, payload: string) => clientRef.current?.sendRelay(target, payload),
      onRelay: (handler: (from: string, payload: string) => void) => {
        const wrapped = (from: string, payload: string) => {
          if (from === to) handler(from, payload)
        }
        relayHandlers.current.add(wrapped)
        return () => {
          relayHandlers.current.delete(wrapped)
        }
      },
    }),
    [],
  )

  // 每 2 秒测一次到服务器的 RTT（中继模式用它估算对端往返）
  useEffect(() => {
    const timer = setInterval(() => clientRef.current?.sendPing(), 2000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    return () => {
      clientRef.current?.leave()
      clientRef.current = null
    }
  }, [])

  /** 自动校验：对端 ROM/内核必须一致（不一致不允许开局） */
  const compatibility = useMemo(() => {
    const peer = state.peers.find((item) => item.peerId !== state.peerId)
    if (!peer) return null
    return comparePeerIdentity({ ...selfSummary, peerId: peer.peerId }, peer)
  }, [selfSummary, state.peers, state.peerId])

  return {
    ...state,
    message: state.message ?? compatibility?.detail,
    createRoom,
    joinRoom,
    setReady,
    leave,
    onSignal,
    sendSignal,
    signalingChannel,
    relayChannel,
  }
}
