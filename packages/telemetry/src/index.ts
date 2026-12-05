/**
 * 性能埋点：只采集指标，不采集按键明文、ROM 内容与画面。
 * HUD 与 CI 门禁共用同一套百分位算法，避免"数据对不上"。
 */
export interface PerfSample {
  frameTimeMs: number
  droppedFrames: number
  audioUnderruns: number
}

/** 线性插值百分位（p ∈ [0,1]），空数组返回 NaN 由调用方显式处理。 */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN
  if (p < 0 || p > 1) throw new RangeError('p must be within [0,1]')
  const sorted = [...values].sort((a, b) => a - b)
  const rank = p * (sorted.length - 1)
  const lower = Math.floor(rank)
  const upper = Math.ceil(rank)
  const weight = rank - lower
  return sorted[lower]! * (1 - weight) + sorted[upper]! * weight
}

export * from './netplay-quality.ts'
