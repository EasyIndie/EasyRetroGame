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
import type { Emulator } from '@erg/emulator-core'
import { sha256HexOf } from '@erg/hash'
import { PROTOCOL_VERSION, type InputMessage, type Message, decode, encode } from '@erg/protocol'
import type { Transport } from '@erg/protocol'
import {
  LockstepEngine,
  MAX_INPUT_DELAY,
  MIN_INPUT_DELAY,
  recommendInputDelay,
  type LockstepStats,
  type Slot,
} from './lockstep.ts'
import { RollbackEngine, type RollbackStats } from './rollback.ts'

/**
 * `pause` 消息没有单独的 reason 字段（避免为一条 UI 文案升协议版本）。
 * `peerId` 在 pause/resume 里只是发送者标记，双方都没有手动暂停；
 * 因此用保留值 `background` 表示“页面隐藏/浏览器切后台”，其余值按手动暂停处理。
 */
const BACKGROUND_PAUSE_PEER_ID = 'background'

export interface NetplaySessionOptions {
  emulator: Emulator
  transport: Transport
  localSlot: Slot
  players: 1 | 2
  coreBuildId: string
  /** 每多少帧比较一次状态摘要 */
  hashInterval?: number
  /** 启动时已知的 RTT（毫秒，来自信令层测量） */
  initialRttMs?: number
  /** 初始输入延迟（帧）；不传则用默认值 */
  inputDelay?: number
  /**
   * 恢复/重连时的起始帧号（默认 0）。
   *
   * 调用方负责把 emulator 恢复成同一帧的状态（deserialize 快照）；引擎从该帧继续，
   * 并像开局一样预填 `inputDelay` 帧输入，避免从半路恢复时缺输入卡死。
   */
  startFrame?: number
  /**
   * 是否允许运行中自适应提高输入延迟（只增不减）。
   * 只应由房主开启；其它端通过 delay 消息跟随。
   */
  adjustInputDelay?: boolean
  /** 本地采样输入（返回当前按键位掩码）。观战者可以不传。 */
  readInput?(): number
  /**
   * 观战者：不采样本地输入，只消费两个玩家的输入。
   * 观战者必须跑同一份内核 + 同一份 ROM，才能和玩家逐帧一致（我们是锁步，不是视频流）。
   */
  role?: 'player' | 'spectator'
  /**
   * 每收到一条输入包就把它原样交给这里（房主用它把受邀方输入转发给观众）。
   *
   * 为什么放在会话层：转发的时机和"是否已经处理过"跟锁步强相关，
   * 放到传输层就无法保证"收到即转发"，容易出现观众卡几帧。
   */
  mirrorInput?(raw: string): void
  onDesync?(info: { frame: number; localHash: string; remoteHash: string }): void
  onRemoteBye?(reason: string): void
  /**
   * 是否由本端发起 desync 重同步（只应由房主开启）：检测到不同步时捕获快照发给对端。
   * 受邀方收到 snapshot 后 deserialize + 对齐帧号继续。
   */
  resyncAuthority?: boolean
  /**
   * 使用回滚网络（GGPO 风格，task 040）：本地输入立即生效，对端输入预测 + 回滚纠正。
   * 默认 false（延迟锁步）。开启后自适应输入延迟不再生效（回滚没有锁步意义上的延迟）。
   */
  rollback?: boolean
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
  /** 累计发生过的重同步次数（desync 自动恢复 / 快照对齐） */
  resyncs: number
  /** 累计回滚次数（仅回滚模式；锁步为 0） */
  rollbacks: number
  /** 已收到/发出的状态摘要数量 */
  hashesSent: number
  hashesReceived: number
  /** 估算 RTT（毫秒，基于摘要包往返） */
  rttMs: number
  /** RTT 抖动（毫秒，最近样本标准差） */
  jitterMs: number
  /** 累计因缺输入未推进的 tick 数 */
  stallTicks: number
  /** 最长连续等待（毫秒） */
  maxStallMs: number
  /** 已模拟帧数（用于计算真实推进速度） */
  simulatedFrames: number
  /** 对端是否通过 pause 消息暂停了锁步 */
  remotePaused: boolean
  /** 对端暂停是否因为页面隐藏/浏览器切后台 */
  remotePausedByBackground: boolean
}

