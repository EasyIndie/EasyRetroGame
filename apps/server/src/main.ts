/**
 * 信令/房间服务（第 14 步实现 WebSocket 与房间生命周期）。
 * 约束：服务端永不接触 ROM 内容、画面或按键流；只做房间、信令、ICE 凭证与质量采样。
 */
import { PROTOCOL_VERSION } from '@erg/protocol'

export const SERVER_BOOTSTRAP = {
  protocolVersion: PROTOCOL_VERSION,
  responsibilities: ['room-lifecycle', 'signaling', 'ice-credentials', 'telemetry-ingest'] as const,
  forbidden: ['rom-content', 'frame-buffer', 'input-stream'] as const,
}

export function describeServer(): string {
  return `signaling-server (protocol v${PROTOCOL_VERSION})`
}
