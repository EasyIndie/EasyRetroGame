/**
 * 音频播放器：主线程做重采样与水位控制，Worklet 只负责排队播放。
 *
 * 设计原因见 `audio-buffer.ts` 顶部注释：所有可能出 bug 的数学都在可测试的纯函数里，
 * worklet 里只有几十行"搬运"代码。
 */
import { AudioRingBuffer, StreamResampler, int16ToFloat32, padWithSilence } from './audio-buffer.ts'

export interface AudioPlayerStats {
  level: number
  targetLevel: number
  underruns: number
  overflows: number
  rate: number
  chunksSent: number
  /** AudioContext 状态，便于 UI 显示"音频未启用"的真实原因 */
  contextState: string
  /** 目标缓冲延迟（毫秒） */
  latencyMs: number
  /** 当前队列延迟（毫秒） */
  queueLatencyMs: number
  /** 浏览器输出链路延迟（baseLatency + outputLatency，毫秒） */
  outputLatencyMs: number
  /** 估计的总音画偏差（毫秒）= 队列延迟 + 输出延迟 */
  totalLatencyMs: number
  /** 已被音频线程消费的帧总数（用于确认"真的在播"） */
  playedFrames: number
  /** 已推入队列的帧总数（用于检测生产过剩） */
  producedFrames: number
  /** 因超出延迟上限而丢弃的帧数（硬重同步次数也计入 resyncs） */
  droppedFrames: number
  resyncs: number
  /** 实测模拟帧率（EMA）与重采样比例，用于诊断音画漂移 */
  measuredFps: number
  sampleRateRatio: number
  /** pump 调用次数与累计推入帧数（诊断用） */
  pumpCalls: number
  /** AudioContext 实际采样率（用于判断音频时钟是否可信） */
  sampleRate: number
  /** 内核产出不足、需要补静音的 tick 数 */
  shortages: number
}

export interface AudioPlayerOptions {
  sampleRate: number
  /** 目标水位（以音频帧计）；默认 2 个视频帧的音频量（≈33ms） */
  targetLevelFrames?: number
  /** 允许的最大队列水位相对目标水位的倍数，超过即丢弃积压；默认 2.5 */
  maxLevelRatio?: number
  videoFps?: number
  workletUrl?: string | URL
}

