import { formatBytes } from '../app/import-roms.ts'
import type { RomFilter, RomSort } from '../app/rom-query.ts'

export interface RomQueryPatch {
  query?: string
  filter?: RomFilter
  sort?: RomSort
}

export interface RomQueryBarProps {
  query: string
  filter: RomFilter
  sort: RomSort
  onChange(patch: RomQueryPatch): void
  /** 库的条数与占用；不传则不显示右侧统计 */
  usage?: { count: number; bytes: number }
  ariaLabel?: string
}

/** 全站共用的 ROM 搜索条：首页列表和大厅「换游戏」都用同一套查询/筛选/排序。 */
export function RomQueryBar({
  query,
  filter,
  sort,
  onChange,
  usage,
  ariaLabel = '搜索本机 ROM',
}: RomQueryBarProps) {
  return (
    <div className="rom-search" data-testid="rom-search">
      <input
        type="search"
        value={query}
        onChange={(event) => onChange({ query: event.target.value })}
        placeholder="搜索游戏名、Mapper 或指纹…"
        title="支持游戏名；Mapper 可写 m23；指纹可写 #abc123"
        aria-label={ariaLabel}
        data-testid="rom-search-input"
      />
      <span className="rom-sort">
        <select
          value={sort}
          onChange={(event) => onChange({ sort: event.target.value as RomSort })}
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
            onClick={() => onChange({ filter: value })}
            data-testid={`rom-filter-${value}`}
          >
            {label}
          </button>
        ))}
      </div>
      {usage && (
        <span className="rom-usage" data-testid="rom-usage">
          {usage.count} 份 · {formatBytes(usage.bytes)}
        </span>
      )}
    </div>
  )
}
