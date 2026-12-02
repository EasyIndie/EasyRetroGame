/**
 * 批量导入 ROM（合集场景）。
 *
 * 用户手里常是"一整包 ROM + 自己零散下的几个"，一次拖进来几百个文件。
 * 这里定义导入的**分类规则**（新增 / 重复 / 不支持 / 失败 / 同名冲突），
 * 因为"导完不知道发生了什么"是这个场景最典型的挫败点：
 * 拖了 500 个，进了 480 个，剩下 20 个去哪儿了？必须逐个说清楚。
 *
 * 纯逻辑（文件内容通过参数注入），可在 node 里用 `File` / fake-indexeddb 测试。
 */
import { RomParseError, computeRomSha1, validateRom, type RomHeader, type StoredRomMeta } from '@erg/rom'

/** NES 理论上限约 4MB；超过基本不是 ROM（可能是 zip/ISO 被改名） */
export const MAX_ROM_BYTES = 4 * 1024 * 1024

export interface ImportedRom {
  sha1: string
  name: string
  bytes: number
  header: RomHeader
  // 注意：不要在这里带 ROM 字节。批量导入 2000 份时，summary 会被 Home 一直放在
  // state 里展示，带 data 等于把整个合集再复制进 JS 堆，导入完成后也不会释放。
}

export interface ImportSummary {
  /** 新增成功的（已写入库） */
  added: ImportedRom[]
  /** 指纹已在库里 → 跳过（计入"重复"，不浪费空间） */
  duplicates: Array<{ name: string; sha1: string }>
  /** 不是有效 ROM / mapper 不支持 / 太大 */
  unsupported: Array<{ name: string; reason: string }>
  /** 读取或写入失败（配额不足、文件读不出来） */
  failed: Array<{ name: string; error: string }>
  /** 名字与库里已有条目相同、但指纹不同：保留，但要提醒用户可能下重了 */
  sameName: string[]
  /** 用户中途停止（已处理完的文件仍然保留） */
  aborted?: boolean
}

export interface ImportDeps {
  /** 库内是否已有该指纹（或已在本批次导入过） */
  has(sha1: string): boolean
  /** 库内已有哪些文件名（用于"同名不同指纹"提醒） */
  knownNames: ReadonlySet<string>
  /** 写入一份 ROM */
  save(meta: Omit<StoredRomMeta, 'addedAt'>, data: Uint8Array): Promise<void>
}

export interface ImportOptions {
  onProgress?(done: number, total: number, current: string): void
  signal?: AbortSignal
  /** 每处理多少个文件让出一次事件循环（默认 1：让进度条真的能动） */
  yieldEvery?: number
  /** 每处理多少个文件回调一次进度（默认 1；大合集可调到 8~16，少做无意义的 React 渲染） */
  progressEvery?: number
}

const emptySummary = (): ImportSummary => ({
  added: [],
  duplicates: [],
  unsupported: [],
  failed: [],
  sameName: [],
})

const yieldToUi = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * 逐个处理（不并发）。
 *
 * 为什么不做并发：每个文件要算 SHA-1（WebCrypto 异步）并写 IndexedDB，
 * 并发只会让进度条乱跳、配额错误难以归因；串行在 500 份文件时也只是几十秒，
 * 而"看得懂在做什么"比省那几秒更值。
 */
