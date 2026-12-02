/**
 * ROM 本地库（IndexedDB）。ADR 0003 的硬约束在这里落地：
 *
 *   - 只在**本机**存储，键为 ROM 的 SHA-1；没有服务端，没有同步，没有上传；
 *   - 用户可以逐个删除或一键清空；
 *   - 不存任何"云端副本"，也不存与版权内容相关的额外元数据（不建 ROM 哈希库）。
 *
 * v2 起**元数据与字节分开存**（`rommeta` / `romdata`）：
 * 大合集（1000+ 份）时 `list()` 只需要几十 KB，而不再把每份 ROM 的字节全读进内存。
 * v1 的旧库会在 `onupgradeneeded` 里自动迁移，迁移完删除旧表。
 */
import type { RomHeader } from './index.ts'

export interface StoredRomMeta {
  sha1: string
  name: string
  bytes: number
  header: RomHeader
  addedAt: number
  /** 导入来源：'file' 单份拖入 / 'batch' 批量（合集）导入 */
  source?: 'file' | 'batch'
  /**
   * 这份 ROM 跑不了的原因（mapper 不在白名单 / 文件长度与头部不符）。
   *
   * 为什么仍然存下来：合集场景里"导了 500 个只进来 470 个"最难解释。
   * 存下来并打标，用户可以筛选「不支持」→ 全选 → 一次删掉（清理合集最常用的动作）。
   */
  problem?: string
}

export interface StoredRom extends StoredRomMeta {
  data: Uint8Array
}

export interface RomStore {
  /**
   * `copyData` 默认 true：调用方可能传内核内存的视图，之后还会被改写。
   * 批量导入的字节来自 `file.arrayBuffer()`，这份缓冲区不会再变，
   * 可以传 false 省掉一次整份 ROM 的复制。
   */
  put(meta: Omit<StoredRomMeta, 'addedAt'>, data: Uint8Array, options?: { copyData?: boolean }): Promise<void>
  get(sha1: string): Promise<StoredRom | undefined>
  /** 只读元数据（不触碰 ROM 字节）。按加入时间倒序。 */
  list(): Promise<StoredRomMeta[]>
  /** 库容量统计（不读取字节） */
  totals(): Promise<{ count: number; bytes: number }>
  remove(sha1: string): Promise<void>
  clear(): Promise<void>
}

const DB_NAME = 'erg-roms'
/** v1 只有一张 `roms`（元数据 + 字节同条）；v2 拆成 rommeta + romdata */
const DB_VERSION = 2
const META_STORE = 'rommeta'
const DATA_STORE = 'romdata'
const LEGACY_STORE = 'roms'

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 操作失败'))
  })
}

interface LegacyRecord extends StoredRomMeta {
  data: Uint8Array
}

/**
 * v1 → v2 迁移：把 `roms` 里的每条记录拆到两张新表，然后删掉旧表。
 *
 * 必须在版本变更事务里同步完成（IndexedDB 的 `deleteObjectStore` 只能在这个事务里调用），
 * 所以这里用游标逐条搬，游标结束时删表。任何一条失败都会让整个升级事务回滚 ——
 * 宁可让用户重导一次，也不要留下"一半新一半旧"的库。
 */
function migrateLegacy(db: IDBDatabase, transaction: IDBTransaction): void {
  if (!db.objectStoreNames.contains(LEGACY_STORE)) return
  const legacy = transaction.objectStore(LEGACY_STORE)
  const meta = transaction.objectStore(META_STORE)
  const data = transaction.objectStore(DATA_STORE)
  const cursorRequest = legacy.openCursor()
  cursorRequest.onsuccess = () => {
    const cursor = cursorRequest.result
    if (cursor) {
      const record = cursor.value as LegacyRecord
      const { data: bytes, ...rest } = record
      meta.put(rest)
      if (bytes) data.put({ sha1: record.sha1, data: bytes })
      cursor.continue()
      return
    }
    db.deleteObjectStore(LEGACY_STORE)
  }
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      const transaction = request.transaction
      if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE, { keyPath: 'sha1' })
      if (!db.objectStoreNames.contains(DATA_STORE)) db.createObjectStore(DATA_STORE, { keyPath: 'sha1' })
      if (transaction) migrateLegacy(db, transaction)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('无法打开 IndexedDB'))
  })
}

