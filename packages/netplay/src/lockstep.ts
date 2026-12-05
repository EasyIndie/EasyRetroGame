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

import { INPUT_REDUNDANCY } from '@erg/protocol'

export type Slot = 0 | 1

export const DEFAULT_INPUT_DELAY = 4
export const MIN_INPUT_DELAY = 2
export const MAX_INPUT_DELAY = 12

export interface LockstepOptions {
  localSlot: Slot
  players: 1 | 2
  /**
   * 观战者：不产生输入，只消费两个玩家发来的输入。
   *
   * 观战者必须**逐帧**跑同一份内核，否则画面会和玩家跑偏（我们是锁步，不是视频流）。
   * 因此它需要两个槽位的输入都到齐才推进 —— 这正是"和玩家同一帧"的定义。
   */
  spectator?: boolean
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
  /** 观战者模式：按槽位分开存两个玩家的输入（玩家模式只用其中一个） */
  private readonly spectatorInputs: [Map<number, number>, Map<number, number>] = [new Map(), new Map()]
  readonly spectator: boolean
  /**
   * 下一个"尚未采样"的帧号。
   *
   * 关键不变量：**每个帧的本地输入只能写一次，绝不覆写**。
   * 早期实现允许在等待对端时反复采样同一个未来帧并覆盖，
   * 而那段输入可能已经发给对端、甚至已被对端消费 → 两边用不同输入跑同一帧 → desync
   * （真机实测第 1979 帧开始连续不同步）。
   */
  private nextSampleFrame: number
  private readonly remoteInputs = new Map<number, number>()
  private readonly redundancy: number
  private readonly sendFn: LockstepOptions['send']

  private stallStreak = 0
  /** 最近一次采样的本地输入（用于覆盖"一次 tick 推进多帧"的补位） */
  private currentBits = 0
  /**
   * 已消费的本地输入历史（保留最近若干帧）。
   *
   * 为什么需要：双方可能短暂不同步前进（一方领先几帧就会先把某些帧"消费掉"）。
   * 落后的那一方仍需要这些帧的输入；如果只从 nextFrame 开始重发，就永远补不上 → 永久卡死。
   */
  private readonly history = new Map<number, number>()
  private static readonly HISTORY_FRAMES = 32
  /** 对端可提前发来的最大帧数（防御性上限：否则一个恶意包就能让 Map 无限增长） */
  private static readonly FUTURE_WINDOW_FRAMES = 600
  /** 单包最多吸收多少帧冗余（正常 3~22 帧；上限远高于实际，但不允许无上限） */
  private static readonly MAX_SAMPLES_PER_PACKET = 64
  private readonly stats: LockstepStats

  constructor(options: LockstepOptions) {
    if (options.inputDelay < MIN_INPUT_DELAY || options.inputDelay > MAX_INPUT_DELAY) {
      throw new RangeError(`inputDelay 必须在 ${MIN_INPUT_DELAY}..${MAX_INPUT_DELAY} 之间`)
    }
    this.localSlot = options.localSlot
    this.players = options.players
    this.spectator = options.spectator === true
    this.inputDelay = options.inputDelay
    this.nextFrame = options.startFrame ?? 0
    this.redundancy = options.redundancy ?? INPUT_REDUNDANCY
    this.nextSampleFrame = this.nextFrame + this.inputDelay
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
    // 观战者没有"自己的输入"要预填，也不需要广播（起跑对齐由两个玩家的包自然完成）
    if (!this.spectator) this.prefill()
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
    // 预填已覆盖 [start, start+delay)，后续从 start+delay 开始采样
    this.nextSampleFrame = this.nextFrame + this.inputDelay
    this.sendFn({ frame: samples[samples.length - 1]?.[0] ?? this.nextFrame, slot: this.localSlot, samples })
  }

  /** 当前是否在等待对端输入（UI 用来显示"等待对方…"） */
  get waiting(): boolean {
    if (this.spectator) {
      return !this.spectatorInputs[0].has(this.nextFrame) || !this.spectatorInputs[1].has(this.nextFrame)
    }
    return this.players === 2 && !this.remoteInputs.has(this.nextFrame)
  }

  get statsSnapshot(): Readonly<LockstepStats> {
    return this.stats
  }

  get frame(): number {
    return this.nextFrame
  }

