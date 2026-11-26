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
} from './audio-buffer.ts'

export interface AudioPlayerStats {
  level: number
  targetLevel: number
  underruns: number
  overflows: number
  rate: number
  chunksSent: number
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
  suspend(): Promise<void>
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
  const targetLevelFrames = options.targetLevelFrames ?? Math.round((options.sampleRate / videoFps) * 3)

  const workletUrl = options.workletUrl ?? new URL('./audio-worklet.js', import.meta.url)
  await context.audioWorklet.addModule(workletUrl instanceof URL ? workletUrl.href : workletUrl)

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
  }

  let workletUnderruns = 0
  node.port.onmessage = (event: MessageEvent) => {
    const data = event.data as { type?: string; underruns?: number }
    if (data?.type === 'stats' && typeof data.underruns === 'number') {
      workletUnderruns = data.underruns
    }
  }

  // 每个视频帧需要的输出音频帧数
  const framesPerVideoFrame = options.sampleRate / videoFps
  const blockFrames = Math.max(128, Math.round(framesPerVideoFrame))
  const scratch = new Int16Array(blockFrames * 2)
  const floatScratch = new Float32Array(blockFrames * 2 * 2)

  return {
    stats,

    push(chunk) {
      stats.overflows += ring.write(chunk)
    },

    pump() {
      stats.level = ring.level
      const rate = computeRateCorrection(ring.level, targetLevelFrames)
      stats.rate = rate

      const frames = blockFrames
      const got = ring.read(scratch, frames)
      if (got === 0) return

      const input = got === frames ? scratch : scratch.subarray(0, got * 2)
      // 重采样系数 = 水位修正（不需要额外采样率换算：内核与 AudioContext 同为 48k）
      const output = resampler.process(
        input,
        Math.min(1 + MAX_RATE_CORRECTION, Math.max(1 - MAX_RATE_CORRECTION, rate)),
      )
      if (output.length === 0) return

      const floats =
        output.length > floatScratch.length
          ? new Float32Array(output.length)
          : floatScratch.subarray(0, output.length)
      for (let index = 0; index < output.length; index += 1) {
        floats[index] = (output[index] ?? 0) / 32768
      }
      node.port.postMessage({ type: 'push', samples: new Float32Array(floats) }, [floats.buffer])
      stats.chunksSent += 1
      stats.underruns = workletUnderruns
    },

    async suspend() {
      if (context.state === 'running') await context.suspend()
    },

    async resume() {
      if (context.state !== 'running') await context.resume()
    },

    async dispose() {
      node.port.postMessage({ type: 'reset' })
      node.disconnect()
      await context.close()
    },
  }
}
