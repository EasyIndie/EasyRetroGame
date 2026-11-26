import type { HudSnapshot, PlayerStatus } from './types.ts'

export interface HudProps {
  hud: HudSnapshot
  status: PlayerStatus
}

const formatMs = (value: number) => `${value.toFixed(2)}ms`

export function Hud({ hud, status }: HudProps) {
  const audioPct = hud.audioTarget > 0 ? Math.round((hud.audioLevel / hud.audioTarget) * 100) : 0
  return (
    <dl className="hud" data-testid="hud">
      <div>
        <dt>FPS</dt>
        <dd data-testid="hud-fps">{hud.fps.toFixed(1)}</dd>
      </div>
      <div>
        <dt>帧耗时 p95</dt>
        <dd>{formatMs(hud.frameTimeMs)}</dd>
      </div>
      <div>
        <dt>丢帧</dt>
        <dd data-testid="hud-dropped">{hud.droppedFrames}</dd>
      </div>
      <div>
        <dt>音频水位</dt>
        <dd data-testid="hud-audio">
          {audioPct}% <small>({hud.audioLevel})</small>
        </dd>
      </div>
      <div>
        <dt>音频欠载</dt>
        <dd>{hud.underruns}</dd>
      </div>
      {hud.audioError ? (
        <div>
          <dt>音频</dt>
          <dd className="error" title={hud.audioError} data-testid="hud-audio-error">
            未启用
          </dd>
        </div>
      ) : null}
      <div>
        <dt>缩放</dt>
        <dd>
          ×{hud.scale} <small>{hud.backend}</small>
        </dd>
      </div>
      <div>
        <dt>状态</dt>
        <dd data-testid="hud-status">{status}</dd>
      </div>
    </dl>
  )
}
