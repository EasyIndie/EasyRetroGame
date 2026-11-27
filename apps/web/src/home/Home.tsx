import { useRef, useState } from 'react'
import type { StoredRomMeta } from '@erg/rom'
import { SHOW_TEST_TOOLS } from '../dev/env.ts'
import type { HomebrewGame } from '../games/catalog.ts'
import { DevBadge } from '../ui/DevBadge.tsx'
import { ThemeToggle } from '../ui/ThemeToggle.tsx'

export interface HomeProps {
  /** 内置免费游戏（零准备即可开玩，也是唯一能让"没有 ROM 的人"进来的入口） */
  games: HomebrewGame[]
  onPlayGame(game: HomebrewGame, mode: 'single' | 'netplay' | 'ask'): void
  library: StoredRomMeta[]
  /** 邀请链接里要求的 ROM 指纹（受邀方进来时用于标注） */
  expectedSha1: string
  busy: boolean
  error: string | null
  /** 内核标识（仅开发版展示） */
  coreId: string
  onPick(file: File): void
  onPlay(meta: StoredRomMeta): void
  onNetplay(meta: StoredRomMeta): void
  onRemove(meta: StoredRomMeta): void
  onClearLibrary(): void
  onOpenSettings(): void
}

/**
 * 首页：只做两件事 —— 拖入 ROM / 直接开一局。
 *
 * 两种形态（按"手上有没有 ROM"切换），共同点是**只保留一个主要动作**：
 *   1. 首次使用：大标题 + 拖拽区（唯一要做的事）
 *   2. 已有 ROM：把「继续玩」提到第一屏，一行一个「立即游玩」，拖拽区降级为「换一个」
 *
 * 上一版把"怎么玩""清空缓存""内核信息"都摆在首屏，学习成本高、路径长；
 * 这些信息现在要么进设置，要么只在开发版出现。
 */
