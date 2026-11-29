/**
 * 大厅状态机（纯函数，不碰 React / DOM / WebSocket）。
 *
 * 为什么单独拆出来：`useLobby` 里最关键的不是"订阅信令"，而是**收到消息后状态怎么变** ——
 * 准备状态、房主判定、阶段推导、RTT 平滑、退出清理。这些以前混在 hook 里，
 * 只能靠"起两个浏览器 + 信令服务"的 e2e 去碰（默认还被 skip），等于没有自动覆盖。
 *
 * 现在它们全是 `(state, message) => state`，可以在 node 里逐条断言。
 */
import type { PeerSummary, RoomMessage, Slot } from '@erg/protocol'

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

/** 邀请链接需要的最新 ROM 信息（用参数传，避免状态机依赖 options 对象） */
export interface InviteContext {
  romSha1: string
  romName?: string
  gameId?: string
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

/**
 * 阶段推导（唯一真源）。
 *
 * 注意"凑齐 2 人不等于已准备"：之前把 peers>=2 也算 ready，
 * 导致大厅看不出谁准备了、双方都不知道在等谁。
 */
export function phaseForRoom(room: Pick<RoomMessage, 'state' | 'peers'>): LobbyPhase {
  if (room.state === 'playing') return 'starting'
  return room.peers.length >= 2 ? 'ready' : 'waiting'
}

/** 收到服务端房间快照 */
export function applyRoom(previous: LobbyState, room: RoomMessage, invite: InviteContext): LobbyState {
  const ready = room.ready ?? {}
  return {
    ...previous,
    phase: phaseForRoom(room),
    roomCode: room.room,
    peerId: room.you,
    slot: room.slots[room.you] ?? null,
    slots: room.slots,
    isHost: room.host === room.you,
    peers: room.peers,
    ready,
    selfReady: ready[room.you] ?? false,
    peerReady: Object.entries(ready).some(([peerId, value]) => peerId !== room.you && value),
    message: undefined,
    // 受邀方若本机已有同一份 ROM，可直接进大厅
    inviteUrl: inviteLink(room.room, invite.romSha1, invite.romName, invite.gameId),
  }
}

/** 对端离开 */
export function applyBye(previous: LobbyState, peerId: string, reason: string): LobbyState {
  return {
    ...previous,
    peers: previous.peers.filter((peer) => peer.peerId !== peerId),
    message: reason === 'left' ? '对端已离开' : `对端断开：${reason}`,
  }
}

/** 收到对方/服务端错误 */
export function applyError(previous: LobbyState, message: string): LobbyState {
  return { ...previous, message }
}

/** 被服务端拒绝（房间不存在/已满/ROM 不一致…） */
export function applyReject(previous: LobbyState, code: string, detail: string): LobbyState {
  return { ...previous, phase: 'error', message: `${detail}（${code}）` }
}

/**
 * RTT 平滑：首次直接采用，之后按 0.7/0.3 指数平滑（避免中继延迟估计被单次抖动带偏）。
 * 单独成函数是因为"首次为 0"这个分支很容易写错（0 会把平均值永远压在低位）。
 */
export function blendRtt(previous: number, sample: number): number {
  if (previous === 0) return sample
  return Math.round(previous * 0.7 + sample * 0.3)
}

/** 开始对局 */
export function applyStart(previous: LobbyState, start: NonNullable<LobbyState['start']>): LobbyState {
  return { ...previous, phase: 'starting', start, message: undefined }
}

/** 主动离开房间后的干净状态（保留房间码，方便"再进一次"） */
export function resetForLeave(previous: LobbyState): LobbyState {
  return {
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
  }
}

/** 建房/加入：先进入 connecting（真正进房间等服务端快照） */
export function beginJoin(
  previous: LobbyState,
  roomCode: string,
  isHost: boolean,
  inviteUrl: string,
): LobbyState {
  return { ...previous, phase: 'connecting', roomCode, isHost, inviteUrl }
}
