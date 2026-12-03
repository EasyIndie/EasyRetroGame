import { useDeferredValue, useMemo, useRef, useState } from 'react'
import type { StoredRomMeta } from '@erg/rom'
import { type ImportSummary, describeImport, formatBytes, pickRomFiles } from '../app/import-roms.ts'
import { type RomFilter, type RomSort, queryRoms, romStatus } from '../app/rom-query.ts'
import { useDevMode } from '../dev/useDevMode.ts'
import { DevBadge } from '../ui/DevBadge.tsx'
import { ThemeToggle } from '../ui/ThemeToggle.tsx'
import { IconFilePlus, IconLogo, IconTrash } from '../ui/icons.tsx'

/**
 * 列表一页渲染多少行。
 *
 * 合集常有上千份，一次性挂 1000 个 <li> 会明显掉帧；分页比"一直追加"
 * 更适合大库：DOM 有上限，页面也不会被几百行撑成一条长走廊。
 * 10 行在常见桌面/手机视口里都能让"下一页"留在首屏附近；找具体游戏用搜索。
 */
const PAGE_SIZE = 10

export interface RomViewState {
  query: string
  filter: RomFilter
  sort: RomSort
  page: number
}

export interface HomeProps {
  /** 搜索/筛选/排序/页码放在 App 里：进出播放器时 Home 会卸载，不能跟着一起丢 */
  view: RomViewState
  onViewChange(patch: Partial<RomViewState>): void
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
    signal?: AbortSignal,
  ): Promise<ImportSummary | null>
  /** 库的条数与占用（合集场景下用户最关心"我导了多少、占了多少"） */
  libraryTotals?: { count: number; bytes: number }
  onOpenSettings(): void
}

/**
 * 首页：只有一份游戏列表 + 一个拖拽区。
 *
 * 列表只有用户自己的 ROM（内置游戏已于 v0.2 下架），靠标签区分（可玩 / 不支持 / 邀请所需）。
 * 删除有两条路径：正常模式每行末尾的图标按钮删单份（二次点击确认），
 * 「管理」模式勾选多份后批量删除。管理时整行都是选择热区，不必瞄准小复选框。
 */
