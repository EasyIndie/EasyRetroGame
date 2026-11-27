/**
 * 音频节拍的**纯决策函数**（无副作用、无浏览器依赖）。
 *
 * 为什么把决策从 AudioPlayer 抽出来：听感问题（沙沙声 / 断续 / 变调 / 滞后）无法靠"听"
 * 做回归测试，但可以把它抽象成纯函数，在仿真里用**虚拟设备 + 虚拟时钟**跑 60 秒，
 * 测量丢帧率、补静音率、音调比摆动幅度、队列延迟分布 —— 让"声音好不好"变成可量化门禁，
 * 并可用网格搜索自动调参。
 *
 * 每条规则都对应一次真实踩坑：
 *  1) 输出速率必须 ≡ 设备消费速率 → 每 tick 推满 `sampleRate × dt`（不足补静音）。
 *  2) 内核内容速率 ≠ 设备速率 → 用 ratio 把内容重采样到设备速率。
 *  3) ratio 不能跳 → 长期平均帧率 + 每次最多变化 slew（否则听感是"变调"）。
 *  4) 环形缓冲积压 → 小步丢弃（一次丢几百毫秒会听成"抽一下"）。
 */
export interface AudioTickInput {
  dtMs: number
  sampleRate: number
  /** 本 tick 内核模拟了几帧 */
  framesEmulated: number
  /** 每视频帧对应的采样数（sampleRate / videoFps） */
  samplesPerFrame: number
  /** 环形缓冲中可用的输入帧数 */
  ringLevel: number
  ratio: number
  targetQueueFrames: number
  /** worklet 上报的队列深度（帧）；用于严重超标时的一次性修剪 */
  queueFrames: number
  framesDue: number
  totalFramesEmulated: number
  totalElapsedMs: number
  ratioUpdatedAtMs: number
  nowMs: number
  videoFps: number
  /** 环形缓冲的目标水位（帧），闭环的目标 */
  ringTargetFrames?: number
  /** 环形缓冲目标水位（视频帧倍数），默认 2 */
  ringTargetVideoFrames?: number
  ringLimitVideoFrames?: number
  ratioClamp?: number
  ratioClampStarved?: number
  ratioSlewPerTick?: number
  ratioGain?: number
  ratioDeadbandFrames?: number
  /** 队列超过"目标 × 该倍数"时一次性修剪回目标；默认 4 */
  queueTrimFactor?: number
}

export interface AudioTickPlan {
  framesDue: number
  ringDrop: number
  queueSkip: number
  inputFrames: number
  /** 推送量（恒等于墙钟应推量，是"队列不漂"的唯一保证） */
  outputFrames: number
  padFrames: number
  ratio: number
  ratioUpdated: boolean
  reason?: 'idle' | 'queue-trim'
}

export const AUDIO_DEFAULTS = {
  /** 比例钳制：稳态只允许 ±2%（1.2% 的真实偏差足够覆盖） */
  ratioClamp: 0.02,
  /** 饥饿时允许更宽的钳制（±6%）：宁可轻微变调，也不要断续 */
  ratioClampStarved: 0.06,
  /** 每个 tick 的比例变化上限（≈1.2%/秒，人耳对缓慢滑移不敏感） */
  ratioSlewPerTick: 0.0002,
  /** 比例控制增益：误差 1 帧(16.7ms) 时 ≈ 0.0002 的比例变化 */
  ratioGain: 12,
  /** 死区（帧）：误差小于它就不动，避免在目标附近来回摆 */
  ratioDeadbandFrames: undefined,
  ringLimitVideoFrames: 10,
  queueTrimFactor: 4,
} as const

function ringLevelAfterDropHint(ringLevel: number, samplesPerFrame: number): number {
  const limit = samplesPerFrame * AUDIO_DEFAULTS.ringLimitVideoFrames
  return ringLevel > limit ? samplesPerFrame * 2 : ringLevel
}

