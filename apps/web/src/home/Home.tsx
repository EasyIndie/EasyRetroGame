import { useRef, useState } from 'react'
import type { StoredRomMeta } from '@erg/rom'
import { setDevMode } from '../dev/devmode.ts'
import { useDevMode } from '../dev/useDevMode.ts'
import type { HomebrewGame } from '../games/catalog.ts'
import { DevBadge } from '../ui/DevBadge.tsx'
import { ThemeToggle } from '../ui/ThemeToggle.tsx'
import { IconFilePlus, IconLogo } from '../ui/icons.tsx'

export interface HomeProps {
  /** 内置游戏（零准备即可开玩，也是唯一能让"没有 ROM 的人"进来的入口） */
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
  /** 批量移除本机 ROM（多选删除） */
  onRemoveMany(metas: StoredRomMeta[]): void
  onOpenSettings(): void
}

/**
 * 首页：只有一份游戏列表 + 一个拖拽区。
 *
 * 列表里内置游戏和用户自己的 ROM **混排**，靠标签区分（内置 / 我的 / 双人 / 邀请所需）：
 * 之前分成"免费游戏"和"继续玩"两块，同一个动作（开一局）出现在两个位置，
 * 而内置游戏又额外占了一个开发版"试玩"入口 —— 三处入口说的是同一件事，纯冗余。
 *
 * 删除改成**管理模式的批量操作**：每行不再挂一个「移除」按钮。
 * 一是破坏性操作不该和「立即游玩」并排（点了就少一份 ROM，且极易误点）；
 * 二是第三颗按钮会把两条列表的按钮列撑得不齐 —— 现在每行永远只有两颗按钮。
 */
