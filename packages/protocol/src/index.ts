/**
 * 跨端协议真源（第 14/15 步实现消息体）。
 * 版本号变更 = 联机握手不兼容，AI 不得擅自修改（见 AGENTS.md 红线 2）。
 */
export const PROTOCOL_VERSION = 1 as const

export type PeerId = string
export type RoomCode = string

export type PeerRole = 'host' | 'guest'

export interface RoomMember {
  peerId: PeerId
  role: PeerRole
  displayName: string
}
