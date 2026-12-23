/**
 * 大厅状态机（纯函数，不碰 React / DOM / WebSocket）。
 *
 * 为什么单独拆出来：`useLobby` 里最关键的不是"订阅信令"，而是**收到消息后状态怎么变** ——
 * 准备状态、房主判定、阶段推导、RTT 平滑、退出清理。这些以前混在 hook 里，
 * 只能靠"起两个浏览器 + 信令服务"的 e2e 去碰（默认还被 skip），等于没有自动覆盖。
 *
 * 现在它们全是 `(state, message) => state`，可以在 node 里逐条断言。
 */
import type { PeerRole, PeerSummary, RoomMessage, RoomTarget, Slot } from '@erg/protocol'

export type LobbyPhase = 'idle' | 'connecting' | 'waiting' | 'ready' | 'starting' | 'error'

export interface LobbyState {
  phase: LobbyPhase
  roomCode: string
  peerId: string
  slot: Slot | null
  /** 所有玩家的槽位（peerId → 0=P1 / 1=P2） */
  slots: Record<string, Slot>
  isHost: boolean
  /** 房主的 peerId（观战要连房主，否则不知道该找谁建链） */
  host: string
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
  /** 房间当前要玩的游戏（房主可换） */
  target: RoomTarget | undefined
  /** 每个人的角色（观战者不占槽位） */
  roles: Record<string, PeerRole>
  /** 自己是不是观众 */
  isSpectator: boolean
  /** 对局开始参数（由服务端下发） */
  start: { startFrame: number; inputDelay: number; players: 1 | 2 } | undefined
  /**
   * 对端掉线的时间戳（毫秒）。null = 对方在线。
   *
   * 为什么要记时间而不是立刻报错：局域网抖动、切后台、Wi-Fi 换 AP 都会让连接断一下，
   * 立刻踢人会让"我们网络抖了一下"变成"这产品联机不稳"。宽限期内对端回来就继续。
   */
  peerLostAt: number | null
  /**
   * 对端是否**主动离开**（不是网络抖动）。
   *
   * 对局中一旦主动离开就没有“等 10 秒重连”的意义；UI 必须直接结束并明确告知，
   * 不能和网络断线共用同一套宽限文案。
   */
  peerLeft: boolean
  /**
   * 当前房间是否处于“已开局且两名玩家都在场”（用于检测断线后重新回到房间的事件）。
   * 可选字段：保持纯函数旧测试构造的状态对象仍然类型兼容。
   */
  playingActive?: boolean
  /** 「对局中有人重新回到房间」的事件序号：每次从非进行中变为进行中 +1 */
  resumeSeq?: number
  /** 本次恢复是否由本机发起的追帧请求（本机新进已开局房间/刷新后状态为空） */
  needsCatchUp?: boolean
}

/** 掉线宽限：超过这个时间才算真的断了 */
export const PEER_GRACE_MS = 10_000

/** 邀请链接需要的最新 ROM 信息（用参数传，避免状态机依赖 options 对象） */
export interface InviteContext {
  romSha1: string
  romName?: string
}

/**
 * 邀请链接：房间码 + ROM 指纹（本机有同一份 → 零点击进大厅）+ 文件名（帮助对方找文件）。
 * 只带"指纹"和"文件名"，**不**带任何内容 —— 见 ADR 0003。
 */
export function inviteLink(code: string, sha1: string, name?: string): string {
  const params = new URLSearchParams({ room: code, rom: sha1 })
  if (name) params.set('name', name)
  return `${globalThis.location?.origin ?? ''}/?${params.toString()}`
}

/**
 * 观众邀请链接：和玩家链接同一份 ROM（观众要在本机跑同一份内核才能逐帧跟上），
 * 只多一个 `spectate=1` —— 它让客户端"以观众身份加入"，不占玩家位、不参与开局判定。
 */
