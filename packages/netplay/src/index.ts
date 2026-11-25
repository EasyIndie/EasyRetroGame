/**
 * 确定性延迟锁步网络层（第 15 步实现引擎本体，本文件先固化纯函数部分）。
 * 只依赖传输抽象，不依赖具体传输实现：loopback（测试/单机）与 WebRTC 可互换。
 */
export interface Transport {
  readonly kind: string
  send(payload: Uint8Array): void
  onMessage(handler: (payload: Uint8Array) => void): () => void
  close(): void
}

export interface InputDelayConfig {
  /** 往返时延（毫秒） */
  rttMs: number
  /** 抖动（毫秒，标准差） */
  jitterMs: number
  /** 单帧时长（毫秒） */
  frameMs: number
  minFrames?: number
  maxFrames?: number
}

export const DEFAULT_INPUT_DELAY_MIN = 2
export const DEFAULT_INPUT_DELAY_MAX = 12

/**
 * 自适应输入延迟：D = clamp(ceil((RTT/2 + 2σ) / frameMs), 2, 12)
 * 取 2σ 是因为抖动分布尾部决定卡顿率，而不是均值。
 */
export function computeInputDelay(config: InputDelayConfig): number {
  const { rttMs, jitterMs, frameMs } = config
  const min = config.minFrames ?? DEFAULT_INPUT_DELAY_MIN
  const max = config.maxFrames ?? DEFAULT_INPUT_DELAY_MAX
  if (!(frameMs > 0)) throw new Error('frameMs must be > 0')
  const raw = Math.ceil((rttMs / 2 + 2 * jitterMs) / frameMs)
  return Math.min(max, Math.max(min, raw))
}