export class NetplaySession {
  readonly engine: LockstepEngine | RollbackEngine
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
  private rttJitterMs = 0
  private lastPingAt = 0
  private readonly role: 'player' | 'spectator'
  private readonly mirrorInput?: NetplaySessionOptions['mirrorInput']
  private readonly adjustInputDelay: boolean
  /** 是否由本端发起 desync 重同步（只房主为 true） */
  private readonly resyncAuthority: boolean
  /** 回滚模式（task 040）：本地输入立即生效，对端输入预测 + 回滚 */
  private readonly rollback: boolean
  /** 防止同一帧的 desync 触发多次重同步 */
  private resyncInProgress = false
  private resyncs = 0
  /** 本端发起 snapshot-request 后，允许接收并应用一次对端快照（房主重连追帧也需要） */
  private snapshotRequested = false
  /** 对端曾请求过追帧快照（用于识别“对端刚重连、状态很旧”时发来的低帧号快照） */
  private peerRequestedSnapshot = false
  /** RTT 采样（取中位数抗抖动） */
  private readonly rttSamples: number[] = []
  /** 双方约定在未来某个帧号同时提高延迟 */
  private pendingDelay: { frame: number; inputDelay: number } | null = null
  private lastDelayIncreaseAt = 0
  private remotePaused = false
  private remotePausedByBackground = false
  /** 用于质量报告：本窗口内最长一次等待（毫秒） */
  private stallStartedAtMs: number | null = null
  private windowMaxStallMs = 0

  constructor(options: NetplaySessionOptions) {
    this.emulator = options.emulator
    this.transport = options.transport
    this.hashInterval = options.hashInterval ?? 60
    this.onDesync = options.onDesync
    this.onRemoteBye = options.onRemoteBye
    // 观战者没有本地输入：给一个恒 0 的默认值，免得调用方到处判空
    this.readInput = options.readInput ?? (() => 0)
    this.role = options.role ?? 'player'
    this.mirrorInput = options.mirrorInput
    this.adjustInputDelay = options.adjustInputDelay === true
    this.resyncAuthority = options.resyncAuthority === true
    this.rollback = options.rollback === true
    this.rttMs = options.initialRttMs ?? 0

    const sendInput = (packet: { frame: number; slot: Slot; samples: Array<[number, number]> }): void => {
      const message: InputMessage = {
        t: 'input',
        v: PROTOCOL_VERSION,
        frame: packet.frame,
        slot: packet.slot,
        samples: packet.samples,
      }
      this.sendMessage(message)
    }

    const startFrame = options.startFrame ?? 0
    if (this.rollback) {
      // 回滚模式：本地输入立即生效，对端输入预测 + 回滚。观战不支持回滚（需两个玩家输入都预测）。
      this.engine = new RollbackEngine(this.emulator, {
        localSlot: options.localSlot,
        players: options.players,
        send: sendInput,
      })
      if (startFrame > 0) this.engine.resyncTo(startFrame)
    } else {
      // 初始延迟：优先用调用方给的值（已按实测 RTT/传输方式算过），否则按保守值起步
      const inputDelay = Math.max(
        MIN_INPUT_DELAY,
        Math.min(MAX_INPUT_DELAY, options.inputDelay ?? recommendInputDelay({ rttMs: this.rttMs || 80 })),
      )
      this.engine = new LockstepEngine({
        localSlot: options.localSlot,
        players: options.players,
        inputDelay,
        startFrame,
        spectator: this.role === 'spectator',
        send: sendInput,
      })
    }

    this.transport.onMessage((raw) => this.handleMessage(raw))
  }

  /** 通道可能在掉线宽限/离开时已经关闭：发送失败不应把异常抛进渲染循环 */
  private sendMessage(message: Message): void {
    try {
      this.transport.send(encode(message))
    } catch {
      // 传输已关闭：锁步会自然卡住，由 UI 的宽限/错误状态处理
    }
  }

