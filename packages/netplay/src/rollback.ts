/**
 * 回滚网络引擎（rollback / GGPO 风格，task 040）。
 *
 * 与延迟锁步（lockstep）的根本区别：
 *   - 锁步：等双方输入都到齐才推进，永不猜测（输入延迟 = 单程网络延迟）。
 *   - 回滚：本地输入立即生效，对端输入用"最近已知值"预测，先推进；等真实输入到达后
 *     若与预测不符，就回到那一帧、恢复快照、用正确输入重新模拟。
 *
 * 于是输入延迟从"网络单程延迟"降到接近 0，代价是偶尔回滚（需要每帧存快照 + 快速恢复）。
 * 内核已具备 serialize/deserialize（实测 0.014ms / 0.010ms、状态 12.5KB），
 * 快照环形缓冲的成本可忽略。
 *
 * 纯逻辑 + emulator 注入，便于在 Node 里用 mock 内核 + 仿真网络测试回滚确定性。
 */
import type { Emulator } from '@erg/emulator-core'
import { INPUT_REDUNDANCY } from '@erg/protocol'
import type { Slot } from './lockstep.ts'

export interface RollbackOptions {
  localSlot: Slot
  players: 1 | 2
  /** 快照保留窗口（帧）：超过这个距离的真实输入到达也不再回滚（视为过期） */
  maxRollbackFrames?: number
  send(payload: { frame: number; slot: Slot; samples: Array<[number, number]> }): void
}

export interface RollbackStats {
  simulatedFrames: number
  /** 回滚发生的次数（预测错误被纠正） */
  rollbacks: number
  /** 因超出窗口被丢弃的迟到输入（网络极差时的自愈边界） */
  stalePackets: number
}

/** 默认回滚窗口：12 帧 ≈ 200ms，覆盖大多数跨城抖动；更大窗口内存也仍可忽略 */
const DEFAULT_MAX_ROLLBACK_FRAMES = 12

export class RollbackEngine {
  readonly localSlot: Slot
  readonly players: 1 | 2
  inputDelay = 0 // 回滚没有锁步意义上的输入延迟：本地输入立即生效

  private nextFrame = 0
  private readonly maxRollbackFrames: number
  private readonly sendFn: RollbackOptions['send']
  private readonly localInputs = new Map<number, number>()
  private readonly remoteInputs = new Map<number, number>()
  /** 实际应用到内核的输入（用于判断迟到输入是否与预测不符） */
  private readonly applied = new Map<number, [number, number]>()
  private readonly snapshots = new Map<number, Uint8Array>()
  private remoteLastKnown = 0
  private currentBits = 0
  private readonly stats: RollbackStats = {
    simulatedFrames: 0,
    rollbacks: 0,
    stalePackets: 0,
  }

  constructor(
    private readonly emulator: Emulator,
    options: RollbackOptions,
  ) {
    this.localSlot = options.localSlot
    this.players = options.players
    this.maxRollbackFrames = Math.max(1, options.maxRollbackFrames ?? DEFAULT_MAX_ROLLBACK_FRAMES)
    this.sendFn = options.send
  }

  get frame(): number {
    return this.nextFrame
  }

  get sampleFrame(): number {
    return this.nextFrame
  }

  /** 回滚永不"等待"对端输入：要么真值、要么预测值，总能推进 */
  get waiting(): boolean {
    return false
  }

  get statsSnapshot(): Readonly<RollbackStats> {
    return this.stats
  }

  /**
   * 采样本地输入并立刻广播（带最近 N 帧冗余抗丢包）。
   * 本地输入**立即排到当前帧**生效——这就是回滚把输入延迟降到接近 0 的关键。
   */
  sampleLocalInput(bits: number): void {
    this.currentBits = bits >>> 0
    this.localInputs.set(this.nextFrame, this.currentBits)
    const samples: Array<[number, number]> = []
    for (let offset = Math.max(0, INPUT_REDUNDANCY - 1); offset >= 0; offset -= 1) {
      const candidate = this.nextFrame - offset
      const value = this.localInputs.get(candidate)
      if (value !== undefined) samples.push([candidate, value])
    }
    this.sendFn({ frame: this.nextFrame, slot: this.localSlot, samples })
  }

