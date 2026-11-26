/**
 * 音频播放器：主线程做重采样与水位控制，Worklet 只负责排队播放。
 *
 * 设计原因见 `audio-buffer.ts` 顶部注释：所有可能出 bug 的数学都在可测试的纯函数里，
 * worklet 里只有几十行"搬运"代码。
 */
import {
  AudioRingBuffer,
  MAX_RATE_CORRECTION,
  StreamResampler,
  computeRateCorrection,
  int16ToFloat32,
} from './audio-buffer.ts'

export interface AudioPlayerStats {
  level: number
  targetLevel: number
  underruns: number
  overflows: number
  rate: number
  chunksSent: number
  /** AudioContext 状态，便于 UI 显示"音频未启用"的真实原因 */
  contextState: string
  /** 目标缓冲延迟（毫秒）—— 这就是音画偏差的主要来源 */
  latencyMs: number
  /** 已被音频线程消费的帧总数（用于确认"真的在播"） */
  playedFrames: number
}

export interface AudioPlayerOptions {
  sampleRate: number
  /** 目标水位（以音频帧计）；默认 3 个视频帧的音频量 */
  targetLevelFrames?: number
  videoFps?: number
  workletUrl?: string | URL
}

export interface AudioPlayer {
  readonly stats: AudioPlayerStats
  /** 把内核输出的 int16 立体声片段送进缓冲 */
  push(chunk: Int16Array): void
  /** 每个视频帧调用一次：根据水位把数据重采样后推给 worklet */
  pump(): void
  /** 立刻静音：暂停时调用，避免缓冲里剩余的声音继续播完 */
  pause(): void
  /** 从暂停恢复：清空状态并重新预填水位 */
  resume(): Promise<void>
  dispose(): Promise<void>
}

/**
 * 必须在用户手势后调用（浏览器自动播放策略）。
 * 返回的 player 已经连到 destination。
 */
