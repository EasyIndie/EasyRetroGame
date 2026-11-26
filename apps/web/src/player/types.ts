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
  /** 已推送给 worklet 的块数（>0 表示音频数据确实在流动） */
  audioChunks: number
  /** AudioContext 状态（running / suspended / 空表示未创建） */
  audioContext: string
  inputDelayFrames: number
  scale: number
  backend: string
}
