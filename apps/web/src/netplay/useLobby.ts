import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PeerRole, PeerSummary, RoomMessage, RoomTarget, SignalPayload } from '@erg/protocol'
import { generateRoomCode, comparePeerIdentity } from '@erg/protocol'
import { createSignalingClient } from './signalingClient.ts'
import {
  type LobbyState,
  applyBye,
  applyError,
  applyReject,
  applyRoom,
  applyStart,
  beginJoin,
  blendRtt,
  inviteLink,
  resetForLeave,
} from './lobby-state.ts'

export type { LobbyPhase, LobbyState } from './lobby-state.ts'
export { inviteLink } from './lobby-state.ts'

export interface UseLobbyOptions {
  coreId: string
  coreBuildId: string
  romSha1: string
  /** ROM 文件名（写进邀请链接，让受邀方知道该找哪个文件） */
  romName?: string
  displayName: string
  /** URL 里已有的房间码（加入者） */
  initialRoom?: string
  /** 观战者：不产生输入，也不参与开局判定 */
  spectator?: boolean
}

export interface UseLobbyResult extends LobbyState {
  createRoom(): void
  joinRoom(code: string): void
  setReady(ready: boolean): void
  /** 房主换游戏；受邀方换完 ROM 后用它上报自己的新身份 */
  pickGame(target: RoomTarget): void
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

export function useLobby(options: UseLobbyOptions): UseLobbyResult {
  /**
   * 信令客户端只创建一次，但邀请链接需要**最新的** ROM 信息。
   * 之前直接在创建回调里读 `options.*` 并空依赖 —— lint 抓不到，靠人记；
   * 现在显式走 ref：回调永远读到最新值，同时客户端不会被重建（重连会打断建房）。
   */
  const optionsRef = useRef(options)
  optionsRef.current = options
  const relayHandlers = useRef(new Set<(from: string, payload: string) => void>())

  const [state, setState] = useState<LobbyState>({
    phase: 'idle',
    roomCode: options.initialRoom ?? '',
    peerId: '',
    slot: null,
    slots: {},
    isHost: false,
    host: '',
    peers: [],
    inviteUrl: '',
    rttMs: 0,
    ready: {},
    selfReady: false,
    peerReady: false,
    message: undefined,
    start: undefined,
    peerLostAt: null,
    peerLeft: false,
    target: undefined,
    roles: {},
    isSpectator: options.spectator === true,
    playingActive: false,
    resumeSeq: 0,
    needsCatchUp: false,
  })

  const clientRef = useRef<ReturnType<typeof createSignalingClient> | null>(null)
  /** 只有用户主动 leave 才阻止邀请链接 effect 再次自动加入；StrictMode 的清理不算 */
  const explicitlyLeft = useRef(false)
  interface SignalHandler {
    /** 只接某个 peer 的信令；undefined 表示接收全部 */
    peerId?: string
    handler(from: string, payload: SignalPayload): void
  }
  const signalHandlers = useRef(new Set<SignalHandler>())
  /**
   * 建链前先到的信令。
   *
   * 房主发 offer 时，受邀方可能还没走到 `createWebRtcTransport`（正在加载/传输 ROM），
   * 此时没有 handler，信令会被直接丢掉 —— 房主只能等 8 秒后降级中继。
   * 这就是“同一局域网也永远 P2P 建链失败”的典型原因；先按 peer 缓存，挂上 handler 后回放。
   */
  const pendingSignals = useRef(new Map<string, SignalPayload[]>())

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
      // 状态推导全在纯函数里（见 lobby-state.ts）：这里只负责转发最新 ROM 信息
      onRoom: (room: RoomMessage) => setState((previous) => applyRoom(previous, room, optionsRef.current)),
      onStart: (start) => setState((previous) => applyStart(previous, start)),
      onSignal: (from, payload) => {
        let delivered = false
        for (const entry of signalHandlers.current) {
          if (entry.peerId !== undefined && entry.peerId !== from) continue
          delivered = true
          entry.handler(from, payload)
        }
        if (delivered) return
        const queue = pendingSignals.current.get(from) ?? []
        queue.push(payload)
        // offer/answer/ICE 正常不超过十几条；上限只防异常对端刷爆内存
        if (queue.length > 64) queue.shift()
        pendingSignals.current.set(from, queue)
      },
      onRtt: (rtt) => setState((previous) => ({ ...previous, rttMs: blendRtt(previous.rttMs, rtt) })),
      onRelay: (from, payload) => {
        for (const handler of relayHandlers.current) handler(from, payload)
      },
      onReject: (code, detail) => setState((previous) => applyReject(previous, code, detail)),
      onBye: (peerId, reason) => setState((previous) => applyBye(previous, peerId, reason)),
      onError: (message) => setState((previous) => applyError(previous, message)),
    })
    clientRef.current = client
    return client
  }, [])

  const inviteFor = useCallback(
    (code: string) => inviteLink(code, options.romSha1, options.romName),
    [options.romName, options.romSha1],
  )

  const createRoom = useCallback(() => {
    explicitlyLeft.current = false
    const client = ensureClient()
    const code = generateRoomCode()
    setState((previous) => beginJoin(previous, code, true, inviteFor(code)))
    client.join({ room: code, peer: selfSummary, create: true })
  }, [ensureClient, inviteFor, selfSummary])

  const joinRoom = useCallback(
    (code: string) => {
      explicitlyLeft.current = false
      const client = ensureClient()
      setState((previous) => beginJoin(previous, code, false, inviteFor(code)))
      client.join({
        room: code,
        peer: selfSummary,
        create: false,
        ...(optionsRef.current.spectator ? { role: 'spectator' as PeerRole } : {}),
      })
    },
    [ensureClient, inviteFor, selfSummary],
  )

  // 准备状态不在本地"假装"已完成：等服务端广播回来（否则 UI 会先变成已准备，
  // 万一请求失败就与实际不符）。点击后立刻给一点反馈靠 disabled 状态表达。
  const setReady = useCallback((ready: boolean) => {
    clientRef.current?.setReady(ready)
  }, [])

  const pickGame = useCallback((target: RoomTarget) => {
    clientRef.current?.pick(target)
  }, [])

  /**
   * ROM 变了就上报一次（受邀方换上房主要求的 ROM、或房主自己换了游戏）。
   *
   * 必须上报：服务端记的是"每个人声明的 ROM 指纹"，握手比对和邀请链接都基于它。
   * 不上报的话，房主换游戏后服务端还留着旧指纹，受邀方会被判定成"ROM 不一致"。
   */
  const reportedRomRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!state.peerId || !state.roomCode) return
    // 对局已开始：服务端会拒绝 pick，继续发只会在客户端留下一次假故障
    if (state.start) return
    // 还没有 ROM（等房主直传）：hello 已经声明了空指纹，不必再发一条空的 pick
    if (!options.romSha1) return
    if (reportedRomRef.current === options.romSha1) return
    reportedRomRef.current = options.romSha1
    clientRef.current?.pick({
      romSha1: options.romSha1,
      ...(options.romName ? { romName: options.romName } : {}),
    })
  }, [options.romName, options.romSha1, state.peerId, state.roomCode, state.start])

  const leave = useCallback(() => {
    explicitlyLeft.current = true
    clientRef.current?.leave()
    clientRef.current = null
    pendingSignals.current.clear()
    setState((previous) => resetForLeave(previous))
  }, [])

  const onSignal = useCallback((handler: (from: string, payload: SignalPayload) => void) => {
    const entry: SignalHandler = { handler }
    signalHandlers.current.add(entry)
    // 通用订阅者要收全部积压；这里只在注册时回放一次，之后走实时分发。
    for (const [from, payloads] of pendingSignals.current) {
      for (const payload of payloads) handler(from, payload)
    }
    pendingSignals.current.clear()
    return () => {
      signalHandlers.current.delete(entry)
    }
  }, [])

  const sendSignal = useCallback((to: string, payload: SignalPayload) => {
    clientRef.current?.sendSignal(to, payload)
  }, [])

  const signalingChannel = useCallback(
    (to: string) => ({
      send: (payload: SignalPayload) => clientRef.current?.sendSignal(to, payload),
      onSignal: (handler: (payload: SignalPayload) => void) => {
        const entry: SignalHandler = {
          peerId: to,
          handler: (_from, payload) => handler(payload),
        }
        signalHandlers.current.add(entry)
        // 先注册再回放：传输层构造完成时，offer/ICE 可能已经在队列里
        const queued = pendingSignals.current.get(to)
        if (queued) {
          pendingSignals.current.delete(to)
          for (const payload of queued) handler(payload)
        }
        return () => {
          signalHandlers.current.delete(entry)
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
    // 对局开始后 ROM 身份变化会重建 joinRoom；此时重新 hello 只会收到“对局已开始”的拒绝
    if (!code || code.length !== 6 || state.start) return
    if (explicitlyLeft.current) return
    joinRoom(code)
  }, [joinRoom, options.initialRoom, state.start])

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

  /**
   * 自动校验：对端 ROM/内核必须一致（不一致不允许开局）。
   *
   * 例外：本机还**没有** ROM 时不做判定 —— 受邀方可能是"等房主直传"进来的，
   * 这时候弹"ROM 不一致"只会把人挡住，而且他也确实无从比对。
   */
  const compatibility = useMemo(() => {
    if (!options.romSha1) return null
    const peer = state.peers.find((item) => item.peerId !== state.peerId)
    if (!peer) return null
    // 对端还没有 ROM（正在等直传）：这不是"不一致"，别用一条警告把人挡住
    if (!peer.romSha1) return null
    return comparePeerIdentity({ ...selfSummary, peerId: peer.peerId }, peer)
  }, [options.romSha1, selfSummary, state.peers, state.peerId])

  return {
    ...state,
    message: state.message ?? compatibility?.detail,
    createRoom,
    joinRoom,
    setReady,
    pickGame,
    leave,
    onSignal,
    sendSignal,
    signalingChannel,
    relayChannel,
  }
}
