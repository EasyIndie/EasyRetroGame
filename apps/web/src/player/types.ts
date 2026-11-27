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
  /** 估计的音频总延迟（ms）= 队列 + 输出链路 */
  audioLatencyMs: number
  /** 队列延迟（ms） */
  audioQueueMs: number
  /** 浏览器输出链路延迟（ms） */
  audioOutputMs: number
  /** 因超出上限而重同步的次数 */
  audioResyncs: number
  /** 内核产出不足、补过静音的 tick 数（声音断续的直接指标） */
  audioShortages: number
  /** 当前重采样比（音调变化直接由此决定，应稳定且接近 1.000） */
  audioRatio: number
  /** 当前节拍来源：audio=音频驱动（音画同步）、clock=墙钟（无音频设备时的回落） */
  pacing: 'audio' | 'clock'
  /** 因超限丢弃的音频帧数 */
  audioDropped: number
  /** 音频线程已消费帧数（确认真的在播） */
  audioPlayedFrames: number
  /** 分段耗时 p95（ms） */
  stageEmulateMs: number
  stageRenderMs: number
  stageAudioMs: number
  inputDelayFrames: number
  scale: number
  backend: string
}