  /**
   * 回放建链/ROM 传输期间先到的会话消息。
   *
   * 传输层在 connected 之后就会开始投递对端的输入包，但此时内核可能还在加载、
   * `NetplaySession` 还没构造。没有这层缓存的话，先到的一方发出的预填输入会直接丢掉，
   * 另一方随后会永久少那几帧输入（锁步不猜输入 → 卡在开局）。
   */
  receiveRaw(raw: string): void {
    this.handleMessage(raw)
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
        // 先把原始包转给观众：转发不能等本地处理完（否则观众的输入总是晚一步）
        this.mirrorInput?.(raw)
        this.engine.receiveInput(message)
        return
      case 'hash': {
        this.hashesReceived += 1
        // 只保留最近 64 帧：对端持续发新帧号时 Map 不能无限增长（恶意/异常包会吃光内存）
        this.remoteHashes.set(message.frame, message.hash)
        if (this.remoteHashes.size > 64) {
          const oldest = this.remoteHashes.keys().next().value
          if (oldest !== undefined) this.remoteHashes.delete(oldest)
        }
        this.compareHash(message.frame)
        return
      }
      case 'snapshot': {
        // 受邀方应用房主快照；房主只有在主动发起过追帧请求（自己刚重连、状态落后）时才应用，
        // 否则忽略主动塞来的快照（快照权威仍在房主）。
        if (this.resyncAuthority && !this.snapshotRequested) return
        /**
         * 重连恢复时双方可能都在线并各自保留了进度；如果房主刚刷新（从 0 帧）而受邀方
         * 还停在半路，房主响应请求发出的 frame=0 快照不能把受邀方倒退回开局。
         * 判断依据：帧号落后超过 120 帧且本端没有处于重开暂停态（重开会先 pause）。
         */
        if (!this.resyncAuthority && !this.paused && message.frame + 120 < this.engine.frame) return
        try {
          const state = fromBase64(message.state)
          this.emulator.deserialize(state)
          this.engine.resyncTo(message.frame)
          this.localHashes.clear()
          this.remoteHashes.clear()
          this.lastHashFrame = -1
          this.pendingDelay = null
          this.snapshotRequested = false
          this.resyncs += 1
        } catch {
          // 快照不匹配（内核/ROM 不一致）：无法自动恢复，继续由 UI 上报 desync
        }
        return
      }
      case 'snapshot-request':
        this.peerRequestedSnapshot = true
        // 重连方请求追帧：谁手上有当前状态谁就回一份（观众不参与，避免多份快照竞争）
        if (this.role === 'spectator') return
        this.emitSnapshot()
        return
      case 'bye':
        this.onRemoteBye?.(message.reason)
        return
      case 'pong': {
        const rtt = Math.max(0, Date.now() - message.at)
        this.rttSamples.push(rtt)
        if (this.rttSamples.length > 16) this.rttSamples.shift()
        this.rttMs = median(this.rttSamples)
        this.rttJitterMs = standardDeviation(this.rttSamples)
        return
      }
      case 'ping':
        // 必须回 pong：早期版本没回，RTT 永远是 0，输入延迟也就无从自适应
        this.sendMessage({ t: 'pong', v: PROTOCOL_VERSION, id: message.id, at: message.at })
        return
      case 'delay':
        // 回滚模式没有锁步意义上的输入延迟：忽略 delay 消息（避免两套机制互相干扰）
        if (this.rollback) return
        // 只接受"未来帧"上的提高延迟；已过期或降低延迟一律忽略（宁可不改，也不能分叉）
        if (
          Number.isInteger(message.frame) &&
          message.frame > this.engine.frame &&
          Number.isInteger(message.inputDelay) &&
          message.inputDelay > this.engine.inputDelay
        ) {
          this.pendingDelay = {
            frame: message.frame,
            inputDelay: Math.min(MAX_INPUT_DELAY, message.inputDelay),
          }
        }
        return
      case 'pause':
        // MVP：对端暂停时本地也停（避免一方独自推进导致 desync）
        this.paused = true
        this.remotePaused = true
        this.remotePausedByBackground = message.peerId === BACKGROUND_PAUSE_PEER_ID
        return
      case 'resume':
        this.paused = false
        this.remotePaused = false
        this.remotePausedByBackground = false
        return
      default:
        return
    }
  }

  private paused = false

  /**
   * 本地暂停/恢复（会通知对端）。观战者的暂停只是本地停看，不打扰玩家。
   *
   * `reason` 用现有 `peerId` 字段承载，避免为 UI 文案做协议版本升级；
   * 只有 `background` 这个保留值有特殊语义，普通 peer id 不受影响。
   */
  setPaused(paused: boolean, reason: 'manual' | 'background' = 'manual'): void {
    if (this.paused === paused) return
    if (this.role === 'spectator') {
      this.paused = paused
      return
    }
    this.paused = paused
    this.sendMessage({
      t: paused ? 'pause' : 'resume',
      v: PROTOCOL_VERSION,
      peerId: reason === 'background' ? BACKGROUND_PAUSE_PEER_ID : 'local',
      frame: this.engine.frame,
    })
  }

  get isPaused(): boolean {
    return this.paused
  }

  /** 状态摘要：帧缓冲 + 机器状态（不含音频；音频由 golden 门禁单独验证） */
  computeStateHash(): string {
    // 用可移植的同步 SHA-256（不能引 node:crypto：本包会被前端打包）
    return sha256HexOf(this.emulator.copyFrame(), this.emulator.serialize())
  }

  private compareHash(frame: number): void {
    const local = this.localHashes.get(frame)
    const remote = this.remoteHashes.get(frame)
    if (!local || !remote) return
    if (local === remote) return
    this.desyncs += 1
    this.onDesync?.({ frame, localHash: local, remoteHash: remote })
    /** 房主发起重同步（见 emitSnapshot）；resyncInProgress 防止同一 desync 被触发两次 */
    if (this.resyncAuthority && !this.resyncInProgress) this.emitSnapshot()
  }

  /**
   * 捕获当前帧快照发给对端，并把本地锁步也对齐到同一帧。
   * 两端随后从这一帧重新跑，输入历史/哈希历史一并清空（旧哈希已不可信）。
   */
  private emitSnapshot(): void {
    if (this.resyncInProgress) return
    this.resyncInProgress = true
    const snapFrame = this.engine.frame
    const state = this.emulator.serialize()
    this.sendMessage({ t: 'snapshot', v: PROTOCOL_VERSION, frame: snapFrame, state: toBase64(state) })
    this.engine.resyncTo(snapFrame)
    this.localHashes.clear()
    this.remoteHashes.clear()
    this.lastHashFrame = -1
    this.pendingDelay = null
    this.resyncs += 1
    this.resyncInProgress = false
  }

  /**
   * 断线重连/重新进入对局后请求对端发一份快照追帧。
   *
   * 房主也可能需要（房主刷新/换标签页后本机状态归零，而受邀方还保留着进度），
   * 因此不再限制只有受邀方能请求；收到快照时用 `snapshotRequested` 防止被随意覆盖。
   */
  requestSnapshot(frame: number = this.engine.frame): void {
    this.snapshotRequested = true
    this.sendMessage({ t: 'snapshot-request', v: PROTOCOL_VERSION, frame })
  }

  /**
   * 房主恢复对局时主动推送当前快照（本地保留了进度、对端刚重连）。
   * 只在房主（resyncAuthority）调用；会把本地也 resync 到当前帧并广播给所有连接。
   */
  pushSnapshot(): void {
    if (this.disposed || !this.resyncAuthority) return
    this.emitSnapshot()
  }

  /**
   * 重开游戏（仅房主调用）：两端回到第 0 帧重新开始，不退出房间、不重传 ROM。
   *
   * 复用现有 pause/snapshot/resume：先暂停对端，重置本地内核并把复位后的状态作为帧 0 快照发给对端，
   * 最后恢复。对端收到 snapshot 后会 deserialize + engine.resyncTo(0)，与本地同帧重新起跑。
   */
  restartMatch(): void {
    if (this.disposed || !this.resyncAuthority) return
    this.setPaused(true)
    this.emulator.reset()
    this.localHashes.clear()
    this.remoteHashes.clear()
    this.lastHashFrame = -1
    this.pendingDelay = null
    this.snapshotRequested = false
    this.resyncs += 1
    const state = this.emulator.serialize()
    // 先重置本端锁步（会预填并发出帧 0 起的输入），再发快照：
    // 对端收到快照后也会 resyncTo(0) 并回填自己的输入，本端才不会把它清掉。
    this.engine.resyncTo(0)
    this.sendMessage({ t: 'snapshot', v: PROTOCOL_VERSION, frame: 0, state: toBase64(state) })
    this.setPaused(false)
  }

  private publishHash(frame: number): void {
    const hash = this.computeStateHash()
    this.localHashes.set(frame, hash)
    // 只保留最近若干帧的摘要，避免内存增长
    if (this.localHashes.size > 64) {
      const oldest = this.localHashes.keys().next().value
      if (oldest !== undefined) this.localHashes.delete(oldest)
    }
    this.hashesSent += 1
    this.sendMessage({ t: 'hash', v: PROTOCOL_VERSION, frame, hash })
    this.compareHash(frame)
  }

  /**
   * 推进一帧（由渲染节拍调用）。
   * 返回 false 表示本帧输入未齐（调用方应保持上一帧画面）。
   */
  /**
   * 最近的"推进/空转"窗口，用于算**滑动**卡顿率。
   * 用累计值会让开局那 1 秒的抖动长期挂在状态条上（实测开局 1 秒后仍显示"网络不稳"）。
   */
  private readonly recentTicks: boolean[] = []

  pump(): boolean {
    if (this.disposed || this.paused) return false
    if (this.rollback) return this.pumpRollback()
    this.applyPendingDelay()

    // 观战者不采样输入（引擎也忽略），但仍然要推进 —— 它要显示和玩家同一帧的画面
    if (this.role === 'player') this.engine.sampleLocalInput(this.readInput())
    const step = (this.engine as LockstepEngine).tryAdvance()
    if (!step) {
      if (this.stallStartedAtMs === null) this.stallStartedAtMs = Date.now()
      this.pushTick(false)
      return false
    }
    if (this.stallStartedAtMs !== null) {
      this.windowMaxStallMs = Math.max(this.windowMaxStallMs, Date.now() - this.stallStartedAtMs)
      this.stallStartedAtMs = null
    }
    this.pushTick(true)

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

  /**
   * 回滚模式推进：本地输入立即生效，对端输入预测；引擎内部已负责快照/回滚/重模拟。
   * 与锁步不同，回滚**永远推进**（不等待），因此这里没有"空转"分支。
   */
  private pumpRollback(): boolean {
    if (this.role === 'player') {
      const engine = this.engine as RollbackEngine
      engine.sampleLocalInput(this.readInput())
      const step = engine.step()
      this.framesRun += 1
      this.pushTick(true)
      if (step.frame - this.lastHashFrame >= this.hashInterval) {
        this.lastHashFrame = step.frame
        this.publishHash(step.frame)
        this.maybePing()
      }
    }
    return true
  }

  private applyPendingDelay(): void {
    if (this.rollback) return
    const pending = this.pendingDelay
    if (!pending || this.engine.frame < pending.frame) return
    this.pendingDelay = null
    ;(this.engine as LockstepEngine).applyInputDelay(pending.inputDelay)
  }

  /**
   * 房主自适应：只涨不降。
   *
   * 触发条件：必须有足够的滑动窗口、卡顿率超过 5%、且 RTT 不是局域网级别。
   * 旧阈值是 15%，但实测中继稳定在 7~10% 卡顿时不会触发，玩家会一直感到一顿一顿；
   * 5% 意味着每秒掉 3 帧左右，已经会影响操作手感。
   * 延迟改动提前 120 帧（约 2 秒）广播，让对端在同一个未来帧切换。
   */
  private maybeIncreaseDelay(): void {
    if (this.rollback || !this.adjustInputDelay || this.pendingDelay) return
    if (this.engine.inputDelay >= MAX_INPUT_DELAY) return
    if (this.recentTicks.length < 120) return
    if (Date.now() - this.lastDelayIncreaseAt < 8000) return
    // 以前这里卡了 30ms：中继到同城 ECS 实测 RTT 常在 25~30ms，
    // 明明 6~10% 卡顿却永远不触发自适应。8ms 以下才视为真正的局域网直连。
    if (this.rttMs < 8) return
    const stalls = this.recentTicks.filter((simulated) => !simulated).length / this.recentTicks.length
    if (stalls <= 0.05) return

    const next = Math.min(MAX_INPUT_DELAY, this.engine.inputDelay + 1)
    if (next <= this.engine.inputDelay) return
    const frame = this.engine.frame + 120
    this.lastDelayIncreaseAt = Date.now()
    this.pendingDelay = { frame, inputDelay: next }
    this.sendMessage({ t: 'delay', v: PROTOCOL_VERSION, frame, inputDelay: next })
  }

  /**
   * 周期性：测 RTT + 按 RTT 调整输入延迟（仅房主决定，双方同帧生效）。
   *
   * 为什么必须自适应：中继模式比 P2P 多一跳，固定 4 帧（67ms）在跨设备中继下
   * 完全不够 —— 实测卡顿率 84%（每帧都在等对方输入）。
   */
  private maybePing(): void {
    const now = Date.now()
    if (now - this.lastPingAt >= 1000) {
      this.lastPingAt = now
      this.sendMessage({ t: 'ping', v: PROTOCOL_VERSION, id: 1, at: now })
    }

    // 运行中只做"提高延迟"的自适应：降低需要撤回已发出的输入，无法安全完成。
    this.maybeIncreaseDelay()
  }

  /**
   * 取走"自上次调用以来"的最长单次等待，供质量采样使用。
   *
   * 不能用累计 `maxStallMs` 做稳态评级：开局建链时的一次 60ms 等待会永久留在
   * 累计值里，导致后面 20 秒都很流畅却仍被判 A/F。质量报告按窗口取最大值。
   */
  takeRecentMaxStallMs(): number {
    let value = this.windowMaxStallMs
    if (this.stallStartedAtMs !== null) value = Math.max(value, Date.now() - this.stallStartedAtMs)
    this.windowMaxStallMs = 0
    return value
  }

  private pushTick(simulated: boolean): void {
    this.recentTicks.push(simulated)
    if (this.recentTicks.length > 240) this.recentTicks.shift()
  }

  snapshot(): NetplaySnapshot {
    const stats = this.engine.statsSnapshot
    const rb = this.rollback ? (stats as RollbackStats) : null
    const elapsedSec = Math.max(0.001, (Date.now() - this.startedAt) / 1000)
    return {
      frame: this.engine.frame,
      fps: this.framesRun / elapsedSec,
      inputDelay: rb ? 0 : (stats as LockstepStats).inputDelay,
      waiting: this.engine.waiting,
      stallRatio:
        this.recentTicks.length < 30
          ? 0 // 采样不足时不下结论，避免开局一瞬的抖动被当成"网络不稳"
          : this.recentTicks.filter((simulated) => !simulated).length / this.recentTicks.length,
      desyncs: this.desyncs,
      resends: rb ? 0 : (stats as LockstepStats).resends,
      resyncs: this.resyncs,
      rollbacks: rb?.rollbacks ?? 0,
      hashesSent: this.hashesSent,
      hashesReceived: this.hashesReceived,
      rttMs: this.rttMs,
      jitterMs: this.rttJitterMs,
      stallTicks: rb ? 0 : (stats as LockstepStats).stallTicks,
      maxStallMs: rb ? 0 : (stats as LockstepStats).maxStallMs,
      simulatedFrames: stats.simulatedFrames,
      remotePaused: this.remotePaused,
      remotePausedByBackground: this.remotePausedByBackground,
    }
  }

  dispose(): void {
    this.disposed = true
    this.transport.close()
  }
}