/** 创建 ROM 库。`factory` 可注入（测试用 fake-indexeddb）。 */
export function createRomStore(factory: IDBFactory = globalThis.indexedDB): RomStore {
  if (!factory) throw new Error('当前环境没有 IndexedDB')

  /**
   * 复用同一个连接：批量导入 2000 份时，每次 `open()` 再 `close()` 都是一次
   * 数据库握手；连接本身不占 ROM 内存，保持打开比反复开关快得多。
   */
  let dbPromise: Promise<IDBDatabase> | null = null
  const getDatabase = (): Promise<IDBDatabase> => {
    if (!dbPromise) {
      dbPromise = openDatabase(factory)
        .then((db) => {
          db.onversionchange = () => {
            db.close()
            dbPromise = null
          }
          return db
        })
        .catch((error: unknown) => {
          dbPromise = null
          throw error
        })
    }
    return dbPromise
  }

  const withStores = async <T>(
    mode: IDBTransactionMode,
    fn: (stores: { meta: IDBObjectStore; data: IDBObjectStore }) => IDBRequest<T>,
  ) => {
    const db = await getDatabase()
    const transaction = db.transaction([META_STORE, DATA_STORE], mode)
    const request = fn({
      meta: transaction.objectStore(META_STORE),
      data: transaction.objectStore(DATA_STORE),
    })
    const result = await requestToPromise(request)
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('事务失败'))
      transaction.onabort = () => reject(transaction.error ?? new Error('事务中止'))
    })
    return result
  }

  return {
    async put(meta, data, options = {}) {
      const record: StoredRomMeta = { ...meta, addedAt: Date.now() }
      await withStores('readwrite', (stores) => {
        stores.meta.put(record)
        // 默认存拷贝：调用方的缓冲区可能是内核内存的视图，之后还会变
        return stores.data.put({
          sha1: meta.sha1,
          data: options.copyData === false ? data : Uint8Array.from(data),
        }) as unknown as IDBRequest<IDBValidKey>
      })
    },

    async get(sha1) {
      const db = await getDatabase()
      const transaction = db.transaction([META_STORE, DATA_STORE], 'readonly')
      const metaRequest = transaction.objectStore(META_STORE).get(sha1) as IDBRequest<
        StoredRomMeta | undefined
      >
      const dataRequest = transaction.objectStore(DATA_STORE).get(sha1) as IDBRequest<
        { sha1: string; data: Uint8Array } | undefined
      >
      const [meta, bytes] = await Promise.all([requestToPromise(metaRequest), requestToPromise(dataRequest)])
      if (!meta || !bytes) return undefined
      return { ...meta, data: new Uint8Array(bytes.data) }
    },

    async list() {
      const records = await withStores<StoredRomMeta[]>(
        'readonly',
        (stores) => stores.meta.getAll() as IDBRequest<StoredRomMeta[]>,
      )
      return records.sort((left, right) => right.addedAt - left.addedAt)
    },

    async totals() {
      // 元数据里已经有字节数：不用把 1000 份 ROM 读出来就能给出占用
      const records = await withStores<StoredRomMeta[]>(
        'readonly',
        (stores) => stores.meta.getAll() as IDBRequest<StoredRomMeta[]>,
      )
      return {
        count: records.length,
        bytes: records.reduce((sum, record) => sum + record.bytes, 0),
      }
    },

    async remove(sha1) {
      await withStores('readwrite', (stores) => {
        stores.meta.delete(sha1)
        return stores.data.delete(sha1) as unknown as IDBRequest<undefined>
      })
    },

    async clear() {
      await withStores('readwrite', (stores) => {
        stores.meta.clear()
        return stores.data.clear() as unknown as IDBRequest<undefined>
      })
    },
  }
}
