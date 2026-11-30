import { useDeferredValue, useMemo, useRef, useState } from 'react'
import type { StoredRomMeta } from '@erg/rom'
import { type ImportSummary, describeImport, formatBytes, pickRomFiles } from '../app/import-roms.ts'
import { type RomFilter, type RomSort, queryRoms, romStatus } from '../app/rom-query.ts'
import { useDevMode } from '../dev/useDevMode.ts'
import type { HomebrewGame } from '../games/catalog.ts'
import { DevBadge } from '../ui/DevBadge.tsx'
import { ThemeToggle } from '../ui/ThemeToggle.tsx'
import { IconFilePlus, IconLogo } from '../ui/icons.tsx'

/**
 * 列表一次渲染多少行。
 *
 * 合集常有上千份，一次性挂 1000 个 <li> 会明显掉帧；200 行在现代浏览器里
 * 滚动完全够用，再配合"显示更多"分页，DOM 规模就可控了。
 */
const PAGE_SIZE = 200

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
  /** 批量导入（整包合集）：返回分类汇总，用于告诉用户"少了哪些" */
  onImport(
    files: readonly File[],
    onProgress?: (done: number, total: number, current: string) => void,
  ): Promise<ImportSummary | null>
  /** 库的条数与占用（合集场景下用户最关心"我导了多少、占了多少"） */
  libraryTotals?: { count: number; bytes: number }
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
  const folderInputRef = useRef<HTMLInputElement | null>(null)
  const hasLibrary = props.library.length > 0

  /**
   * 合集场景（几百到几千份）的检索状态。
   *
   * `useDeferredValue`：输入框保持即时响应，列表用"稍后一拍"的查询值渲染，
   * 3000 条时不会因为每次按键都重排整张表而卡手。
   */
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<RomFilter>('all')
  const [sort, setSort] = useState<RomSort>('recent')
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [importing, setImporting] = useState<{ done: number; total: number; current: string } | null>(null)
  const [importSummary, setImportSummary] = useState<ImportSummary | null>(null)
  const deferredQuery = useDeferredValue(query)

  const filtered = useMemo(
    () =>
      queryRoms(props.library, {
        query: deferredQuery,
        filter,
        sort,
        ...(props.expectedSha1 ? { pinned: props.expectedSha1 } : {}),
      }),
    [deferredQuery, filter, props.expectedSha1, props.library, sort],
  )
  const visible = filtered.slice(0, limit)
  const remaining = filtered.length - visible.length
  const searching = deferredQuery.trim().length > 0 || filter !== 'all'
  /**
   * 搜索/筛选时内置游戏也要跟着过滤：
   * 否则"搜 contra"下面还挂着两款不相关的内置游戏，看起来像搜索没生效。
   */
  const visibleGames = useMemo(() => {
    if (!searching) return props.games
    if (filter === 'unsupported') return []
    const terms = deferredQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (terms.length === 0) return props.games
    return props.games.filter((game) => terms.every((term) => game.title.toLowerCase().includes(term)))
  }, [deferredQuery, filter, props.games, searching])
  const totalCount = props.games.length + props.library.length
  const matchedCount = visibleGames.length + filtered.length

  const runImport = async (files: File[]): Promise<void> => {
    const romFiles = pickRomFiles(files)
    if (romFiles.length === 0) return
    // 单份文件仍然走"自己玩 / 和朋友玩"的既有流程（用户此时多半就是想马上玩）
    if (romFiles.length === 1 && romFiles[0]) {
      props.onPick(romFiles[0])
      return
    }
    setImportSummary(null)
    setImporting({ done: 0, total: romFiles.length, current: '' })
    try {
      const summary = await props.onImport(romFiles, (done, total, current) =>
        setImporting({ done, total, current }),
      )
      setImportSummary(summary)
    } finally {
      setImporting(null)
    }
  }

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
        // 拖进来一整个合集时按批量导入处理（会去重、汇总），单份仍走"自己玩/联机"流程
        void runImport([...(event.dataTransfer.files ?? [])])
      }}
      onPaste={(event) => {
        const files = (event.nativeEvent as ClipboardEvent).clipboardData?.files
        if (files && files.length > 0) {
          event.preventDefault()
          void runImport([...files])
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
          <strong>把 .nes 拖到这里，或点击选择文件</strong>
          <span>支持多选与整个文件夹 · 粘贴 ⌘/Ctrl + V · 文件只在本机解析，自动按指纹去重</span>
        </div>
      </div>
      <div className="dropzone-actions">
        <label className="btn-play">
          选择 ROM 文件
          <input
            ref={fileInputRef}
            type="file"
            accept=".nes"
            multiple
            data-testid="rom-input"
            onChange={(event) => {
              const files = [...(event.target.files ?? [])]
              event.target.value = '' // 允许重复选同一批（否则第二次不触发 change）
              if (files.length === 0) return
              if (files.length === 1 && files[0]) props.onPick(files[0])
              else void runImport(files)
            }}
          />
        </label>
        <button
          type="button"
          className="btn-ghost"
          data-testid="rom-import-folder"
          onClick={() => folderInputRef.current?.click()}
        >
          导入文件夹
        </button>
        {/* 目录选择不走 <label>：webkitdirectory 在老浏览器上会把整个 input 变成目录选择器 */}
        <input
          ref={folderInputRef}
          type="file"
          multiple
          // @ts-expect-error 非标准属性，Chromium/Safari 支持；其它浏览器退化成多选文件
          webkitdirectory=""
          directory=""
          hidden
          data-testid="rom-folder-input"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])]
            event.target.value = ''
            void runImport(files)
          }}
        />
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
          <span className="count" data-testid="rom-count">
            {searching ? `${matchedCount} / ${totalCount}` : totalCount}
          </span>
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

        {hasLibrary && (
          <div className="rom-search" data-testid="rom-search">
            <input
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setLimit(PAGE_SIZE)
                setConfirmingDelete(false)
              }}
              placeholder="搜索：名称 / #指纹 / m23 / 可玩"
              aria-label="搜索本机 ROM"
              data-testid="rom-search-input"
            />
            <select
              value={sort}
              onChange={(event) => {
                setSort(event.target.value as RomSort)
                setLimit(PAGE_SIZE)
              }}
              aria-label="排序"
              data-testid="rom-sort"
            >
              <option value="recent">最近添加</option>
              <option value="name">名称</option>
              <option value="size">大小</option>
            </select>
            <div className="rom-filters" role="group" aria-label="筛选">
              {(
                [
                  ['all', '全部'],
                  ['playable', '可玩'],
                  ['unsupported', '不支持'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`chip-filter${filter === value ? ' is-on' : ''}`}
                  aria-pressed={filter === value}
                  onClick={() => {
                    setFilter(value)
                    setLimit(PAGE_SIZE)
                  }}
                  data-testid={`rom-filter-${value}`}
                >
                  {label}
                </button>
              ))}
            </div>
            {props.libraryTotals && (
              <span className="rom-usage" data-testid="rom-usage">
                {props.libraryTotals.count} 份 · {formatBytes(props.libraryTotals.bytes)}
              </span>
            )}
          </div>
        )}

        {importing && (
          <p className="hint" data-testid="import-progress">
            正在导入 {importing.done}/{importing.total}
            {importing.current ? ` · ${importing.current}` : ''}
          </p>
        )}

        {importSummary && (
          <div className="import-summary" data-testid="import-summary">
            <strong>导入完成：{describeImport(importSummary)}</strong>
            {importSummary.sameName.length > 0 && (
              <span className="note">
                有 {importSummary.sameName.length} 个文件名重复但内容不同，已都保留。
              </span>
            )}
            {(importSummary.unsupported.length > 0 || importSummary.failed.length > 0) && (
              <details>
                <summary>看看哪些没进来</summary>
                <ul>
                  {importSummary.unsupported.map((item) => (
                    <li key={`u-${item.name}`}>
                      {item.name} — {item.reason}
                    </li>
                  ))}
                  {importSummary.failed.map((item) => (
                    <li key={`f-${item.name}`}>
                      {item.name} — {item.error}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <button
              type="button"
              className="btn-quiet"
              onClick={() => setImportSummary(null)}
              data-testid="import-summary-close"
            >
              知道了
            </button>
          </div>
        )}

        {managing && (
          <div className="select-bar" data-testid="select-bar">
            <span className="select-count" data-testid="selected-count">
              已选 {selected.size} / {filtered.length}
            </span>
            <button
              type="button"
              className="btn-quiet"
              data-testid="select-all"
              onClick={() => {
                setConfirmingDelete(false)
                setSelected(
                  selected.size === filtered.length ? new Set() : new Set(filtered.map((meta) => meta.sha1)),
                )
              }}
            >
              {selected.size === filtered.length && filtered.length > 0 ? '取消全选' : '全选'}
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
          {visibleGames.map((game) => {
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

          {visible.map((meta, index) => {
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
                    {romStatus(meta) === 'playable' ? null : (
                      <em className="rom-tag warn" title={meta.problem}>
                        不支持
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
                      // 跑不了的直接禁用：点了再报错等于让用户白点一次
                      disabled={romStatus(meta) !== 'playable'}
                      title={meta.problem ?? undefined}
                      onClick={() => props.onPlay(meta)}
                      data-testid={`play-${short}`}
                    >
                      立即游玩
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={romStatus(meta) !== 'playable'}
                      title={meta.problem ?? undefined}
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

          {props.library.length > 0 && filtered.length === 0 && visibleGames.length === 0 && (
            <li className="rom-row empty" data-testid="library-no-result">
              <span className="rom-info">
                <strong>没有匹配的 ROM</strong>
                <span className="rom-meta">
                  {searching ? '换个关键词，或把筛选切回「全部」' : '拖入 .nes 文件或整个文件夹即可加入'}
                </span>
              </span>
            </li>
          )}
        </ul>

        {remaining > 0 && (
          <div className="rom-more">
            <button
              type="button"
              className="btn-quiet"
              onClick={() => setLimit((current) => current + PAGE_SIZE)}
              data-testid="rom-show-more"
            >
              显示更多（还有 {remaining} 份）
            </button>
          </div>
        )}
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
            指标与测试入口已开启 · 按 <kbd>⌘/Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd> 关闭
          </span>
        </div>
      )}

      <footer className="home-foot">
        <span>ROM 不出设备 · 无账号 · 无上传接口</span>
      </footer>
    </main>
  )
}
