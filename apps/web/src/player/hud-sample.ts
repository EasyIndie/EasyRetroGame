/**
 * HUD 采样（纯逻辑）：把"运行期统计"折算成 HUD 上显示的几个数。
 *
 * 为什么单独抽出来：
 *   1. `usePlayer` 已经够长，采样是**可独立验证**的一段，混在里面只能靠读代码确认；
 *   2. 百分位必须与 CI 性能门禁同源（都用 `@erg/telemetry.percentile`），
 *      否则会出现"HUD 看着没过线、门禁却失败"这种互相打脸的情况；
 *   3. 它是纯函数，可以在 node 里断言（滑窗、空样本、除零）。
 */
import { percentile } from '@erg/telemetry'
import type { HudSnapshot } from './types.ts'

/** HUD 刷新间隔：每帧 setState 会把主线程压垮（实测掉到 30fps） */
export const HUD_INTERVAL_MS = 250
/** 分段耗时滑窗长度（240 帧 ≈ 4 秒） */
export const STAGE_SAMPLE_LIMIT = 240

export function pushSample(samples: number[], value: number): void {
  samples.push(value)
  if (samples.length > STAGE_SAMPLE_LIMIT) samples.shift()
}

/** p95；空样本返回 0（HUD 上显示 0 比 NaN 好） */
export function p95(samples: readonly number[]): number {
  const value = percentile(samples, 0.95)
  return Number.isNaN(value) ? 0 : value
}

/** 一份"什么都没有"的 HUD 快照（加载中/未开始时显示） */
export function emptyHud(): HudSnapshot {
  return {
    fps: 0,
    frameTimeMs: 0,
    droppedFrames: 0,
    audioLevel: 0,
    audioTarget: 0,
    underruns: 0,
    audioChunks: 0,
    audioContext: '',
    audioLatencyMs: 0,
    audioQueueMs: 0,
    audioOutputMs: 0,
    audioResyncs: 0,
    audioDropped: 0,
    audioShortages: 0,
    audioRatio: 1,
    pacing: 'clock',
    audioPlayedFrames: 0,
    stageEmulateMs: 0,
    stageRenderMs: 0,
    stageAudioMs: 0,
    inputDelayFrames: 0,
    scale: 1,
    backend: '-',
  }
}
