/**
 * 联机协议（唯一真源）。
 *
 * 设计要点：
 *  1. **只交换输入与状态摘要**，永不传 ROM / 画面（ADR 0003）。
 *  2. 所有消息带 `v`（协议版本）；版本不一致直接拒绝，不做兼容层。
 *  3. 手写校验（不引 zod）：消息很小、字段固定，手写更快也更容易在联机里做防御。
 *  4. 输入包带**最近 N 帧冗余**：丢一个包不会卡帧，乱序也能自愈。
 */

/**
 * 协议版本。
 *
 * v2（2026-11）：新增“房主 → 受邀方 ROM 直传”三个消息（见下方 ROM handoff 段）。
 * v3（2026-12）：新增 `snapshot` 消息（desync 自动重同步 / 断线追帧，见 ADR 0008 阶段 B）。
 * 版本不一致直接拒绝，不做兼容层 —— 直传涉及“字节离开设备”，两端行为必须完全一致。
 */
export const PROTOCOL_VERSION = 3 as const

/** 输入冗余帧数：每包附带宽高最近 3 帧，抵抗丢包/乱序 */
export const INPUT_REDUNDANCY = 3

export type PeerId = string
export type RoomCode = string
export type Slot = 0 | 1

export interface PeerSummary {
  peerId: PeerId
  displayName: string
  /** 该对端使用的 ROM 指纹（SHA-1）。仅比较，不传输内容。 */
  romSha1: string
  coreId: string
  coreBuildId: string
}

/**
 * 房间当前要玩的游戏（不带任何内容，只有身份）。
 *
 * 为什么放进房间：以前"换游戏"只能退出重开房间（房间码和邀请链接都作废）。
 * 现在房主在大厅里直接换，服务端广播目标，双方各自把本机那份 ROM 换过来即可。
 */
export interface RoomTarget {
  romSha1: string
  /** 文件名（只用于显示，帮助对方找文件） */
  romName?: string
}

/** 客户端 → 服务端：加入房间并声明自己的 ROM/内核身份 */
export interface HelloMessage {
  t: 'hello'
  v: number
  room: RoomCode
  peer: PeerSummary
  /** 房间不存在时是否创建（房主为 true，受邀者为 false） */
  create?: boolean
  /** 建房时房主想玩的游戏；不传则用 peer.romSha1 */
  target?: RoomTarget
  /**
   * 角色：player（默认）或 spectator（观战）。
   *
   * 观战者也要跑同一份内核 + 同一份 ROM（我们是锁步，不是视频流），
   * 但他不产生输入、也不参与"准备/开局"的判定。
   */
  role?: PeerRole
}

export type PeerRole = 'player' | 'spectator'

/**
 * 客户端 → 服务端：换游戏 / 声明"我的 ROM 换成了这一份"。
 *
 * 语义：
 *   - 房主发 = 换掉整个房间的目标游戏（服务端会把所有人置为未准备）；
 *   - 受邀方发 = 只更新自己的身份（他把 ROM 换成了房主要求的那份）。
 */
export interface PickMessage {
  t: 'pick'
  v: number
  target: RoomTarget
}

/** WebRTC 信令负载（由浏览器生成，服务端只透传不解析） */
export type SignalPayload =
  | { kind: 'offer'; sdp: string }
  | { kind: 'answer'; sdp: string }
  | { kind: 'ice'; candidate: string; sdpMid: string | null; sdpMLineIndex: number | null }
  | { kind: 'restart' }

/** 客户端 ↔ 服务端：信令转发 */
export interface SignalMessage {
  t: 'signal'
  v: number
  /** 目标 peerId */
  to: PeerId
  /** 发送者（由服务端填写，客户端发送时忽略） */
  from?: PeerId
  data: SignalPayload
}

