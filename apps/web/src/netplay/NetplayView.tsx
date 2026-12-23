import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import {
  AudioRingBuffer,
  FrameClock,
  createAudioPlayer,
  createRenderer,
  type AudioPlayer,
  type Renderer,
} from '@erg/av'
import type { Emulator } from '@erg/emulator-core'
import {
  type InputProfile,
  KeyboardState,
  applyTurbo,
  attachKeyboard,
  pollGamepads,
  resolveInput,
  turboConfigFromHz,
} from '@erg/input'
import { type RoomTarget, type Transport, PROTOCOL_VERSION, decode, encode } from '@erg/protocol'
import type { StoredRomMeta } from '@erg/rom'
import { summarizeNetplayQuality, type NetplayQualitySample } from '@erg/telemetry'
import {
  MAX_INPUT_DELAY,
  NetplaySession,
  describeSession,
  receiveRom,
  recommendInputDelay,
  sendRom,
} from '@erg/netplay'
import {
  createRelayTransport,
  createWebRtcTransport,
  fetchTurnIceServers,
  localStunServer,
  parseIceServers,
  type ConnectionPath,
} from '@erg/transport-webrtc'
import { createBroadcastTransport } from '@erg/transport-broadcast'
import { createFanoutTransport } from './fanout.ts'
import { loadEmulator } from '../player/loadCore.ts'
import { PEER_GRACE_MS } from './lobby-state.ts'
import { Lobby } from './Lobby.tsx'
import { DevBadge } from '../ui/DevBadge.tsx'
import { KeyHints } from '../ui/KeyHints.tsx'
import { ThemeToggle } from '../ui/ThemeToggle.tsx'
import { FullscreenToggle } from '../ui/FullscreenToggle.tsx'
import { FullscreenExitButton } from '../ui/FullscreenExitButton.tsx'
import { IconClose, IconKeyboard, IconReset } from '../ui/icons.tsx'
import { useDevMode } from '../dev/useDevMode.ts'
import { useLobby } from './useLobby.ts'

export interface NetplayViewProps {
  coreId: string
  coreBuildId: string
  /** null = 受邀方还没有 ROM（等房主直传） */
  rom: { name: string; sha1: string; bytes: Uint8Array } | null
  displayName: string
  profile: InputProfile
  turboHz: number
  initialRoom?: string
  /** 本机 ROM 库（大厅里"换游戏"可直接选自己有的那份） */
  library?: StoredRomMeta[]
  /**
   * 房间目标游戏变了：请上层把本机运行的 ROM 换过来。
   * 返回 false 表示本机没有这份 ROM（大厅会提示去选文件）。
   */
  onTargetChange?(target: RoomTarget): Promise<boolean>
  /** 收到房主直传的 ROM（内存态：上层不要落盘） */
  onRomReceived?(rom: { name: string; sha1: string; bytes: Uint8Array }): void
  /** 以观众身份加入（只看不打：不占玩家位、不参与开局判定） */
  spectator?: boolean
  /** 设置面板是否打开（打开时要暂停接管按键，否则改键会被游戏吃掉） */
  settingsOpen?: boolean
  onOpenSettings(): void
  onExit(): void
  /** 设置面板必须渲染在 .stage 内部：全屏时只有该元素的子树可见 */
  settingsPanel?: ReactNode
}

interface LiveSession {
  frame: number
  inputDelay: number
  waiting: boolean
  stallRatio: number
  desyncs: number
  resyncs: number
  rollbacks: number
  rttMs: number
  fps: number
  path: ConnectionPath
  remotePaused: boolean
  remotePausedByBackground: boolean
}

/** 状态条上的传输路径文案；路径是按 ICE 选中候选对推断的，不用于功能开关。 */
function transportPathText(label: 'P2P' | '中继' | '本机', path: ConnectionPath): string {
  if (path === 'relay') return '传输 中继'
  if (label === '中继') return '传输 中继'
  if (label === '本机') return '传输 本机'
  if (path === 'lan') return '传输 P2P · 局域网'
  if (path === 'wan') return '传输 P2P · 公网'
  if (path === 'virtual') return '传输 P2P · 代理/VPN'
  return '传输 P2P'
}

/** 建链/ROM 传输期间最多缓存多少条会话消息（约 20 秒的 60Hz 输入） */
const MAX_EARLY_SESSION_MESSAGES = 1200

/**
 * 联机流程：大厅（建房/加入）→ 双方就绪 → WebRTC 建链 → 锁步开打。
 *
 * 双方各自跑同一份内核，只交换输入；画面由本地渲染。
 * 因此 ROM 指纹与 coreBuildId 必须完全一致（大厅阶段已比对）。
 */
