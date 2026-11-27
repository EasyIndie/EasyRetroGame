/**
 * 播放器编排：内核 + 帧时钟 + 渲染 + 音频 + 输入。
 *
 * MVP 决策（记录在 docs/m1-progress.md）：模拟在主线程运行。
 * 依据：QuickNES 实测 runFrame p95 = 0.14ms，占 16.7ms 帧预算的 1%，
 * 上 Worker 的收益远小于复杂度（OffscreenCanvas 兼容、内存拷贝、调试成本）。
 * 调度逻辑已抽在 `@erg/av` 的 FrameClock 里，v0.2 迁到 Worker 是机械改动。
 */
import { useEffect, useRef, useState } from 'react'
import {
  FrameClock,
  createAudioPlayer,
  createRenderer,
  framesFromAudioClock,
  initialFramesDone,
  isAudioClockTrustworthy,
  shouldUseAudioPacing,
} from '@erg/av'
import type { AudioPlayer } from '@erg/av'
import { AudioRingBuffer } from '@erg/av'
import type { Emulator } from '@erg/emulator-core'
import {
  type InputProfile,
  type KeyboardPort,
  type PlayerCount,
  KeyboardState,
  applyTurbo,
  attachKeyboard,
  pollGamepads,
  resolveInput,
} from '@erg/input'
import { loadEmulator } from './loadCore.ts'
import type { HudSnapshot, PlayerStatus } from './types.ts'

export interface UsePlayerOptions {
  coreId: string
  rom: Uint8Array
  romName: string
  profile: InputProfile
  players: PlayerCount
  keyboardPort: KeyboardPort
}

export interface UsePlayerResult {
  canvasRef: React.RefObject<HTMLCanvasElement | null>
  status: PlayerStatus
  hud: HudSnapshot
  error?: string
  start(): void
  pause(): void
  resume(): void
  reset(): void
  setMuted(muted: boolean): void
  muted: boolean
}

const HUD_INTERVAL_MS = 250
const STAGE_SAMPLE_LIMIT = 240

function pushSample(samples: number[], value: number): void {
  samples.push(value)
  if (samples.length > STAGE_SAMPLE_LIMIT) samples.shift()
}

