/**
 * 固定步长帧时钟。
 *
 * 核心原则（AGENTS.md 代码边界）：模拟逻辑只由"经过的真实时间"驱动，
 * **绝不用 rAF 的 delta 直接当作一帧**。显示器 60.000Hz 而 NES 是 60.0988Hz，
 * 二者天然不同步；用累加器把时间差吃掉，才能既不掉帧也不越跑越偏。
 */
export interface FrameClockOptions {
  /** 内核上报的帧率（QuickNES 实测 60），不要硬编码硬件理论值 */
  fps: number
  /** 单次 tick 最多补多少帧；用于标签页切回来后的追帧上限，避免"死亡螺旋" */
  maxCatchUpFrames?: number
}

export class FrameClock {
  readonly frameMs: number
  private readonly maxCatchUpFrames: number
  private accumulatorMs = 0
  private lastNowMs: number | null = null
  /** 因追帧上限被丢弃的帧数（用于 HUD 与性能门禁） */
  droppedFrames = 0
  /** 已推进的帧总数 */
  frames = 0

  constructor(options: FrameClockOptions) {
    if (!(options.fps > 0)) throw new RangeError('fps 必须 > 0')
    this.frameMs = 1000 / options.fps
    this.maxCatchUpFrames = options.maxCatchUpFrames ?? 4
  }

  /** 丢弃历史时刻，下一次 advance 作为新的起点（用于暂停/恢复）。 */
  reset(nowMs?: number): void {
    this.accumulatorMs = 0
    this.lastNowMs = nowMs ?? null
  }

  /** 返回本次 tick 应推进的帧数（0..maxCatchUpFrames）。 */
  advance(nowMs: number): number {
    if (this.lastNowMs === null) {
      this.lastNowMs = nowMs
      return 0
    }
    const deltaMs = nowMs - this.lastNowMs
    this.lastNowMs = nowMs
    if (deltaMs <= 0) return 0

    this.accumulatorMs += deltaMs
    // 1e-6ms 容差：避免 16.666666666666668 与 16.666666666666668 的浮点比较导致少一帧
    let frames = Math.floor((this.accumulatorMs + 1e-6) / this.frameMs)
    if (frames <= 0) return 0

    if (frames > this.maxCatchUpFrames) {
      this.droppedFrames += frames - this.maxCatchUpFrames
      frames = this.maxCatchUpFrames
      this.accumulatorMs = 0
    } else {
      this.accumulatorMs -= frames * this.frameMs
    }

    this.frames += frames
    return frames
  }

  /**
   * 把调用方没有消费掉的帧时间退回累加器。
   *
   * 锁步联机里 `advance()` 会先把经过的时间算成预算，但本 tick 可能因为
   * 等对端输入一帧都推不动。如果不退回，这段等待就永久丢掉了：
   * 实测中继 7% 卡顿会让实际速度掉到约 56fps，画面一顿一顿。
   * 退回后下一次 tick 会在 `maxCatchUpFrames` 内补上，平均速度仍由墙钟决定。
   */
  restoreFrames(frames: number): void {
    if (!Number.isFinite(frames) || frames <= 0) return
    this.accumulatorMs += frames * this.frameMs
  }

  /** 当前累计但不足一帧的时间（毫秒），用于渲染插值或诊断。 */
  get pendingMs(): number {
    return this.accumulatorMs
  }
}