  /**
   * 下一次采样会被消费的帧号。
   *
   * 连发（autofire）在本地采样时应用，节奏必须由这个帧号决定：
   * 用"当前墙钟"或"本地计数器"都会让两端节奏漂移，
   * 而用帧号则纯确定（回放/联机都一致）。
   */
  get sampleFrame(): number {
    return this.nextSampleFrame
  }

  /**
   * 采样本地输入（每个本地帧调用一次）。
   * 输入会被排到 `nextFrame + inputDelay` 生效，并立刻广播。
   */
  sampleLocalInput(bits: number): void {
    // 观战者没有自己的输入：不采样、也不发送（发送只会让玩家端多收一份无主输入）
    if (this.spectator) return
    this.currentBits = bits >>> 0
    const target = this.nextFrame + this.inputDelay
    // 已经预取到 target 及以后：说明本轮没有新帧要采样（重复调用），直接返回。
    // 这保证"每帧输入只写一次"，不会出现"先发出去、随后又被改写"的分叉。
    if (this.nextSampleFrame > target) return

    const frame = this.nextSampleFrame
    this.ownInputs.set(frame, this.currentBits)
    this.nextSampleFrame += 1

    const samples: Array<[number, number]> = []
    for (let offset = Math.max(0, this.redundancy - 1); offset >= 0; offset -= 1) {
      const candidate = frame - offset
      const value = this.ownInputs.get(candidate)
      if (value !== undefined) samples.push([candidate, value])
    }
    this.sendFn({ frame, slot: this.localSlot, samples })
  }

  /** 收到对端输入包（已解码）。冗余帧会被逐条吸收，过期帧忽略。 */
  receiveInput(packet: { frame: number; slot: Slot; samples: Array<[number, number]> }): void {
    // 引擎也会被单测/未来传输直接调用：不能假设协议层已经校验过
    if (packet.slot !== 0 && packet.slot !== 1) return
    if (!Array.isArray(packet.samples)) return
    const limit = this.nextFrame + LockstepEngine.FUTURE_WINDOW_FRAMES
    let absorbed = 0
    if (this.spectator) {
      // 观战者收两个人的输入：**不能**按 localSlot 丢掉任何一方
      const target = this.spectatorInputs[packet.slot]
      for (const [frame, bits] of packet.samples) {
        if (absorbed >= LockstepEngine.MAX_SAMPLES_PER_PACKET) break
        absorbed += 1
        if (!Number.isInteger(frame) || frame < this.nextFrame || frame > limit) {
          this.stats.stalePackets += 1
          continue
        }
        if (!target.has(frame)) target.set(frame, bits >>> 0)
      }
      return
    }
    if (packet.slot === this.localSlot) return // 自己的回声，忽略
    for (const [frame, bits] of packet.samples) {
      if (absorbed >= LockstepEngine.MAX_SAMPLES_PER_PACKET) break
      absorbed += 1
      if (!Number.isInteger(frame) || frame < this.nextFrame || frame > limit) {
        this.stats.stalePackets += 1
        continue
      }
      if (!this.remoteInputs.has(frame)) this.remoteInputs.set(frame, bits >>> 0)
    }
  }

  private hasAllInputs(frame: number): boolean {
    if (this.spectator) return this.spectatorInputs[0].has(frame) && this.spectatorInputs[1].has(frame)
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
    if (this.spectator) {
      if (!this.hasAllInputs(frame)) {
        this.stallStreak += 1
        this.stats.stallTicks += 1
        this.stats.maxStallMs = Math.max(this.stats.maxStallMs, (this.stallStreak * 1000) / 60)
        return null
      }
      this.stallStreak = 0
      const bits: [number, number] = [
        this.spectatorInputs[0].get(frame) ?? 0,
        this.spectatorInputs[1].get(frame) ?? 0,
      ]
      this.spectatorInputs[0].delete(frame)
      this.spectatorInputs[1].delete(frame)
      this.nextFrame = frame + 1
      this.stats.simulatedFrames += 1
      return { frame, bits }
    }
    // 一次 tick 内可能连续推进多帧（例如起跑预填后一次补齐）。此时中间帧的本地输入
    // 没被单独采样过，若直接判定"缺输入"就会永久卡死 —— 这里用最近一次采样值补位。
    // 真实设备上每个模拟帧都会读取一次键盘状态，所以补位与真实行为一致。
    if (!this.ownInputs.has(frame)) {
      // 正常情况下不会发生（采样总是跑在推进前面）。
      // 若发生，**不能用 currentBits 补位**：那会让本帧输入在发出后被改写，
      // 对端可能已用旧值跑过 → desync。宁可等一帧。
      this.stallStreak += 1
      this.stats.stallTicks += 1
      this.stats.maxStallMs = Math.max(this.stats.maxStallMs, (this.stallStreak * 1000) / 60)
      this.resendWindow()
      return null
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
      const oldest = this.history.keys().next().value
      if (oldest !== undefined) this.history.delete(oldest)
    }
    this.remoteInputs.delete(frame)
    this.nextFrame = frame + 1
    this.stats.simulatedFrames += 1

    return { frame, bits }
  }