export interface AudioPlayer {
  readonly stats: AudioPlayerStats
  /** 把内核输出的 int16 立体声片段送进缓冲 */
  push(chunk: Int16Array): void
  /** 每个视频帧调用一次；framesEmulated 表示本次实际跑了多少帧模拟 */
  pump(framesEmulated?: number): void
  /** 一次性把 worklet 队列修剪回目标水位（切换节拍模式时用，避免历史积压残留） */
  trimToTarget(): void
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
  // 目标水位是"音画偏差"与"抗抖动"的折中：
  //   2 帧(33ms) 更同步，但 rAF 抖动时容易 underrun；
  //   3 帧(50ms) 稳定，且仍在多数人可察觉阈值附近。
  // 实测发现"欠载补偿一次推 2 倍"会导致积分饱和（队列 1600↔11000 振荡、每 50ms 丢一次），
  // 因此改为**恒定量投递 + 只在上限处丢弃**的简单控制。
  const targetLevelFrames = options.targetLevelFrames ?? Math.round((options.sampleRate / videoFps) * 3)
  // 上限按目标水位的倍数算（而不是绝对值 8 帧），避免"目标 3 帧上限 8 帧"这种过宽的组合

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
    queueLatencyMs: (targetLevelFrames / options.sampleRate) * 1000,
    outputLatencyMs: 0,
    totalLatencyMs: (targetLevelFrames / options.sampleRate) * 1000,
    playedFrames: 0,
    producedFrames: 0,
    droppedFrames: 0,
    resyncs: 0,
    measuredFps: videoFps,
    sampleRateRatio: 1,
    pumpCalls: 0,
    sampleRate: options.sampleRate,
    shortages: 0,
  }

  let workletUnderruns = 0
  /** 音频线程自测的队列深度（仅用于 HUD 显示） */
  let workletQueuedFrames = 0
  /**
   * 实测模拟帧率（EMA）。
   *
   * 为什么必须有它：rAF 的实际频率常常不是精确 60Hz（实测 60.7），
   * 而内核每帧固定产出 sampleRate/videoFps 个采样。于是
   *   产出速率 = 实测fps × (sampleRate / videoFps)
   * 当实测 fps > videoFps 时，产出就快于设备消费（48000/s），队列必然堆到上限被丢弃。
   * 之前只用 ±0.2% 的速率修正，覆盖不了 1%+ 的时钟偏差。
   * 现在按 videoFps / 实测fps 精确重采样，把"多产出的"直接从采样数上压掉。
   */
  let measuredFps = videoFps
  /**
   * 重采样比例（输出/输入）。**必须稳定**：
   * 人耳对 5% 的音调变化极其敏感，"有时变调"就是 ratio 在 1.07↔0.94 之间摆动造成的。
   * 因此这里用"长期平均帧率"（自播放开始累计），并钳制在 ±2%、每 2 秒最多更新一次。
   * 真实偏差只来自 rAF 频率略偏离标称帧率（实测 60.7 vs 60，约 1.2%），所以 ±2% 足够。
   */
  let ratio = 1
  let ratioUpdatedAt = 0
  let totalFramesEmulated = 0
  let totalElapsedMs = 0
  let playbackStartedAt = 0
  /** 按墙钟累积"应推送但还没推"的输出帧数 */
  let framesDue = 0
  let lastPumpMs = 0
  /**
   * 帧率测量用**固定窗口（1 秒）**，而不是逐帧 EMA。
   * rAF 的单帧间隔抖动很大（14~20ms），逐帧 EMA 会让 measuredFps 在 59~62 之间乱跳，
   * 进而让重采样比例跟着摆动 —— 反而制造漂移。1 秒窗口的计数是稳定的。
   */
  let windowFrames = 0
  let windowStartMs = 0
  node.port.onmessage = (event: MessageEvent) => {
    const data = event.data as {
      type?: string
      underruns?: number
      playedFrames?: number
      queuedFrames?: number
    }
    if (data?.type === 'stats') {
      if (typeof data.underruns === 'number') workletUnderruns = data.underruns
      if (typeof data.playedFrames === 'number') stats.playedFrames = data.playedFrames
      // 队列深度用 worklet 上报值做**显示**：它由音频线程自己测量，最准确。
      // （不用于控制决策——控制只看本地环形缓冲，见 pump() 注释。）
      if (typeof data.queuedFrames === 'number') workletQueuedFrames = data.queuedFrames
    }
  }

  // 预填目标水位（静音）。
  // 不预填的话：推入速率与消费速率在平均上完全相等，队列会一直贴地运行，
  // 任何几毫秒的 rAF 抖动都会立刻触发 underrun（实测 WebKit 5 秒内 164 次爆音）。
  node.port.postMessage({
    type: 'push',
    samples: new Float32Array(targetLevelFrames * 2),
  })
  stats.producedFrames = targetLevelFrames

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

    pump(framesEmulated = 1) {
      stats.pumpCalls += 1
      const nowMs = performance.now()
      if (lastPumpMs === 0) lastPumpMs = nowMs
      const dtMs = Math.min(Math.max(nowMs - lastPumpMs, 0), 250)
      lastPumpMs = nowMs

      if (playbackStartedAt === 0) playbackStartedAt = nowMs
      totalFramesEmulated += framesEmulated
      totalElapsedMs = nowMs - playbackStartedAt
      // 每 2 秒重算一次，且钳制在 ±2%：避免比例抖动被听成"变调"
      if (nowMs - ratioUpdatedAt >= 2000 && totalElapsedMs > 1500) {
        const avgFps = (totalFramesEmulated * 1000) / totalElapsedMs
        if (avgFps > 1 && avgFps < 1000) {
          measuredFps = avgFps
          const target = Math.min(1.02, Math.max(0.98, videoFps / avgFps))
          // 每次更新最多变化 0.2%（≈每秒 0.1%）：这样音调是"极缓慢地滑"而不是"跳"，
          // 人耳对缓慢的 0.1%/s 完全无感，对 1% 的突变很敏感。
          const delta = Math.min(0.002, Math.max(-0.002, target - ratio))
          ratio = Math.min(1.02, Math.max(0.98, ratio + delta))
        }
        ratioUpdatedAt = nowMs
      }

      if (windowStartMs === 0) windowStartMs = nowMs
      windowFrames += framesEmulated
      if (nowMs - windowStartMs >= 1000) {
        const fps = (windowFrames * 1000) / (nowMs - windowStartMs)
        if (fps > 1 && fps < 1000) measuredFps = fps
        windowFrames = 0
        windowStartMs = nowMs
      }
      stats.measuredFps = measuredFps

      // 环形缓冲水位（本地精确值）：这是唯一用于控制的"队列"
      // 小步丢弃：阈值 10 帧（≈167ms），每次只丢回到 8 帧（≈33ms 一小口）。
      // 一次丢几百毫秒会听成"抽一下"，小步多丢几次则几乎无感。
      const frameSamples = Math.round(options.sampleRate / videoFps)
      if (ring.level > frameSamples * 10) {
        const drop = ring.level - frameSamples * 8
        ring.drain(drop)
        stats.droppedFrames += drop
      }
      stats.level = ring.level
      const queuedEstimate = Math.max(0, workletQueuedFrames)
      stats.outputLatencyMs = (() => {
        const base = ((context.baseLatency ?? 0) + (context.outputLatency ?? 0)) * 1000
        return Number.isFinite(base) ? base : 0
      })()
      stats.queueLatencyMs = (queuedEstimate / options.sampleRate) * 1000
      stats.totalLatencyMs = stats.queueLatencyMs + stats.outputLatencyMs

      // ── 核心：把"内核产出的采样率"重采样到"设备采样率"，并按墙钟定量推送 ──
      //
      // 为什么必须这样做（三版都踩过）：
      //   · 内核每帧固定产出 sampleRate/videoFps 个采样，但真实模拟帧率是 60~68fps 之间抖动，
      //     于是内容速率 ≈ 48,000~54,000/s，而设备恒定消费 48,000/s。
      //   · 直接推内容 → 队列一路涨到上限 → 每帧丢一点 → 沙沙声。
      //   · 按墙钟推但不足补静音 → 模拟偏慢时每秒 7% 是静音 → 断续声。
      // 正确解：ratio = 内容速率 / 设备速率 的倒数，即 videoFps / 实测fps。
      //   每个 tick 只为"墙钟经过的时间"产出 48,000×dt 个输出采样，
      //   为此消费 inputFrames = 输出量 / ratio 个输入采样（重采样器负责插值，音调微变但连续）。
      //   这样输出速率严格等于消费速率 → 队列恒定；内容不丢不补 → 没有沙沙/断续。
      framesDue += (options.sampleRate * dtMs) / 1000
      const due = Math.floor(framesDue)
      if (due <= 0) return
      framesDue -= due

      stats.rate = ratio
      stats.sampleRateRatio = ratio
      const inputNeeded = Math.max(1, Math.round(due / ratio))

      const available = ring.level
      const take = Math.min(inputNeeded, available)
      if (take < inputNeeded) stats.shortages += 1 // 内核产出跟不上（机器太慢），会补一小段静音

      if (scratch.length < Math.max(take, 1) * 2) scratch = new Int16Array(Math.max(take, 1) * 2)
      const got = take > 0 ? ring.read(scratch, take) : 0
      const input: Int16Array = got === take && got > 0 ? scratch : scratch.subarray(0, Math.max(0, got * 2))
      const resampled: Float32Array | Int16Array =
        got > 0 ? resampler.process(input, ratio) : new Int16Array(0)
      const converted =
        resampled instanceof Float32Array ? resampled : int16ToFloat32(resampled, floatScratch)
      // 严格补齐/裁剪到 due：输出速率恒等于设备消费速率是"队列不漂"的唯一保证
      const floats = padWithSilence(converted, due)
      if (floatScratch.length < due * 2) floatScratch = new Float32Array(due * 2)

      node.port.postMessage({ type: 'push', samples: floats })
      stats.chunksSent += 1
      stats.producedFrames += due
      stats.underruns = workletUnderruns
      stats.contextState = context.state
    },

    trimToTarget() {
      const excess = Math.max(0, workletQueuedFrames - targetLevelFrames)
      if (excess > 0) {
        node.port.postMessage({ type: 'skip', frames: excess })
        stats.droppedFrames += excess
        stats.resyncs += 1
        workletQueuedFrames = targetLevelFrames
      }
      ring.clear()
    },

    pause() {
      // 不 suspend AudioContext：suspend/resume 在部分浏览器上会造成明显爆音与卡顿，
      // 而且恢复后队列是空的，会连续 underrun。只让 worklet 停声即可。
      node.port.postMessage({ type: 'pause' })
      ring.clear()
      // 队列已被清空：把累计计数一起归零，下次计算 queued 才是真实的 0
      stats.playedFrames = 0
      stats.producedFrames = 0
      stats.level = 0
    },

    async resume() {
      if (context.state !== 'running') await context.resume().catch(() => {})
      // 恢复：**先**预填水位再解除暂停（消息按序处理），避免恢复瞬间 underrun。
      // 预填 3 帧（稳态是 2 帧）：多留一帧给 rAF 重启的抖动。
      node.port.postMessage({ type: 'resume' })
      const fill = Math.round(targetLevelFrames * 1.5)
      const resumeFill = new Float32Array(fill * 2)
      node.port.postMessage({ type: 'push', samples: resumeFill })
      stats.playedFrames = 0
      stats.producedFrames = fill
      ring.clear()
    },

    async dispose() {
      node.port.postMessage({ type: 'reset' })
      node.disconnect()
      await context.close()
    },
  }
}
