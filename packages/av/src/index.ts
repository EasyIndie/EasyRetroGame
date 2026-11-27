/**
 * 音视频参数基线与运行时组件。
 *
 * 注意：`TARGET_FPS` 只是**缺省值/兜底值**。真实帧率必须以 core 通过
 * `retro_get_system_av_info` 上报的 fps 为准（QuickNES 实测上报 60.0，而非硬件理论值 60.0988）。
 * 帧调度若硬编码 60.0988，会和 core 的时序缓慢错位，最终表现为周期性卡顿或音频漂移。
 * 逻辑帧不得用 rAF 的 delta 驱动（见 AGENTS.md 代码边界）。
 */
export const TARGET_FPS = 60.0988
export const FRAME_DURATION_MS = 1000 / TARGET_FPS

export const AUDIO_SAMPLE_RATE = 48_000
export const AUDIO_BUFFER_FRAMES = 3

export * from './clock.ts'
export * from './audio-buffer.ts'
export * from './audio-player.ts'
export * from './renderer.ts'
export * from './pacing.ts'
