/**
 * 帧节拍（pacing）决策——纯函数，便于在没有音频设备的环境里也能被测试锁定。
 *
 * 两种模式：
 *   'audio' 音频驱动：设备消费了多少采样，就模拟到对应帧。音画从构造上同步，
 *           机器慢时表现为掉视频帧，而不是声音滞后。**有音频设备时默认用它。**
 *   'clock' 墙钟驱动：没有音频设备（如 CI/headless）时的回落方案。
 */

export type PacingMode = 'audio' | 'clock'

export interface AudioPacingInput {
  /** 音频线程累计已消费的采样数 */
  playedFrames: number
  /** 每视频帧对应的采样数（sampleRate / fps，NTSC 下约 800） */
  samplesPerFrame: number
  /** 已经模拟到的帧号 */
  framesDone: number
  /** 单次 tick 最多补多少帧（防止长时间挂起后暴追） */
  maxFramesPerTick?: number
}

/**
 * 用音频时钟算"这一 tick 应该模拟多少帧"。
 *
 * 例：played=48000*3（3 秒），samplesPerFrame=800，framesDone=175 →
 *     target=180 → 应补 5 帧，但被 maxFramesPerTick 截断为 4。
 */
export function framesFromAudioClock(input: AudioPacingInput): number {
  const { playedFrames, samplesPerFrame, framesDone } = input
  const maxPerTick = input.maxFramesPerTick ?? 4
  if (!(samplesPerFrame > 0)) return 0
  if (playedFrames <= 0) return 0
  const target = Math.floor(playedFrames / samplesPerFrame)
  const behind = target - framesDone
  if (behind <= 0) return 0
  return Math.min(behind, maxPerTick)
}

/** 是否应该使用音频驱动（只有音频确实在运行且已拿到采样率信息时） */
export function shouldUseAudioPacing(options: {
  contextState: string | undefined
  samplesPerFrame: number
}): boolean {
  return options.contextState === 'running' && options.samplesPerFrame > 0
}

/**
 * 接上音频时的初始对齐：把 framesDone 设成"音频已经播放到的帧号"，
 * 否则 behind 会等于整个已播放时长，导致启动瞬间暴追几十帧、超产音频。
 */
export function initialFramesDone(playedFrames: number, samplesPerFrame: number): number {
  if (!(samplesPerFrame > 0) || playedFrames <= 0) return 0
  return Math.floor(playedFrames / samplesPerFrame)
}

/**
 * 音频时钟是否可信。
 *
 * 有些环境（无音频设备的 headless、部分虚拟音频驱动）里，AudioWorklet 的
 * `process()` 不按实时节奏被调用，已播放采样数的增长速率会显著偏离采样率。
 * 用这种假时钟驱动模拟会让 FPS 暴涨、队列失控——此时必须回落到墙钟。
 */
export function isAudioClockTrustworthy(options: {
  playedDelta: number
  elapsedMs: number
  sampleRate: number
  tolerance?: number
}): boolean {
  const { playedDelta, elapsedMs, sampleRate } = options
  const tolerance = options.tolerance ?? 0.35
  if (elapsedMs <= 0 || sampleRate <= 0) return true // 样本不足，先不下结论
  if (playedDelta < 0) return false
  const expected = (sampleRate * elapsedMs) / 1000
  // 采样的"应播放量"太小（如刚过去 1ms）时不足以判断，先按可信处理
  if (expected < sampleRate * 0.02) return true
  const ratio = playedDelta / expected
  return ratio > 1 - tolerance && ratio < 1 + tolerance
}
