import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import type { InputProfile, KeyboardPort, PlayerCount } from '@erg/input'
import { usePlayer } from './usePlayer.ts'
import { TouchControls } from '../ui/TouchControls.tsx'
import { type JoypadButton, createTouchState } from '@erg/input'
import { Hud } from './Hud.tsx'
import { DevBadge } from '../ui/DevBadge.tsx'
import { KeyHints } from '../ui/KeyHints.tsx'
import { ThemeToggle } from '../ui/ThemeToggle.tsx'
import { FullscreenToggle } from '../ui/FullscreenToggle.tsx'
import { useImmersiveChrome } from '../ui/useImmersiveChrome.ts'
import {
  IconClose,
  IconKeyboard,
  IconPause,
  IconPlay,
  IconReset,
  IconVolume,
  IconVolumeOff,
} from '../ui/icons.tsx'
import { useDevMode } from '../dev/useDevMode.ts'

export interface PlayerViewProps {
  coreId: string
  rom: Uint8Array
  romName: string
  /** ROM 指纹：电池存档按它归档 */
  romSha1?: string
  profile: InputProfile
  players: PlayerCount
  keyboardPort: KeyboardPort
  turboHz: number
  /** 设置面板是否打开（打开时游戏不接管按键） */
  settingsOpen?: boolean
  onExit(): void
  onOpenSettings(): void
  /** 设置面板必须渲染在 .stage 内部：全屏时只有该元素的子树可见 */
  settingsPanel?: ReactNode
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/**
 * 单人游戏界面。
 *
 * 结构（对齐"游戏机"而不是"网页应用"）：
 *   - 顶部一条悬浮栏：标题 + 环境标签 + 次要操作
 *   - 中间画面独占，四周留白压缩到最小
 *   - 底部一条悬浮坞：主操作（暂停/继续）+ 设置 + 退出
 * 运行指标与内核信息只在开发版出现（正式版玩家不需要，也不应该看到）。
 */
export function PlayerView(props: PlayerViewProps) {
  const dev = useDevMode()
  const { coreId, rom, romName, onExit, onOpenSettings } = props
  /**
   * 触屏控制器：只在触屏设备上显示（CSS `pointer: coarse`），桌面完全不出现。
   * 状态放在组件里（不是 hook 里），因为这个对象要同时给"输入采样"和"按钮高亮"用。
   */
  const touch = useMemo(() => createTouchState(), [])
  const [touchPressed, setTouchPressed] = useState<readonly JoypadButton[]>([])
  const [fullscreenActive, setFullscreenActive] = useState(false)
  const chromeVisible = useImmersiveChrome(fullscreenActive)
  const player = usePlayer({
    coreId,
    rom,
    romName,
    ...(props.romSha1 ? { romSha1: props.romSha1 } : {}),
    profile: props.profile,
    players: props.players,
    keyboardPort: props.keyboardPort,
    turboHz: props.turboHz,
    settingsOpen: props.settingsOpen ?? false,
    touch,
  })

  useEffect(() => {
    const timer = setInterval(() => setTouchPressed([...touch.pressed()]), 100)
    return () => clearInterval(timer)
  }, [touch])

  const stageRef = useRef<HTMLDivElement | null>(null)
  const [hudExpanded, setHudExpanded] = useState(false)
  const playing = player.status === 'playing'
  const paused = player.status === 'paused'

  return (
    <div
      className="stage"
      data-testid="player"
      ref={stageRef}
      data-immersive={fullscreenActive ? '1' : undefined}
      data-chrome-visible={chromeVisible ? '1' : '0'}
    >
      <div className="stage-bar stage-bar-top">
        <div className="stage-title">
          <span className={`status-dot ${playing ? 'on' : ''}`} aria-hidden="true" />
          <strong title={romName}>{romName}</strong>
        </div>
        <div className="stage-actions">
          <FullscreenToggle
            getTarget={() => stageRef.current}
            shortcut={!props.settingsOpen}
            onActiveChange={setFullscreenActive}
          />
          <ThemeToggle />
          {paused ? (
            <button
              type="button"
              className="btn-go"
              onClick={player.resume}
              data-testid="resume-top"
              aria-label="继续"
            >
              <span className="btn-icon">
                <IconPlay />
              </span>
              <span className="btn-label">继续</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn-ghost"
              onClick={player.pause}
              disabled={!playing}
              data-testid="pause"
              aria-label="暂停"
            >
              <span className="btn-icon">
                <IconPause />
              </span>
              <span className="btn-label">暂停</span>
            </button>
          )}
          <button
            type="button"
            className="btn-ghost"
            onClick={onOpenSettings}
            data-testid="open-settings"
            aria-label="按键设置"
          >
            <span className="btn-icon">
              <IconKeyboard />
            </span>
            <span className="btn-label">按键设置</span>
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => player.setMuted(!player.muted)}
            data-testid="mute"
            aria-label={player.muted ? '开声音' : '静音'}
          >
            <span className="btn-icon">{player.muted ? <IconVolumeOff /> : <IconVolume />}</span>
            <span className="btn-label">{player.muted ? '开声音' : '静音'}</span>
          </button>
          <button
            type="button"
            className="btn-ghost act-secondary"
            onClick={player.reset}
            data-testid="reset"
            aria-label="重置"
          >
            <span className="btn-icon">
              <IconReset />
            </span>
            <span className="btn-label">重置</span>
          </button>
          <button type="button" className="btn-quiet" onClick={onExit} data-testid="exit" aria-label="退出">
            <span className="btn-icon">
              <IconClose />
            </span>
            <span className="btn-label">退出</span>
          </button>
        </div>
      </div>

      <div className="stage-screen">
        <div className="stage-fit">
          <canvas ref={player.canvasRef} className="stage-canvas" data-testid="player-canvas" />
        </div>
        {player.status !== 'playing' && (
          <div className="stage-overlay">
            {player.status === 'error' ? (
              <>
                <h2>无法启动</h2>
                <p className="error-text">{player.error}</p>
                <button type="button" className="btn-ghost" onClick={onExit}>
                  返回
                </button>
              </>
            ) : player.status === 'loading' ? (
              <h2>加载中…</h2>
            ) : paused ? (
              <>
                <h2>已暂停</h2>
                <button type="button" className="btn-play" onClick={player.resume} data-testid="resume">
                  继续游戏
                </button>
              </>
            ) : (
              <>
                <h2>{romName}</h2>
                <button type="button" className="btn-play" onClick={player.start} data-testid="start">
                  开始游戏
                </button>
                <p className="kbd-hint">
                  按 <kbd>{isMac ? '⌘' : 'Ctrl'}</kbd> <kbd>Shift</kbd> <kbd>R</kbd> 可强制刷新
                </p>
              </>
            )}
          </div>
        )}
      </div>

      <div className="stage-bar stage-bar-bottom">
        <TouchControls touch={touch} pressed={touchPressed} disabled={props.settingsOpen ?? false} />

        <div className="stage-hint" data-testid="key-hints">
          <KeyHints profile={props.profile} />
        </div>
        <div className="stage-meta">
          {player.sram.size > 0 && (
            <span
              className="chip"
              data-testid="sram-chip"
              data-restored={player.sram.restored ? '1' : '0'}
              title={
                player.sram.error
                  ? player.sram.error
                  : player.sram.restored
                    ? '已读取本机存档，游戏中自动保存'
                    : '游戏进度会自动保存到本机'
              }
            >
              {player.sram.error ? '存档异常' : player.sram.savedAt ? '存档已保存' : '自动存档'}
            </span>
          )}
          {dev && (
            <>
              <span className="chip">{props.players === 1 ? '单人' : '双人'}</span>
              <span className="chip">连发 {props.turboHz}Hz</span>
              {dev && <DevBadge />}
              <button
                type="button"
                className="btn-quiet"
                onClick={() => setHudExpanded((value) => !value)}
                data-testid="hud-toggle"
                aria-expanded={hudExpanded}
              >
                {hudExpanded ? '收起指标' : '指标'}
              </button>
            </>
          )}
        </div>
      </div>

      {dev && <Hud hud={player.hud} status={player.status} expanded={hudExpanded} />}
      {props.settingsPanel}
    </div>
  )
}
