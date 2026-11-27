/**
 * 确定性帧同步引擎（delay-based lockstep）。
 *
 * 模型（ADR 0002）：
 *   - 每个本地帧，采样自己的输入，并**排到 `frame + inputDelay` 使用**；
 *   - 立即把排好的输入发给对端（带最近 N 帧冗余，抗丢包/乱序）；
 *   - 只有当"本帧所需的所有玩家输入都到齐"时，才推进这一帧；
 *   - 永不猜测缺失输入（猜错就会 desync，比卡一帧更糟）。
 *
 * 纯逻辑、无传输依赖：`send()` 由调用方注入，便于用仿真网络测试 9000 帧不 desync。
 */

export type Slot = 0 | 1

export const DEFAULT_INPUT_DELAY = 4
export const MIN_INPUT_DELAY = 2
export const MAX_INPUT_DELAY = 12

export interface LockstepOptions {
  localSlot: Slot
  players: 1 | 2
  /** 输入延迟（帧）：本地输入要等这么多帧才生效，用来覆盖单程网络延迟 */
  inputDelay: number
  startFrame?: number
  /** 每包附带宽余帧数 */
  redundancy?: number
  /** 发送回调（由传输层实现） */
  send(payload: { frame: number; slot: Slot; samples: Array<[number, number]> }): void
}

export interface FrameInputs {
  frame: number
  /** 每个槽位的按键位掩码；单人时 slot1 恒为 0 */
  bits: [number, number]
}

export interface LockstepStats {
  /** 已推进的帧数 */
  simulatedFrames: number
  /** 因缺输入而空转的 tick 数（卡顿来源） */
  stallTicks: number
  /** 最长连续空转（毫秒，按 60fps 估算） */
  maxStallMs: number
  /** 收到的重复/过期输入包数（丢包补偿的副作用，正常现象） */
  stalePackets: number
  /** 实际生效的输入延迟（帧） */
  inputDelay: number
  /** 估算的单程延迟（帧），由启动握手时协商 */
  oneWayFrames: number
  /** 因卡顿而重发输入窗口的次数（网络差时的自愈行为） */
  resends: number
}

export class LockstepEngine {
  readonly localSlot: Slot
  readonly players: 1 | 2
  inputDelay: number

  private nextFrame: number
  private readonly ownInputs = new Map<number, number>()
  private readonly remoteInputs = new Map<number, number>()
  private readonly redundancy: number
  private readonly sendFn: LockstepOptions['send']

  private stallStreak = 0
  /** 最近一次采样的本地输入（用于覆盖"一次 tick 推进多帧"的补位） */
  private currentBits = 0
  /** 因补位而自动填充的帧数（正常情况下应接近 0） */
  private autoFilled = 0
  /**
   * 已消费的本地输入历史（保留最近若干帧）。
   *
   * 为什么需要：双方可能短暂不同步前进（一方领先几帧就会先把某些帧"消费掉"）。
   * 落后的那一方仍需要这些帧的输入；如果只从 nextFrame 开始重发，就永远补不上 → 永久卡死。
   */
  private readonly history = new Map<number, number>()
  private static readonly HISTORY_FRAMES = 32
  private readonly stats: LockstepStats

  constructor(options: LockstepOptions) {
    if (options.inputDelay < MIN_INPUT_DELAY || options.inputDelay > MAX_INPUT_DELAY) {
      throw new RangeError(`inputDelay 必须在 ${MIN_INPUT_DELAY}..${MAX_INPUT_DELAY} 之间`)
    }
    this.localSlot = options.localSlot
    this.players = options.players
    this.inputDelay = options.inputDelay
    this.nextFrame = options.startFrame ?? 0
    this.redundancy = options.redundancy ?? 3
    this.sendFn = options.send
    this.stats = {
      simulatedFrames: 0,
      stallTicks: 0,
      maxStallMs: 0,
      stalePackets: 0,
      inputDelay: options.inputDelay,
      oneWayFrames: Math.ceil(options.inputDelay / 2),
      resends: 0,
    }
    this.prefill()
  }

  /**
   * 起跑对齐：把前 `inputDelay` 帧的输入预填为 0 并广播。
   * 不做这一步的话，双方都会等对端"还没排到的帧"，起跑必然死锁。
   */
  private prefill(): void {
    const samples: Array<[number, number]> = []
    for (let offset = 0; offset < this.inputDelay; offset += 1) {
      const frame = this.nextFrame + offset
      this.ownInputs.set(frame, 0)
      samples.push([frame, 0])
    }
    this.sendFn({ frame: samples[samples.length - 1]?.[0] ?? this.nextFrame, slot: this.localSlot, samples })
  }

  /** 当前是否在等待对端输入（UI 用来显示"等待对方…"） */
  get waiting(): boolean {
    return this.players === 2 && !this.remoteInputs.has(this.nextFrame)
  }

  get statsSnapshot(): Readonly<LockstepStats> {
    return this.stats
  }

  get frame(): number {
    return this.nextFrame
  }

  /**
   * 采样本地输入（每个本地帧调用一次）。
   * 输入会被排到 `nextFrame + inputDelay` 生效，并立刻广播。
   */
  sampleLocalInput(bits: number): void {
    this.currentBits = bits >>> 0
    const target = this.nextFrame + this.inputDelay
    // 同一帧重复采样时以最后一次为准（追帧时可能出现）
    this.ownInputs.set(target, bits >>> 0)

    const samples: Array<[number, number]> = []
    for (let offset = Math.max(0, this.redundancy - 1); offset >= 0; offset -= 1) {
      const frame = target - offset
      const value = this.ownInputs.get(frame)
      if (value !== undefined) samples.push([frame, value])
    }
    this.sendFn({ frame: target, slot: this.localSlot, samples })
  }