/** 服务端 → 客户端：房间状态 */
export interface RoomMessage {
  t: 'room'
  v: number
  room: RoomCode
  you: PeerId
  host: PeerId
  peers: PeerSummary[]
  state: 'waiting' | 'ready' | 'playing' | 'closed'
  /** 服务端分配的玩家槽位（0=P1，1=P2） */
  slots: Record<PeerId, Slot>
  /**
   * 每个人的准备状态（房主与被邀请方都要能看到对方是否已准备）。
   * waiting = 房间还没凑齐人；ready = 全员已准备，即将开局。
   */
  ready: Record<PeerId, boolean>
  /** 房间当前要玩的游戏（旧客户端不认识这个字段时忽略即可） */
  target?: RoomTarget
  /** 每个人的角色（站位）：观战者不占玩家槽位、不影响开局 */
  roles?: Record<PeerId, PeerRole>
}

/** 客户端 → 服务端：准备状态 */
export interface ReadyMessage {
  t: 'ready'
  v: number
  ready: boolean
}

/** 服务端 → 双方：对局开始（同一个 startFrame、同一个输入延迟） */
export interface StartMessage {
  t: 'start'
  v: number
  /** 起跑帧号（双方必须一致，用于 desync 排查） */
  startFrame: number
  /** 主机协商出来的输入延迟（帧） */
  inputDelay: number
  players: 1 | 2
}

/** P2P：输入包（带冗余） */
export interface InputMessage {
  t: 'input'
  v: number
  /** 本包主帧号 */
  frame: number
  /** 发送者的槽位 */
  slot: Slot
  /** 最近若干帧的输入，按帧号升序：[frame, bits] */
  samples: Array<[number, number]>
}

/** P2P：状态摘要，用于 desync 检测 */
/**
 * 输入延迟协商：由房主统一决定，双方在同一帧号切换。
 * 中继模式比 P2P 多一跳，延迟必须相应加大，否则会持续卡帧。
 */
export interface DelayMessage {
  t: 'delay'
  v: number
  /** 生效帧号（双方一致） */
  frame: number
  inputDelay: number
}

export interface HashMessage {
  t: 'hash'
  v: number
  frame: number
  /** 帧缓冲 + 音频 + 存档的复合摘要（hex） */
  hash: string
}

export interface PauseMessage {
  t: 'pause'
  v: number
  peerId: PeerId
  frame: number
}

export interface ResumeMessage {
  t: 'resume'
  v: number
  peerId: PeerId
  frame: number
}

export interface ByeMessage {
  t: 'bye'
  v: number
  peerId: PeerId
  /**
   * 'left'         对方主动离开（点了「离开房间」）
   * 'disconnected' 连接意外断开（关页面/断网/切后台被系统杀掉）—— 与 'left' 区分开，
   *                因为前者不需要重连宽限，后者需要（见 PEER_GRACE_MS）。
   */
  reason: 'left' | 'disconnected' | 'desync' | 'error' | 'rejected'
  detail?: string
}

/** 握手阶段的拒绝（ROM/内核不匹配等） */
export interface RejectMessage {
  t: 'reject'
  v: number
  code: 'version' | 'rom' | 'core' | 'room' | 'full'
  detail: string
}

/**
 * 中继消息：即使没有 P2P，也能通过信令服务器转发游戏数据。
 * 服务端只做"按 to 转发"，不解析 payload（与 signal 同样的边界）。
 */
export interface RelayMessage {
  t: 'relay'
  v: number
  to: PeerId
  from?: PeerId
  payload: string
}

export interface PingMessage {
  t: 'ping'
  v: number
  id: number
  /** 发送时刻（对端只做回显，不做时钟同步） */
  at: number
}

export interface PongMessage {
  t: 'pong'
  v: number
  id: number
  at: number
}

/**
 * 状态快照（desync 自动重同步 / 断线追帧）。
 *
 * `state` 是 `emulator.serialize()` 的 base64（QuickNES 状态约 12.5KB → base64 约 16.7KB）；
 * 由房主在检测到不同步时签发，受邀方 deserialize + 对齐帧号后继续。
 * 只含模拟器状态，不含 ROM 字节（ROM 早已在两端各自就位，ADR 0003）。
 */