export async function importRomFiles(
  files: readonly File[],
  deps: ImportDeps,
  options: ImportOptions = {},
): Promise<ImportSummary> {
  const summary = emptySummary()
  const seen = new Set<string>()
  const total = files.length
  const progressEvery = Math.max(1, options.progressEvery ?? 1)

  for (const [index, file] of files.entries()) {
    if (options.signal?.aborted) {
      summary.aborted = true
      break
    }
    if (index % progressEvery === 0) options.onProgress?.(index, total, file.name)

    if (file.size > MAX_ROM_BYTES) {
      summary.unsupported.push({
        name: file.name,
        reason: `文件 ${(file.size / 1024 / 1024).toFixed(1)}MB，超过 NES 上限（4MB）`,
      })
      continue
    }

    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      let validation
      try {
        validation = validateRom(bytes)
      } catch (cause) {
        // 头部都解析不出来（改了名的图片/压缩包/半截文件）：归到"不支持"，
        // 因为对用户来说这就是"这个文件不对劲"，和"mapper 不支持"是同一类结论；
        // 而"失败"留给真正的 I/O 问题（配额、读不出来）。
        if (cause instanceof RomParseError) {
          summary.unsupported.push({ name: file.name, reason: `不是有效的 NES 文件（${cause.message}）` })
          continue
        }
        throw cause
      }
      /**
       * mapper 不支持 / 长度不符：**仍然存下来**，但记下原因。
       * 合集场景的关键体验是"我导的东西都在，只是有的跑不了"，
       * 而不是"少了 30 个，不知道是哪 30 个"。
       */
      if (!validation.supported || !validation.sizeMatches) {
        const reason = validation.reason ?? '不是有效的 NES 文件'
        const sha1 = await computeRomSha1(bytes)
        if (deps.has(sha1) || seen.has(sha1)) {
          summary.duplicates.push({ name: file.name, sha1 })
          continue
        }
        seen.add(sha1)
        try {
          await deps.save(
            {
              sha1,
              name: file.name,
              bytes: bytes.byteLength,
              header: validation.header,
              source: 'batch',
              problem: reason,
            },
            bytes,
          )
          summary.unsupported.push({ name: file.name, reason })
        } catch (cause) {
          summary.failed.push({
            name: file.name,
            error: cause instanceof Error ? cause.message : String(cause),
          })
        }
        continue
      }

      const sha1 = await computeRomSha1(bytes)
      if (deps.has(sha1) || seen.has(sha1)) {
        summary.duplicates.push({ name: file.name, sha1 })
        continue
      }
      seen.add(sha1)

      // "同名不同指纹"必须在写入**之前**判断：写入会把名字加进 knownNames，
      // 之后再查就永远是 true（第一版就是这么错的，会误报"有 N 个重名"）。
      const sameName = deps.knownNames.has(file.name)
      await deps.save(
        { sha1, name: file.name, bytes: bytes.byteLength, header: validation.header, source: 'batch' },
        bytes,
      )
      summary.added.push({
        sha1,
        name: file.name,
        bytes: bytes.byteLength,
        header: validation.header,
      })
      if (sameName) summary.sameName.push(file.name)
    } catch (cause) {
      summary.failed.push({
        name: file.name,
        error: cause instanceof Error ? cause.message : String(cause),
      })
    }

    if ((options.yieldEvery ?? 1) > 0 && index % (options.yieldEvery ?? 1) === 0) await yieldToUi()
  }

  // 停止发生在最后一份文件的读取/写入过程中时，循环已结束，这里补上状态
  if (options.signal?.aborted) summary.aborted = true
  // 被停止时不要把进度条推到 total/total：那会让用户以为整批都处理完了
  if (!summary.aborted) options.onProgress?.(total, total, '')
  return summary
}

/** 人类可读的体积（< 1MB 用 KB，否则 MB） */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

/** 汇总成一行可读文案（导入完成后直接显示） */
export function describeImport(summary: ImportSummary): string {
  const parts = [`新增 ${summary.added.length}`]
  if (summary.duplicates.length > 0) parts.push(`重复跳过 ${summary.duplicates.length}`)
  if (summary.unsupported.length > 0) parts.push(`不支持 ${summary.unsupported.length}`)
  if (summary.failed.length > 0) parts.push(`失败 ${summary.failed.length}`)
  return parts.join(' · ')
}

/** 从 FileList / DataTransfer 里取出 .nes 文件（目录导入时只取文件，忽略其它扩展名） */
export function pickRomFiles(files: Iterable<File> | FileList | null | undefined): File[] {
  if (!files) return []
  return [...files].filter((file) => /\.nes$/i.test(file.name))
}