export function spectateLink(code: string, sha1: string, name?: string): string {
  return `${inviteLink(code, sha1, name)}&spectate=1`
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
  /**
   * 邀请链接里的游戏信息以**服务端房间快照**为准：房主换游戏后，
   * 链接/二维码必须跟着变，否则后来扫码的人会拿到一个过期的指纹。
   */
  const target = room.target ?? previous.target
  const inviteRom = target?.romSha1 ?? invite.romSha1
  const roles = room.roles ?? {}
  const activePlayers = room.peers.filter((peer) => (roles[peer.peerId] ?? 'player') === 'player')
  const bothPlayersPresent = activePlayers.length >= 2
  /**
   * 对局进行中「重新凑齐两人」的事件：
   *   - 服务端只在 bye/rejoin 时广播 room，所以 room.state === 'playing' 的两人快照
   *     就是一次重连回归（初次开局时服务端广播的是 ready，随后下发 start）；
   *   - 从 playingActive=false -> true 记一次事件，避免同一批重连消息重复触发重建。
   */
  const playingNow = room.state === 'playing' && bothPlayersPresent
  const resumeEvent = playingNow && previous.playingActive !== true
  return {
    ...previous,
    phase: phaseForRoom(room),
    roomCode: room.room,
    peerId: room.you,
    slot: room.slots[room.you] ?? null,
    slots: room.slots,
    isHost: room.host === room.you,
    host: room.host,
    peers: room.peers,
    ready,
    selfReady: ready[room.you] ?? false,
    peerReady: Object.entries(ready).some(([peerId, value]) => peerId !== room.you && value),
    message: undefined,
    target,
    roles,
    isSpectator: (roles[room.you] ?? 'player') === 'spectator',
    // 受邀方若本机已有同一份 ROM，可直接进大厅
    inviteUrl: inviteLink(room.room, inviteRom, target?.romName ?? invite.romName),
    // 房间里重新出现两名玩家 → 掉线/离开状态清零（对方回来了）
    peerLostAt: bothPlayersPresent ? null : previous.peerLostAt,
    peerLeft: bothPlayersPresent ? false : previous.peerLeft,
    playingActive: playingNow,
    resumeSeq: (previous.resumeSeq ?? 0) + (resumeEvent ? 1 : 0),
    // 新进已开局房间（此前没有 start）才需要向对端要快照追帧；老成员保留的状态不丢
    needsCatchUp: resumeEvent ? previous.start === undefined : previous.needsCatchUp === true,
  }
}

/**
 * 对端离开。
 *
 * 注意**不在这里报错**：只记下时间戳，由 UI 走"10 秒宽限期"（见 PEER_GRACE_MS）。
 * 之前是立刻把 message 设成"对端断开"，看起来像产品出错，而实际大多是一次网络抖动。
 */
export function applyBye(
  previous: LobbyState,
  peerId: string,
  reason: string,
  now: number = Date.now(),
): LobbyState {
  const peers = previous.peers.filter((peer) => peer.peerId !== peerId)
  return {
    ...previous,
    peers,
    // 主动离开（"离开房间"）不是故障，按正常结束处理；异常断开才走宽限
    peerLostAt: reason === 'left' ? null : (previous.peerLostAt ?? now),
    peerLeft: reason === 'left' ? true : previous.peerLeft,
    message: reason === 'left' ? '对方已离开房间' : undefined,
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
    host: '',
    slots: {},
    ready: {},
    selfReady: false,
    peerReady: false,
    start: undefined,
    message: undefined,
    peerLostAt: null,
    peerLeft: false,
    roles: {},
    isSpectator: false,
    playingActive: false,
    resumeSeq: 0,
    needsCatchUp: false,
  }
}

/** 建房/加入：先进入 connecting（真正进房间等服务端快照） */
/** 对方回来（宽限期内）：清掉掉线标记 */
export function clearPeerLost(previous: LobbyState): LobbyState {
  return previous.peerLostAt === null ? previous : { ...previous, peerLostAt: null }
}

export function beginJoin(
  previous: LobbyState,
  roomCode: string,
  isHost: boolean,
  inviteUrl: string,
): LobbyState {
  return { ...previous, phase: 'connecting', roomCode, isHost, inviteUrl }
}

/**
 * 邀请链接是否指向"只有本机能访问"的地址。
 *
 * 在 localhost / 127.0.0.1 上打开页面时，生成的二维码和链接对手机来说是打不开的 ——
 * 手机只会看到"无法访问"。这时要明确提示"用局域网地址打开本页再扫码"，
 * 而不是让用户对着二维码扫半天以为是自己手机的问题。
 */
export function isLocalOnlyUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}
