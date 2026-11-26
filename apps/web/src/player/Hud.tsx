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
        <dd data-testid="hud-fps">{status === 'playing' || status === 'ready' ? hud.fps.toFixed(1) : '—'}</dd>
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
      <div>
        <dt>音频</dt>
        <dd data-testid="hud-audio-state">
          {hud.audioError ? (
            <span className="error" title={hud.audioError}>
              未启用
            </span>
          ) : hud.audioChunks > 0 ? (
            <>
              播放中 <small>{hud.audioContext || 'running'}</small>
            </>
          ) : (
            <span title={'点击「开始游戏」后才会创建音频'}>待启动</span>
          )}
        </dd>
      </div>
      <div>
        <dt>缩放</dt>
        <dd>
          ×{hud.scale} <small>{hud.backend}</small>
        </dd>
      </div>
      <div>
        <dt>分段 p95</dt>
        <dd data-testid="hud-stage">
          模拟 {hud.stageEmulateMs.toFixed(2)} / 渲染 {hud.stageRenderMs.toFixed(2)} / 音频{' '}
          {hud.stageAudioMs.toFixed(2)} ms
        </dd>
      </div>
      <div>
        <dt>音频延迟</dt>
        <dd data-testid="hud-audio-latency">{hud.audioLatencyMs.toFixed(0)} ms</dd>
      </div>
      <div>
        <dt>状态</dt>
        <dd data-testid="hud-status">{status}</dd>
      </div>
    </dl>
  )
}