/** Uint8Array → base64（分块避免展开参数栈溢出；浏览器与 Node 18+ 都有 btoa/atob） */
function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode(...bytes.subarray(index, index + step))
  }
  return btoa(binary)
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function standardDeviation(values: readonly number[]): number {
  if (values.length < 2) return 0
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length
  return Math.sqrt(variance)
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!
}

/** 供 UI 展示的中文状态文案（先说结论，再说人话，最后给一句可行动作） */
export function describeSession(snapshot: NetplaySnapshot): string {
  if (snapshot.desyncs > snapshot.resyncs) return `画面已不同步（${snapshot.desyncs} 次）· 建议重开一局`
  if (snapshot.remotePaused) {
    return snapshot.remotePausedByBackground
      ? '对方浏览器在后台 · 对局已暂停，切回前台会自动继续'
      : '对方暂停了 · 等待恢复'
  }
  // "等待对端输入"是正常的偶尔现象；只有明显卡顿时才算问题，
  // 否则状态条会长期显示"等待对方输入…"，让人误以为有问题（实测 4% 卡顿也会常亮）。
  if (snapshot.stallRatio > 0.25) return '网络不稳：经常在等对方 · 试着靠近路由器或换中继'
  if (snapshot.stallRatio > 0.1) return '偶尔要等对方输入 · 还打得动'
  return '同步正常'
}