export interface SnapshotMessage {
  t: 'snapshot'
  v: number
  /** 快照对应的帧号：收到后从这一帧继续推进 */
  frame: number
  /** base64(emulator.serialize()) */
  state: string
}

/**
 * 断线重连 / 追帧：对端请求房主发一份当前快照。
 *
 * 由重连方发起（它知道自己断过、需要对齐）；房主收到后回 `snapshot`。
 * `frame` 是请求者最后推进到的帧号（仅供房主诊断，房主总是按自己的当前帧发快照）。
 */
export interface SnapshotRequestMessage {
  t: 'snapshot-request'
  v: number
  frame: number
}

export type ClientMessage = HelloMessage | ReadyMessage | SignalMessage | PickMessage
export type ServerMessage =
  RoomMessage | StartMessage | RejectMessage | ByeMessage | SignalMessage | RelayMessage | PongMessage
export type PeerMessage =
  | RomOfferMessage
  | RomAcceptMessage
  | RomChunkMessage
  | RomCompleteMessage
  | InputMessage
  | HashMessage
  | SnapshotMessage
  | SnapshotRequestMessage
  | DelayMessage
  | PauseMessage
  | ResumeMessage
  | ByeMessage
  | PingMessage
  | PongMessage

export type Message = ClientMessage | ServerMessage | PeerMessage | DelayMessage

/** 编码：JSON（MVP 可读性优先；后续若带宽吃紧再换二进制） */
export function encode(message: Message): string {
  return JSON.stringify(message)
}

export class ProtocolError extends Error {
  override readonly name = 'ProtocolError'
  readonly code: 'parse' | 'version' | 'shape'