export function usePlayer(options: UsePlayerOptions): UsePlayerResult {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [status, setStatus] = useState<PlayerStatus>('loading')
  const [error, setError] = useState<string | undefined>(undefined)
  const [muted, setMutedState] = useState(false)
  const [hud, setHud] = useState<HudSnapshot>({
    fps: 0,
    frameTimeMs: 0,
    droppedFrames: 0,
    audioLevel: 0,
    audioTarget: 0,
    underruns: 0,
    audioChunks: 0,
    audioContext: '',
    audioLatencyMs: 0,
    audioQueueMs: 0,
    audioOutputMs: 0,
    audioResyncs: 0,
    audioDropped: 0,
    audioShortages: 0,
    pacing: 'clock',
    audioPlayedFrames: 0,
    stageEmulateMs: 0,
    stageRenderMs: 0,
    stageAudioMs: 0,
    inputDelayFrames: 0,
    scale: 1,
    backend: '-',
  })

  const runtime = useRef<{
    emulator?: Emulator
    renderer?: ReturnType<typeof createRenderer>
    audio?: AudioPlayer
    audioRing?: AudioRingBuffer
    clock?: FrameClock
    keyboard?: KeyboardState
    /** 连发用的单调帧号（只增不减，回放/联机可复现） */
    turboFrame: number
    /** 音频驱动的帧计数：已模拟帧数 & 每帧采样数 */
    audioDrivenFrames: number
    samplesPerFrame: number
    pacing: 'audio' | 'clock'
    /** 音频时钟守卫：上次采样的 played 值与时间，用于判断时钟是否实时 */
    lastPlayed: number
    lastPlayedAt: number
    stage: { emulate: number[]; render: number[]; audio: number[] }
    detach?: () => void
    raf: number | undefined
    running: boolean
    lastFrameMs: number[]
    fpsCounter: { frames: number; since: number }
    muted: boolean
    audioError: string | undefined
  }>({
    stage: { emulate: [], render: [], audio: [] },
    turboFrame: 0,
    audioDrivenFrames: 0,
    samplesPerFrame: 0,
    pacing: 'clock',
    lastPlayed: 0,
    lastPlayedAt: 0,
    running: false,
    lastFrameMs: [],
    fpsCounter: { frames: 0, since: 0 },
    muted: false,
    raf: undefined,
    audioError: undefined,
  })

  // 初始化内核与渲染器（异步），失败时把原因展示给用户
  useEffect(() => {
    let disposed = false
    const state = runtime.current

    const boot = async () => {
      try {
        const audioRing = new AudioRingBuffer(48_000)
        const emulator = await loadEmulator({
          coreId: options.coreId,
          onAudio: (chunk) => {
            const player = runtime.current.audio
            // 音频还没就绪时先缓冲；就绪后直接写入播放器（播放器内部才有读端）
            if (player) player.push(chunk)
            else audioRing.write(chunk)
          },
        })
        if (disposed) {
          emulator.destroy()
          return
        }
        const av = emulator.loadRom(options.rom)

        const canvas = canvasRef.current
        if (!canvas) throw new Error('canvas 未就绪')
        const renderer = createRenderer(canvas)

        state.emulator = emulator
        state.renderer = renderer
        state.audioRing = audioRing
        state.clock = new FrameClock({ fps: av.fps || 60 })
        state.samplesPerFrame = (av.sampleRate || 48_000) / (av.fps || 60)
        state.keyboard = new KeyboardState(options.profile)
        state.detach = attachKeyboard(state.keyboard, globalThis as unknown as never)
        state.fpsCounter = { frames: 0, since: performance.now() }
        setStatus('ready')
      } catch (bootError) {
        setError(bootError instanceof Error ? bootError.message : String(bootError))
        setStatus('error')
      }
    }

    void boot()

    return () => {
      disposed = true
      state.running = false
      if (state.raf) cancelAnimationFrame(state.raf)
      state.detach?.()
      state.audio?.dispose().catch(() => {})
      state.renderer?.dispose()
      state.emulator?.destroy()
      runtime.current = {
        stage: { emulate: [], render: [], audio: [] },
        turboFrame: 0,
        audioDrivenFrames: 0,
        samplesPerFrame: 0,
        pacing: 'clock',
        lastPlayed: 0,
        lastPlayedAt: 0,
        running: false,
        lastFrameMs: [],
        fpsCounter: { frames: 0, since: 0 },
        muted: false,
        raf: undefined,
        audioError: undefined,
      }
    }
  }, [options.coreId, options.rom, options.profile])

  const tick = () => {
    const state = runtime.current
    if (!state.running || !state.emulator || !state.renderer || !state.clock) return

    const now = performance.now()
    const audio = state.audio
    let frames: number
    // 音频时钟守卫：headless / 虚拟音频驱动下 played 可能不按实时增长，
    // 用假时钟驱动模拟会让 FPS 暴涨、队列失控，此时必须回落墙钟。
    let clockTrusted = true
    if (audio) {
      if (state.lastPlayedAt > 0) {
        clockTrusted = isAudioClockTrustworthy({
          playedDelta: audio.stats.playedFrames - state.lastPlayed,
          elapsedMs: now - state.lastPlayedAt,
          sampleRate: audio.stats.sampleRate ?? 48_000,
          // 收紧到 ±5%：真实声卡与标称采样率的偏差远小于 1%，
          // 而在 headless/虚拟音频驱动里 worklet 可能快/慢 5%~30% 地跑。
          // 放宽会让假时钟驱动模拟 → FPS 虚高、队列失控（实测就是如此）。
          tolerance: 0.05,
        })
      }
      state.lastPlayed = audio.stats.playedFrames
      state.lastPlayedAt = now
    }
    const useAudioPacing =
      audio !== undefined &&
      clockTrusted &&
      shouldUseAudioPacing({
        contextState: audio.stats.contextState,
        samplesPerFrame: state.samplesPerFrame,
      })
    state.pacing = useAudioPacing ? 'audio' : 'clock'
    if (audio && useAudioPacing) {
      // ── 音频驱动节拍（audio-driven pacing）──
      // 设备已消费 playedFrames 个采样，那么"此刻应该模拟到第 playedFrames/samplesPerFrame 帧"。
      // 这样音频产出与消费从构造上平衡，队列恒定、音画天然同步，
      // 不再需要"按墙钟推音频 + 猜队列 + 丢帧"这一套启发式。
      // 代价：机器慢时会掉视频帧（画面卡一下），但声音永远不断、不滞后 —— 这是正确取舍。
      frames = framesFromAudioClock({
        playedFrames: audio.stats.playedFrames,
        samplesPerFrame: state.samplesPerFrame,
        framesDone: state.audioDrivenFrames,
      })
      state.audioDrivenFrames += frames
      state.clock.reset(now)
    } else {
      frames = state.clock.advance(now)
      state.audioDrivenFrames += frames
    }
    const frameStarted = performance.now()

    if (frames > 0) {
      const [port0, port1] = resolveInput({
        keyboard: state.keyboard?.bits() ?? 0,
        gamepads: pollGamepads(() => navigator.getGamepads?.() ?? []),
        players: options.players,
        keyboardPort: options.keyboardPort,
      })
      // 连发在输入层展开成普通按键脉冲（与内核无关，跨内核行为一致）
      const turboPort0 = applyTurbo(port0, state.turboFrame)
      const turboPort1 = applyTurbo(port1, state.turboFrame)
      state.emulator.setInput(0, turboPort0)
      state.emulator.setInput(1, turboPort1)
      state.turboFrame += 1

      // 调试/自动化钩子：e2e 与 HUD 需要能直接看到"内核实际收到的位"
      ;(globalThis as unknown as { __ergInput?: unknown }).__ergInput = {
        frame: state.turboFrame,
        raw: [port0, port1],
        applied: [turboPort0, turboPort1],
      }

      const emulateStarted = performance.now()
      let frame = state.emulator.runFrame()
      for (let index = 1; index < frames; index += 1) frame = state.emulator.runFrame()
      const emulateMs = performance.now() - emulateStarted

      const renderStarted = performance.now()
      state.renderer.draw(frame)
      const renderMs = performance.now() - renderStarted

      const audioStarted = performance.now()
      if (state.audio) {
        state.audio.pump(frames)
        // 诊断钩子：HUD 之外的量化数据（e2e 与用户自查都可读）
        ;(globalThis as unknown as { __ergAudio?: unknown }).__ergAudio = state.audio.stats
      } else state.audioRing?.clear()
      const audioMs = performance.now() - audioStarted

      pushSample(state.stage.emulate, emulateMs)
      pushSample(state.stage.render, renderMs)
      pushSample(state.stage.audio, audioMs)

      const frameTime = performance.now() - frameStarted
      state.lastFrameMs.push(frameTime)
      if (state.lastFrameMs.length > 240) state.lastFrameMs.shift()
      state.fpsCounter.frames += frames
    }

    // HUD 节流更新，避免每帧触发 React 渲染
    const elapsed = now - state.fpsCounter.since
    if (elapsed >= HUD_INTERVAL_MS) {
      const sorted = [...state.lastFrameMs].sort((a, b) => a - b)
      const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
      const audio = state.audio?.stats
      const stageP95 = (samples: number[]) => {
        if (samples.length === 0) return 0
        const sorted = [...samples].sort((a, b) => a - b)
        return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
      }
      setHud({
        fps: (state.fpsCounter.frames * 1000) / elapsed,
        frameTimeMs: p95,
        droppedFrames: state.clock.droppedFrames,
        audioLevel: audio?.level ?? state.audioRing?.level ?? 0,
        audioTarget: audio?.targetLevel ?? 0,
        underruns: audio?.underruns ?? 0,
        audioChunks: audio?.chunksSent ?? 0,
        audioContext: audio?.contextState ?? '',
        audioLatencyMs: audio?.totalLatencyMs ?? 0,
        audioQueueMs: audio?.queueLatencyMs ?? 0,
        audioOutputMs: audio?.outputLatencyMs ?? 0,
        audioResyncs: audio?.resyncs ?? 0,
        audioShortages: audio?.shortages ?? 0,
        pacing: state.pacing,
        audioDropped: audio?.droppedFrames ?? 0,
        audioPlayedFrames: audio?.playedFrames ?? 0,
        stageEmulateMs: stageP95(state.stage.emulate),
        stageRenderMs: stageP95(state.stage.render),
        stageAudioMs: stageP95(state.stage.audio),
        ...(state.audioError ? { audioError: state.audioError } : {}),
        inputDelayFrames: 0,
        scale: state.renderer.stats.scale,
        backend: state.renderer.stats.backend,
      })
      state.fpsCounter = { frames: 0, since: now }
    }

    state.raf = requestAnimationFrame(tick)
  }

  const start = () => {
    const state = runtime.current
    if (!state.emulator || state.running) return
    state.running = true
    state.clock?.reset()
    // 每次开始视为新会话：清空丢帧统计，避免把启动期抖动算进本次游戏
    if (state.clock) state.clock.droppedFrames = 0
    setStatus('playing')

    // 音频必须在用户手势内创建（自动播放策略）。
    // 注：无音频输出设备的环境（如 CI headless）里 addModule 可能**永不 resolve**，
    // 因此必须加超时并显式降级，否则会被误判为"音频正常但没声音"。
    if (!state.audio && !state.muted && state.audioRing) {
      const emulatorAv = state.emulator.avInfo
      const AUDIO_INIT_TIMEOUT_MS = 1500
      const initAudio = createAudioPlayer({
        sampleRate: emulatorAv.sampleRate || 48_000,
        videoFps: emulatorAv.fps || 60,
      })
      const timeout = new Promise<never>((_, reject) => {
        setTimeout(
          () => reject(new Error('音频初始化超时（环境可能没有音频输出设备）')),
          AUDIO_INIT_TIMEOUT_MS,
        )
      })
      Promise.race([initAudio, timeout])
        .then((audio) => {
          if (!runtime.current.running) {
            void audio.dispose()
            return
          }
          runtime.current.audio = audio
          // 关键：把帧计数**对齐到音频已播放量**，否则 behind = target - 0 会很大，
          // 接下来每个 tick 都跑满 4 帧去"追赶" → 反而超产音频、队列上涨、触发丢弃。
          runtime.current.audioDrivenFrames = initialFramesDone(
            audio.stats.playedFrames,
            runtime.current.samplesPerFrame || 800,
          )
          // 把音频初始化期间积压的数据转交给播放器（否则永远只有"启动后的新数据"）
          const backlog =
            runtime.current.audioRing?.drain(runtime.current.audioRing.level) ?? new Int16Array(0)
          if (backlog.length > 0) audio.push(backlog)
        })
        .catch((audioError: unknown) => {
          // 音频失败不影响画面，但必须让用户/HUD 看到原因，而不是装作没事
          const message = audioError instanceof Error ? audioError.message : String(audioError)
          runtime.current.audioError = message
          console.warn('[audio] 初始化失败：', message)
        })
    } else {
      void state.audio?.resume()
    }

    state.raf = requestAnimationFrame(tick)
  }

  const pause = () => {
    const state = runtime.current
    if (!state.running) return
    state.running = false
    if (state.raf) cancelAnimationFrame(state.raf)
    state.raf = undefined
    // 必须通知音频立刻停声，否则缓冲里剩余的 33ms 音频会继续播完（"暂停了还在响"）
    state.audio?.pause()
    setStatus('paused')
  }

  const resume = () => {
    const state = runtime.current
    if (state.running) return
    state.clock?.reset()
    state.running = true
    void state.audio?.resume()
    setStatus('playing')
    state.raf = requestAnimationFrame(tick)
  }

  const reset = () => {
    runtime.current.emulator?.reset()
  }

  const setMuted = (next: boolean) => {
    runtime.current.muted = next
    setMutedState(next)
    if (next) runtime.current.audio?.pause()
    else void runtime.current.audio?.resume()
  }

  return { canvasRef, status, hud, ...(error ? { error } : {}), start, pause, resume, reset, setMuted, muted }
}