export function Home(props: HomeProps) {
  const [dragging, setDragging] = useState(false)
  /**
   * 删除是破坏性操作，但**不能藏起来**：
   * 本地 ROM 是用户自己的文件，必须能自己清掉（隐私/磁盘）。
   * 做法是"两次点击确认"而不是弹窗：比 confirm() 轻，也不会打断键盘操作。
   */
  const [confirming, setConfirming] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const hasLibrary = props.library.length > 0

  const dropzone = (
    <div
      className={`dropzone${dragging ? ' is-dragging' : ''}${hasLibrary ? ' compact' : ''}`}
      data-testid="rom-dropzone"
      aria-label="ROM 拖拽区"
      onDragOver={(event) => {
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault()
        setDragging(false)
        const file = event.dataTransfer.files[0]
        if (file) props.onPick(file)
      }}
      onPaste={(event) => {
        const files = (event.nativeEvent as ClipboardEvent).clipboardData?.files
        const file = files?.[0]
        if (file) {
          event.preventDefault()
          props.onPick(file)
        }
      }}
      role="button"
      tabIndex={0}
      /**
       * 整块区域都可点击选择文件。
       *
       * 反馈："图标看起来像下载按钮，用户去点图标而不点「选择 ROM 文件」"。
       * 与其反复调整图标语义，不如让**点到哪儿都算**——这样点错也不会有损失。
       */
      onClick={(event) => {
        // 点在按钮/文件框上时不要二次触发
        if ((event.target as HTMLElement).closest('input, label')) return
        fileInputRef.current?.click()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          fileInputRef.current?.click()
        }
      }}
    >
      <div className="dropzone-text">
        {/* 图标改用"文件 + 加号"：这是"添加本地文件"，不是"下载" */}
        <svg
          className="dropzone-icon"
          viewBox="0 0 24 24"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
          <path d="M14 3v5h5" />
          <path d="M12 11v6M9 14h6" />
        </svg>
        <div className="dropzone-copy">
          <strong>把 .nes 文件拖到这里，或点击选择文件</strong>
          <span>支持粘贴：复制文件后按 ⌘/Ctrl + V</span>
        </div>
      </div>
      <div className="dropzone-actions">
        <label className="btn-play">
          选择 ROM 文件
          <input
            ref={fileInputRef}
            type="file"
            accept=".nes"
            data-testid="rom-input"
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) props.onPick(file)
            }}
          />
        </label>
      </div>
    </div>
  )

  return (
    <main className="home" data-testid="home">
      <header className="app-bar">
        <div className="app-bar-brand">
          <span className="brand-mark" aria-hidden="true">
            ▚
          </span>
          <strong>EasyRetroGame</strong>
          <DevBadge />
        </div>
        <div className="app-bar-actions">
          <ThemeToggle />
          <button
            type="button"
            className="btn-ghost"
            onClick={props.onOpenSettings}
            data-testid="open-settings-landing"
          >
            按键设置
          </button>
        </div>
      </header>

      <section className="home-intro">
        <p className="eyebrow">NES · 浏览器内运行 · 无需安装</p>
        <h1>
          选一个游戏，
          <em>开一局</em>。
        </h1>
      </section>

      <section className="free-games" data-testid="free-games">
        <div className="quickstart-head">
          <h2>免费游戏</h2>
          <span className="count">无需任何文件</span>
        </div>
        <ul>
          {props.games.map((game) => (
            <li className="game-card" key={game.id} data-testid={`game-${game.id}`}>
              <span className="game-info">
                <strong>{game.title}</strong>
                <span>
                  {game.author}
                  {game.players === 2 && <em className="game-badge">双人</em>}
                </span>
                <span className="game-blurb">{game.blurb}</span>
              </span>
              <span className="game-actions">
                <button
                  type="button"
                  className="btn-go"
                  onClick={() => props.onPlayGame(game, 'single')}
                  data-testid={`play-game-${game.id}`}
                >
                  立即游玩
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => props.onPlayGame(game, 'netplay')}
                  data-testid={`netplay-game-${game.id}`}
                >
                  邀请联机
                </button>
              </span>
            </li>
          ))}
        </ul>
      </section>

      {hasLibrary ? (
        <section className="home-list">
          <div className="quickstart" data-testid="library">
            <div className="quickstart-head">
              <h2>继续玩</h2>
              <span className="count">{props.library.length}</span>
              <button
                type="button"
                className={`btn-quiet quickstart-clear${confirming === 'clear' ? ' confirm' : ''}`}
                onClick={() => {
                  if (confirming === 'clear') {
                    setConfirming(null)
                    props.onClearLibrary()
                    return
                  }
                  setConfirming('clear')
                }}
                data-testid="clear-library"
              >
                {confirming === 'clear' ? '确认清空？' : '清空本机缓存'}
              </button>
            </div>
            <ul>
              {[...props.library]
                .sort((left, right) =>
                  left.sha1 === props.expectedSha1 ? -1 : right.sha1 === props.expectedSha1 ? 1 : 0,
                )
                .map((meta, index) => (
                  <li
                    className={`quickstart-row${meta.sha1 === props.expectedSha1 ? ' needed' : ''}`}
                    key={meta.sha1}
                  >
                    <span className="quickstart-info">
                      <strong>{meta.name}</strong>
                      <span>
                        mapper {meta.header.mapper} · {(meta.bytes / 1024).toFixed(0)}KB
                        {meta.sha1 === props.expectedSha1 && (
                          <em className="needed-badge" data-testid="library-needed">
                            邀请所需
                          </em>
                        )}
                      </span>
                    </span>
                    <span className="quickstart-actions">
                      <button
                        type="button"
                        className="btn-go"
                        onClick={() => props.onPlay(meta)}
                        data-testid={`play-${meta.sha1.slice(0, 8)}`}
                      >
                        立即游玩
                      </button>
                      <button
                        type="button"
                        className="btn-ghost"
                        onClick={() => props.onNetplay(meta)}
                        // 第一条同时作为"联机开一局"的稳定入口（e2e 与快捷流程依赖它）
                        data-testid={index === 0 ? 'landing-netplay' : `netplay-${meta.sha1.slice(0, 8)}`}
                      >
                        邀请联机
                      </button>
                      <button
                        type="button"
                        className={`btn-quiet row-remove${confirming === meta.sha1 ? ' confirm' : ''}`}
                        onClick={() => {
                          if (confirming === meta.sha1) {
                            setConfirming(null)
                            props.onRemove(meta)
                            return
                          }
                          setConfirming(meta.sha1)
                        }}
                        title="从本机移除这份 ROM（不会删除你磁盘上的原文件）"
                        data-testid={`remove-${meta.sha1.slice(0, 8)}`}
                      >
                        {confirming === meta.sha1 ? '确认移除' : '移除'}
                      </button>
                    </span>
                  </li>
                ))}
            </ul>
          </div>

          <div className="home-swap">
            <span className="home-swap-label">换一个 ROM</span>
            {dropzone}
          </div>
        </section>
      ) : (
        <section className="home-swap home-own-rom" data-testid="own-rom">
          <span className="home-swap-label">想玩自己的 ROM？</span>
          <p className="note">
            拖入你自己的 .nes 文件即可，也可以和朋友联机 —— 文件只在本机解析，<strong>永不上传</strong>。
          </p>
          {dropzone}
        </section>
      )}

      {props.busy && <p className="hint">处理中…</p>}
      {props.error && (
        <p className="alert" role="alert" data-testid="rom-error">
          {props.error}
        </p>
      )}

      {SHOW_TEST_TOOLS && (
        <div className="dev-tools">
          <span className="dev-tools-label">开发</span>
          <button
            type="button"
            className="link"
            // 保留原 testid：e2e 与截图工具用它进入"选完 ROM"的流程
            data-testid="load-test-rom"
            disabled={props.busy}
            onClick={() => {
              const game = props.games[0]
              if (game) props.onPlayGame(game, 'ask')
            }}
          >
            试玩内置游戏（{props.games[0]?.title ?? '无'}）
          </button>
          <span className="dev-tools-meta" data-testid="build-meta">
            内核 {props.coreId}
          </span>
        </div>
      )}

      <footer className="home-foot">
        <span>ROM 不出设备 · 无账号 · 无上传接口</span>
      </footer>
    </main>
  )
}
