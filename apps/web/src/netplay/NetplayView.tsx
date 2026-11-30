import { useCallback, useEffect, useRef, useState } from 'react'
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
import type { Transport } from '@erg/protocol'
import { NetplaySession, describeSession, recommendInputDelay } from '@erg/netplay'
import { createRelayTransport, createWebRtcTransport, parseIceServers } from '@erg/transport-webrtc'
import { createBroadcastTransport } from '@erg/transport-broadcast'
import { loadEmulator } from '../player/loadCore.ts'
import { PEER_GRACE_MS } from './lobby-state.ts'
import { Lobby } from './Lobby.tsx'
import { DevBadge } from '../ui/DevBadge.tsx'
import { KeyHints } from '../ui/KeyHints.tsx'
import { ThemeToggle } from '../ui/ThemeToggle.tsx'
import { FullscreenToggle } from '../ui/FullscreenToggle.tsx'
import { IconClose, IconKeyboard } from '../ui/icons.tsx'
import { useDevMode } from '../dev/useDevMode.ts'
import { useLobby } from './useLobby.ts'

export interface NetplayViewProps {
  coreId: string
  coreBuildId: string
  rom: { name: string; sha1: string; bytes: Uint8Array }
  displayName: string
  /** 内置免费游戏 id（邀请链接用） */
  gameId?: string
  profile: InputProfile
  turboHz: number
  initialRoom?: string
  /** 设置面板是否打开（打开时要暂停接管按键，否则改键会被游戏吃掉） */
  settingsOpen?: boolean
  onOpenSettings(): void
  onExit(): void
}

interface LiveSession {
  frame: number
  inputDelay: number
  waiting: boolean
  stallRatio: number
  desyncs: number
  rttMs: number
  fps: number
}

/**
 * 联机流程：大厅（建房/加入）→ 双方就绪 → WebRTC 建链 → 锁步开打。
 *
 * 双方各自跑同一份内核，只交换输入；画面由本地渲染。
 * 因此 ROM 指纹与 coreBuildId 必须完全一致（大厅阶段已比对）。
 */
