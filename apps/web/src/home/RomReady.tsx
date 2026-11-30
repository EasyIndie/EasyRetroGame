import { useEffect } from 'react'
import { type StoredRomMeta, describeMapper } from '@erg/rom'
import { DevBadge } from '../ui/DevBadge.tsx'
import { ThemeToggle } from '../ui/ThemeToggle.tsx'

export interface RomReadyProps {
  rom: StoredRomMeta
  /** 邀请链接要求的 ROM 指纹（若有，说明是受邀进来的，提示会更明确） */
  joinCode?: string
  onSingle(): void
  onNetplay(): void
  onBack(): void
}

/**
 * 「这份 ROM 准备好了，接下来怎么玩？」
 *
 * 为什么需要这一屏：以前从文件选择器/拖拽进来就直接进单人播放器，
 * 想联机只能退出再来 —— 而"单人 / 联机"是这个产品最上层的分叉，
 * 不该由一次拖拽替用户决定。这一屏只有一个问题、两个按钮。
 */
export function RomReady(props: RomReadyProps) {
  const { onSingle, onBack } = props
  /**
   * 键盘也能走完这一屏：Enter 直接单人开局，Esc 退回。
   * 拖文件 → 回车 → 开玩，中间不再需要找鼠标（路径再压一步）。
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        onSingle()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        onBack()
      }
    }
    globalThis.addEventListener?.('keydown', onKeyDown)
    return () => globalThis.removeEventListener?.('keydown', onKeyDown)
  }, [onBack, onSingle])

  return (
    <main className="sheetpage" data-testid="rom-ready">
      <div className="card ready-card">
        <div className="lobby-head">
          <h2>准备就绪</h2>
          <div className="ready-head-actions">
            <DevBadge />
            <ThemeToggle />
          </div>
        </div>

        <div className="ready-rom">
          <strong data-testid="ready-rom-name">{props.rom.name}</strong>
          <span>
            {describeMapper(props.rom.header.mapper)} · {(props.rom.bytes / 1024).toFixed(0)}KB · 指纹{' '}
            {props.rom.sha1.slice(0, 8)}
          </span>
        </div>

        <section className="choice-block" data-testid="choice-single">
          <h3>自己玩</h3>
          <p className="note">直接开始单人对局。</p>
          <button type="button" className="btn-go" onClick={props.onSingle} data-testid="ready-single">
            单人开始 <kbd className="hd-key">Enter</kbd>
          </button>
        </section>

        <div className="choice-divider" aria-hidden="true">
          <span>或者</span>
        </div>

        <section className="choice-block" data-testid="choice-invite">
          <h3>和朋友一起玩</h3>
          <p className="note">创建一个房间，把邀请链接发给朋友；他需要用同一份 ROM（我们会比对指纹）。</p>
          <button type="button" className="btn-play" onClick={props.onNetplay} data-testid="ready-netplay">
            邀请联机
          </button>
        </section>

        <div className="card-actions">
          <button type="button" className="btn-quiet" onClick={props.onBack} data-testid="ready-back">
            换一个 ROM <kbd className="hd-key">Esc</kbd>
          </button>
        </div>
      </div>
    </main>
  )
}
