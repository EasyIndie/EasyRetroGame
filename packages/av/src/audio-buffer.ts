/**
 * 音频环形缓冲 + 漂移补偿 + 线性重采样。
 *
 * 为什么需要它：内核输出的采样率（48kHz）与浏览器实际消耗的速率永远有微小偏差
 * （设备时钟、AudioContext 调度）。不做补偿的话，10 分钟后会稳定表现为
 * "延迟越来越大"或"周期性爆音"。策略：
 *   1. 用环形缓冲吸收抖动，保持目标水位（默认 3 帧音频 ≈ 60ms）；
 *   2. 水位偏离目标时，把播放速率微调 ±0.2%（听觉阈值以下）；
 *   3. 真的空了就补静音并计数（HUD 可见），而不是让音频线程崩掉。
 */

export const MAX_RATE_CORRECTION = 0.002

export class AudioRingBuffer {
  /** 内部按立体声帧存储（每帧 2 个 int16） */
  private readonly buffer: Int16Array
  private readIndex = 0
  private writeIndex = 0
  private size = 0
  underruns = 0
  overflows = 0

  constructor(readonly capacityFrames: number) {
    if (!(capacityFrames > 0)) throw new RangeError('capacityFrames 必须 > 0')
    this.buffer = new Int16Array(capacityFrames * 2)
  }

  get level(): number {
    return this.size
  }

  get freeFrames(): number {
    return this.capacityFrames - this.size
  }

  /** 写入立体声交错样本，返回因溢出丢弃的帧数。 */
  write(chunk: Int16Array): number {
    const frames = Math.floor(chunk.length / 2)
    let dropped = 0
    for (let frame = 0; frame < frames; frame += 1) {
      if (this.size === this.capacityFrames) {
        // 溢出：丢最旧的（宁可丢旧数据，也不让延迟无限增长）
        this.readIndex = (this.readIndex + 1) % this.capacityFrames
        this.size -= 1
        this.overflows += 1
        dropped += 1
      }
      const left = chunk[frame * 2] ?? 0
      const right = chunk[frame * 2 + 1] ?? 0
      this.buffer[this.writeIndex * 2] = left
      this.buffer[this.writeIndex * 2 + 1] = right
      this.writeIndex = (this.writeIndex + 1) % this.capacityFrames
      this.size += 1
    }
    return dropped
  }

  /** 读取最多 `frames` 帧到 out（立体声交错），返回实际读取帧数。 */
  read(out: Int16Array, frames: number): number {
    const wanted = Math.min(frames, this.size)
    for (let frame = 0; frame < wanted; frame += 1) {
      out[frame * 2] = this.buffer[this.readIndex * 2] ?? 0
      out[frame * 2 + 1] = this.buffer[this.readIndex * 2 + 1] ?? 0
      this.readIndex = (this.readIndex + 1) % this.capacityFrames
    }
    this.size -= wanted
    if (wanted < frames) this.underruns += 1
    return wanted
  }

  /** 取出最多 maxFrames 帧（用于把启动前的积压一次性转交给音频播放器）。 */
  drain(maxFrames: number): Int16Array {
    const frames = Math.min(maxFrames, this.size)
    const out = new Int16Array(frames * 2)
    this.read(out, frames)
    return out
  }

  clear(): void {
    this.readIndex = 0
    this.writeIndex = 0
    this.size = 0
  }
}

/**
 * 队列水位 → **重采样比例**（输出帧数 / 输入帧数）。
 *
 * 方向很关键：队列偏高时必须**少产出**（ratio < 1），队列偏低时才多产出（ratio > 1）。
 * 早期版本把符号写反了（队列越高推得越多），结果队列爬到上限后每 50ms 丢一次音频，
 * 听感就是"声音一顿一顿地落后"。这个方向由 `audio-buffer.test.ts` 锁死。
 */
export function computeRateCorrection(levelFrames: number, targetFrames: number): number {
  if (!(targetFrames > 0)) throw new RangeError('targetFrames 必须 > 0')
  const error = (levelFrames - targetFrames) / targetFrames
  const clamped = Math.max(-1, Math.min(1, error))
  return 1 - clamped * MAX_RATE_CORRECTION
}

/**
 * 队列控制用的比例系数：队列高 → 明显减产，队列低 → 明显增产。
 * 用于替代"硬丢弃"，让延迟平滑收敛而不是周期性丢帧。
 */
export function queueControlRatio(levelFrames: number, targetFrames: number, maxRatio = 0.01): number {
  if (!(targetFrames > 0)) throw new RangeError('targetFrames 必须 > 0')
  const error = (levelFrames - targetFrames) / targetFrames
  const clamped = Math.max(-1, Math.min(1, error))
  return 1 - clamped * maxRatio
}