export function NetplayView(props: NetplayViewProps) {
  const dev = useDevMode()
  const lobby = useLobby({
    coreId: props.coreId,
    coreBuildId: props.coreBuildId,
    romSha1: props.rom.sha1,
    romName: props.rom.name,
    ...(props.gameId ? { gameId: props.gameId } : {}),
    displayName: props.displayName,
    ...(props.initialRoom ? { initialRoom: props.initialRoom } : {}),
  })

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  // 连发与"设置面板是否打开"都用 ref 读取最新值：
  // 放进主 effect 的依赖里会导致改一个键位就 dispose 整个对局（联机中途崩局）。
  const turboRef = useRef(turboConfigFromHz(props.turboHz))
  const settingsOpenRef = useRef(props.settingsOpen ?? false)
  const runtime = useRef<{
    emulator: Emulator | undefined
    renderer: Renderer | undefined
    audio: AudioPlayer | undefined
    audioRing: AudioRingBuffer | undefined
    keyboard: KeyboardState | undefined
    detachKeyboard: (() => void) | undefined
    session: NetplaySession | undefined
    transportLabel: 'P2P' | '中继' | '本机'
    clock: FrameClock | undefined
    raf: number | undefined
    lastHudAt: number
    rttMs: number
  }>({
    emulator: undefined,
    renderer: undefined,
    audio: undefined,
    audioRing: undefined,
    keyboard: undefined,
    detachKeyboard: undefined,
    session: undefined,
    transportLabel: 'P2P',
    clock: undefined,
    raf: undefined,
    lastHudAt: 0,
    rttMs: 0,
  })

  const [live, setLive] = useState<LiveSession | null>(null)
  const [error, setError] = useState<string | undefined>(undefined)
  const [starting, setStarting] = useState(false)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  /**
   * 对端掉线时间戳（宽限期起点）；null = 正常。
   *
   * 两个来源都要接：
   *   - 信令层（`lobby.peerLostAt`）：对方关页面/断网 → 服务端通知，最可靠；
   *   - 传输层（session 的 bye）：对局中数据通道先断的情况。
   */
  const [sessionByeAt, setSessionByeAt] = useState<number | null>(null)
  const peerLostAt = lobby.peerLostAt ?? sessionByeAt
  /** 宽限倒计时用的"现在"：每 500ms 走一格（只在掉线时才转） */
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (peerLostAt === null) return
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [peerLostAt])

  // 宽限期内对端回来（大厅快照里重新出现两个人）→ 清掉掉线状态并恢复推进
  useEffect(() => {
    if (peerLostAt !== null && lobby.peers.length >= 2) {
      setSessionByeAt(null)
      setNotice('对方回来了，继续对局')
    }
  }, [lobby.peers.length, peerLostAt])

  // 暂停/恢复跟着掉线状态走：掉线时必须停（锁步两端同帧才安全）
  useEffect(() => {
    runtime.current.session?.setPaused(peerLostAt !== null)
  }, [peerLostAt])

  const remotePeerId = lobby.peers.find((peer) => peer.peerId !== lobby.peerId)?.peerId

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
  } = lobby

  const startMatch = useCallback(async () => {
    if (!lobbyStart || !remotePeerId || starting) return
    setStarting(true)
    setError(undefined)
    try {
      // 传输选择：
      //   auto（默认）  先试 P2P（WebRTC），8 秒内连不上就自动降级到**中继**（走信令服务器转发），
      //                 保证任何网络都能开局；中继带宽极小（约 3.6KB/s/人）。
      //   broadcast    本机双标签（BroadcastChannel），无需网络
      //   relay        直接中继（排查用）
      const params = new URLSearchParams(globalThis.location?.search ?? '')
      const mode = params.get('transport') ?? 'auto'
      let transport: Transport
      let transportLabel: 'P2P' | '中继' | '本机' = 'P2P'

      if (mode === 'broadcast') {
        transport = createBroadcastTransport({ channel: lobbyRoomCode, selfId: lobbyPeerId })
        transportLabel = '本机'
      } else if (mode === 'relay') {
        transport = createRelayTransport({ channel: lobbyRelayChannel(remotePeerId), to: remotePeerId })
        transportLabel = '中继'
      } else {
        // 构造与连接都要在 try 里：某些环境（浏览器策略、隐私插件、无 WebRTC 的内核）
        // 连 `new RTCPeerConnection(...)` 都会直接抛异常，此时也必须能降级到中继。
        let p2p: ReturnType<typeof createWebRtcTransport> | undefined
        try {
          p2p = createWebRtcTransport({
            role: lobbyIsHost ? 'host' : 'guest',
            signaling: lobbySignalingChannel(remotePeerId),
            iceServers: parseIceServers(params.get('ice')),
            connectTimeoutMs: 8000,
            onQuality: (quality) => {
              runtime.current.rttMs = quality.rttMs
            },
          })
          await p2p.connect()
          transport = p2p
          transportLabel = 'P2P'
        } catch (cause) {
          const diagnostic = p2p?.diagnostics
          p2p?.close()
          console.warn('[netplay] P2P 失败，降级中继：', cause, diagnostic)
          const reason = cause instanceof Error ? cause.message : '未知原因'
          // 没有 relay 候选 = 没配 TURN，严格 NAT / 跨网段必然打不通，提示要具体
          const noTurn = diagnostic && !diagnostic.candidateTypes.relay
          setNotice(
            `P2P 未连上（${reason}）。${
              noTurn ? '本地候选里没有 relay，说明当前没有 TURN 服务器，严格 NAT 或跨网段会失败。' : ''
            }已自动切换到中继模式。`,
          )
          transport = createRelayTransport({
            channel: lobbyRelayChannel(remotePeerId),
            to: remotePeerId,
          })
          transportLabel = '中继'
        }
      }

      const audioRing = new AudioRingBuffer(48_000)
      const emulator = await loadEmulator({
        coreId: props.coreId,
        onAudio: (chunk) => {
          const player = runtime.current.audio
          if (player) player.push(chunk)
          else audioRing.write(chunk)
        },
      })
      const av = emulator.loadRom(props.rom.bytes)

      const canvas = canvasRef.current
      if (!canvas) throw new Error('canvas 未就绪')
      const renderer = createRenderer(canvas)

      const keyboard = new KeyboardState(props.profile)
      // 设置面板打开时不接管按键：否则改键时游戏也在响应，且 preventDefault 会让输入框收不到键
      const detachKeyboard = attachKeyboard(keyboard, globalThis as unknown as never, {
        enabled: () => !settingsOpenRef.current,
      })

      // 中继模式比 P2P 多一跳：按 2×（客户端↔服务器 RTT）估算对端往返；
      // 服务端下发的是保守默认值，这里用实测值覆盖，否则会持续卡帧（实测卡顿 84%）。
      const relayRtt = lobbyRttMs * 2
      // 中继比 P2P 多一跳，且服务端转发有调度抖动：在实测 RTT 之外再加 1 帧余量。
      // 否则延迟会正好落在临界点上（实测 RTT 17ms → 2 帧，卡顿率 4% 且频繁显示"等待对方输入"）。
      const initialDelay =
        transportLabel === '中继'
          ? Math.min(12, recommendInputDelay({ rttMs: Math.max(relayRtt, 60) }) + 1)
          : lobbyStart.inputDelay

      const session = new NetplaySession({
        emulator,
        transport,
        localSlot: (lobbySlot ?? 0) as 0 | 1,
        players: lobbyStart.players,
        coreBuildId: props.coreBuildId,
        inputDelay: initialDelay,
        transportKind: transportLabel === '中继' ? 'relay' : 'p2p',
        initialRttMs: transportLabel === '中继' ? relayRtt : 0,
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
        onDesync: ({ frame }) => setError(`第 ${frame} 帧检测到不同步。请确认双方 ROM 与内核完全一致。`),
        onRemoteBye: () => {
          // 不立刻结束对局：先走 10 秒宽限（见 PEER_GRACE_MS），
          // 网络抖动/切后台很常见，一次抖动就把人踢出去会让产品显得不稳。
          setSessionByeAt(Date.now())
        },
      })

      runtime.current = {
        emulator,
        renderer,
        audio: undefined,
        audioRing,
        keyboard,
        detachKeyboard,
        session,
        transportLabel,
        clock: new FrameClock({ fps: av.fps || 60, maxCatchUpFrames: 4 }),
        raf: undefined,
        lastHudAt: 0,
        rttMs: 0,
      }

      const loop = (): void => {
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
        if (advancedCount > 0) entry.renderer.draw(entry.emulator.lastFrame)
        entry.audio?.pump(advancedCount)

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
            rttMs: entry.rttMs || snapshot.rttMs,
            fps: snapshot.fps,
          })
        }
        entry.raf = requestAnimationFrame(loop)
      }
      runtime.current.raf = requestAnimationFrame(loop)

      // 音频播放器**不阻塞开局**：无音频设备的环境（CI/headless）里 addModule 会等满超时，
      // 早期把它放在会话启动之前，导致点"准备"后要卡 2 秒以上才出画面。
      // 就绪前的音频先由 AudioRingBuffer 接住，之后再灌入播放器。
      void Promise.race([
        createAudioPlayer({ sampleRate: av.sampleRate || 48_000, videoFps: av.fps || 60 }).catch(
          () => undefined,
        ),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2000)),
      ]).then((player) => {
        const entry = runtime.current
        if (!player || !entry.session) {
          void player?.dispose()
          return
        }
        const backlog = entry.audioRing
        if (backlog) {
          const data = backlog.drain(backlog.level)
          if (data.length > 0) player.push(data)
        }
        entry.audio = player
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setStarting(false)
    }
  }, [
    lobbyStart,
    lobbyIsHost,
    lobbySlot,
    lobbySignalingChannel,
    lobbyRelayChannel,
    lobbyRttMs,
    lobbyRoomCode,
    lobbyPeerId,
    props.coreBuildId,
    props.coreId,
    props.profile,
    props.rom.bytes,
    remotePeerId,
    starting,
  ])

  useEffect(() => {
    if (lobby.start && remotePeerId && !runtime.current.session) void startMatch()
  }, [lobby.start, remotePeerId, startMatch])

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
      const entry = runtime.current
      if (entry.raf) cancelAnimationFrame(entry.raf)
      entry.detachKeyboard?.()
      entry.session?.dispose()
      entry.renderer?.dispose()
      void entry.audio?.dispose()
      entry.emulator?.destroy()
    }
  }, [])

  if (!lobby.start) return <Lobby lobby={lobby} onBack={props.onExit} romName={props.rom.name} />

  // 正式版只显示"能不能玩"（同步正常 / 不同步 / 连接中）；帧号、卡顿率、RTT、
  // 传输类型这些是排障用的，收进开发版。
  /**
   * 掉线宽限：暂停推进，倒计时 10 秒；超时才算真的断了。
   * 暂停是必须的 —— 一方继续推进就会 desync（锁步的前提是两边同帧）。
   */
  const graceLeftMs = peerLostAt === null ? 0 : Math.max(0, PEER_GRACE_MS - (now - peerLostAt))
  const graceExpired = peerLostAt !== null && graceLeftMs === 0

  const statusText = graceExpired
    ? '对方已断开 · 对局结束'
    : peerLostAt !== null
      ? `对方断线了 · 等待重连 ${Math.ceil(graceLeftMs / 1000)}s`
      : live
        ? describeSession({ ...live, resends: 0, hashesSent: 0, hashesReceived: 0 })
        : '正在连接…'

  return (
    <div className="stage" data-testid="netplay-view" ref={stageRef}>
      <div className="stage-bar stage-bar-top">
        <div className="stage-title">
          <span className={`status-dot ${live && live.desyncs === 0 ? 'on' : ''}`} aria-hidden="true" />
          <strong>{props.rom.name}</strong>
          <span className="chip chip-quiet">联机</span>
        </div>
        <div className="stage-actions">
          <FullscreenToggle getTarget={() => stageRef.current} shortcut={!props.settingsOpen} />
          <ThemeToggle />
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
      </div>

      <div className="stage-hint stage-sync-hint" data-testid="key-hints">
        <KeyHints profile={props.profile} />
      </div>

      <div className="stage-bar stage-bar-bottom stage-sync" data-testid="netplay-sync">
        <span className={live && live.desyncs === 0 ? 'sync-ok' : 'sync-bad'}>{statusText}</span>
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
            <span data-testid="netplay-transport">传输 {runtime.current.transportLabel}</span>
            <DevBadge />
          </>
        )}
      </div>

      {notice && (
        <p className="hint stage-note" data-testid="netplay-notice">
          {notice}
        </p>
      )}

      {starting && <p className="hint stage-note">正在连接…</p>}
      {error && (
        <p className="alert stage-note" data-testid="netplay-error">
          {error}
        </p>
      )}
    </div>
  )
}
