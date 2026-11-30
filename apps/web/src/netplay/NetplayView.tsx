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
import type { RoomTarget, Transport } from '@erg/protocol'
import type { StoredRomMeta } from '@erg/rom'
import {
  NetplaySession,
  createRomReceiver,
  createRomSender,
  describeSession,
  recommendInputDelay,
} from '@erg/netplay'
import { createRelayTransport, createWebRtcTransport, parseIceServers } from '@erg/transport-webrtc'
import { createBroadcastTransport } from '@erg/transport-broadcast'
import { createFanoutTransport } from './fanout.ts'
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
  /** 大厅里用户自己挑了文件（本机没有房主要求的 ROM 时） */
  onPickRomFile?(file: File, expectedSha1: string): Promise<boolean>
  /** 收到房主直传的 ROM（内存态：上层不要落盘） */
  onRomReceived?(rom: { name: string; sha1: string; bytes: Uint8Array }): void
  /** 用户自己提供文件成功后，交给上层当作当前 ROM */
  onRomUploaded?(meta: { name: string; sha1: string }, bytes: Uint8Array): void
  /** 以观众身份加入（只看不打：不占玩家位、不参与开局判定） */
  spectator?: boolean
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
  /**
   * ROM 直传的 UI 状态机（ADR 0003 第五次决议的护栏都落在这里）：
   * idle → waiting(等对方接受) → sending/receiving → done | error
   */
  const [handoff, setHandoff] = useState<
    | { phase: 'idle' }
    | { phase: 'connecting' }
    | { phase: 'waiting' }
    | { phase: 'sending'; done: number; total: number }
    | { phase: 'receiving'; done: number; total: number }
    | { phase: 'done' }
    | { phase: 'error'; message: string }
  >({ phase: 'idle' })
  /** 收到但对不上目标指纹时也要能看见原因 */
  const handoffCleanup = useRef<(() => void) | undefined>(undefined)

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
    peers: lobbyPeers,
    roles: lobbyRoles,
    isSpectator: lobbyIsSpectator,
    host: lobbyHostPeerId,
  } = lobby

  /**
   * 建一条到指定对端的传输（P2P 优先，失败降级中继）。
   *
   * ⚠️ ROM 直传**不允许**走中继（中继经我们的服务器转发 → 违反 ADR 0003 G1），
   * 所以直传调用时传 `allowRelay: false`：连不上就直接失败，UI 说明原因。
   */
  const createPairTransport = useCallback(
    async (peerId: string, label: { value: 'P2P' | '中继' | '本机' }): Promise<Transport> => {
      const params = new URLSearchParams(globalThis.location?.search ?? '')
      const mode = params.get('transport') ?? 'auto'
      if (mode === 'broadcast') {
        label.value = '本机'
        return createBroadcastTransport({ channel: lobbyRoomCode, selfId: lobbyPeerId })
      }
      if (mode === 'relay') {
        label.value = '中继'
        return createRelayTransport({ channel: lobbyRelayChannel(peerId), to: peerId })
      }
      let p2p: ReturnType<typeof createWebRtcTransport> | undefined
      try {
        p2p = createWebRtcTransport({
          role: lobbyIsHost ? 'host' : 'guest',
          signaling: lobbySignalingChannel(peerId),
          iceServers: parseIceServers(params.get('ice')),
          connectTimeoutMs: 8000,
          onQuality: (quality) => {
            runtime.current.rttMs = quality.rttMs
          },
        })
        await p2p.connect()
        label.value = 'P2P'
        return p2p
      } catch (cause) {
        p2p?.close()
        label.value = '中继'
        throw cause
      }
    },
    [lobbyIsHost, lobbyPeerId, lobbyRelayChannel, lobbyRoomCode, lobbySignalingChannel],
  )

  /**
   * ROM 直传：**只走 P2P**（中继会让服务器碰到 ROM 字节）。
   * 失败时明确告诉用户"这是网络限制，不是文件坏了"。
   */
  const localRom = props.rom
  const onRomReceived = props.onRomReceived
  const startHandoff = useCallback(
    async (role: 'sender' | 'receiver') => {
      if (!remotePeerId) return
      setHandoff({ phase: 'connecting' })
      const params = new URLSearchParams(globalThis.location?.search ?? '')
      const mode = params.get('transport') ?? 'auto'
      if (mode === 'relay') {
        setHandoff({
          phase: 'error',
          message: '当前是强制中继模式：ROM 直传不经过服务器，请改用 P2P 或让对端自备文件。',
        })
        return
      }
      try {
        const label = { value: 'P2P' as 'P2P' | '中继' | '本机' }
        const transport = await createPairTransport(remotePeerId, label)
        if (label.value === '中继') {
          transport.close()
          setHandoff({
            phase: 'error',
            message: 'P2P 没连上（只能走中继）：ROM 直传不经服务器，请换网络或让对端自备文件。',
          })
          return
        }
        handoffCleanup.current?.()
        if (role === 'sender' && localRom) {
          setHandoff({ phase: 'waiting' })
          const sender = createRomSender({
            transport,
            rom: { name: localRom.name, sha1: localRom.sha1, bytes: localRom.bytes },
            onProgress: (done, total) => setHandoff({ phase: 'sending', done, total }),
            onSettled: (result) => {
              if (result === 'already-have') setHandoff({ phase: 'done' })
            },
            onError: (message) => setHandoff({ phase: 'error', message }),
          })
          handoffCleanup.current = () => {
            sender.dispose()
            transport.close()
          }
          return
        }
        const receiver = createRomReceiver({
          transport,
          hasRom: () => false,
          onProgress: (done, total) => setHandoff({ phase: 'receiving', done, total }),
          onReceived: (payload) => {
            setHandoff({ phase: 'done' })
            onRomReceived?.(payload)
          },
          onError: (message) => setHandoff({ phase: 'error', message }),
        })
        handoffCleanup.current = () => {
          receiver.dispose()
          transport.close()
        }
        setHandoff({ phase: 'receiving', done: 0, total: 1 })
      } catch (cause) {
        setHandoff({
          phase: 'error',
          message: cause instanceof Error ? cause.message : String(cause),
        })
      }
    },
    [createPairTransport, localRom, onRomReceived, remotePeerId],
  )

  useEffect(() => {
    return () => handoffCleanup.current?.()
  }, [])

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
    if (!lobbyStart || !remotePeerId || starting) return
    // 受邀方还没拿到 ROM（房主直传未完成）时不能开局：内核无从加载
    if (!props.rom) {
      setNotice('还没有 ROM：等房主发送，或自己选一个文件。')
      return
    }
    setStarting(true)
    setError(undefined)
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
      /**
       * 用对象而不是 let 变量：label 会在 `connectPair` 的闭包里被改，
       * TS 的控制流分析会把 let 收窄成"没被改过"，后面比较就报不可能的类型错误。
       */
      const label = { value: 'P2P' as 'P2P' | '中继' | '本机' }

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

      const connectPair = async (peerId: string): Promise<Transport> => {
        if (mode === 'relay') {
          label.value = '中继'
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
            iceServers: parseIceServers(params.get('ice')),
            connectTimeoutMs: 8000,
            onQuality: (quality) => {
              runtime.current.rttMs = quality.rttMs
            },
          })
          await p2p.connect()
          label.value = 'P2P'
          return p2p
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
          label.value = '中继'
          return createRelayTransport({ channel: lobbyRelayChannel(peerId), to: peerId })
        }
      }

      let transport: Transport
      if (mode === 'broadcast') {
        transport = createBroadcastTransport({ channel: lobbyRoomCode, selfId: lobbyPeerId })
        label.value = '本机'
      } else {
        const connected: Array<{ id: string; transport: Transport }> = []
        for (const peer of targets)
          connected.push({ id: peer.peerId, transport: await connectPair(peer.peerId) })
        if (connected.length === 0) throw new Error('没找到对端（对方可能刚离开房间）')
        transport = connected.length === 1 ? connected[0]!.transport : createFanoutTransport(connected)
      }

      // 观众也需要"玩家槽位"以决定哪个输入来自谁？不需要：观战端两个槽位都收。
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
      // 观众不接管键盘：既不该让游戏响应按键，也避免和"关掉页面"等快捷键抢事件
      const detachKeyboard = spectator
        ? () => {}
        : attachKeyboard(keyboard, globalThis as unknown as never, {
            enabled: () => !settingsOpenRef.current,
          })

      // 中继模式比 P2P 多一跳：按 2×（客户端↔服务器 RTT）估算对端往返；
      // 服务端下发的是保守默认值，这里用实测值覆盖，否则会持续卡帧（实测卡顿 84%）。
      const relayRtt = lobbyRttMs * 2
      // 中继比 P2P 多一跳，且服务端转发有调度抖动：在实测 RTT 之外再加 1 帧余量。
      // 否则延迟会正好落在临界点上（实测 RTT 17ms → 2 帧，卡顿率 4% 且频繁显示"等待对方输入"）。
      const initialDelay =
        label.value === '中继'
          ? Math.min(12, recommendInputDelay({ rttMs: Math.max(relayRtt, 60) }) + 1)
          : lobbyStart.inputDelay

      const session = new NetplaySession({
        emulator,
        transport,
        localSlot: (lobbySlot ?? 0) as 0 | 1,
        players: lobbyStart.players,
        coreBuildId: props.coreBuildId,
        inputDelay:
          // 观众不参与协商：直接采用服务端下发的延迟，保证和玩家同一节奏
          spectator ? lobbyStart.inputDelay : initialDelay,
        transportKind: label.value === '中继' ? 'relay' : 'p2p',
        initialRttMs: label.value === '中继' ? relayRtt : 0,
        ...(spectator ? { role: 'spectator' as const } : {}),
        /**
         * 房主把受邀方的输入转发给观众（星形拓扑的唯一代价）。
         *
         * 直接用 transport.send：fanout 会发给所有成员，回声给受邀方本人无害
         * （玩家侧会忽略自己的 slot）；观众不在时它也只是一次多余的本地发送。
         */
        ...(lobbyIsHost && !spectator ? { mirrorInput: (raw: string) => transport.send(raw) } : {}),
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
        transportLabel: label.value,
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

  if (!lobby.start) {
    return (
      <Lobby
        lobby={lobby}
        onBack={props.onExit}
        {...(props.rom ? { romName: props.rom.name, romSha1: props.rom.sha1 } : {})}
        handoff={handoff}
        onStartHandoff={(role: 'sender' | 'receiver') => void startHandoff(role)}
        library={props.library ?? []}
        onPickTarget={(target) => {
          // 房主换游戏：本机也要跟着换（受邀方切换由上面的 effect 负责）
          void props.onTargetChange?.(target)
        }}
        {...(props.onPickRomFile
          ? {
              onPickFile: (file: File) => {
                const expected = lobby.target?.romSha1 ?? props.rom?.sha1 ?? ''
                void props.onPickRomFile?.(file, expected)
              },
            }
          : {})}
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

  const sessionText = graceExpired
    ? '对方已断开 · 对局结束'
    : peerLostAt !== null
      ? `对方断线了 · 等待重连 ${Math.ceil(graceLeftMs / 1000)}s`
      : live
        ? describeSession({ ...live, resends: 0, hashesSent: 0, hashesReceived: 0 })
        : '正在连接…'
  // 观众要明确知道自己看到的是"别人在打"：混进一句"同步正常"会让人以为是自己在打
  const statusText = props.spectator ? `观战中 · ${sessionText}` : sessionText

  return (
    <div className="stage" data-testid="netplay-view" ref={stageRef}>
      <div className="stage-bar stage-bar-top">
        <div className="stage-title">
          <span className={`status-dot ${live && live.desyncs === 0 ? 'on' : ''}`} aria-hidden="true" />
          <strong>{props.rom?.name ?? '对局'}</strong>
          <span className="chip chip-quiet">{props.spectator ? '观战' : '联机'}</span>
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

      {!props.spectator && (
        <div className="stage-hint stage-sync-hint" data-testid="key-hints">
          <KeyHints profile={props.profile} />
        </div>
      )}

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
