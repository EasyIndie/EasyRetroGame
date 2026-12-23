/**
 * 音频播放器：主线程做重采样与水位控制，Worklet 只负责排队播放。
 *
 * 设计原因见 `audio-buffer.ts` 顶部注释：所有可能出 bug 的数学都在可测试的纯函数里，
 * worklet 里只有几十行"搬运"代码。
 */
import { AudioRingBuffer, StreamResampler, int16ToFloat32, padWithSilence } from './audio-buffer.ts'
import { planAudioTick } from './audio-plan.ts'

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
  ratioClamp?: number
  ratioClampStarved?: number
  ratioSlewPerTick?: number
  ratioGain?: number
  ringTargetVideoFrames?: number
  ringLimitVideoFrames?: number
  queueTrimFactor?: number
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
  // 目标队列水位（帧）。3 帧 ≈ 50ms：在"音画偏差"与"抗 rAF 抖动"之间取平衡。
  // 决策（何时调 ratio、何时丢、丢多少）全部在 audio-plan.ts 的 planAudioTick 里，
  // 由 packages/testkit/tools/audio-sim.mjs 用虚拟设备仿真验证并调参。
  const targetLevelFrames = options.targetLevelFrames ?? Math.round((options.sampleRate / videoFps) * 3)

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
  const samplesPerFrame = options.sampleRate / videoFps
  let ratio = 1
  let ratioUpdatedAtMs = 0
  let totalFramesEmulated = 0
  let totalElapsedMs = 0
  let playbackStartedAt = 0
  /** 按墙钟累积"应推送但还没推"的输出帧数 */
  let framesDue = 0
  let lastPumpMs = 0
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

      // 决策逻辑全部在 audio-plan.ts 的纯函数里（可被 audio-sim 仿真覆盖），
      // 这里只负责把 plan 应用到真实缓冲/节点上。
      const plan = planAudioTick({
        dtMs,
        sampleRate: options.sampleRate,
        framesEmulated,
        samplesPerFrame,
        ringLevel: ring.level,
        ratio,
        targetQueueFrames: targetLevelFrames,
        queueFrames: workletQueuedFrames,
        framesDue,
        totalFramesEmulated,
        totalElapsedMs,
        ratioUpdatedAtMs,
        nowMs,
        videoFps,
        ...(options.ratioClamp !== undefined ? { ratioClamp: options.ratioClamp } : {}),
        ...(options.ratioClampStarved !== undefined ? { ratioClampStarved: options.ratioClampStarved } : {}),
        ...(options.ratioSlewPerTick !== undefined ? { ratioSlewPerTick: options.ratioSlewPerTick } : {}),
        ...(options.ratioGain !== undefined ? { ratioGain: options.ratioGain } : {}),
        ...(options.ringTargetVideoFrames !== undefined
          ? { ringTargetVideoFrames: options.ringTargetVideoFrames }
          : {}),
        ...(options.ringLimitVideoFrames !== undefined
          ? { ringLimitVideoFrames: options.ringLimitVideoFrames }
          : {}),
        ...(options.queueTrimFactor !== undefined ? { queueTrimFactor: options.queueTrimFactor } : {}),
      })

      framesDue = plan.framesDue
      if (plan.ratioUpdated) {
        ratio = plan.ratio
        ratioUpdatedAtMs = nowMs
      }
      stats.rate = ratio
      stats.sampleRateRatio = ratio
      stats.measuredFps = totalElapsedMs > 0 ? (totalFramesEmulated * 1000) / totalElapsedMs : videoFps

      if (plan.ringDrop > 0) {
        ring.drain(plan.ringDrop)
        stats.droppedFrames += plan.ringDrop
      }
      if (plan.queueSkip > 0) {
        node.port.postMessage({ type: 'skip', frames: plan.queueSkip })
        stats.droppedFrames += plan.queueSkip
        stats.resyncs += 1
        workletQueuedFrames = targetLevelFrames
      }

      stats.level = ring.level
      const queuedEstimate = Math.max(0, workletQueuedFrames)
      const base = ((context.baseLatency ?? 0) + (context.outputLatency ?? 0)) * 1000
      stats.outputLatencyMs = Number.isFinite(base) ? base : 0
      stats.queueLatencyMs = (queuedEstimate / options.sampleRate) * 1000
      stats.totalLatencyMs = stats.queueLatencyMs + stats.outputLatencyMs
      stats.underruns = workletUnderruns
      stats.contextState = context.state

      if (plan.reason === 'queue-trim' || plan.outputFrames === 0) return

      const want = Math.min(plan.inputFrames, ring.level)
      if (want > 0 && scratch.length < want * 2) scratch = new Int16Array(want * 2)
      const got = want > 0 ? ring.read(scratch, want) : 0
      const input: Int16Array = got === want && got > 0 ? scratch : scratch.subarray(0, Math.max(0, got * 2))
      const resampled: Float32Array | Int16Array =
        got > 0 ? resampler.process(input, ratio) : new Int16Array(0)
      if (floatScratch.length < plan.outputFrames * 2) floatScratch = new Float32Array(plan.outputFrames * 2)
      const converted =
        resampled instanceof Float32Array ? resampled : int16ToFloat32(resampled, floatScratch)
      // 严格推满 outputFrames：输出速率 ≡ 设备消费速率是"队列不漂"的唯一保证
      const floats = padWithSilence(converted, plan.outputFrames)
      if (plan.padFrames > 0) stats.shortages += 1

      // 不 transfer：postMessage 自行拷贝，避免把内部 scratch detach（会导致静音）
      node.port.postMessage({ type: 'push', samples: floats })
      stats.chunksSent += 1
      stats.producedFrames += plan.outputFrames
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
      // 暂停期间不 pump；把节拍基准清零，恢复后从"当前时刻"重新累积，
      // 否则第一次 pump 会把整段暂停时长算成待补推送量 → 队列暴涨/修剪爆音。
      framesDue = 0
      lastPumpMs = 0
      workletQueuedFrames = 0
      // 注意：**不要**把 playedFrames 归零。worklet 内部的 played 在暂停期间冻结但不重置，
      // 主线程若先归零，恢复后下一次 stats 上报会把目标帧号跳回暂停前 → 画面快进/冻住。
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
      // playedFrames 保持单调（见 pause()）：调用方负责在恢复时重新对齐帧节拍
      stats.producedFrames = fill
      ring.clear()
      framesDue = 0
      lastPumpMs = 0
      playbackStartedAt = 0
      workletQueuedFrames = fill
      stats.level = 0
    },

    async dispose() {
      node.port.postMessage({ type: 'reset' })
      node.disconnect()
      await context.close()
    },
  }
}
