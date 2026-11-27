/**
 * WebRTC 传输（第 14 步实现 DataChannel 绑定与连接质量采样）。
 * 本文件只声明实现契约与质量指标形状，避免上层依赖浏览器 API。
 */
import type { Transport } from '@erg/protocol'

export const TRANSPORT_KIND = 'webrtc' as const

export interface ConnectionQuality {
  rttMs: number
  jitterMs: number
  packetsLost: number
  packetsReceived: number
}

export type QualityListener = (quality: ConnectionQuality) => void

export interface WebRtcTransportOptions {
  /** 已建立的 DataChannel */
  channel: RTCDataChannel
  onQuality?: QualityListener
}

export type WebRtcTransport = Transport & { readonly kind: typeof TRANSPORT_KIND }