  /** 收到对端输入包（已解码）。冗余帧会被逐条吸收，过期帧忽略。 */
  receiveInput(packet: { frame: number; slot: Slot; samples: Array<[number, number]> }): void {
    if (packet.slot === this.localSlot) return // 自己的回声，忽略
    for (const [frame, bits] of packet.samples) {
      if (frame < this.nextFrame) {
        this.stats.stalePackets += 1
        continue
      }
      if (!this.remoteInputs.has(frame)) this.remoteInputs.set(frame, bits >>> 0)
    }
  }

  private hasAllInputs(frame: number): boolean {
    if (!this.ownInputs.has(frame)) return false
    if (this.players === 1) return true
    return this.remoteInputs.has(frame)
  }

  /**
   * 推进一帧。返回该帧的输入；若输入未齐返回 null（调用方应渲染上一帧）。
   * 每次调用最多推进一帧，调用方自行循环（便于插入渲染/音频节流）。
   */
  tryAdvance(): FrameInputs | null {
    const frame = this.nextFrame
    // 一次 tick 内可能连续推进多帧（例如起跑预填后一次补齐）。此时中间帧的本地输入
    // 没被单独采样过，若直接判定"缺输入"就会永久卡死 —— 这里用最近一次采样值补位。
    // 真实设备上每个模拟帧都会读取一次键盘状态，所以补位与真实行为一致。
    if (!this.ownInputs.has(frame)) {
      // 补位的同时必须把这一帧发出去，否则对端永远等不到它（曾经因此死锁在起跑后第 3 帧）
      this.ownInputs.set(frame, this.currentBits)
      this.autoFilled += 1
      this.sendFn({ frame, slot: this.localSlot, samples: [[frame, this.currentBits]] })
    }
    if (!this.hasAllInputs(frame)) {
      this.stallStreak += 1
      this.stats.stallTicks += 1
      this.stats.maxStallMs = Math.max(this.stats.maxStallMs, (this.stallStreak * 1000) / 60)
      // 卡住时重发一小段输入窗口：如果对端要的那帧恰好丢包了，
      // 只靠"下一个包的冗余"可能要等很久（甚至永远等不到），必须主动补发。
      this.resendWindow()
      return null
    }
    this.stallStreak = 0

    const local = this.ownInputs.get(frame) ?? 0
    const remote = this.remoteInputs.get(frame) ?? 0
    const bits: [number, number] = this.localSlot === 0 ? [local, remote] : [remote, local]

    // 已消费的本地输入进历史（供对端补发），再清理当前队列避免内存增长
    this.ownInputs.delete(frame)
    this.history.set(frame, local)
    if (this.history.size > LockstepEngine.HISTORY_FRAMES) {
      const oldest = Math.min(...this.history.keys())
      this.history.delete(oldest)
    }
    this.remoteInputs.delete(frame)
    this.nextFrame = frame + 1
    this.stats.simulatedFrames += 1

    return { frame, bits }
  }

  /** 自动补位的帧数（诊断用；持续增长说明调用方没有逐帧采样） */
  get autoFilledFrames(): number {
    return this.autoFilled
  }

  /**
   * 重发自 nextFrame 起的一段本地输入（用于丢包自愈）。
   * 每 4 次卡顿才发一次，避免在网络确实很差时把带宽打满。
   */
  private resendWindow(): void {
    if (this.stallStreak % 4 !== 0) return
    const samples: Array<[number, number]> = []
    // 从"历史 + 待用"里覆盖 [nextFrame - 12, nextFrame + 2·redundancy]，兼顾落后与领先两种情况
    for (let frame = this.nextFrame - 12; frame < this.nextFrame + this.redundancy * 2; frame += 1) {
      const value = this.ownInputs.get(frame) ?? this.history.get(frame)
      if (value !== undefined) samples.push([frame, value])
    }
    if (samples.length === 0) return
    this.stats.resends += 1
    this.sendFn({ frame: samples[samples.length - 1]![0], slot: this.localSlot, samples })
  }

  /** 本地已排队但尚未消费的最大帧号（调试/指标用） */
  get bufferedFrames(): number {
    let max = this.nextFrame
    for (const frame of this.ownInputs.keys()) max = Math.max(max, frame)
    for (const frame of this.remoteInputs.keys()) max = Math.max(max, frame)
    return max - this.nextFrame
  }

  /** 运行时调整延迟（RTT 变化时由上层调用；下一帧生效） */
  setInputDelay(delay: number): void {
    const clamped = Math.max(MIN_INPUT_DELAY, Math.min(MAX_INPUT_DELAY, Math.round(delay)))
    this.inputDelay = clamped
    this.stats.inputDelay = clamped
    this.stats.oneWayFrames = Math.ceil(clamped / 2)
  }
}

/**
 * 依据 RTT 与抖动估算输入延迟（帧）。
 *
 * D = clamp(ceil((RTT/2 + 2σ) / frameMs), 2, 12)
 * 取 2σ 是因为决定卡顿的是抖动尾部而不是均值。
 */
export function recommendInputDelay(options: { rttMs: number; jitterMs?: number; frameMs?: number }): number {
  const frameMs = options.frameMs ?? 1000 / 60
  const jitter = options.jitterMs ?? 0
  const raw = Math.ceil((options.rttMs / 2 + 2 * jitter) / frameMs)
  return Math.max(MIN_INPUT_DELAY, Math.min(MAX_INPUT_DELAY, raw))
}

/**
 * 状态摘要比较（desync 检测）。
 * 只在同一帧、双方都上报后才比较；返回 true 表示一致。
 */
export function sameHash(localHash: string | undefined, remoteHash: string | undefined): boolean {
  if (!localHash || !remoteHash) return true // 数据不全时不误报
  return localHash === remoteHash
}
