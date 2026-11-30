/**
 * 联机协议（唯一真源）。
 *
 * 设计要点：
 *  1. **只交换输入与状态摘要**，永不传 ROM / 画面（ADR 0003）。
 *  2. 所有消息带 `v`（协议版本）；版本不一致直接拒绝，不做兼容层。
 *  3. 手写校验（不引 zod）：消息很小、字段固定，手写更快也更容易在联机里做防御。
 *  4. 输入包带**最近 N 帧冗余**：丢一个包不会卡帧，乱序也能自愈。
 */

export const PROTOCOL_VERSION = 1 as const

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

/** 客户端 → 服务端：加入房间并声明自己的 ROM/内核身份 */
export interface HelloMessage {
  t: 'hello'
  v: number
  room: RoomCode
  peer: PeerSummary
  /** 房间不存在时是否创建（房主为 true，受邀者为 false） */
  create?: boolean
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

export type ClientMessage = HelloMessage | ReadyMessage | SignalMessage
export type ServerMessage =
  RoomMessage | StartMessage | RejectMessage | ByeMessage | SignalMessage | RelayMessage | PongMessage
export type PeerMessage =
  | InputMessage
  | HashMessage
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
    case 'ready':
      if (typeof parsed.ready !== 'boolean') throw new ProtocolError('ready 必须是布尔值', 'shape')
      return parsed as unknown as ReadyMessage
    case 'relay': {
      requireString(parsed, 'to')
      requireString(parsed, 'payload')
      if ((parsed.payload as string).length > 8192) throw new ProtocolError('relay.payload 过大', 'shape')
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
    case 'ping':
    case 'pong':
      requireNumber(parsed, 'id')
      requireNumber(parsed, 'at')
      return parsed as unknown as PingMessage
    default:
      throw new ProtocolError(`未知消息类型：${parsed.t}`, 'shape')
  }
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
