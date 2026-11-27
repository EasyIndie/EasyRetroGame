import type { HudSnapshot, PlayerStatus } from './types.ts'

export interface HudProps {
  hud: HudSnapshot
  status: PlayerStatus
}

const ms = (value: number, digits = 2) => `${value.toFixed(digits)}ms`

/**
 * 指标面板：按"画面 / 音频 / 运行"分组，默认只显示关键项，其余收进「更多」。
 *
 * 设计要点：之前十几个同权重的小字排成一行，扫读成本极高。分组后每组只留 2–3 个
 * 关键数字，异常项用颜色而不是靠用户比较数值。
 */
export interface HudPropsWithToggle extends HudProps {
  expanded: boolean
}

export function Hud({ hud, status, expanded }: HudPropsWithToggle) {
  const playing = status === 'playing'
  const audioOn = !hud.audioError && hud.audioChunks > 0
  const latencyWarn = hud.audioLatencyMs > 300
  const dropWarn = hud.droppedFrames > 20
  const resyncWarn = hud.audioResyncs > 40

  return (
    <div className="hud" data-testid="hud">
      <section className="hud-group">
        <h3>画面</h3>
        <dl className="hud-rows">
          <div className="hud-row">
            <dt>FPS</dt>
            <dd className={playing ? 'ok' : 'off'} data-testid="hud-fps">
              {playing || status === 'ready' ? hud.fps.toFixed(1) : '—'}
            </dd>
          </div>
          <div className="hud-row wide">
            <dt title="模拟 / 渲染 / 音频 三段耗时（p95）">帧耗时</dt>
            <dd data-testid="hud-stage" title="模拟 / 渲染 / 音频（p95）">
              {hud.stageEmulateMs.toFixed(1)} / {hud.stageRenderMs.toFixed(1)} / {hud.stageAudioMs.toFixed(1)}
              <span className="hud-sub"> ms</span>
            </dd>
          </div>
          <div className="hud-row">
            <dt>丢帧</dt>
            <dd className={dropWarn ? 'bad' : undefined} data-testid="hud-dropped">
              {hud.droppedFrames}
            </dd>
          </div>
          <div className="hud-row">
            <dt>缩放</dt>
            <dd>
              ×{hud.scale} <span className="hud-sub">{hud.backend}</span>
            </dd>
          </div>
        </dl>
      </section>

      <section className="hud-group">
        <h3>音频</h3>
        <dl className="hud-rows">
          <div className="hud-row">
            <dt>延迟</dt>
            {/* 始终输出数值 + ms：界面与自动化都依赖它可被解析（音频未启用时显示 0 ms） */}
            <dd className={latencyWarn ? 'bad' : audioOn ? 'ok' : 'off'} data-testid="hud-audio-latency">
              {ms(audioOn ? hud.audioLatencyMs : 0, 0)}
            </dd>
          </div>
          <div className="hud-row">
            <dt>状态</dt>
            <dd className={hud.audioError ? 'bad' : audioOn ? 'ok' : 'off'} data-testid="hud-audio">
              {hud.audioError ? '未启用' : audioOn ? '播放中' : '待启动'}
            </dd>
          </div>
          {expanded ? (
            <>
              <div className="hud-row">
                <dt>音调比</dt>
                <dd data-testid="hud-audio-ratio">{hud.audioRatio.toFixed(3)}</dd>
              </div>
              <div className="hud-row">
                <dt>重同步</dt>
                <dd className={resyncWarn ? 'bad' : undefined} data-testid="hud-audio-resync">
                  {hud.audioResyncs}
                  <span className="hud-sub">丢 {hud.audioDropped}</span>
                </dd>
              </div>
              <div className="hud-row">
                <dt>补静音</dt>
                <dd data-testid="hud-audio-shortage">{hud.audioShortages}</dd>
              </div>
              <div className="hud-row">
                <dt>欠载</dt>
                <dd data-testid="hud-audio-underrun">{hud.underruns}</dd>
              </div>
            </>
          ) : null}
        </dl>
      </section>

      <section className="hud-group">
        <h3>运行</h3>
        <dl className="hud-rows">
          <div className="hud-row">
            <dt>节拍</dt>
            <dd className={hud.pacing === 'audio' ? 'ok' : 'off'} data-testid="hud-pacing">
              {hud.pacing === 'audio' ? '音频驱动' : '墙钟驱动'}
            </dd>
          </div>
          <div className="hud-row">
            <dt>状态</dt>
            <dd data-testid="hud-status">{status}</dd>
          </div>
        </dl>
      </section>
    </div>
  )
}
