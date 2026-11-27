/**
 * 联机会话：把「内核 + 锁步引擎 + 传输 + desync 检测」接在一起。
 *
 * 设计原则：
 *  - 只依赖 `Emulator` 契约与 `Transport` 抽象，因此在 Node 里可以用 mock 内核 + loopback 传输
 *    完整测试（不需要浏览器、不需要真网络）。
 *  - 每 `hashInterval` 帧比较一次状态摘要（帧缓冲 + 音频 + 存档的 SHA-256），
 *    不一致就上报 desync —— MVP 的处理是"暂停并提示"，不做自动回滚。
 *  - 会话自己不跑循环：由调用方在每个 tick 调用 `pump()`，便于与渲染节拍对齐。
 */
import { createHash } from 'node:crypto'
import type { Emulator } from '@erg/emulator-core'
import { PROTOCOL_VERSION, type InputMessage, type SignalPayload, decode, encode } from '@erg/protocol'
import type { Transport } from '@erg/protocol'
import {
  LockstepEngine,
  MAX_INPUT_DELAY,
  MIN_INPUT_DELAY,
  recommendInputDelay,
  type Slot,
} from './lockstep.ts'

export interface NetplaySessionOptions {
  emulator: Emulator
  transport: Transport
  localSlot: Slot
  players: 1 | 2
  coreBuildId: string
  /** 每多少帧比较一次状态摘要 */
  hashInterval?: number
  /** 初始输入延迟（帧）；不传则用默认值 */
  inputDelay?: number
  /** 本地采样输入（返回当前按键位掩码） */
  readInput(): number
  onDesync?(info: { frame: number; localHash: string; remoteHash: string }): void
  onRemoteBye?(reason: string): void
}

export interface NetplaySnapshot {
  frame: number
  fps: number
  inputDelay: number
  /** 对端输入是否已到齐（false 时画面会停在上一帧） */
  waiting: boolean
  /** 因缺输入空转的比例 0..1（越大越卡） */
  stallRatio: number
  desyncs: number
  resends: number
  /** 已收到/发出的状态摘要数量 */
  hashesSent: number
  hashesReceived: number
  /** 估算 RTT（毫秒，基于摘要包往返） */
  rttMs: number
}

export class NetplaySession {
  readonly engine: LockstepEngine
  private readonly emulator: Emulator
  private readonly transport: Transport
  private readonly hashInterval: number
  private readonly onDesync?: NetplaySessionOptions['onDesync']
  private readonly onRemoteBye?: NetplaySessionOptions['onRemoteBye']
  private readonly readInput: () => number

  private localHashes = new Map<number, string>()
  private remoteHashes = new Map<number, string>()
  private desyncs = 0
  private hashesSent = 0
  private hashesReceived = 0
  private lastHashFrame = -1
  private disposed = false
  private readonly startedAt = Date.now()
  private framesRun = 0
  private rttMs = 0
  private pingAt = 0
  private lastPingAt = 0

  constructor(options: NetplaySessionOptions) {
    this.emulator = options.emulator
    this.transport = options.transport
    this.hashInterval = options.hashInterval ?? 60
    this.onDesync = options.onDesync
    this.onRemoteBye = options.onRemoteBye
    this.readInput = options.readInput

    const inputDelay = Math.max(
      MIN_INPUT_DELAY,
      Math.min(MAX_INPUT_DELAY, options.inputDelay ?? recommendInputDelay({ rttMs: 80 })),
    )

    this.engine = new LockstepEngine({
      localSlot: options.localSlot,
      players: options.players,
      inputDelay,
      send: (packet) => {
        const message: InputMessage = {
          t: 'input',
          v: PROTOCOL_VERSION,
          frame: packet.frame,
          slot: packet.slot,
          samples: packet.samples,
        }
        this.transport.send(encode(message))
      },
    })

    this.transport.onMessage((raw) => this.handleMessage(raw))
  }