  /**
   * 推进一帧：本地输入用真值，对端输入用"真值或预测值"，先跑再说。
   * 返回本帧应用的输入（供会话层做哈希/上报）。
   */
  step(): { frame: number; bits: [number, number] } {
    const frame = this.nextFrame
    const local = this.localInputs.get(frame) ?? this.currentBits
    const remote = this.remoteInputs.get(frame) ?? this.remoteLastKnown
    const bits: [number, number] = this.localSlot === 0 ? [local, remote] : [remote, local]

    // 先存快照再跑：这样任何时候都能回到本帧
    this.snapshots.set(frame, this.emulator.serialize())
    this.emulator.setInput(0, bits[0])
    this.emulator.setInput(1, bits[1])
    this.emulator.runFrame()
    this.applied.set(frame, bits)
    this.nextFrame = frame + 1
    this.stats.simulatedFrames += 1
    this.prune()
    return { frame, bits }
  }

  /** 收到对端输入（可能迟到）。与已应用的预测不符时触发回滚。 */
  receiveInput(packet: { frame: number; slot: Slot; samples: Array<[number, number]> }): void {
    if (packet.slot !== 0 && packet.slot !== 1) return
    // 自己的回声忽略（fanout 会把输入广播回发送者本人）
    if (packet.slot === this.localSlot) return
    if (!Array.isArray(packet.samples)) return
    for (const [frame, rawBits] of packet.samples) {
      if (!Number.isInteger(frame)) continue
      if (frame < this.nextFrame - this.maxRollbackFrames) {
        this.stats.stalePackets += 1
        continue
      }
      const bits = rawBits >>> 0
      this.remoteInputs.set(frame, bits)
      this.remoteLastKnown = bits
      const applied = this.applied.get(frame)
      if (!applied) continue
      const appliedRemote = this.localSlot === 0 ? applied[1] : applied[0]
      if (appliedRemote !== bits) this.rollbackTo(frame)
    }
  }

  /** 回到指定帧，恢复快照，用（修正后的）输入重新模拟到当前帧。 */
  private rollbackTo(frame: number): void {
    const snapshot = this.snapshots.get(frame)
    if (!snapshot) return
    this.emulator.deserialize(snapshot)
    for (let f = frame; f < this.nextFrame; f += 1) {
      const local = this.localInputs.get(f) ?? 0
      const remote = this.remoteInputs.get(f) ?? this.remoteLastKnown
      const bits: [number, number] = this.localSlot === 0 ? [local, remote] : [remote, local]
      this.emulator.setInput(0, bits[0])
      this.emulator.setInput(1, bits[1])
      this.emulator.runFrame()
      this.applied.set(f, bits)
    }
    this.stats.rollbacks += 1
  }

  /** 跳转到指定帧（desync 重同步 / 断线追帧），清空预测与快照历史。 */
  resyncTo(frame: number): void {
    if (!Number.isInteger(frame) || frame < 0) return
    this.nextFrame = frame
    this.localInputs.clear()
    this.remoteInputs.clear()
    this.applied.clear()
    this.snapshots.clear()
    this.remoteLastKnown = 0
  }

  private prune(): void {
    const cutoff = this.nextFrame - this.maxRollbackFrames
    for (const key of [...this.snapshots.keys()]) if (key < cutoff) this.snapshots.delete(key)
    for (const key of [...this.localInputs.keys()]) if (key < cutoff) this.localInputs.delete(key)
    for (const key of [...this.remoteInputs.keys()]) if (key < cutoff) this.remoteInputs.delete(key)
    for (const key of [...this.applied.keys()]) if (key < cutoff) this.applied.delete(key)
  }
}
