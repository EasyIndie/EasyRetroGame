/**
 * 本机 ROM 库（IndexedDB）的读写封装。
 *
 * 从 `App` 里抽出来的原因：`App` 同时管路由、加载、联机编排，已经很长；
 * 而"库"是一个边界清晰、可单独讨论的东西（隐私模式下降级、写入后刷新、
 * 批量删除、按指纹命中）。抽出来之后 `App` 只关心"库是谁、怎么变"。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { type StoredRomMeta, createRomStore } from '@erg/rom'
import { type ImportSummary, importRomFiles, pickRomFiles } from './import-roms.ts'

export interface RomLibrary {
  entries: StoredRomMeta[]
  /** IndexedDB 不可用（隐私模式等）：本次可玩但不落盘 */
  available: boolean
  refresh(): Promise<void>
  /** 写入一份 ROM（同名/同指纹覆盖），并刷新列表 */
  put(meta: Omit<StoredRomMeta, 'addedAt'>, bytes: Uint8Array): Promise<void>
  /** 取回内容；本地副本丢失时返回 null */
  read(sha1: string): Promise<Uint8Array | null>
  /** 批量移除（管理模式的"删除所选"） */
  removeMany(sha1s: readonly string[]): Promise<void>
  /** 按指纹找条目（受邀方零点击进房用） */
  find(sha1: string): Promise<StoredRomMeta | null>
  /** 批量导入（合集场景）：按指纹去重，返回分类汇总；signal 可中途停止 */
  importFiles(
    files: readonly File[],
    onProgress?: (done: number, total: number, current: string) => void,
    signal?: AbortSignal,
  ): Promise<ImportSummary>
  /** 库的条数与占用（元数据求和，不读字节） */
  totals: { count: number; bytes: number }
}

export function useRomLibrary(): RomLibrary {
  const store = useMemo(() => {
    try {
      return createRomStore()
    } catch {
      return null // 隐私模式等场景：降级为"本次可玩、不保存"
    }
  }, [])
  const [entries, setEntries] = useState<StoredRomMeta[]>([])
  const [totals, setTotals] = useState({ count: 0, bytes: 0 })

  const refresh = useCallback(async () => {
    if (!store) return
    // 元数据里已经有 bytes（文件大小）字段，不必再为 totals 读一遍整张表
    const next = await store.list()
    setEntries(next)
    setTotals({
      count: next.length,
      bytes: next.reduce((sum, entry) => sum + entry.bytes, 0),
    })
  }, [store])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const put = useCallback(
    async (meta: Omit<StoredRomMeta, 'addedAt'>, bytes: Uint8Array) => {
      await store?.put(meta, bytes)
      await refresh()
    },
    [store, refresh],
  )

  const read = useCallback(
    async (sha1: string) => {
      if (!store) return null
      const record = await store.get(sha1)
      return record?.data ?? null
    },
    [store],
  )

  const removeMany = useCallback(
    async (sha1s: readonly string[]) => {
      if (!store) return
      for (const sha1 of sha1s) await store.remove(sha1)
      await refresh()
    },
    [store, refresh],
  )

  const find = useCallback(
    async (sha1: string) => {
      if (!store) return null
      const list = await store.list()
      return list.find((meta) => meta.sha1 === sha1) ?? null
    },
    [store],
  )

  const importFiles = useCallback(
    async (
      files: readonly File[],
      onProgress?: (done: number, total: number, current: string) => void,
      signal?: AbortSignal,
    ) => {
      const romFiles = pickRomFiles(files)
      const existing = store ? await store.list() : []
      const knownHashes = new Set(existing.map((meta) => meta.sha1))
      const knownNames = new Set(existing.map((meta) => meta.name))
      const summary = await importRomFiles(
        romFiles,
        {
          has: (sha1) => knownHashes.has(sha1),
          knownNames,
          save: async (meta, data) => {
            if (!store) throw new Error('当前浏览器无法保存 ROM（隐私模式？）：这次导入不会被记住')
            // data 来自 file.arrayBuffer()，本批次内不会再被改写；省掉一次 256KB 级复制
            await store.put(meta, data, { copyData: false })
            knownHashes.add(meta.sha1)
            knownNames.add(meta.name)
          },
        },
        {
          ...(onProgress ? { onProgress } : {}),
          ...(signal ? { signal } : {}),
          // 2000 份文件不必每份都 setState 一次，也不需要每个文件都 setTimeout 让出
          yieldEvery: 8,
          progressEvery: 8,
        },
      )
      await refresh()
      return summary
    },
    [refresh, store],
  )

  /**
   * 返回值必须稳定：App 的 effect 依赖 `libraryStore`，每次渲染都造一个新对象会让
   * “受邀方零点击进房”的查询、以及 onPick/onTargetChange 等回调每次渲染都重建。
   */
  return useMemo(
    () => ({
      entries,
      available: store !== null,
      refresh,
      put,
      read,
      removeMany,
      find,
      importFiles,
      totals,
    }),
    [entries, find, importFiles, put, read, refresh, removeMany, store, totals],
  )
}