export function Home(props: HomeProps) {
  const dev = useDevMode()
  const [dragging, setDragging] = useState(false)
  /** 管理模式：勾选行 → 批量删除。内置游戏不可删，所以只对「我的」行显示勾选框 */
  const [managing, setManaging] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  /** 二次点击确认（不弹窗：不打断键盘操作，也不会遮住列表让人忘了选了什么） */
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const hasLibrary = props.library.length > 0

  const exitManaging = () => {
    setManaging(false)
    setSelected(new Set())
    setConfirmingDelete(false)
  }

  const toggleSelected = (sha1: string) => {
    setConfirmingDelete(false)
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(sha1)) next.delete(sha1)
      else next.add(sha1)
      return next
    })
  }

  const selectedMetas = props.library.filter((meta) => selected.has(meta.sha1))

  const actions = (callbacks: { play: () => void; netplay: () => void; testId?: string }) => (
    <span className="rom-actions">
      <button
        type="button"
        className="btn-go"
        onClick={callbacks.play}
        data-testid={callbacks.testId ? `play-${callbacks.testId}` : undefined}
      >
        立即游玩
      </button>
      <button
        type="button"
        className="btn-ghost"
        onClick={callbacks.netplay}
        data-testid={callbacks.testId ? `netplay-${callbacks.testId}` : undefined}
      >
        邀请联机
      </button>
    </span>
  )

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
        {/* 图标是"文件 + 加号"：这是"添加本地文件"，不是"下载" */}
        <IconFilePlus className="dropzone-icon" size={26} />
        <div className="dropzone-copy">
          <strong>把 .nes 文件拖到这里，或点击选择文件</strong>
          <span>支持粘贴：复制文件后按 ⌘/Ctrl + V · 文件只在本机解析</span>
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
            <IconLogo size={15} />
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

      <section className="rom-list" data-testid="rom-list">
        <div className="rom-list-head">
          <h2>游戏</h2>
          <span className="count">{props.games.length + props.library.length}</span>
          {hasLibrary && (
            <button
              type="button"
              className={`btn-quiet manage-toggle${managing ? ' is-on' : ''}`}
              onClick={() => (managing ? exitManaging() : setManaging(true))}
              data-testid="manage-roms"
            >
              {managing ? '完成' : '管理'}
            </button>
          )}
        </div>

        {managing && (
          <div className="select-bar" data-testid="select-bar">
            <span className="select-count" data-testid="selected-count">
              已选 {selected.size} / {props.library.length}
            </span>
            <button
              type="button"
              className="btn-quiet"
              data-testid="select-all"
              onClick={() => {
                setConfirmingDelete(false)
                setSelected(
                  selected.size === props.library.length
                    ? new Set()
                    : new Set(props.library.map((meta) => meta.sha1)),
                )
              }}
            >
              {selected.size === props.library.length ? '取消全选' : '全选'}
            </button>
            <button
              type="button"
              className={`btn-quiet select-delete${confirmingDelete ? ' confirm' : ''}`}
              data-testid="delete-selected"
              disabled={selected.size === 0}
              onClick={() => {
                if (!confirmingDelete) {
                  setConfirmingDelete(true)
                  return
                }
                props.onRemoveMany(selectedMetas)
                exitManaging()
              }}
            >
              {confirmingDelete ? `确认删除 ${selected.size} 项？` : '删除所选'}
            </button>
          </div>
        )}

        <ul>
          {props.games.map((game) => {
            const needed = game.sha1 === props.expectedSha1
            return (
              <li
                className={`rom-row${needed ? ' needed' : ''}`}
                key={`game-${game.id}`}
                data-testid={`game-${game.id}`}
              >
                <span className="rom-info">
                  <strong>{game.title}</strong>
                  <span className="rom-meta">
                    <em className="rom-tag built-in">内置</em>
                    {game.players === 2 && <em className="rom-tag duo">双人</em>}
                    {needed && (
                      <em className="rom-tag go" data-testid="library-needed">
                        邀请所需
                      </em>
                    )}
                    {game.author} · {(game.bytes / 1024).toFixed(0)}KB
                  </span>
                  <span className="rom-blurb">{game.blurb}</span>
                </span>
                {!managing &&
                  actions({
                    play: () => props.onPlayGame(game, 'single'),
                    netplay: () => props.onPlayGame(game, 'netplay'),
                    testId: `game-${game.id}`,
                  })}
              </li>
            )
          })}

          {props.library.map((meta, index) => {
            const needed = meta.sha1 === props.expectedSha1
            const short = meta.sha1.slice(0, 8)
            const isSelected = selected.has(meta.sha1)
            return (
              <li
                className={`rom-row${needed ? ' needed' : ''}${isSelected ? ' is-selected' : ''}`}
                key={meta.sha1}
                data-testid={`rom-${short}`}
              >
                {managing && (
                  <input
                    type="checkbox"
                    className="rom-check"
                    checked={isSelected}
                    onChange={() => toggleSelected(meta.sha1)}
                    aria-label={`选择 ${meta.name}`}
                    data-testid={`pick-${short}`}
                  />
                )}
                <span className="rom-info">
                  <strong>{meta.name}</strong>
                  <span className="rom-meta">
                    <em className="rom-tag mine">我的</em>
                    {needed && (
                      <em className="rom-tag go" data-testid="library-needed">
                        邀请所需
                      </em>
                    )}
                    mapper {meta.header.mapper} · {(meta.bytes / 1024).toFixed(0)}KB
                  </span>
                </span>
                {!managing && (
                  <span className="rom-actions">
                    <button
                      type="button"
                      className="btn-go"
                      onClick={() => props.onPlay(meta)}
                      data-testid={`play-${short}`}
                    >
                      立即游玩
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() => props.onNetplay(meta)}
                      // 第一条同时作为"用自己的 ROM 联机"的稳定入口（快捷流程依赖它）
                      data-testid={index === 0 ? 'landing-netplay' : `netplay-${short}`}
                    >
                      邀请联机
                    </button>
                  </span>
                )}
              </li>
            )
          })}
        </ul>
      </section>

      <section className="home-swap" data-testid="own-rom">
        <span className="home-swap-label">{hasLibrary ? '添加 ROM' : '想玩自己的 ROM？'}</span>
        {!hasLibrary && (
          <p className="note">
            拖入你自己的 .nes 文件即可，也可以和朋友联机 —— 文件只在本机解析，<strong>永不上传</strong>。
          </p>
        )}
        {dropzone}
      </section>

      {props.busy && <p className="hint">处理中…</p>}
      {props.error && (
        <p className="alert" role="alert" data-testid="rom-error">
          {props.error}
        </p>
      )}

      {dev && (
        <div className="dev-tools" data-testid="dev-tools">
          <span className="dev-tools-label">开发者</span>
          <span className="dev-tools-meta" data-testid="build-meta">
            内核 {props.coreId}
          </span>
          <span className="dev-tools-hint">
            指标与测试入口已开启 · 关闭可用下方开关或 <code>?dev=0</code>
          </span>
        </div>
      )}

      <footer className="home-foot">
        <span>ROM 不出设备 · 无账号 · 无上传接口</span>
        <button
          type="button"
          className="dev-switch"
          role="switch"
          aria-checked={dev}
          onClick={() => setDevMode(!dev)}
          title="显示运行指标、内核标识与测试入口（和 Chrome 的开发者模式类似）"
          data-testid="dev-mode-toggle"
        >
          <span className="dev-switch-track" aria-hidden="true">
            <span className="dev-switch-knob" />
          </span>
          开发者模式
        </button>
      </footer>
    </main>
  )
}