export function NetplayView(props: NetplayViewProps) {
  const dev = useDevMode()
  const lobby = useLobby({
    ...(props.spectator ? { spectator: true } : {}),
    coreId: props.coreId,
    coreBuildId: props.coreBuildId,
    romSha1: props.rom?.sha1 ?? '',
    ...(props.rom?.name ? { romName: props.rom.name } : {}),
    displayName: props.displayName,
    ...(props.initialRoom ? { initialRoom: props.initialRoom } : {}),
  })

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  // 连发与"设置面板是否打开"都用 ref 读取最新值：
  // 放进主 effect 的依赖里会导致改一个键位就 dispose 整个对局（联机中途崩局）。
  const turboRef = useRef(turboConfigFromHz(props.turboHz))
  const settingsOpenRef = useRef(props.settingsOpen ?? false)
  /** 当前锁步暂停是否由网络掉线引起，避免页面重新可见时把掉线暂停误恢复 */
  const networkPausedRef = useRef(false)
  /** 本地是否因为页面隐藏而暂停；只有这个标志为真时才在可见后自动恢复 */
  const backgroundPausedRef = useRef(false)
  const runtime = useRef<{
    emulator: Emulator | undefined
    renderer: Renderer | undefined
    audio: AudioPlayer | undefined
    audioRing: AudioRingBuffer | undefined
    keyboard: KeyboardState | undefined
    detachKeyboard: (() => void) | undefined
    session: NetplaySession | undefined
    transportLabel: 'P2P' | '中继' | '本机'
    path: ConnectionPath
    clock: FrameClock | undefined
    raf: number | undefined
    lastHudAt: number
    rttMs: number
    /** 音频是否已因暂停/长时间等输入而静音（恢复时要先预填再 pump） */
    audioPaused: boolean
    /** 连续没有推进任何模拟帧的起点（用于识别锁步等待，避免空 pump 产生断续爆音） */
    stallSinceMs: number | null
  }>({
    emulator: undefined,
    renderer: undefined,
    audio: undefined,
    audioRing: undefined,
    keyboard: undefined,
    detachKeyboard: undefined,
    session: undefined,
    transportLabel: 'P2P',
    path: 'unknown',
    clock: undefined,
    raf: undefined,
    lastHudAt: 0,
    rttMs: 0,
    audioPaused: false,
    stallSinceMs: null,
  })

  /** 联机质量采样：每秒一次，退出时聚合成 S/A/F 报告（仅开发者模式打印） */
  const qualityRef = useRef<{
    samples: NetplayQualitySample[]
    lastAt: number
    lastSampleAt: number
    lastFrame: number
    logged: boolean
  }>({
    samples: [],
    lastAt: 0,
    lastSampleAt: 0,
    lastFrame: 0,
    logged: false,
  })
  const logQualityRef = useRef<() => void>(() => {})

  const [live, setLive] = useState<LiveSession | null>(null)
  const [fullscreenActive, setFullscreenActive] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [starting, setStarting] = useState(false)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  /**
   * 一次对局只尝试启动一次。
   *
   * 之前 `starting` 在 `startMatch` 的依赖里：失败后 setStarting(false) → 回调换新 →
   * 自动启动 effect 再次满足条件 → 无退避地无限重连（中继 + 无 ROM 场景会瞬间打满日志/句柄）。
   * 失败后由错误提示里的「重试」显式清除这个标记。
   */
  const startGuard = useRef(false)
  /** 组件已卸载：异步的建链/加载必须停下来，否则会在卸载后重新挂上 rAF 和 session */
  const cancelledRef = useRef(false)
  /** 主动离开/错误结束只执行一次（避免每 500ms 重复 dispose） */
  const endedRef = useRef(false)
  /** 对局代数：重建/恢复时递增，异步回调（音频/传输状态）只认自己那一代 */
  const generationRef = useRef(0)
  /** 恢复对局时暂存的房主/本端内核快照（重建内核后 deserialize 回同一帧） */
  const restoreStateRef = useRef<{ state: Uint8Array; frame: number } | undefined>(undefined)
  /** 已经处理过的 resumeSeq，避免同一事件重复重建 */
  const resumeHandledSeq = useRef(0)
  /** 本次恢复是否需要向对端要快照（刷新/新标签页进来时本地状态为空） */
  const needsCatchUpRef = useRef(false)
  /** 本端恢复时没能保住内核状态（例如 serialize 失败），也必须向对端要快照 */
  const forceCatchUpRef = useRef(false)
  /**
   * 对端掉线时间戳（宽限期起点）；null = 正常。
   *
   * 两个来源都要接：
   *   - 信令层（`lobby.peerLostAt`）：对方关页面/断网 → 服务端通知，最可靠；
   *   - 传输层（session 的 bye）：对局中数据通道先断的情况。
   */
  const [sessionByeAt, setSessionByeAt] = useState<number | null>(null)
  /** 传输层明确收到 reason:left：这不是网络抖动，不能进入重连宽限 */
  const [sessionPeerLeft, setSessionPeerLeft] = useState(false)
  const peerLostAt = lobby.peerLostAt ?? sessionByeAt
  const peerLeft = lobby.peerLeft || sessionPeerLeft
  /**
   * 输出本局质量报告。只在开发者模式打印，正式版不产生任何指标日志。
   * 数据来自 NetplaySession 快照，含帧率/卡顿/延迟/RTT/抖动/desync，不含按键或 ROM。
   */
  const logQuality = useCallback((): void => {
    const quality = qualityRef.current
    if (!dev || quality.logged || quality.samples.length === 0) return
    quality.logged = true
    const mode = quality.samples.some((sample) => sample.path === 'lan') ? 'lan' : 'public'
    try {
      console.info(
        '[netplay-quality]',
        JSON.stringify(summarizeNetplayQuality(quality.samples, { mode }), null, 0),
      )
    } catch {
      // 报告失败不能影响退出对局
    }
  }, [dev])
  useEffect(() => {
    logQualityRef.current = logQuality
  }, [logQuality])

  /** 释放所有运行时资源（主动离开、错误结束、恢复重建共用） */
  const disposeRuntime = useCallback((): void => {
    generationRef.current += 1
    const entry = runtime.current
    if (entry.raf) cancelAnimationFrame(entry.raf)
    entry.raf = undefined
    entry.session?.dispose()
    entry.session = undefined
    entry.detachKeyboard?.()
    entry.detachKeyboard = undefined
    entry.keyboard = undefined
    entry.renderer?.dispose()
    entry.renderer = undefined
    entry.emulator?.destroy()
    entry.emulator = undefined
    void entry.audio?.dispose()
    entry.audio = undefined
    entry.audioRing = undefined
    entry.clock = undefined
    setLive(null)
  }, [])

  /** 结束对局并释放所有运行时资源 */
  const endMatch = useCallback(
    (message: string): void => {
      if (endedRef.current) return
      endedRef.current = true
      logQualityRef.current()
      disposeRuntime()
      setError(message)
    },
    [disposeRuntime],
  )

  /** 宽限倒计时用的"现在"：每 500ms 走一格（只在掉线时才转） */
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (peerLostAt === null || peerLeft) return
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [peerLeft, peerLostAt])

  /** 掉线/主动离开都先暂停锁步（一方继续推进会 desync），音频同时静音避免残留/爆音 */
  useEffect(() => {
    const paused = peerLeft || peerLostAt !== null
    networkPausedRef.current = paused
    const entry = runtime.current
    if (paused && entry.audio && !entry.audioPaused) {
      entry.audio.pause()
      entry.audio.trimToTarget()
      entry.audioPaused = true
      entry.stallSinceMs = null
    } else if (!paused && entry.audio && entry.audioPaused) {
      entry.audioPaused = false
      void entry.audio.resume()
    }
    const session = entry.session
    if (!session) return
    session.setPaused(paused)
  }, [peerLeft, peerLostAt])

  /**
   * 页面隐藏 = 浏览器会节流 rAF / 定时器。必须主动通知对端暂停，
   * 否则对端只看到“输入不来了”，会误判成网络卡顿。
   *
   * 这里不新增协议字段：复用 pause/resume，后台标记放在保留的 peerId 值里，
   * 老客户端也能安全解析（只是不知道具体原因）。
   */
  useEffect(() => {
    const onVisibility = (): void => {
      const entry = runtime.current
      const session = entry.session
      if (!session) return
      if (document.visibilityState === 'hidden') {
        backgroundPausedRef.current = true
        session.setPaused(true, 'background')
        // rAF 在后台会被停掉/节流，不能等循环来静音：直接暂停音频并清空队列
        if (entry.audio && !entry.audioPaused) {
          entry.audio.pause()
          entry.audio.trimToTarget()
          entry.audioPaused = true
          entry.stallSinceMs = null
        }
        return
      }
      if (!backgroundPausedRef.current) return
      backgroundPausedRef.current = false
      // 网络掉线导致的暂停不能被“切回前台”误恢复
      if (!networkPausedRef.current) session.setPaused(false, 'background')
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  /** 主动离开没有“等 10 秒重连”的意义：立即结束并给出不同文案 */
  useEffect(() => {
    if (!peerLeft) return
    endMatch('对方已离开对局 · 本局结束')
  }, [endMatch, peerLeft])

  /**
   * 宽限到期后**不再销毁对局**：保持暂停并继续等待对方回来。
   *
   * 之前到期就 dispose 会话与内核，用户只能退出重开房间；现在对局状态留在内存里，
   * 对方重连/刷新回来后由 resumeSeq 触发传输与会话重建并追帧恢复。
   */
  /**
   * ROM 传输进度（自动进行，不需要用户操作）。
   *
   * 为什么改成自动：P2P 建链要求两端**几乎同时**构造（房主发 offer、受邀方等 offer）。
   * 之前让两个用户分别点"发送/接收"，必然错开 —— 第一条 offer 飞过去时对方还没开始监听，
   * 结果是两边都超时。现在统一由"双方点准备 → 服务端下发 start → 两端同时建链 → 自动传输"。
   */
  const [transfer, setTransfer] = useState<
    | { phase: 'idle' }
    | { phase: 'sending'; done: number; total: number }
    | { phase: 'receiving'; done: number; total: number }
  >({ phase: 'idle' })

  const onRomReceived = props.onRomReceived
  const isSpectatorProp = props.spectator === true
  const remotePeerId = lobby.peers.find((peer) => peer.peerId !== lobby.peerId)?.peerId
  needsCatchUpRef.current = lobby.needsCatchUp === true
  const resumeSeq = lobby.resumeSeq ?? 0

  /**
   * 把 lobby 的字段解构成局部量：回调里只认这些值，依赖数组才写得准。
   * （直接在依赖里写 `lobby` 会让回调每次渲染都重建；只写 `lobby.xxx` 时 lint 又只能报"少了 lobby"。）
   */
  const {
    start: lobbyStart,
    isHost: lobbyIsHost,
    slot: lobbySlot,
    signalingChannel: lobbySignalingChannel,
    relayChannel: lobbyRelayChannel,
    rttMs: lobbyRttMs,
    roomCode: lobbyRoomCode,
    peerId: lobbyPeerId,
    peers: lobbyPeers,
    roles: lobbyRoles,
    isSpectator: lobbyIsSpectator,
    host: lobbyHostPeerId,
    sendSignal: lobbySendSignal,
  } = lobby

  /**
   * 建一条到指定对端的传输（P2P 优先，失败降级中继）。
   *
   * ⚠️ ROM 直传**不允许**走中继（中继经我们的服务器转发 → 违反 ADR 0003 G1），
   * 所以直传调用时传 `allowRelay: false`：连不上就直接失败，UI 说明原因。
   */
  /**
   * 房主换游戏：把本机 ROM 换过来（真正的字节替换在 App 里做）。
   *
   * 只在"房间要的指纹 ≠ 本机指纹"时才触发，避免死循环：
   * 换完之后 props.rom.sha1 就等于 target.romSha1，effect 自然不再动。
   */
  const roomTargetSha1 = lobby.target?.romSha1
  const onTargetChange = props.onTargetChange
  useEffect(() => {
    if (!roomTargetSha1 || !props.rom) return
    if (roomTargetSha1 === props.rom.sha1) return
    if (!onTargetChange) return
    let cancelled = false
    void onTargetChange(lobby.target as RoomTarget).then((ok) => {
      if (!cancelled && !ok) {
        setNotice('房主换成了另一份游戏，本机没有这份 ROM —— 请在下面选文件，或让房主换回来。')
      }
    })
    return () => {
      cancelled = true
    }
  }, [lobby.target, onTargetChange, props.rom, roomTargetSha1])

  const startMatch = useCallback(async () => {
    if (!lobbyStart || !remotePeerId || startGuard.current || runtime.current.session) return
    // StrictMode 的“挂载→卸载→再挂载”会把 cancelledRef 置为 true；本次调用表示要重新开始
    cancelledRef.current = false
    startGuard.current = true
    const generation = ++generationRef.current
    const isCurrent = (): boolean => generation === generationRef.current && !cancelledRef.current
    setStarting(true)
    setError(undefined)
    /** 失败/取消时回收已经建好的资源（否则每一次重试都会漏一条传输 + 一组回调） */
    let transport: Transport | undefined
    let emulator: Emulator | undefined
    let renderer: Renderer | undefined
    let player: AudioPlayer | undefined
    let offPendingSessionMessages: (() => void) | undefined
    let delayResendTimer: ReturnType<typeof setInterval> | undefined
    const cleanupPartial = (): void => {
      offPendingSessionMessages?.()
      offPendingSessionMessages = undefined
      if (delayResendTimer) clearInterval(delayResendTimer)
      delayResendTimer = undefined
      try {
        transport?.close()
      } catch {
        // 已经关闭
      }
      renderer?.dispose()
      emulator?.destroy()
      void player?.dispose()
    }
    try {
      /**
       * 传输拓扑（观战是**星形**：所有人都连房主）。
       *
       *  - 玩家：连"另一个玩家" + 所有观众，合成一条 fanout 传输；
       *  - 观众：只连房主（不占玩家带宽，也不需要和另一个玩家建链）；
       *  - broadcast 模式：同一个房间频道本来就是全播，只需要一条。
       *
       * 传输选择：
       *   auto（默认）  先试 P2P（WebRTC），8 秒内连不上就自动降级到**中继**（走信令服务器转发），
       *                 保证任何网络都能开局；中继带宽极小（约 3.6KB/s/人）。
       *   broadcast    本机多标签（BroadcastChannel），无需网络
       *   relay        直接中继（排查用）
       */
      const params = new URLSearchParams(globalThis.location?.search ?? '')
      const mode = params.get('transport') ?? 'auto'
      const spectator = lobbyIsSpectator
      /** 记录**每一条**链路的类型：只记最后一条会把「受邀方中继 + 观众 P2P」误判成 P2P */
      const kinds: Array<'P2P' | '中继' | '本机'> = []
      const label = { value: 'P2P' as 'P2P' | '中继' | '本机' }
      /** 传输断开状态只在 session 建立后才有意义（建链失败降级中继不应触发掉线宽限） */
      const linkState = { active: false }
      /** 断线重连（task 038）：每次断线只尝试一次 ICE restart */
      let restartAttempted = false
      /** 是否经历了一次断线（用于重连成功后触发一次快照追帧） */
      let wasDisconnected = false

      const players = lobbyPeers.filter((item) => (lobbyRoles[item.peerId] ?? 'player') === 'player')
      const spectators = lobbyPeers.filter((item) => lobbyRoles[item.peerId] === 'spectator')
      const hostPeer = lobbyPeers.find(
        (item) => item.peerId === lobbyHostPeerId && item.peerId !== lobbyPeerId,
      )
      /**
       * 我需要和谁建链：
       *   - 玩家：另一个玩家 + **所有观众**（观众是星形挂在房主身上，但受邀方也可能被观众建链？
       *     不 —— 观众只连房主。所以只有房主需要连观众，受邀方只连房主/房主只连他）。
       *   - 观众：只连房主。
       */
      const targets = spectator
        ? [hostPeer].filter((item): item is NonNullable<typeof item> => Boolean(item))
        : [...players.filter((item) => item.peerId !== lobbyPeerId), ...(lobbyIsHost ? spectators : [])]

      /**
       * TURN 短时凭证：从同源 /turn-cred 拉取（未配置 TURN 时返回空数组）。
       * 这是增强路径，失败不阻塞开局；`?ice=none` 显式禁用一切 ICE 服务器时也跳过。
       */
      const iceSpec = params.get('ice')
      const baseIceServers = parseIceServers(iceSpec, localStunServer(globalThis.location?.hostname))
      const turnServers = iceSpec === 'none' ? [] : await fetchTurnIceServers()
      const iceServers = [...baseIceServers, ...turnServers]

      const connectPair = async (peerId: string): Promise<Transport> => {
        if (mode === 'relay') {
          kinds.push('中继')
          return createRelayTransport({ channel: lobbyRelayChannel(peerId), to: peerId })
        }
        // 构造与连接都要在 try 里：某些环境（浏览器策略、隐私插件、无 WebRTC 的内核）
        // 连 `new RTCPeerConnection(...)` 都会直接抛异常，此时也必须能降级到中继。
        let p2p: ReturnType<typeof createWebRtcTransport> | undefined
        try {
          p2p = createWebRtcTransport({
            // 房主对所有连接都扮演 host（由房主发起 offer 更简单，也避免双 offer 冲突）
            role: lobbyIsHost ? 'host' : 'guest',
            signaling: lobbySignalingChannel(peerId),
            iceServers,
            connectTimeoutMs: 8000,
            onQuality: (quality) => {
              if (!isCurrent()) return
              runtime.current.rttMs = quality.rttMs
              runtime.current.path = quality.path
            },
            onStateChange: (state) => {
              if (!isCurrent() || !linkState.active) return
              if (state === 'connected') {
                setSessionByeAt(null)
                restartAttempted = false
                // 重连成功后（若发生过断线）由受邀方请求快照追帧；房主收到后回快照
                if (wasDisconnected) {
                  wasDisconnected = false
                  if (!lobbyIsHost) runtime.current.session?.requestSnapshot()
                }
              }
              if (state === 'failed' || state === 'disconnected') {
                wasDisconnected = true
                setSessionByeAt((previous) => previous ?? Date.now())
                // 每次断线只尝试一次 ICE restart；重连失败会保持暂停等对方回来/手动重开
                if (!restartAttempted && p2p) {
                  restartAttempted = true
                  void p2p.restart().catch(() => {
                    restartAttempted = false
                  })
                }
              }
            },
          })
          await p2p.connect()
          kinds.push('P2P')
          return p2p
        } catch (cause) {
          const diagnostic = p2p?.diagnostics
          p2p?.close()
          console.warn('[netplay] P2P 失败，降级中继：', cause, diagnostic)
          const reason = cause instanceof Error ? cause.message : '未知原因'
          /**
           * 失败提示要能指导用户动作：
           *   - 198.18/15、100.64/10 的 host 候选 = 代理/VPN 虚拟网卡，浏览器不会用物理网卡；
           *   - 没有 relay 候选 = 没配 TURN，严格 NAT / 跨网段会失败。
           */
          const virtualNetwork = diagnostic?.hasVirtualHost === true
          const mdnsOnly = diagnostic?.hasOnlyMdnsHost === true
          const noTurn = diagnostic !== undefined && !diagnostic.candidateTypes.relay
          const advice = virtualNetwork
            ? '检测到代理/VPN 虚拟网卡（198.18.x / 100.64.x）：浏览器无法使用物理局域网地址，请关闭 TUN/增强模式后重试。'
            : mdnsOnly
              ? '浏览器只拿到 mDNS 本地候选（看不到物理 IP）。如果当前开着代理/VPN/TUN，请关闭增强模式后重试；否则检查 AP 隔离和防火墙。'
              : noTurn
                ? '本地候选里没有 relay，说明当前没有 TURN 服务器，严格 NAT 或跨网段会失败。'
                : ''
          setNotice(`P2P 未连上（${reason}）。${advice}已自动切换到中继模式。`)
          label.value = '中继'
          kinds.push('中继')
          return createRelayTransport({ channel: lobbyRelayChannel(peerId), to: peerId })
        }
      }

      if (mode === 'broadcast') {
        transport = createBroadcastTransport({ channel: lobbyRoomCode, selfId: lobbyPeerId })
        kinds.push('本机')
      } else {
        const connected: Array<{ id: string; transport: Transport }> = []
        for (const peer of targets)
          connected.push({ id: peer.peerId, transport: await connectPair(peer.peerId) })
        if (connected.length === 0) throw new Error('没找到对端（对方可能刚离开房间）')
        transport = connected.length === 1 ? connected[0]!.transport : createFanoutTransport(connected)
      }
      label.value = kinds.includes('中继') ? '中继' : (kinds[0] ?? 'P2P')
      /**
       * 提前写进 runtime：netplay-sync 状态条在 session 建立前的“准备对局”阶段就已经渲染，
       * 若此时 runtime.current.transportLabel 仍是初始的 'P2P'，会短暂显示错链路。
       * 这里在链路确定后立刻更新，后续 setTransfer/setLive 的重渲染就会显示正确文案。
       */
      runtime.current.transportLabel = label.value
      runtime.current.path = label.value === '中继' ? 'relay' : 'unknown'
      const link = transport

      /**
       * 会话层消息先缓存：从 transport connected 到 NetplaySession 构造之间，
       * 还会经历 ROM 直传 + 内核加载；先到一方的预填输入如果没人接就会丢，
       * 另一方永远缺那几帧（锁步不猜输入 → 开局卡死）。
       * ROM 消息不缓存，交给下面的 handoff 自己处理。
       */
      const pendingSessionMessages: string[] = []
      offPendingSessionMessages = link.onMessage((raw: string) => {
        const type = /"t"\s*:\s*"([^"]+)"/.exec(raw)?.[1]
        if (!type || type.startsWith('rom-')) return
        pendingSessionMessages.push(raw)
        if (pendingSessionMessages.length > MAX_EARLY_SESSION_MESSAGES) pendingSessionMessages.shift()
      })

      /**
       * 开局输入延迟由房主统一决定并广播。
       *
       * 不能让两端各自按本地测到的 RTT 算：中继时两边到服务器的 RTT 可能不同，
       * 各自算出不同 inputDelay 会让预填帧号错位（比卡顿更糟，直接不同步）。
       * 房主的 delay 必须在 ROM 分块之前发出；DataChannel/relay 都是有序的，
       * 所以受邀方在收完 ROM 时一定已经拿到它（收不到则退回服务端下发的默认值）。
       */
      const hostDelay =
        lobbyIsHost && !lobbyIsSpectator
          ? label.value === '中继'
            ? Math.min(
                MAX_INPUT_DELAY,
                Math.max(5, recommendInputDelay({ rttMs: Math.max(lobbyRttMs * 2, 60) }) + 1),
              )
            : lobbyStart.inputDelay
          : undefined
      if (hostDelay !== undefined) {
        const sendDelay = (): void => {
          try {
            link.send(encode({ t: 'delay', v: PROTOCOL_VERSION, frame: 0, inputDelay: hostDelay }))
          } catch {
            // 通道已关闭：交给启动错误处理
          }
        }
        // 对端可能还没挂上 transport listener；重发几次直到 session 构造完成
        sendDelay()
        delayResendTimer = setInterval(sendDelay, 250)
      }
      const peerDelayPromise =
        hostDelay !== undefined
          ? Promise.resolve<number | undefined>(hostDelay)
          : new Promise<number | undefined>((resolve) => {
              const timer = setTimeout(() => {
                off()
                resolve(undefined)
              }, 500)
              const off = link.onMessage((raw: string) => {
                const type = /"t"\s*:\s*"([^"]+)"/.exec(raw)?.[1]
                if (type !== 'delay') return
                try {
                  const message = decode(raw)
                  if (message.t === 'delay' && Number.isInteger(message.inputDelay)) {
                    clearTimeout(timer)
                    off()
                    resolve(Math.min(MAX_INPUT_DELAY, Math.max(2, message.inputDelay)))
                  }
                } catch {
                  // 非法 delay 包忽略
                }
              })
            })

      // 建链期间用户可能已经退出/换了一局：不要继续加载内核/启动 rAF
      if (!isCurrent()) {
        cleanupPartial()
        return
      }

      // 观众也需要"玩家槽位"以决定哪个输入来自谁？不需要：观战端两个槽位都收。
      /**
       * ── ROM 自动就位 ─────────────────────────────────────────────
       *
       * 局已开（双方都点了准备）→ 两端此刻**同时**在建链，正是传 ROM 的唯一好时机：
       *   - 受邀方本机没有 ROM → 在这条链上收；
       *   - 房主知道对方没有 → 在这条链上发。
       *
       * 中继模式下一律拒绝：那会让服务器转发 ROM 字节（ADR 0003 G1/G2）。
       */
      let rom = props.rom
      const targetSha1 = roomTargetSha1
      const peerNeedsRom =
        targetSha1 !== undefined &&
        lobbyPeers.some(
          (peer) =>
            peer.peerId !== lobbyPeerId &&
            (lobbyRoles[peer.peerId] ?? 'player') === 'player' &&
            peer.romSha1 !== targetSha1,
        )
      const needsReceive = !rom || (targetSha1 !== undefined && rom.sha1 !== targetSha1)
      const mustTransfer = needsReceive || (lobbyIsHost && !lobbyIsSpectator && peerNeedsRom)
      /** 4MB ROM 有 256 块，不必每块都触发一次 React 渲染；80ms 足够让进度看起来连续 */
      let lastTransferReportAt = 0
      const reportTransfer = (phase: 'sending' | 'receiving', done: number, total: number): void => {
        const now = performance.now()
        if (done < total && now - lastTransferReportAt < 80) return
        lastTransferReportAt = now
        setTransfer({ phase, done, total })
      }
      if (mustTransfer) {
        /**
         * 真正的 G1 判断看**传输本身**，不是看最后一条链路的 label：
         * fanout 里只要有一个成员走中继，send() 就会把 ROM 块交给服务器转发。
         */
        const hasRelayMember =
          link.kind === 'relay' || (link as Transport & { readonly hasRelay?: boolean }).hasRelay === true
        if (hasRelayMember) {
          throw new Error(
            '当前只能走中继（P2P 没连上）：ROM 直传会经服务器转发，所以被禁用。请让对方自备同一份文件，或换网络再试。',
          )
        }
        if (needsReceive) {
          if (isSpectatorProp) throw new Error('观战需要本机已有同一份 ROM（直传只发给玩家）。')
          setTransfer({ phase: 'receiving', done: 0, total: 1 })
          rom = await receiveRom(link, {
            onProgress: (done, total) => reportTransfer('receiving', done, total),
          })
          if (!isCurrent()) {
            cleanupPartial()
            return
          }
          onRomReceived?.(rom)
        } else {
          if (!rom) throw new Error('还没有 ROM：请让房主发送')
          setTransfer({ phase: 'sending', done: 0, total: 1 })
          await sendRom(
            link,
            { name: rom.name, sha1: rom.sha1, bytes: rom.bytes },
            { onProgress: (done, total) => reportTransfer('sending', done, total) },
          )
        }
        setTransfer({ phase: 'idle' })
      }

      const audioRing = new AudioRingBuffer(48_000)
      emulator = await loadEmulator({
        coreId: props.coreId,
        onAudio: (chunk) => {
          if (!isCurrent()) return
          const currentPlayer = runtime.current.audio
          if (currentPlayer) currentPlayer.push(chunk)
          else audioRing.write(chunk)
        },
      })
      if (!isCurrent()) {
        cleanupPartial()
        return
      }
      if (!rom) throw new Error('还没有 ROM：请让房主发送，或自己选一份文件')
      const av = emulator.loadRom(rom.bytes)
      /**
       * 恢复（断线重连/刷新回来）时把内核状态还原到断线前的帧：
       * 房主保留了进度 → 受邀方通过快照追上来；受邀方保留了进度、房主刷新 →
       * 房主这边没有快照，交由追帧请求从受邀方拿回来。
       */
      const restore = restoreStateRef.current
      let startFrame: number | undefined
      if (restore) {
        try {
          emulator.deserialize(restore.state)
          startFrame = restore.frame
        } catch {
          startFrame = undefined
        }
      }

      const canvas = canvasRef.current
      if (!canvas) throw new Error('canvas 未就绪')
      renderer = createRenderer(canvas)

      const keyboard = new KeyboardState(props.profile)
      // 观众不接管键盘：既不该让游戏响应按键，也避免和"关掉页面"等快捷键抢事件
      const detachKeyboard = spectator
        ? () => {}
        : attachKeyboard(keyboard, globalThis as unknown as never, {
            enabled: () => !settingsOpenRef.current,
          })

      // 房主的决定就是双方共同的延迟；收不到 delay 时退回服务端下发的默认值。
      const negotiatedDelay = (await peerDelayPromise) ?? lobbyStart.inputDelay

      const session = new NetplaySession({
        emulator,
        transport: link,
        localSlot: (lobbySlot ?? 0) as 0 | 1,
        players: lobbyStart.players,
        coreBuildId: props.coreBuildId,
        inputDelay: negotiatedDelay,
        initialRttMs: label.value === '中继' ? lobbyRttMs * 2 : 0,
        // 恢复对局：内核已 deserialize 到 restore.frame，引擎从同一帧继续
        ...(startFrame !== undefined && startFrame > 0 ? { startFrame } : {}),
        // 回滚模式：用 ?rollback=1 开启（观战不支持回滚，需两个玩家输入都预测）
        ...(params.get('rollback') === '1' && !spectator ? { rollback: true } : {}),
        ...(lobbyIsHost && !spectator ? { adjustInputDelay: true, resyncAuthority: true } : {}),
        ...(spectator ? { role: 'spectator' as const } : {}),
        /**
         * 房主把受邀方的输入转发给观众（星形拓扑的唯一代价）。
         *
         * 直接用 transport.send：fanout 会发给所有成员，回声给受邀方本人无害
         * （玩家侧会忽略自己的 slot）；观众不在时它也只是一次多余的本地发送。
         */
        ...(lobbyIsHost && !spectator ? { mirrorInput: (raw: string) => link.send(raw) } : {}),
        readInput: () => {
          const [port0] = resolveInput({
            keyboard: keyboard.bits(),
            gamepads: pollGamepads(() => navigator.getGamepads?.() ?? []),
            players: 1,
            keyboardPort: 0,
          })
          // 连发在输入层应用（跨内核一致、可确定性回放、可联机）。
          // 节奏用"即将被消费的帧号"，不能用墙钟或本地计数器。
          const frame = runtime.current.session?.engine.sampleFrame ?? 0
          return applyTurbo(port0, frame, turboRef.current)
        },
        onDesync: ({ frame }) => {
          if (isCurrent()) setNotice(`第 ${frame} 帧检测到不同步，正在自动恢复…`)
        },
        onRemoteBye: (reason) => {
          if (!isCurrent()) return
          // 主动离开是“人走了”，不是网络抖动：立即结束，不进入重连宽限。
          if (reason === 'left') setSessionPeerLeft(true)
          else setSessionByeAt((previous) => previous ?? Date.now())
        },
      })

      // 先摘掉缓存 handler，再按到达顺序回放；构造 session 与回放之间没有 await，
      // 因此不会出现“回放顺序和真实到达顺序不一致”。
      const resyncsBeforeReplay = session.snapshot().resyncs
      offPendingSessionMessages?.()
      offPendingSessionMessages = undefined
      // 房主继续重发 delay 两秒：受邀方可能比我们晚挂上 listener。
      // 重复的 delay 对已启动的 session 是无害的（初始延迟已经确定，会忽略）。
      if (delayResendTimer) {
        setTimeout(() => {
          if (!delayResendTimer) return
          clearInterval(delayResendTimer)
          delayResendTimer = undefined
        }, 2000)
      }
      for (const raw of pendingSessionMessages) session.receiveRaw(raw)
      pendingSessionMessages.length = 0

      qualityRef.current = {
        samples: [],
        lastAt: 0,
        lastSampleAt: 0,
        lastFrame: 0,
        logged: false,
      }
      runtime.current = {
        emulator,
        renderer,
        audio: undefined,
        audioRing,
        keyboard,
        detachKeyboard,
        session,
        transportLabel: label.value,
        // 中继没有 WebRTC candidate pair 可推断；直接按传输类型标记，质量报告才不会全是 unknown
        path: label.value === '中继' ? 'relay' : 'unknown',
        clock: new FrameClock({ fps: av.fps || 60, maxCatchUpFrames: 4 }),
        raf: undefined,
        lastHudAt: 0,
        rttMs: 0,
        audioPaused: false,
        stallSinceMs: null,
      }
      // 恢复快照已被本次成功的会话消费；失败重试时保留以便重新还原
      restoreStateRef.current = undefined
      /**
       * 本机刚回到已开局房间（刷新/新标签页）：向还在场的对端请求快照追帧。
       *
       * 广播/中继链路没有可靠的建链握手，首次请求可能比对方会话先到而丢失，
       * 因此每 500ms 重试一次，直到收到快照（resyncs 增长）或超时 5 秒。
       */
      // 刷新的一侧、或同一页网络抖动后重建的受邀方，都主动找房主要一次快照对齐；
      // 房主保留状态会推快照，这里双保险（重连窗口里消息可能早于本端会话就绪而丢掉）。
      const resumedGuest = !lobbyIsHost && !spectator && startFrame !== undefined
      const catchUpNeeded = needsCatchUpRef.current || forceCatchUpRef.current || resumedGuest
      if (catchUpNeeded && session.snapshot().resyncs === resyncsBeforeReplay) {
        const baseline = session.snapshot().resyncs
        const request = (): boolean => {
          if (runtime.current.session !== session) return false
          if (session.snapshot().resyncs > baseline) return false
          session.requestSnapshot()
          return true
        }
        if (request()) {
          const timer = setInterval(() => {
            if (!request()) clearInterval(timer)
          }, 500)
          setTimeout(() => clearInterval(timer), 5000)
        }
      }
      /**
       * 房主保留了中断前的进度：主动推一份当前快照，让对端（无论新开还是同页重连）
       * 都对齐到同一帧。广播链路可能比对方会话先就绪，再补推一次覆盖建链窗口。
       */
      if (lobbyIsHost && !spectator && startFrame !== undefined) {
        session.pushSnapshot()
        setTimeout(() => {
          if (runtime.current.session === session) session.pushSnapshot()
        }, 600)
      }
      if (catchUpNeeded) forceCatchUpRef.current = false
      if (startFrame !== undefined) setNotice('对局已恢复')
      // 如果建链/加载 ROM 期间页面已经切到后台，会话一创建就通知对端暂停
      if (globalThis.document?.visibilityState === 'hidden') {
        backgroundPausedRef.current = true
        session.setPaused(true, 'background')
      }
      linkState.active = true

      const loop = (): void => {
        if (!isCurrent()) return
        const entry = runtime.current
        if (!entry.session || !entry.renderer || !entry.emulator) return

        // 节拍必须由**墙钟**决定：早期版本只要有输入就以 rAF 速度猛推
        // （实测 5 秒推进 1017 帧 ≈ 200fps），冲完输入就卡住等对端 → 一顿一顿。
        // 现在每帧都问 FrameClock："这段时间该推进几帧"（含多帧追赶，上限 4）。
        const budget = entry.clock ? entry.clock.advance(performance.now()) : 1
        let advancedCount = 0
        for (let index = 0; index < budget; index += 1) {
          if (!entry.session.pump()) break
          advancedCount += 1
        }
        // 等输入而没消费的预算要退回：否则每次等待都永久慢一帧，
        // 中继下 7% 卡顿会把 60fps 拖到约 56fps（画面节奏变慢、像卡顿）。
        // 下一次 tick 在 FrameClock 的 maxCatchUpFrames 内补齐。
        if (advancedCount < budget && !entry.session.isPaused) {
          entry.clock?.restoreFrames(budget - advancedCount)
        }
        if (advancedCount > 0) entry.renderer.draw(entry.emulator.lastFrame)
        /**
         * 音频节拍：只在真的推进了模拟帧时 pump，和单机版一致。
         *
         * 之前每个 rAF 都调 `pump(advancedCount)`（包括 advancedCount=0）：
         * - rAF 抖动导致某次预算 0 帧时，pump 会立刻补一段静音（爆音/断续来源）；
         * - 锁步等对端输入本来就没产出音频，却按墙钟推静音，恢复后又把追赶多帧
         *   的音频一次性塞进环形缓冲，触发 ringDrop/queueTrim（破音/抽一下）。
         * 现在 0 帧 tick 只跳过，让 AudioPlayer 的 framesDue 累积到下次有帧时一次补齐；
         * 长时间等输入/暂停则直接静音（pause→resume 预填），恢复时不会有旧队列残留。
         */
        const tickNow = performance.now()
        if (entry.session.isPaused) {
          entry.stallSinceMs = null
          if (entry.audio && !entry.audioPaused) {
            entry.audio.pause()
            entry.audio.trimToTarget()
            entry.audioPaused = true
          }
        } else if (advancedCount > 0) {
          entry.stallSinceMs = null
          if (entry.audio && entry.audioPaused) {
            entry.audioPaused = false
            void entry.audio.resume()
          }
          entry.audio?.pump(advancedCount)
        } else {
          if (entry.stallSinceMs === null) entry.stallSinceMs = tickNow
          else if (entry.audio && !entry.audioPaused && tickNow - entry.stallSinceMs >= 80) {
            entry.audio.pause()
            entry.audio.trimToTarget()
            entry.audioPaused = true
          }
        }

        // HUD 必须节流：每帧 setState 会以 60Hz 触发 React 渲染，把主线程压垮，
        // 反而制造卡顿（单机版做了 250ms 节流，联机版曾漏掉）。
        const now = performance.now()
        if (now - entry.lastHudAt >= 250) {
          entry.lastHudAt = now
          const snapshot = entry.session.snapshot()
          setLive({
            frame: snapshot.frame,
            inputDelay: snapshot.inputDelay,
            waiting: snapshot.waiting,
            stallRatio: snapshot.stallRatio,
            desyncs: snapshot.desyncs,
            resyncs: snapshot.resyncs,
            rollbacks: snapshot.rollbacks,
            rttMs: entry.rttMs || snapshot.rttMs,
            fps: snapshot.fps,
            path: entry.path,
            remotePaused: snapshot.remotePaused,
            remotePausedByBackground: snapshot.remotePausedByBackground,
          })
          const quality = qualityRef.current
          if (now - quality.lastAt >= 1000) {
            const elapsedSec = (now - quality.lastSampleAt) / 1000
            // 不能用 snapshot.fps：它是从开局累计的平均值，开局几秒的建链慢会一直被算进去。
            // 质量报告要的是每秒实际推进速度，才能抓到"某一秒明显卡"。
            const instantFps =
              quality.lastSampleAt > 0 && elapsedSec > 0
                ? (snapshot.frame - quality.lastFrame) / elapsedSec
                : snapshot.fps
            // 会话里的 stallRatio 是“等待 tick / 总 tick”，会把一次追赶中的失败尝试也算成卡顿；
            // 质量报告用**帧亏空**（墙钟应推帧数 - 实际推帧数），和 fps 口径一致。
            // 例：fps=60 时哪怕有一次等待，只要赶上来了，帧亏空仍是 0。
            const expectedFps = 1000 / (entry.clock?.frameMs ?? 1000 / 60)
            const expectedFrames = elapsedSec * expectedFps
            const actualFrames = snapshot.frame - quality.lastFrame
            const intervalStallRatio =
              expectedFrames > 0
                ? Math.min(1, Math.max(0, (expectedFrames - actualFrames) / expectedFrames))
                : 0
            quality.lastAt = now
            quality.lastSampleAt = now
            quality.lastFrame = snapshot.frame
            quality.samples.push({
              atMs: now,
              frame: snapshot.frame,
              fps: instantFps,
              inputDelay: snapshot.inputDelay,
              stallRatio: intervalStallRatio,
              maxStallMs: entry.session?.takeRecentMaxStallMs() ?? 0,
              rttMs: entry.rttMs || snapshot.rttMs,
              jitterMs: snapshot.jitterMs,
              desyncs: snapshot.desyncs,
              resends: snapshot.resends,
              path: entry.path,
            })
          }
        }
        entry.raf = requestAnimationFrame(loop)
      }
      runtime.current.raf = requestAnimationFrame(loop)

      // 音频播放器**不阻塞开局**：无音频设备的环境（CI/headless）里 addModule 可能一直等，
      // 所以状态推进/画面上屏不等它；就绪后直接用播放器自带的预填水位开始播放。
      // 不把启动期间积压的整段音频一次灌进去：那会撑爆播放器环形缓冲/触发队列修剪，
      // 听感就是开局的"破音/抽一下"。旧积压直接丢弃，从当前实时点开始发声。
      void createAudioPlayer({ sampleRate: av.sampleRate || 48_000, videoFps: av.fps || 60 })
        .then((created) => {
          const entry = runtime.current
          // 组件卸载 / 已结束 / 已换了一局：这个播放器不再属于任何会话
          if (!isCurrent() || !entry.session) {
            void created.dispose()
            return
          }
          entry.audioRing?.clear()
          entry.audio = created
          entry.audioPaused = false
          entry.stallSinceMs = null
          player = created
        })
        .catch((cause: unknown) => {
          // 无音频设备的环境（headless）不影响画面；记录原因便于排查
          console.warn('[netplay] 音频初始化失败：', cause)
        })
    } catch (cause) {
      cleanupPartial()
      if (isCurrent()) setError(cause instanceof Error ? cause.message : String(cause))
      // 恢复重建失败：把暂存快照放回去，用户点「重试连接」还能继续尝试
    } finally {
      if (isCurrent()) setStarting(false)
    }
  }, [
    lobbyStart,
    lobbyIsHost,
    lobbySlot,
    lobbySignalingChannel,
    lobbyRelayChannel,
    lobbyRttMs,
    lobbyHostPeerId,
    lobbyIsSpectator,
    lobbyPeerId,
    lobbyPeers,
    lobbyRoles,
    lobbyRoomCode,
    props.coreBuildId,
    props.coreId,
    props.profile,
    props.rom,
    onRomReceived,
    isSpectatorProp,
    remotePeerId,
    roomTargetSha1,
  ])

  useEffect(() => {
    if (lobby.start && remotePeerId && !runtime.current.session && !startGuard.current) void startMatch()
  }, [lobby.start, remotePeerId, startMatch])

  /**
   * 断线恢复：对局中对方重新回到房间（room 从非进行中变为 playing 且两名玩家在场）。
   *
   * 双方都会收到这次 room 广播；已有会话的一侧把内核状态序列化暂存后重建传输/会话，
   * 让锁步重新连上（房主保留状态会主动推快照；刷新的一侧向对端请求快照）。
   */
  useEffect(() => {
    if (resumeSeq === resumeHandledSeq.current) return
    resumeHandledSeq.current = resumeSeq
    const session = runtime.current.session
    const emulator = runtime.current.emulator
    if (!session || !emulator) {
      // 本局之前因为“对方主动离开”被销毁：对方重新进房时重新开一局
      if (endedRef.current && lobby.start && remotePeerId) {
        endedRef.current = false
        startGuard.current = false
        restoreStateRef.current = undefined
        forceCatchUpRef.current = true
        setSessionByeAt(null)
        setSessionPeerLeft(false)
        setError(undefined)
        void startMatch()
      }
      return
    }
    let saved: { state: Uint8Array; frame: number } | undefined
    try {
      saved = { state: emulator.serialize(), frame: session.engine.frame }
    } catch {
      saved = undefined
    }
    restoreStateRef.current = saved
    if (!saved) forceCatchUpRef.current = true
    logQualityRef.current()
    setSessionByeAt(null)
    setSessionPeerLeft(false)
    setNotice('对方已回到对局，正在恢复…')
    disposeRuntime()
    startGuard.current = false
    endedRef.current = false
    setError(undefined)
    if (lobby.start && remotePeerId) void startMatch()
  }, [resumeSeq, lobby.start, remotePeerId, startMatch, disposeRuntime])

  /** 受邀方点「重开游戏」：通过现有 signal(restart) 请房主执行（不新增协议消息） */
  useEffect(() => {
    if (!lobbyStart || !lobbyIsHost || isSpectatorProp || !remotePeerId) return
    return lobbySignalingChannel(remotePeerId).onSignal((payload) => {
      if (payload.kind !== 'restart') return
      const session = runtime.current.session
      if (!session) return
      session.restartMatch()
      setNotice('已重开游戏')
    })
  }, [lobbyStart, lobbyIsHost, isSpectatorProp, remotePeerId, lobbySignalingChannel])

  /** 重开游戏：房主直接重置两端，受邀方请求房主执行 */
  const requestRestart = useCallback((): void => {
    const session = runtime.current.session
    if (!session) return
    if (lobbyIsHost) {
      session.restartMatch()
      setNotice('已重开游戏')
      return
    }
    if (!lobbyHostPeerId) return
    lobbySendSignal(lobbyHostPeerId, { kind: 'restart' })
    setNotice('已请求房主重开游戏')
  }, [lobbyHostPeerId, lobbyIsHost, lobbySendSignal])

  // 改键、改连发频率都**不重开一局**：只更新运行时对象
  useEffect(() => {
    runtime.current.keyboard?.setProfile(props.profile)
  }, [props.profile])

  useEffect(() => {
    turboRef.current = turboConfigFromHz(props.turboHz)
  }, [props.turboHz])

  useEffect(() => {
    settingsOpenRef.current = props.settingsOpen ?? false
    // 打开设置时清掉按住状态，避免"改键时角色一直往右跑"
    if (settingsOpenRef.current) runtime.current.keyboard?.reset()
  }, [props.settingsOpen])

  useEffect(() => {
    return () => {
      logQualityRef.current()
      cancelledRef.current = true
      generationRef.current += 1
      const entry = runtime.current
      if (entry.raf) cancelAnimationFrame(entry.raf)
      entry.raf = undefined
      entry.detachKeyboard?.()
      entry.session?.dispose()
      entry.session = undefined
      entry.renderer?.dispose()
      entry.renderer = undefined
      void entry.audio?.dispose()
      entry.audio = undefined
      entry.emulator?.destroy()
      entry.emulator = undefined
    }
  }, [])

  if (!lobby.start) {
    return (
      <Lobby
        lobby={lobby}
        onBack={props.onExit}
        {...(props.rom ? { romName: props.rom.name, romSha1: props.rom.sha1 } : {})}
        transfer={transfer}
        {...(notice ? { notice } : {})}
        library={props.library ?? []}
        onPickTarget={(target) => {
          // 房主换游戏：本机也要跟着换（受邀方切换由上面的 effect 负责）
          void props.onTargetChange?.(target)
        }}
      />
    )
  }

  // 正式版只显示"能不能玩"（同步正常 / 不同步 / 连接中）；帧号、卡顿率、RTT、
  // 传输类型这些是排障用的，收进开发版。
  /**
   * 掉线宽限：暂停推进，倒计时 10 秒；超时才算真的断了。
   * 暂停是必须的 —— 一方继续推进就会 desync（锁步的前提是两边同帧）。
   */
  const graceLeftMs = peerLostAt === null ? 0 : Math.max(0, PEER_GRACE_MS - (now - peerLostAt))
  const graceExpired = peerLostAt !== null && graceLeftMs === 0

  const sessionText = peerLeft
    ? '对方已离开对局 · 本局结束'
    : graceExpired
      ? '对方已断开 · 对局已暂停，等待对方重新连接…'
      : peerLostAt !== null
        ? `对方断线了 · 等待重连 ${Math.ceil(graceLeftMs / 1000)}s`
        : live
          ? describeSession({
              ...live,
              resends: 0,
              hashesSent: 0,
              hashesReceived: 0,
              jitterMs: 0,
              stallTicks: 0,
              maxStallMs: 0,
              simulatedFrames: 0,
            })
          : '正在连接…'
  // 观众要明确知道自己看到的是"别人在打"：混进一句"同步正常"会让人以为是自己在打
  const statusText = props.spectator ? `观战中 · ${sessionText}` : sessionText

  return (
    <div
      className="stage"
      data-testid="netplay-view"
      ref={stageRef}
      data-immersive={fullscreenActive ? '1' : undefined}
    >
      <div className="stage-bar stage-bar-top">
        <div className="stage-title">
          <span className={`status-dot ${live && live.desyncs === 0 ? 'on' : ''}`} aria-hidden="true" />
          <strong>{props.rom?.name ?? '对局'}</strong>
          <span className="chip chip-quiet">{props.spectator ? '观战' : '联机'}</span>
        </div>
        <div className="stage-actions">
          <FullscreenToggle
            getTarget={() => stageRef.current}
            shortcut={!props.settingsOpen}
            onActiveChange={setFullscreenActive}
          />
          <ThemeToggle />
          {!props.spectator && (
            <button
              type="button"
              className="btn-ghost"
              onClick={requestRestart}
              disabled={!live || peerLostAt !== null || peerLeft}
              data-testid="netplay-restart"
              aria-label="重开游戏"
              title={lobbyIsHost ? '重开游戏（双方回到开局）' : '请房主重开游戏（双方回到开局）'}
            >
              <span className="btn-icon">
                <IconReset />
              </span>
              <span className="btn-label">重开游戏</span>
            </button>
          )}
          <button
            type="button"
            className="btn-ghost"
            onClick={props.onOpenSettings}
            data-testid="netplay-settings"
            aria-label="按键设置"
          >
            <span className="btn-icon">
              <IconKeyboard />
            </span>
            <span className="btn-label">按键设置</span>
          </button>
          <button
            type="button"
            className="btn-quiet"
            onClick={props.onExit}
            data-testid="netplay-leave"
            aria-label="离开对局"
          >
            <span className="btn-icon">
              <IconClose />
            </span>
            <span className="btn-label">离开对局</span>
          </button>
        </div>
      </div>

      <div className="stage-screen">
        <div className="stage-fit">
          <canvas ref={canvasRef} className="stage-canvas" data-testid="netplay-canvas" />
        </div>
        {starting && (
          <div className="stage-overlay" data-testid="netplay-starting">
            <h2>
              {transfer.phase === 'sending'
                ? '正在发送 ROM'
                : transfer.phase === 'receiving'
                  ? '正在接收 ROM'
                  : '正在准备对局…'}
            </h2>
            {transfer.phase !== 'idle' && (
              <p className="note" data-testid="netplay-transfer-progress">
                已传输 {transfer.done} / {transfer.total} 块
              </p>
            )}
            <p className="note">
              {transfer.phase === 'idle'
                ? '建立连接并加载内核，请稍候'
                : 'ROM 只在本机与对端之间直传，不经过服务器'}
            </p>
          </div>
        )}
      </div>

      {!props.spectator && (
        <div className="stage-hint stage-sync-hint" data-testid="key-hints">
          <KeyHints profile={props.profile} />
        </div>
      )}

      <div className="stage-bar stage-bar-bottom stage-sync" data-testid="netplay-sync">
        <span className={live && live.desyncs === 0 ? 'sync-ok' : 'sync-bad'}>{statusText}</span>
        <span data-testid="netplay-transport" title="按 ICE 实际选中的候选对推断，不代表物理网络位置">
          {transportPathText(runtime.current.transportLabel, live?.path ?? runtime.current.path)}
        </span>
        {dev && (
          <>
            <span>帧 {live?.frame ?? 0}</span>
            <span>输入延迟 {live?.inputDelay ?? lobby.start.inputDelay} 帧</span>
            <span>RTT {Math.round(live?.rttMs ?? 0)}ms</span>
            <span className={live && live.stallRatio > 0.2 ? 'sync-bad' : ''}>
              卡顿 {Math.round((live?.stallRatio ?? 0) * 100)}%
            </span>
            <span className={live && live.desyncs > 0 ? 'sync-bad' : 'sync-ok'}>
              不同步 {live?.desyncs ?? 0}
            </span>
            {/* 回滚次数：非零说明发生了预测纠正（回滚模式下正常）；锁步模式恒为 0 */}
            <span className={live && live.rollbacks > 0 ? 'sync-bad' : ''}>回滚 {live?.rollbacks ?? 0}</span>
            <DevBadge />
          </>
        )}
      </div>

      {notice && (
        <p className="hint stage-note" data-testid="netplay-notice">
          {notice}
        </p>
      )}

      {error && (
        <p className="alert stage-note" data-testid="netplay-error">
          {error}
          {!runtime.current.session && !peerLeft && (
            <button
              type="button"
              className="btn-quiet"
              data-testid="netplay-retry"
              onClick={() => {
                startGuard.current = false
                void startMatch()
              }}
            >
              重试连接
            </button>
          )}
        </p>
      )}
      {fullscreenActive && <FullscreenExitButton />}
      {props.settingsPanel}
    </div>
  )
}
