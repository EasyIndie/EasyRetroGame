/**
 * 音视频参数基线。NES NTSC 帧率为 60.0988Hz，逻辑帧必须以此为准，
 * 不得用 rAF 的 delta 驱动模拟逻辑（见 AGENTS.md 代码边界）。
 */
export const TARGET_FPS = 60.0988
export const FRAME_DURATION_MS = 1000 / TARGET_FPS

export const AUDIO_SAMPLE_RATE = 48_000
export const AUDIO_BUFFER_FRAMES = 3