  private handleMessage(raw: string): void {
    if (this.disposed) return
    let message
    try {
      message = decode(raw)
    } catch {
      return // 非法消息直接忽略（不因对端异常而崩溃）
    }

    switch (message.t) {
      case 'input':
        this.engine.receiveInput(message)
        return
      case 'hash': {
        this.hashesReceived += 1
        this.remoteHashes.set(message.frame, message.hash)
        this.compareHash(message.frame)
        return
      }
      case 'bye':
        this.onRemoteBye?.(message.reason)
        return
      case 'pong':
        this.rttMs = Math.max(0, Date.now() - message.at)
        return
      case 'pause':
        // MVP：对端暂停时本地也停（避免一方独自推进导致 desync）
        this.paused = true
        return
      case 'resume':
        this.paused = false
        return
      default:
        return
    }
  }

  private paused = false

  /** 本地暂停/恢复（会通知对端） */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return
    this.paused = paused
    this.transport.send(
      encode({
        t: paused ? 'pause' : 'resume',
        v: PROTOCOL_VERSION,
        peerId: 'local',
        frame: this.engine.frame,
      }),
    )
  }

  get isPaused(): boolean {
    return this.paused
  }

  /** 状态摘要：帧缓冲 + 音频 + 存档的复合哈希（用于 desync 检测） */
  computeStateHash(): string {
    const hash = createHash('sha256')
    const frame = this.emulator.copyFrame()
    hash.update(frame)
    hash.update(this.emulator.serialize())
    return hash.digest('hex')
  }

  private compareHash(frame: number): void {
    const local = this.localHashes.get(frame)
    const remote = this.remoteHashes.get(frame)
    if (!local || !remote) return
    if (local === remote) return
    this.desyncs += 1
    this.onDesync?.({ frame, localHash: local, remoteHash: remote })
  }

  private publishHash(frame: number): void {
    const hash = this.computeStateHash()
    this.localHashes.set(frame, hash)
    // 只保留最近若干帧的摘要，避免内存增长
    if (this.localHashes.size > 64) {
      const oldest = Math.min(...this.localHashes.keys())
      this.localHashes.delete(oldest)
    }
    this.hashesSent += 1
    this.transport.send(encode({ t: 'hash', v: PROTOCOL_VERSION, frame, hash }))
    this.compareHash(frame)
  }

  /**
   * 推进一帧（由渲染节拍调用）。
   * 返回 false 表示本帧输入未齐（调用方应保持上一帧画面）。
   */
  pump(): boolean {
    if (this.disposed || this.paused) return false

    this.engine.sampleLocalInput(this.readInput())
    const step = this.engine.tryAdvance()
    if (!step) return false

    this.emulator.setInput(0, step.bits[0])
    this.emulator.setInput(1, step.bits[1])
    this.emulator.runFrame()
    this.framesRun += 1

    if (step.frame - this.lastHashFrame >= this.hashInterval) {
      this.lastHashFrame = step.frame
      this.publishHash(step.frame)
      this.maybePing()
    }
    return true
  }

  private maybePing(): void {
    const now = Date.now()
    if (now - this.lastPingAt < 1000) return
    this.lastPingAt = now
    this.pingAt = now
    this.transport.send(encode({ t: 'ping', v: PROTOCOL_VERSION, id: 1, at: now }))
  }

  /** 处理来自信令层的对端信令（WebRTC 需要）；loopback 实现里为空 */
  handleSignal?(payload: SignalPayload): void

  snapshot(): NetplaySnapshot {
    const stats = this.engine.statsSnapshot
    const elapsedSec = Math.max(0.001, (Date.now() - this.startedAt) / 1000)
    return {
      frame: this.engine.frame,
      fps: this.framesRun / elapsedSec,
      inputDelay: stats.inputDelay,
      waiting: this.engine.waiting,
      stallRatio:
        stats.simulatedFrames === 0 ? 0 : stats.stallTicks / (stats.stallTicks + stats.simulatedFrames),
      desyncs: this.desyncs,
      resends: stats.resends,
      hashesSent: this.hashesSent,
      hashesReceived: this.hashesReceived,
      rttMs: this.rttMs,
    }
  }

  dispose(): void {
    this.disposed = true
    this.transport.close()
  }
}

/** 供 UI 展示的中文状态文案 */
export function describeSession(snapshot: NetplaySnapshot): string {
  if (snapshot.desyncs > 0) return `已检测到不同步（${snapshot.desyncs} 次）`
  if (snapshot.waiting) return '等待对方输入…'
  if (snapshot.stallRatio > 0.2) return '网络不稳（频繁等待）'
  return '同步正常'
}