/**
 * 流式线性重采样器（有状态：跨块保持相位，避免块边界出现咔哒声）。
 * ratio = 输出采样数 / 输入采样数。
 */
export class StreamResampler {
  /** 上一块的最后一个样本（跨块插值用） */
  private prevLeft = 0
  private prevRight = 0
  /** 输入帧坐标系中的位置；可为负（表示落在上一块的末尾与当前块首之间） */
  private position = 0
  private started = false

  reset(): void {
    this.prevLeft = 0
    this.prevRight = 0
    this.position = 0
    this.started = false
  }

  /**
   * 处理一块立体声交错输入，返回重采样后的输出（立体声交错）。
   * ratio = 输出帧数 / 输入帧数（1 = 直通，2 = 加倍）。
   * 输出长度随 ratio 与跨块相位变化，调用方不应假设固定长度。
   */
  process(input: Int16Array, ratio: number): Int16Array {
    if (!(ratio > 0)) throw new RangeError('ratio 必须 > 0')
    const frames = Math.floor(input.length / 2)
    if (frames === 0) return new Int16Array(0)

    if (!this.started) {
      this.prevLeft = input[0] ?? 0
      this.prevRight = input[1] ?? 0
      this.started = true
      this.position = 0
    }

    const step = 1 / ratio
    const lastIndex = frames - 1
    // 直接写进 Int16Array：原来的 `number[] + push + Int16Array.from` 每次 pump
    // 都要增长一个几千项的 JS 数组（60 次/秒），是音频路径上最大的一笔 GC 开销。
    // +1 是浮点取整的保险位，最后按实际写入量截断。
    const capacity = Math.max(1, Math.ceil((frames - this.position) / step) + 1)
    const out = new Int16Array(capacity * 2)
    let written = 0

    while (this.position < frames) {
      const index = Math.floor(this.position)
      const frac = this.position - index
      // index < 0 只可能出现在跨块的第一帧：用上一块最后一个样本插值
      const leftBase = index < 0 ? this.prevLeft : (input[Math.min(index, lastIndex) * 2] ?? 0)
      const leftNext = index + 1 < 0 ? this.prevLeft : (input[Math.min(index + 1, lastIndex) * 2] ?? 0)
      const rightBase = index < 0 ? this.prevRight : (input[Math.min(index, lastIndex) * 2 + 1] ?? 0)
      const rightNext = index + 1 < 0 ? this.prevRight : (input[Math.min(index + 1, lastIndex) * 2 + 1] ?? 0)
      out[written * 2] = Math.round(leftBase * (1 - frac) + leftNext * frac)
      out[written * 2 + 1] = Math.round(rightBase * (1 - frac) + rightNext * frac)
      written += 1
      this.position += step
    }

    this.prevLeft = input[lastIndex * 2] ?? this.prevLeft
    this.prevRight = input[lastIndex * 2 + 1] ?? this.prevRight
    this.position -= frames
    return written * 2 === out.length ? out : out.subarray(0, written * 2)
  }
}

/**
 * int16 立体声 → 浮点（-1..1）。
 *
 * 必须有独立缓冲区：直接把 `Float32Array` 的 buffer 放进 postMessage 的 transfer list
 * 会导致内部 scratch 被 detach，之后写入静默失败 → **表现为"没有声音"且没有任何报错**。
 */
export function int16ToFloat32(samples: Int16Array, into?: Float32Array): Float32Array {
  const out =
    into && into.length >= samples.length
      ? into.subarray(0, samples.length)
      : new Float32Array(samples.length)
  for (let index = 0; index < samples.length; index += 1) {
    out[index] = (samples[index] ?? 0) / 32768
  }
  return out
}

/**
 * 把重采样结果补齐到目标长度（不足补静音）。
 *
 * 为什么必须补：worklet 队列的水位只有在"每次推送量 == 设备消费量"时才恒定。
 * 内核产出的音频短于墙钟所需时（模拟变慢/追帧不均），如果不补静音，
 * 推送量就会持续小于消费量 → 队列一路下滑 → 连续欠载（听感是"咔哒/断续"）。
 */
export function padWithSilence(samples: Float32Array, targetFrames: number): Float32Array {
  const targetSamples = Math.max(0, Math.floor(targetFrames) * 2)
  if (samples.length >= targetSamples)
    return samples.length === targetSamples ? samples : samples.subarray(0, targetSamples)
  const padded = new Float32Array(targetSamples)
  padded.set(samples, 0)
  return padded
}