export function Home(props: HomeProps) {
  const dev = useDevMode()
  const [dragging, setDragging] = useState(false)
  /** 管理模式：勾选行 → 批量删除 */
  const [managing, setManaging] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  /** 批量删除的二次点击确认（不弹窗：不打断键盘操作，也不会遮住列表） */
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  /** 单条删除的二次点击确认：记录当前等待确认的指纹 */
  const [confirmingRow, setConfirmingRow] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const folderInputRef = useRef<HTMLInputElement | null>(null)
  const importAbortRef = useRef<AbortController | null>(null)
  const listRef = useRef<HTMLElement | null>(null)
  const hasLibrary = props.library.length > 0

  /**
   * 合集场景（几百到几千份）的检索状态。
   *
   * `useDeferredValue`：输入框保持即时响应，列表用"稍后一拍"的查询值渲染，
   * 3000 条时不会因为每次按键都重排整张表而卡手。
   */
  const { query, filter, sort, page } = props.view
  const setQuery = (value: string): void => props.onViewChange({ query: value, page: 0 })
  const setFilter = (value: RomFilter): void => props.onViewChange({ filter: value, page: 0 })
  const setSort = (value: RomSort): void => props.onViewChange({ sort: value, page: 0 })
  const setPage = (value: number): void => props.onViewChange({ page: value })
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
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount - 1)
  const visible = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)
  const searching = deferredQuery.trim().length > 0 || filter !== 'all'
  const totalCount = props.library.length
  const matchedCount = filtered.length

  const runImport = async (files: File[]): Promise<void> => {
    const romFiles = pickRomFiles(files)
    if (romFiles.length === 0) return
    // 单份文件仍然走"自己玩 / 和朋友玩"的既有流程（用户此时多半就是想马上玩）
    if (romFiles.length === 1 && romFiles[0]) {
      props.onPick(romFiles[0])
      return
    }
    setImportSummary(null)
    const controller = new AbortController()
    importAbortRef.current = controller
    setImporting({ done: 0, total: romFiles.length, current: '' })
    try {
      const summary = await props.onImport(
        romFiles,
        (done, total, current) => setImporting({ done, total, current }),
        controller.signal,
      )
      setImportSummary(summary)
      setPage(0)
    } finally {
      importAbortRef.current = null
      setImporting(null)
    }
  }

  const exitManaging = () => {
    setManaging(false)
    setSelected(new Set())
    setConfirmingDelete(false)
    setConfirmingRow(null)
  }

  const toggleSelected = (sha1: string) => {
    setConfirmingDelete(false)
    setConfirmingRow(null)
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(sha1)) next.delete(sha1)
      else next.add(sha1)
      return next
    })
  }

  const selectedMetas = props.library.filter((meta) => selected.has(meta.sha1))

  /** 第一次点击只进入确认态，第二次才真正删除；换一行会重置确认。 */
  const goToPage = (next: number) => {
    if (!Number.isInteger(next)) return
    setPage(Math.max(0, Math.min(next, pageCount - 1)))
    listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const removeRow = (meta: StoredRomMeta) => {
    if (confirmingRow !== meta.sha1) {
      setConfirmingRow(meta.sha1)
      return
    }
    setConfirmingRow(null)
    props.onRemoveMany([meta])
  }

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

      <section className="home-swap" data-testid="own-rom">
        <span className="home-swap-label">{hasLibrary ? '添加 ROM' : '想玩自己的 ROM？'}</span>
        {!hasLibrary && (
          <p className="note">
            拖入你自己的 .nes 文件即可，也可以和朋友联机 —— 文件只在本机解析，<strong>永不上传</strong>。
          </p>
        )}
        {dropzone}
      </section>

      <section className="rom-list" data-testid="rom-list" ref={listRef}>
        <div className="rom-list-head">
          <h2>游戏</h2>
          <span className="count" data-testid="rom-count">
            {searching ? `${matchedCount} / ${totalCount}` : totalCount}
          </span>
          {hasLibrary && (
            <button
              type="button"
              className={`btn-quiet manage-toggle${managing ? ' is-on' : ''}`}
              onClick={() => {
                if (managing) {
                  exitManaging()
                  return
                }
                setConfirmingRow(null)
                setManaging(true)
              }}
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
                setPage(0)
                setConfirmingDelete(false)
                setConfirmingRow(null)
              }}
              placeholder="搜索游戏名、Mapper 或指纹…"
              title="支持游戏名；Mapper 可写 m23；指纹可写 #abc123"
              aria-label="搜索本机 ROM"
              data-testid="rom-search-input"
            />
            <span className="rom-sort">
              <select
                value={sort}
                onChange={(event) => {
                  setSort(event.target.value as RomSort)
                  setPage(0)
                  setConfirmingRow(null)
                }}
                aria-label="排序"
                data-testid="rom-sort"
              >
                <option value="recent">最近添加</option>
                <option value="name">名称</option>
                <option value="size">大小</option>
              </select>
            </span>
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
                    setPage(0)
                    setConfirmingRow(null)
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
          <div className="hint import-progress" data-testid="import-progress">
            <span>
              正在导入 {importing.done}/{importing.total}
              {importing.current ? ` · ${importing.current}` : ''}
            </span>
            <button
              type="button"
              className="btn-quiet"
              onClick={() => importAbortRef.current?.abort()}
              data-testid="import-cancel"
            >
              停止导入
            </button>
          </div>
        )}

        {importSummary && (
          <div className="import-summary" data-testid="import-summary">
            <strong>
              {importSummary.aborted ? '导入已停止' : '导入完成'}：{describeImport(importSummary)}
            </strong>
            {importSummary.aborted && <span className="note">已处理的文件保留，剩余的没有读取。</span>}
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

        <ul role={managing ? 'listbox' : undefined} aria-multiselectable={managing || undefined}>
          {visible.map((meta, index) => {
            const needed = meta.sha1 === props.expectedSha1
            const short = meta.sha1.slice(0, 8)
            const isSelected = selected.has(meta.sha1)
            return (
              <li
                className={`rom-row${needed ? ' needed' : ''}${isSelected ? ' is-selected' : ''}${managing ? ' is-managing' : ''}`}
                key={meta.sha1}
                data-testid={`rom-${short}`}
                role={managing ? 'option' : undefined}
                aria-selected={managing ? isSelected : undefined}
                tabIndex={managing ? 0 : undefined}
                onClick={
                  managing
                    ? (event) => {
                        // 复选框自己会触发 onChange；不要因为冒泡再切回来
                        if ((event.target as HTMLElement).closest('input')) return
                        toggleSelected(meta.sha1)
                      }
                    : undefined
                }
                onKeyDown={
                  managing
                    ? (event) => {
                        if (event.target !== event.currentTarget) return
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        event.preventDefault()
                        toggleSelected(meta.sha1)
                      }
                    : undefined
                }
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
                      onClick={() => {
                        setConfirmingRow(null)
                        props.onPlay(meta)
                      }}
                      data-testid={`play-${short}`}
                    >
                      立即游玩
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={romStatus(meta) !== 'playable'}
                      title={meta.problem ?? undefined}
                      onClick={() => {
                        setConfirmingRow(null)
                        props.onNetplay(meta)
                      }}
                      // 第一条同时作为"用自己的 ROM 联机"的稳定入口（快捷流程依赖它）
                      data-testid={index === 0 ? 'landing-netplay' : `netplay-${short}`}
                    >
                      邀请联机
                    </button>
                    <button
                      type="button"
                      className={`btn-ghost rom-delete${confirmingRow === meta.sha1 ? ' is-confirming' : ''}`}
                      title={confirmingRow === meta.sha1 ? '再点一次确认删除' : '删除这一份'}
                      aria-label={confirmingRow === meta.sha1 ? `确认删除 ${meta.name}` : `删除 ${meta.name}`}
                      onClick={() => removeRow(meta)}
                      data-testid={`remove-${short}`}
                    >
                      {confirmingRow === meta.sha1 ? '确认删除' : <IconTrash size={15} />}
                    </button>
                  </span>
                )}
              </li>
            )
          })}

          {filtered.length === 0 && (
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

        {pageCount > 1 && (
          <nav className="rom-pagination" aria-label="ROM 列表分页" data-testid="rom-pagination">
            <span className="rom-page-nav">
              <button
                type="button"
                className="rom-page-btn"
                disabled={currentPage === 0}
                onClick={() => goToPage(currentPage - 1)}
                data-testid="rom-prev-page"
              >
                上一页
              </button>
              <span className="rom-page" data-testid="rom-page">
                第 {currentPage + 1} / {pageCount} 页
              </span>
              <button
                type="button"
                className="rom-page-btn"
                disabled={currentPage >= pageCount - 1}
                onClick={() => goToPage(currentPage + 1)}
                data-testid="rom-next-page"
              >
                下一页
              </button>
            </span>
            <span className="rom-page-sep" aria-hidden="true" />
            {/* 大合集可能有几百页；只靠"下一页"翻不动，给一个直接跳页的入口 */}
            <label className="rom-page-jump">
              跳至
              <input
                key={`${currentPage}-${pageCount}`}
                type="number"
                min={1}
                max={pageCount}
                defaultValue={currentPage + 1}
                aria-label={`跳转到页码，共 ${pageCount} 页`}
                data-testid="rom-page-input"
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  goToPage(Number(event.currentTarget.value) - 1)
                }}
                onBlur={(event) => goToPage(Number(event.currentTarget.value) - 1)}
              />
              页
            </label>
          </nav>
        )}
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