export async function createAudioPlayer(options: AudioPlayerOptions): Promise<AudioPlayer> {
  const AudioContextCtor =
    globalThis.AudioContext ??
    (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioContextCtor) throw new Error('当前浏览器不支持 Web Audio')

  const context = new AudioContextCtor({ sampleRate: options.sampleRate, latencyHint: 'interactive' })
  const videoFps = options.videoFps ?? 60
  // 目标水位直接等于音画偏差：3 帧（50ms）在实测中"能听出不同步"，
  // 2 帧（33ms）是通常可接受的上限，且仍能吸收 rAF 抖动。
  const targetLevelFrames = options.targetLevelFrames ?? Math.round((options.sampleRate / videoFps) * 2)

  // 默认走站点根路径下的静态资源（由 scripts/sync-worklet.mjs 从本包同步过去）。
  // 反面教材：`new URL('./audio-worklet.js', import.meta.url)` 在 dev 下会被 SPA fallback
  // 返回 index.html，导致 addModule 静默失败 —— 表现就是"游戏正常但完全没有声音"。
  const workletUrl = options.workletUrl ?? '/audio-worklet.js'
  await context.audioWorklet.addModule(workletUrl instanceof URL ? workletUrl.href : workletUrl)
  // 恢复上下文必须在用户手势内触发，但**不能 await**：某些浏览器（实测 WebKit）
  // 在没有激活手势时会挂起 resume()，await 会让整个音频初始化卡死 → 永远没声音。
  if (context.state !== 'running') void context.resume().catch(() => {})

  const node = new AudioWorkletNode(context, 'erg-audio', {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  })
  node.connect(context.destination)

  const ring = new AudioRingBuffer(Math.max(targetLevelFrames * 4, 4096))
  const resampler = new StreamResampler()
  const stats: AudioPlayerStats = {
    level: 0,
    targetLevel: targetLevelFrames,
    underruns: 0,
    overflows: 0,
    rate: 1,
    chunksSent: 0,
    contextState: context.state,
    latencyMs: (targetLevelFrames / options.sampleRate) * 1000,
    playedFrames: 0,
  }

  let workletUnderruns = 0
  let workletQueueFrames = 0
  node.port.onmessage = (event: MessageEvent) => {
    const data = event.data as {
      type?: string
      underruns?: number
      queuedFrames?: number
      playedFrames?: number
    }
    if (data?.type === 'stats') {
      if (typeof data.underruns === 'number') workletUnderruns = data.underruns
      if (typeof data.queuedFrames === 'number') workletQueueFrames = data.queuedFrames
      if (typeof data.playedFrames === 'number') stats.playedFrames = data.playedFrames
    }
  }

  // 预填目标水位（静音）。
  // 不预填的话：推入速率与消费速率在平均上完全相等，队列会一直贴地运行，
  // 任何几毫秒的 rAF 抖动都会立刻触发 underrun（实测 WebKit 5 秒内 164 次爆音）。
  node.port.postMessage({
    type: 'push',
    samples: new Float32Array(targetLevelFrames * 2),
  })
  workletQueueFrames = targetLevelFrames

  // 每个视频帧需要的输出音频帧数（仅用于诊断/兜底）
  const framesPerVideoFrame = options.sampleRate / videoFps
  const blockFrames = Math.max(128, Math.round(framesPerVideoFrame))
  // 每次 pump 都把缓冲**全部**取走：固定取 blockFrames 会在追帧（frames>1）时
  // 每帧漏掉多出来的音频，几秒后队列见底 → 持续 underrun（实测 WebKit）。
  let scratch = new Int16Array(blockFrames * 2)
  // 复用 Float32 缓冲：postMessage 会拷贝（不 transfer），因此无需每帧分配
  let floatScratch = new Float32Array(blockFrames * 2 * 2)

  return {
    stats,

    push(chunk) {
      stats.overflows += ring.write(chunk)
    },

    pump() {
      // 水位以 **worklet 队列** 为准：那才是真正被音频线程消费的缓冲
      stats.level = workletQueueFrames
      const rate = computeRateCorrection(workletQueueFrames, targetLevelFrames)
      stats.rate = rate

      const pending = ring.level
      if (pending === 0) return
      if (scratch.length < pending * 2) scratch = new Int16Array(pending * 2)
      const got = ring.read(scratch, pending)
      if (got === 0) return

      const input = got === pending ? scratch : scratch.subarray(0, got * 2)
      // 重采样系数 = 水位修正（不需要额外采样率换算：内核与 AudioContext 同为 48k）
      const output = resampler.process(
        input,
        Math.min(1 + MAX_RATE_CORRECTION, Math.max(1 - MAX_RATE_CORRECTION, rate)),
      )
      if (output.length === 0) return

      // 注意：不要用 transfer list 传内部 scratch 的 buffer —— 会把 scratch detach 掉，
      // 之后每帧都推入空数组，表现为"游戏正常但完全没有声音"。
      // 这里复用 floatScratch 并让 postMessage 自行拷贝，避免每帧分配 3KB。
      if (floatScratch.length < output.length) floatScratch = new Float32Array(output.length)
      const floats = int16ToFloat32(output, floatScratch)
      node.port.postMessage({ type: 'push', samples: floats })
      stats.chunksSent += 1
      stats.underruns = workletUnderruns
      stats.contextState = context.state
    },

    pause() {
      // 不 suspend AudioContext：suspend/resume 在部分浏览器上会造成明显爆音与卡顿，
      // 而且恢复后队列是空的，会连续 underrun。只让 worklet 停声即可。
      node.port.postMessage({ type: 'pause' })
      ring.clear()
      workletQueueFrames = 0
      stats.level = 0
    },

    async resume() {
      if (context.state !== 'running') await context.resume().catch(() => {})
      // 恢复：**先**预填水位再解除暂停（消息按序处理），避免恢复瞬间 underrun。
      // 预填 3 帧（稳态是 2 帧）：多留一帧给 rAF 重启的抖动。
      const resumeFill = new Float32Array(Math.round(targetLevelFrames * 1.5) * 2)
      node.port.postMessage({ type: 'push', samples: resumeFill })
      node.port.postMessage({ type: 'resume' })
      workletQueueFrames = targetLevelFrames
      ring.clear()
    },

    async dispose() {
      node.port.postMessage({ type: 'reset' })
      node.disconnect()
      await context.close()
    },
  }
}
