import type { InputProfile, KeyboardPort, PlayerCount } from '@erg/input'
import { usePlayer } from './usePlayer.ts'
import { Hud } from './Hud.tsx'

export interface PlayerViewProps {
  coreId: string
  rom: Uint8Array
  romName: string
  profile: InputProfile
  players: PlayerCount
  keyboardPort: KeyboardPort
  turboHz: number
  onExit(): void
  onOpenSettings(): void
}

export function PlayerView(props: PlayerViewProps) {
  const { coreId, rom, romName, onExit, onOpenSettings } = props
  const player = usePlayer({
    coreId,
    rom,
    romName,
    profile: props.profile,
    players: props.players,
    keyboardPort: props.keyboardPort,
    turboHz: props.turboHz,
  })

  return (
    <div className="player" data-testid="player">
      <div className="player-stage">
        <canvas ref={player.canvasRef} className="player-canvas" data-testid="player-canvas" />
        {player.status !== 'playing' && (
          <div className="player-overlay">
            {player.status === 'error' ? (
              <>
                <strong>无法启动</strong>
                <p>{player.error}</p>
              </>
            ) : player.status === 'loading' ? (
              <strong>加载内核…</strong>
            ) : player.status === 'paused' ? (
              <>
                <strong>已暂停</strong>
                <button type="button" onClick={player.resume} data-testid="resume">
                  继续
                </button>
              </>
            ) : (
              <>
                <strong>{romName}</strong>
                <p>
                  <kbd>W</kbd>
                  <kbd>A</kbd>
                  <kbd>S</kbd>
                  <kbd>D</kbd> 移动 · <kbd>J</kbd> 射击 · <kbd>K</kbd> 跳跃 · <kbd>L</kbd> 连射 · <kbd>I</kbd>{' '}
                  开始
                </p>
                <button type="button" onClick={player.start} data-testid="start">
                  开始游戏
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <div className="player-bar">
        <span className="player-name" title={romName}>
          {romName}
        </span>
        <div className="player-actions">
          {player.status === 'playing' ? (
            <button type="button" onClick={player.pause} data-testid="pause">
              暂停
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

      <Hud hud={player.hud} status={player.status} />
    </div>
  )
}