export function planAudioTick(input: AudioTickInput): AudioTickPlan {
  const { dtMs, sampleRate, samplesPerFrame, targetQueueFrames } = input
  const ringLimit = samplesPerFrame * (input.ringLimitVideoFrames ?? AUDIO_DEFAULTS.ringLimitVideoFrames)
  const queueTrim = targetQueueFrames * (input.queueTrimFactor ?? AUDIO_DEFAULTS.queueTrimFactor)

  // ── 1) ratio 闭环（比例控制 + 死区 + 限速） ──
  //
  // 误差信号 = 环形缓冲水位与目标之差（直接反映"内容产出 vs 设备消费"的失配）。
  // 不要把"平均帧率估计"当作唯一依据：估计有偏差且收敛慢，实测会导致环形缓冲溢出后
  // 每秒丢 200+ 帧（听感=沙沙声）。
  //
  // 之所以要"死区 + 限速"而不是简单比例放大：误差在 tick 之间会抖动，
  // 若每个 tick 都大幅调整，ratio 会来回摆 → 听感就是"变调"(wobble)。
  const ringTarget = input.ringTargetFrames ?? samplesPerFrame * (input.ringTargetVideoFrames ?? 2)
  const starved = input.ringLevel < samplesPerFrame * 0.5
  const clamp = starved
    ? (input.ratioClampStarved ?? AUDIO_DEFAULTS.ratioClampStarved)
    : (input.ratioClamp ?? AUDIO_DEFAULTS.ratioClamp)
  // 死区至少 1.5 帧：环形缓冲天然会在"推入一整帧 / 消费半帧"之间振荡 ±1 帧，
  // 死区太小会让控制器对噪声发抖 → ratio 持续微调 → 听感是缓慢变调。
  const deadband = input.ratioDeadbandFrames ?? samplesPerFrame * 1.5
  const gain = input.ratioGain ?? AUDIO_DEFAULTS.ratioGain
  const slew = input.ratioSlewPerTick ?? AUDIO_DEFAULTS.ratioSlewPerTick

  let ratio = input.ratio
  let ratioUpdated = false
  const errorFrames = ringLevelAfterDropHint(input.ringLevel, samplesPerFrame) - ringTarget
  if (Math.abs(errorFrames) > deadband) {
    // 符号：ratio 变小 → 每个输出帧吃掉更多输入 → 缓冲下降
    const raw = -((errorFrames - Math.sign(errorFrames) * deadband) / sampleRate) * gain
    const delta = Math.max(-slew, Math.min(slew, raw))
    if (delta !== 0) {
      ratio = Math.min(1 + clamp, Math.max(1 - clamp, ratio + delta))
      ratioUpdated = true
    }
  }

  // ── 2) 环形缓冲积压：小步丢弃回 2 帧 ──
  let ringDrop = 0
  let ringLevel = input.ringLevel
  if (ringLevel > ringLimit) {
    ringDrop = Math.round(ringLevel - samplesPerFrame * 2)
    ringLevel = Math.max(0, ringLevel - ringDrop)
  }

  // ── 3) 队列严重超标：一次性修剪（启动/恢复后的历史积压） ──
  if (input.queueFrames > queueTrim) {
    return {
      framesDue: input.framesDue,
      ringDrop,
      queueSkip: Math.round(input.queueFrames - targetQueueFrames),
      inputFrames: 0,
      outputFrames: 0,
      padFrames: 0,
      ratio,
      ratioUpdated,
      reason: 'queue-trim',
    }
  }

  // ── 4) 本 tick 应推送的输出量（墙钟） ──
  const framesDue = input.framesDue + (sampleRate * dtMs) / 1000
  const due = Math.floor(framesDue)
  if (due <= 0) {
    return {
      framesDue,
      ringDrop,
      queueSkip: 0,
      inputFrames: 0,
      outputFrames: 0,
      padFrames: 0,
      ratio,
      ratioUpdated,
      reason: 'idle',
    }
  }

  const inputNeeded = Math.max(1, Math.round(due / ratio))
  const inputFrames = Math.min(inputNeeded, ringLevel)
  const produced = Math.round(inputFrames * ratio)
  const padFrames = Math.max(0, due - produced)

  return {
    framesDue: framesDue - due,
    ringDrop,
    queueSkip: 0,
    inputFrames,
    outputFrames: due,
    padFrames,
    ratio,
    ratioUpdated,
  }
}
