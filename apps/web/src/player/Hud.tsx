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
        <dd data-testid="hud-audio-latency">
          {hud.audioLatencyMs.toFixed(0)} ms{' '}
          <small>
            (队列 {hud.audioQueueMs.toFixed(0)} + 输出 {hud.audioOutputMs.toFixed(0)})
          </small>
        </dd>
      </div>
      <div>
        <dt>音频重同步</dt>
        <dd data-testid="hud-audio-resync">
          {hud.audioResyncs} <small>丢 {hud.audioDropped} 帧</small>
          {hud.audioResyncs > 40 ? (
            <small className="warn-inline" title="音频设备消费速度慢于模拟产出，可能影响音画同步">
              设备跟不上
            </small>
          ) : null}
        </dd>
      </div>
      <div>
        <dt>音调比</dt>
        <dd data-testid="hud-audio-ratio" title="重采样比。偏离 1.000 越多，音调偏移越大；数值跳动=变调">
          {hud.audioRatio.toFixed(3)}
        </dd>
      </div>
      <div>
        <dt>补静音</dt>
        <dd data-testid="hud-audio-shortage">{hud.audioShortages}</dd>
      </div>
      <div>
        <dt>节拍</dt>
        <dd data-testid="hud-pacing">{hud.pacing === 'audio' ? '音频驱动' : '墙钟驱动'}</dd>
      </div>
      <div>
        <dt>状态</dt>
        <dd data-testid="hud-status">{status}</dd>
      </div>
    </dl>
  )
}