  constructor(message: string, code: 'parse' | 'version' | 'shape' = 'parse') {
    super(message)
    this.code = code
  }
}

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isString = (value: unknown): value is string => typeof value === 'string'
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 解析 + 校验。任何不合法输入抛 ProtocolError（调用方据此断开连接）。 */
export function decode(raw: string): Message {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new ProtocolError('不是合法 JSON', 'parse')
  }
  if (!isObject(parsed)) throw new ProtocolError('消息必须是对象', 'shape')
  if (!isNumber(parsed.v)) throw new ProtocolError('缺少协议版本', 'shape')
  if (parsed.v !== PROTOCOL_VERSION) {
    throw new ProtocolError(`协议版本不匹配：对端 ${String(parsed.v)}，本端 ${PROTOCOL_VERSION}`, 'version')
  }
  if (!isString(parsed.t)) throw new ProtocolError('缺少消息类型', 'shape')

  switch (parsed.t) {
    case 'hello':
      assertPeer(parsed.peer)
      requireString(parsed, 'room')
      return parsed as unknown as HelloMessage
    case 'pick':
      assertTarget(parsed.target)
      return parsed as unknown as PickMessage
    case 'ready':
      if (typeof parsed.ready !== 'boolean') throw new ProtocolError('ready 必须是布尔值', 'shape')
      return parsed as unknown as ReadyMessage
    case 'relay': {
      requireString(parsed, 'to')
      requireString(parsed, 'payload')
      if ((parsed.payload as string).length > 64 * 1024)
        throw new ProtocolError('relay.payload 过大', 'shape')
      return parsed as unknown as RelayMessage
    }
    case 'signal': {
      requireString(parsed, 'to')
      if (!isObject(parsed.data) || !isString(parsed.data.kind)) {
        throw new ProtocolError('signal.data 必须包含 kind', 'shape')
      }
      return parsed as unknown as SignalMessage
    }
    case 'room':
      requireString(parsed, 'room')
      requireString(parsed, 'you')
      requireString(parsed, 'host')
      if (!Array.isArray(parsed.peers)) throw new ProtocolError('peers 必须是数组', 'shape')
      return parsed as unknown as RoomMessage
    case 'start':
      requireNumber(parsed, 'startFrame')
      requireNumber(parsed, 'inputDelay')
      if (parsed.players !== 1 && parsed.players !== 2)
        throw new ProtocolError('players 必须是 1 或 2', 'shape')
      return parsed as unknown as StartMessage
    case 'input': {
      requireNumber(parsed, 'frame')
      if (parsed.slot !== 0 && parsed.slot !== 1) throw new ProtocolError('slot 必须是 0/1', 'shape')
      if (!Array.isArray(parsed.samples)) throw new ProtocolError('samples 必须是数组', 'shape')
      for (const sample of parsed.samples) {
        if (!Array.isArray(sample) || sample.length !== 2 || !isNumber(sample[0]) || !isNumber(sample[1])) {
          throw new ProtocolError('samples 每项必须是 [frame, bits]', 'shape')
        }
      }
      return parsed as unknown as InputMessage
    }
    case 'delay':
      requireNumber(parsed, 'frame')
      requireNumber(parsed, 'inputDelay')
      return parsed as unknown as DelayMessage
    case 'hash':
      requireNumber(parsed, 'frame')
      requireString(parsed, 'hash')
      return parsed as unknown as HashMessage
    case 'snapshot':
      requireNumber(parsed, 'frame')
      requireString(parsed, 'state')
      // QuickNES 状态约 12.5KB → base64 约 16.7KB；上限放宽到 64KB 足够且留有防御余量
      if ((parsed.state as string).length > 64 * 1024) throw new ProtocolError('snapshot.state 过大', 'shape')
      return parsed as unknown as SnapshotMessage
    case 'snapshot-request':
      requireNumber(parsed, 'frame')
      return parsed as unknown as SnapshotRequestMessage
    case 'pause':
    case 'resume':
      requireString(parsed, 'peerId')
      requireNumber(parsed, 'frame')
      return parsed as unknown as PauseMessage
    case 'bye':
      requireString(parsed, 'peerId')
      requireString(parsed, 'reason')
      return parsed as unknown as ByeMessage
    case 'reject':
      requireString(parsed, 'code')
      requireString(parsed, 'detail')
      return parsed as unknown as RejectMessage
    case 'rom-offer':
      requireString(parsed, 'romSha1')
      requireString(parsed, 'name')
      requireNumber(parsed, 'bytes')
      requireNumber(parsed, 'chunks')
      return parsed as unknown as RomOfferMessage
    case 'rom-accept':
      if (typeof parsed.accept !== 'boolean') throw new ProtocolError('accept 必须是布尔值', 'shape')
      return parsed as unknown as RomAcceptMessage
    case 'rom-complete':
      if (typeof parsed.ok !== 'boolean') throw new ProtocolError('ok 必须是布尔值', 'shape')
      return parsed as unknown as RomCompleteMessage
    case 'rom-chunk':
      requireNumber(parsed, 'index')
      requireString(parsed, 'data')
      // 单块 base64 上限：16KB 原始数据约 21.9KB 的 base64，留出余量
      if ((parsed.data as string).length > 32_768) throw new ProtocolError('rom-chunk.data 过大', 'shape')
      return parsed as unknown as RomChunkMessage
    case 'ping':
    case 'pong':
      requireNumber(parsed, 'id')
      requireNumber(parsed, 'at')
      return parsed as unknown as PingMessage
    default:
      throw new ProtocolError(`未知消息类型：${parsed.t}`, 'shape')
  }
}

function assertTarget(value: unknown): asserts value is RoomTarget {
  if (!isObject(value)) throw new ProtocolError('target 必须是对象', 'shape')
  if (!isString(value.romSha1) || value.romSha1.length === 0 || value.romSha1.length > 40)
    throw new ProtocolError('target.romSha1 必须是 1..40 字符的字符串', 'shape')
  const name = value['romName']
  if (name !== undefined && (!isString(name) || name.length > 128))
    throw new ProtocolError('target.romName 必须是 ≤128 字符的字符串', 'shape')
}

