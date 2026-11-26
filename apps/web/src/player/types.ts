export type PlayerStatus = 'loading' | 'ready' | 'playing' | 'paused' | 'error'

export interface HudSnapshot {
  fps: number
  frameTimeMs: number
  droppedFrames: number
  audioLevel: number
  audioTarget: number
  underruns: number
  /** 音频初始化失败原因（非空表示静音降级） */
  audioError?: string
  inputDelayFrames: number
  scale: number
  backend: string
}
