import { useCallback, useEffect, useRef, useState } from 'react'
import { AudioRingBuffer, createAudioPlayer, createRenderer, type AudioPlayer, type Renderer } from '@erg/av'
import type { Emulator } from '@erg/emulator-core'
import { type InputProfile, KeyboardState, attachKeyboard, pollGamepads, resolveInput } from '@erg/input'
import { NetplaySession, describeSession } from '@erg/netplay'
import { createWebRtcTransport } from '@erg/transport-webrtc'
import { createBroadcastTransport } from '@erg/transport-broadcast'
import { loadEmulator } from '../player/loadCore.ts'
import { Lobby } from './Lobby.tsx'
import { useLobby } from './useLobby.ts'

export interface NetplayViewProps {
  coreId: string
  coreBuildId: string
  rom: { name: string; sha1: string; bytes: Uint8Array }
  displayName: string
  profile: InputProfile
  turboHz: number
  initialRoom?: string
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
  const lobby = useLobby({
    coreId: props.coreId,
    coreBuildId: props.coreBuildId,
    romSha1: props.rom.sha1,
    displayName: props.displayName,
    ...(props.initialRoom ? { initialRoom: props.initialRoom } : {}),
  })

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const runtime = useRef<{
    emulator: Emulator | undefined
    renderer: Renderer | undefined
    audio: AudioPlayer | undefined
    audioRing: AudioRingBuffer | undefined
    keyboard: KeyboardState | undefined
    detachKeyboard: (() => void) | undefined
    session: NetplaySession | undefined
    raf: number | undefined
    rttMs: number
  }>({
    emulator: undefined,
    renderer: undefined,
    audio: undefined,
    audioRing: undefined,
    keyboard: undefined,
    detachKeyboard: undefined,
    session: undefined,
    raf: undefined,
    rttMs: 0,
  })

  const [live, setLive] = useState<LiveSession | null>(null)
  const [error, setError] = useState<string | undefined>(undefined)
  const [starting, setStarting] = useState(false)

  const remotePeerId = lobby.peers.find((peer) => peer.peerId !== lobby.peerId)?.peerId

  const startMatch = useCallback(async () => {
    if (!lobby.start || !remotePeerId || starting) return
    setStarting(true)
    setError(undefined)
    try {
      // 传输选择：默认 WebRTC（跨设备）；?transport=broadcast 用同源广播（本机双标签，
      // 用于在没有 STUN/TURN 或浏览器禁用 WebRTC 的环境里验收整条联机链路）。
      const useBroadcast =
        new URLSearchParams(globalThis.location?.search ?? '').get('transport') === 'broadcast'
      const transport = useBroadcast
        ? createBroadcastTransport({ channel: lobby.roomCode, selfId: lobby.peerId })
        : createWebRtcTransport({
            role: lobby.isHost ? 'host' : 'guest',
            signaling: lobby.signalingChannel(remotePeerId),
            onQuality: (quality) => {
              runtime.current.rttMs = quality.rttMs
            },
          })
      if (!useBroadcast) {
        await (transport as ReturnType<typeof createWebRtcTransport>).connect()
      } else {
        // 广播传输无需建链，等对端 hello 即可开始
        await new Promise((resolve) => setTimeout(resolve, 300))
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

      // 音频初始化必须带超时：无音频设备的环境（CI/headless）里 addModule 可能永不 resolve，
      // 否则整条联机流程会卡在"正在建立连接"（单机版已修，联机版曾漏掉）。
      const audio = await Promise.race([
        createAudioPlayer({ sampleRate: av.sampleRate || 48_000, videoFps: av.fps || 60 }).catch(
          () => undefined,
        ),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2000)),
      ])
      if (audio) {
        const backlog = audioRing.drain(audioRing.level)
        if (backlog.length > 0) audio.push(backlog)
      }

      const keyboard = new KeyboardState(props.profile)
      const detachKeyboard = attachKeyboard(keyboard, globalThis as unknown as never)

      const session = new NetplaySession({
        emulator,
        transport,
        localSlot: (lobby.slot ?? 0) as 0 | 1,
        players: lobby.start.players,
        coreBuildId: props.coreBuildId,
        inputDelay: lobby.start.inputDelay,
        readInput: () => {
          const [port0] = resolveInput({
            keyboard: keyboard.bits(),
            gamepads: pollGamepads(() => navigator.getGamepads?.() ?? []),
            players: 1,
            keyboardPort: 0,
          })
          return port0
        },
        onDesync: ({ frame }) => setError(`第 ${frame} 帧检测到不同步。请确认双方 ROM 与内核完全一致。`),
        onRemoteBye: () => setError('对端已离开对局'),
      })

      runtime.current = {
        emulator,
        renderer,
        audio,
        audioRing,
        keyboard,
        detachKeyboard,
        session,
        raf: undefined,
        rttMs: 0,
      }

      const loop = (): void => {
        const entry = runtime.current
        if (!entry.session || !entry.renderer || !entry.emulator) return
        const advanced = entry.session.pump()
        if (advanced) entry.renderer.draw(entry.emulator.lastFrame)
        entry.audio?.pump(advanced ? 1 : 0)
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
        entry.raf = requestAnimationFrame(loop)
      }
      runtime.current.raf = requestAnimationFrame(loop)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setStarting(false)
    }
  }, [
    lobby.start,
    lobby.isHost,
    lobby.slot,
    lobby.signalingChannel,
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

  if (!lobby.start) return <Lobby lobby={lobby} onBack={props.onExit} />

  return (
    <div className="player" data-testid="netplay-view">
      <div className="player-topbar">
        <div className="player-title">
          <span className={`badge ${live ? 'live' : ''}`}>{live ? 'LIVE' : 'SYNC'}</span>
          <strong>{props.rom.name}</strong>
        </div>
        <div className="controls-group">
          <button type="button" onClick={props.onExit} data-testid="netplay-leave">
            离开对局
          </button>
        </div>
      </div>

      <div className="screen">
        <div className="screen-inner">
          <canvas ref={canvasRef} className="player-canvas" data-testid="netplay-canvas" />
        </div>
      </div>

      <div className="sync-bar" data-testid="netplay-sync">
        <span className={live && live.desyncs === 0 ? 'ok' : 'bad'}>
          {live
            ? describeSession({ ...live, resends: 0, hashesSent: 0, hashesReceived: 0 })
            : '正在建立连接…'}
        </span>
        <span>帧 {live?.frame ?? 0}</span>
        <span>输入延迟 {live?.inputDelay ?? lobby.start.inputDelay} 帧</span>
        <span>RTT {Math.round(live?.rttMs ?? 0)}ms</span>
        <span className={live && live.stallRatio > 0.2 ? 'bad' : ''}>
          卡顿 {Math.round((live?.stallRatio ?? 0) * 100)}%
        </span>
        <span className={live && live.desyncs > 0 ? 'bad' : 'ok'}>desync {live?.desyncs ?? 0}</span>
      </div>

      {starting && <p className="hint">正在建立 P2P 连接…</p>}
      {error && (
        <p className="alert" data-testid="netplay-error">
          {error}
        </p>
      )}
    </div>
  )
}
