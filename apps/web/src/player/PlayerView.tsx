import { useState } from 'react'
import type { InputProfile, KeyboardPort, PlayerCount } from '@erg/input'
import { usePlayer } from './usePlayer.ts'
import { Hud } from './Hud.tsx'
import { describeBinding } from './InputSettings.tsx'

export interface PlayerViewProps {
  coreId: string
  rom: Uint8Array
  romName: string
  profile: InputProfile
  players: PlayerCount
  keyboardPort: KeyboardPort
  turboHz: number
  /** 设置面板是否打开（打开时游戏不接管按键） */
  settingsOpen?: boolean
  onExit(): void
  onOpenSettings(): void
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

export function PlayerView(props: PlayerViewProps) {
  const { coreId, rom, romName, onExit, onOpenSettings, profile } = props
  const player = usePlayer({
    coreId,
    rom,
    romName,
    profile,
    players: props.players,
    keyboardPort: props.keyboardPort,
    turboHz: props.turboHz,
    settingsOpen: props.settingsOpen ?? false,
  })

  const [hudExpanded, setHudExpanded] = useState(false)
  const hint = `移动 ${describeBinding(profile, 'up') === '未绑定' ? '?' : '方向'} · 射击 ${describeBinding(profile, 'b')} · 跳跃 ${describeBinding(profile, 'a')} · 开始 ${describeBinding(profile, 'start')}`

  return (
    <div className="player" data-testid="player">
      <div className="player-topbar">
        <div className="player-title">
          <span className={`badge ${player.status === 'playing' ? 'live' : ''}`}>
            {player.status === 'playing' ? 'LIVE' : 'READY'}
          </span>
          <strong title={romName}>{romName}</strong>
        </div>
        <div className="controls-group">
          {player.status === 'playing' ? (
            <button type="button" onClick={player.pause} data-testid="pause">
              暂停
            </button>
          ) : player.status === 'paused' ? (
            <button type="button" className="primary" onClick={player.resume} data-testid="resume-top">
              继续
            </button>
          ) : null}
          <button type="button" onClick={onOpenSettings} data-testid="open-settings">
            按键说明
          </button>
          <button type="button" onClick={player.reset} data-testid="reset">
            重置
          </button>
          <button type="button" onClick={() => player.setMuted(!player.muted)} data-testid="mute">
            {player.muted ? '开启声音' : '静音'}
          </button>
          <button type="button" onClick={onExit} data-testid="exit">
            退出
          </button>
        </div>
      </div>

      <div className="screen">
        <div className="screen-inner">
          <canvas ref={player.canvasRef} className="player-canvas" data-testid="player-canvas" />
          {player.status !== 'playing' && (
            <div className="screen-overlay">
              {player.status === 'error' ? (
                <>
                  <h2>无法启动</h2>
                  <p className="error-text">{player.error}</p>
                </>
              ) : player.status === 'loading' ? (
                <h2>加载内核…</h2>
              ) : player.status === 'paused' ? (
                <>
                  <h2>已暂停</h2>
                  <button type="button" className="primary" onClick={player.resume} data-testid="resume">
                    继续游戏
                  </button>
                </>
              ) : (
                <>
                  <h2>{romName}</h2>
                  <p>{hint}</p>
                  <button type="button" className="primary" onClick={player.start} data-testid="start">
                    开始游戏
                  </button>
                  <p className="kbd-hint">
                    按 <kbd>{isMac ? '⌘' : 'Ctrl'}</kbd> <kbd>Shift</kbd> <kbd>R</kbd> 可强制刷新以加载新版本
                  </p>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="controls-bar">
        <div className="kbd-hint">{hint}</div>
        <div className="controls-group">
          <span className="badge">{props.players === 1 ? '单人' : '双人'}</span>
          <span className="badge">连发 {props.turboHz}Hz</span>
          <span className="badge">{coreId}</span>
          <button
            type="button"
            className="ghost"
            onClick={() => setHudExpanded((value) => !value)}
            data-testid="hud-toggle"
            aria-expanded={hudExpanded}
          >
            {hudExpanded ? '收起指标' : '详细指标'}
          </button>
        </div>
      </div>

      <Hud hud={player.hud} status={player.status} expanded={hudExpanded} />
    </div>
  )
}
