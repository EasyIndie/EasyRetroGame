/**
 * ROM 库的检索、筛选与排序（纯函数，不碰 DOM / IndexedDB）。
 *
 * 为什么单独抽出来：用户有整包合集（几百到几千份）时，"找不到某个游戏"是首要问题，
 * 而搜索规则一旦写进组件就只能靠 e2e 去碰。这里全是 `(列表, 查询) => 列表`，可以逐条断言。
 *
 * 约束（ADR 0003）：**不建 ROM 哈希库、不联网识别**，所以只能基于
 * 文件名 + iNES 头部（mapper/大小）做检索 —— 不做"按游戏名自动识别"。
 */
import { SUPPORTED_MAPPERS, type StoredRomMeta } from '@erg/rom'

export type RomStatus = 'playable' | 'unsupported'
/** 筛选：全部 / 能跑 / 不能跑 */
export type RomFilter = 'all' | RomStatus
export type RomSort = 'recent' | 'name' | 'size'

export interface ParsedQuery {
  /** 普通关键词，全部命中才算匹配（大小写不敏感） */
  terms: string[]
  /** `#abc123` → 指纹前缀 */
  sha1Prefix?: string
  /** `m23` → 指定 mapper */
  mapper?: number
  /** `可玩` / `不支持` → 状态筛选（写法和筛选条一致） */
  status?: RomStatus
}

export interface RomQuery {
  query: string
  filter: RomFilter
  sort: RomSort
}

/** 能在当前内核上跑（mapper 在白名单里，且导入时没记下"跑不了"的原因） */
export function romStatus(meta: Pick<StoredRomMeta, 'header' | 'problem'>): RomStatus {
  if (meta.problem) return 'unsupported'
  return (SUPPORTED_MAPPERS as readonly number[]).includes(meta.header.mapper) ? 'playable' : 'unsupported'
}

/**
 * 解析查询串。
 *
 * 支持的"语法"刻意很少（学 GitHub 的 `#` / `m` 前缀），因为用户不会读文档：
 *   - 普通词：名称子串，空格分隔多个 → AND
 *   - `#abc123`：按指纹前缀找（从邀请链接/横幅复制过来时最有用）
 *   - `m23`：按 mapper 号
 *   - `可玩` / `不支持`：同筛选条语义
 */
export function parseQuery(raw: string): ParsedQuery {
  const terms: string[] = []
  let sha1Prefix: string | undefined
  let mapper: number | undefined
  let status: RomStatus | undefined

  for (const token of raw.trim().split(/\s+/).filter(Boolean)) {
    const lower = token.toLowerCase()
    if (lower.startsWith('#') && lower.length > 1) {
      sha1Prefix = lower.slice(1)
      continue
    }
    const mapperMatch = /^m(\d{1,3})$/i.exec(token)
    if (mapperMatch?.[1]) {
      mapper = Number(mapperMatch[1])
      continue
    }
    if (token === '可玩') {
      status = 'playable'
      continue
    }
    if (token === '不支持') {
      status = 'unsupported'
      continue
    }
    terms.push(lower)
  }

  return {
    terms,
    ...(sha1Prefix ? { sha1Prefix } : {}),
    ...(mapper === undefined ? {} : { mapper }),
    ...(status ? { status } : {}),
  }
}

/** 子序列匹配：smb → “Super Mario Bros”；比子串更宽松，但仍保持可解释 */
function isSubsequence(needle: string, haystack: string): boolean {
  let cursor = 0
  for (const char of haystack) {
    if (char === needle[cursor]) cursor += 1
    if (cursor === needle.length) return true
  }
  return false
}

/** 普通词：先子串，再对长度 ≥2 的词做子序列模糊匹配 */
function matchesNameTerm(name: string, term: string): boolean {
  if (name.includes(term)) return true
  return term.length >= 2 && isSubsequence(term, name)
}

/** 单条是否命中（不含筛选条，筛选由 `applyFilter` 负责） */
export function matchRom(meta: StoredRomMeta, parsed: ParsedQuery): boolean {
  if (parsed.sha1Prefix && !meta.sha1.toLowerCase().startsWith(parsed.sha1Prefix)) return false
  if (parsed.mapper !== undefined && meta.header.mapper !== parsed.mapper) return false
  if (parsed.status && romStatus(meta) !== parsed.status) return false
  if (parsed.terms.length === 0) return true
  const haystack = meta.name.toLowerCase()
  return parsed.terms.every((term) => matchesNameTerm(haystack, term))
}

/** 排序：名称用中文/数字友好的比较，避免 "10" 排在 "9" 前面 */
export function sortRoms(list: StoredRomMeta[], sort: RomSort): StoredRomMeta[] {
  const sorted = [...list]
  if (sort === 'name') {
    sorted.sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans', { numeric: true }))
  } else if (sort === 'size') {
    sorted.sort((left, right) => right.bytes - left.bytes)
  } else {
    sorted.sort((left, right) => right.addedAt - left.addedAt)
  }
  return sorted
}

/**
 * 一次跑完：解析 → 匹配 → 筛选 → 排序。
 *
 * `pinned`（邀请链接要求的那份）永远置顶：它既是"用户此刻最需要的"，也是"选错就联机失败"的那一份。
 */
export function queryRoms(list: StoredRomMeta[], options: RomQuery & { pinned?: string }): StoredRomMeta[] {
  const parsed = parseQuery(options.query)
  // 查询串里写了状态词时，以查询串为准（否则两个筛选条件互相打架，用户会以为搜索坏了）
  const filter: RomFilter = parsed.status ?? options.filter
  const filtered = list.filter((meta) => {
    if (filter !== 'all' && romStatus(meta) !== filter) return false
    return matchRom(meta, parsed)
  })
  const sorted = sortRoms(filtered, options.sort)
  if (!options.pinned) return sorted
  return [
    ...sorted.filter((meta) => meta.sha1 === options.pinned),
    ...sorted.filter((meta) => meta.sha1 !== options.pinned),
  ]
}
