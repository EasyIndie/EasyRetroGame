export type PlayerStatus = 'loading' | 'ready' | 'playing' | 'paused' | 'error'

export interface HudSnapshot {
  fps: number
  frameTimeMs: number
  droppedFrames: number
  audioLevel: number
  audioTarget: number
  underruns: number
  inputDelayFrames: number
  scale: number
  backend: string
}