function requireString(value: Record<string, unknown>, key: string): void {
  if (!isString(value[key])) throw new ProtocolError(`${key} 必须是字符串`, 'shape')
}

function requireNumber(value: Record<string, unknown>, key: string): void {
  if (!isNumber(value[key])) throw new ProtocolError(`${key} 必须是数字`, 'shape')
}

function assertPeer(value: unknown): asserts value is PeerSummary {
  if (!isObject(value)) throw new ProtocolError('peer 必须是对象', 'shape')
  for (const key of ['peerId', 'displayName', 'romSha1', 'coreId', 'coreBuildId']) {
    if (!isString(value[key])) throw new ProtocolError(`peer.${key} 必须是字符串`, 'shape')
  }
  // 长度上限：这些字段会被广播给房间里的每个人，不能让一个 64KB 的昵称反复放大
  const limits: Record<string, number> = {
    peerId: 64,
    displayName: 32,
    romSha1: 40,
    coreId: 32,
    coreBuildId: 64,
  }
  for (const [key, limit] of Object.entries(limits)) {
    if ((value[key] as string).length > limit)
      throw new ProtocolError(`peer.${key} 超过 ${limit} 字符`, 'shape')
  }
  // 空字符串 = 受邀方还没有 ROM，正在等房主直传；非空时按 40 位指纹使用
}

/** 握手比较：返回 null 表示一致，否则返回拒绝原因。 */
export function comparePeerIdentity(
  local: PeerSummary,
  remote: PeerSummary,
): { code: RejectMessage['code']; detail: string } | null {
  if (local.romSha1 !== remote.romSha1) {
    return { code: 'rom', detail: '双方 ROM 不一致（指纹不同）。请使用同一份 ROM 文件。' }
  }
  if (local.coreId !== remote.coreId || local.coreBuildId !== remote.coreBuildId) {
    return {
      code: 'core',
      detail: `内核不一致：本端 ${local.coreId}@${local.coreBuildId}，对端 ${remote.coreId}@${remote.coreBuildId}`,
    }
  }
  return null
}

/**
 * ── ROM 直传（P2P handoff）───────────────────────────────────────────────
 *
 * 边界（ADR 0003 第五次决议）：
 *   - 只允许走 WebRTC DataChannel / 本机广播；**中继模式禁用**（中继经服务器转发）；
 *   - 发送方必须显式同意；接收方显式接受；
 *   - 接收方只在内存里持有，不写 IndexedDB；
 *   - 收完立刻校验 SHA-1，不符丢弃。
 *
 * 三个消息都只在**客户端之间**传，服务端（`/signal`）不认识也不会转发它们。
 */
export interface RomOfferMessage {
  t: 'rom-offer'
  v: number
  romSha1: string
  name: string
  bytes: number
  /** 分块数，接收方据此显示进度 */
  chunks: number
}

export interface RomAcceptMessage {
  t: 'rom-accept'
  v: number
  accept: boolean
  reason?: 'declined' | 'already-have'
}

/**
 * 接收方校验通过后回一条：发送方据此知道可以开始对局了。
 *
 * 没有这条消息，房主无法判断"对方到底收完没有"，只能在开赛前盲等。
 */
export interface RomCompleteMessage {
  t: 'rom-complete'
  v: number
  ok: boolean
}

export interface RomChunkMessage {
  t: 'rom-chunk'
  v: number
  index: number
  /** base64（JSON 通道友好；一份 ROM 320KB → 约 20 个 16KB 块） */
  data: string
}

/** 房间码：6 位大写字母数字，去掉易混字符（0/O、1/I） */
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export function generateRoomCode(random: () => number = Math.random): RoomCode {
  let code = ''
  for (let index = 0; index < 6; index += 1) {
    code += ROOM_ALPHABET[Math.floor(random() * ROOM_ALPHABET.length)]
  }
  return code
}

export function isValidRoomCode(code: string): code is RoomCode {
  return code.length === 6 && [...code].every((char) => ROOM_ALPHABET.includes(char))
}