  /**
   * 跳转到指定帧并重新起跑（desync 重同步 / 断线追帧用）。
   *
   * 语义：把引擎重置成“从 frame 帧重新开始”的状态 —— 清空所有已采样/已收到的输入、
   * 清空历史、重置卡顿连续计数，并重新预填前 inputDelay 帧（与开局一致）。
   * 调用方负责把 emulator 的状态也对齐到同一帧（deserialize 快照）。
   */
  resyncTo(frame: number): void {
    if (!Number.isInteger(frame) || frame < 0) return
    this.nextFrame = frame
    this.ownInputs.clear()
    this.remoteInputs.clear()
    this.spectatorInputs[0].clear()
    this.spectatorInputs[1].clear()
    this.history.clear()
    this.stallStreak = 0
    if (!this.spectator) this.prefill()
  }

  /**
   * 重发自 nextFrame 起的一段本地输入（用于丢包自愈）。
   *
   * **第一次卡顿就立即重发**：旧实现要连续卡 4 次（约 67ms）才发，
   * 一个丢包会白白多停 4 帧，实测中继下表现为 100~300ms 的长停顿。
   * 之后每 4 次再补发一次，避免网络确实很差时把带宽打满。
   */
  private resendWindow(): void {
    if (this.stallStreak !== 1 && this.stallStreak % 4 !== 0) return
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

  /**
   * 运行中提高输入延迟（只增不减）。
   *
   * 增加延迟意味着"同一帧的输入要更早排进去"：这里把 nextSampleFrame 到
   * `nextFrame + newDelay` 之间缺的帧用当前输入一次性补齐并发出，避免下一 tick
   * 出现"某帧永远没被采样"的缺口。降低延迟无法撤回已经发出的未来输入，故不支持。
   *
   * 调用方必须在双方约定的同一帧调用（NetplaySession 的 pendingDelay 负责）。
   */
  applyInputDelay(delay: number): boolean {
    if (this.spectator) return false
    const next = Math.max(MIN_INPUT_DELAY, Math.min(MAX_INPUT_DELAY, Math.round(delay)))
    if (next <= this.inputDelay) return false

    const target = this.nextFrame + next
    const samples: Array<[number, number]> = []
    while (this.nextSampleFrame < target) {
      const frame = this.nextSampleFrame
      this.ownInputs.set(frame, this.currentBits)
      samples.push([frame, this.currentBits])
      this.nextSampleFrame += 1
    }

    this.inputDelay = next
    this.stats.inputDelay = next
    this.stats.oneWayFrames = Math.ceil(next / 2)
    if (samples.length > 0) {
      this.sendFn({ frame: samples[samples.length - 1]![0], slot: this.localSlot, samples })
    }
    return true
  }

  /**
   * 运行时调整延迟。
   *
   * ⚠️ 不要直接调用：改变延迟会改变"下一帧输入排到哪一帧"，两侧若不在同一帧切换，
   * 就会出现"某帧没有输入/输入被改写"→ desync（真机实测过）。
   * 运行中自适应请走 `applyInputDelay` + NetplaySession 的同帧协调。
   */
  setInputDelay(delay: number): void {
    const clamped = Math.max(MIN_INPUT_DELAY, Math.min(MAX_INPUT_DELAY, Math.round(delay)))
    if (clamped === this.inputDelay) return
    this.inputDelay = clamped
    this.stats.inputDelay = clamped
    this.stats.oneWayFrames = Math.ceil(clamped / 2)
  }

  /** 延迟只能在本帧尚未被任何一方消费时切换（协调切换用） */
  canChangeDelayAt(frame: number): boolean {
    return frame >= this.nextSampleFrame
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
