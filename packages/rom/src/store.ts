/**
 * ROM 本地库（IndexedDB）。ADR 0003 的硬约束在这里落地：
 *
 *   - 只在**本机**存储，键为 ROM 的 SHA-1；没有服务端，没有同步，没有上传；
 *   - 用户可以逐个删除或一键清空；
 *   - 不存任何"云端副本"，也不存与版权内容相关的额外元数据（不建 ROM 哈希库）。
 */
import type { RomHeader } from './index.ts'

export interface StoredRomMeta {
  sha1: string
  name: string
  bytes: number
  header: RomHeader
  addedAt: number
}

export interface StoredRom extends StoredRomMeta {
  data: Uint8Array
}

export interface RomStore {
  put(meta: Omit<StoredRomMeta, 'addedAt'>, data: Uint8Array): Promise<void>
  get(sha1: string): Promise<StoredRom | undefined>
  list(): Promise<StoredRomMeta[]>
  remove(sha1: string): Promise<void>
  clear(): Promise<void>
}

const DB_NAME = 'erg-roms'
const DB_VERSION = 1
const STORE = 'roms'

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 操作失败'))
  })
}

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'sha1' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('无法打开 IndexedDB'))
  })
}

/** 创建 ROM 库。`factory` 可注入（测试用 fake-indexeddb）。 */
export function createRomStore(factory: IDBFactory = globalThis.indexedDB): RomStore {
  if (!factory) throw new Error('当前环境没有 IndexedDB')

  const withStore = async <T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>) => {
    const db = await openDatabase(factory)
    try {
      const transaction = db.transaction(STORE, mode)
      const result = await requestToPromise(fn(transaction.objectStore(STORE)))
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error ?? new Error('事务失败'))
      })
      return result
    } finally {
      db.close()
    }
  }

  return {
    async put(meta, data) {
      const record: StoredRom = { ...meta, addedAt: Date.now(), data }
      await withStore('readwrite', (store) => store.put(record) as unknown as IDBRequest<IDBValidKey>)
    },

    async get(sha1) {
      const record = await withStore<StoredRom | undefined>(
        'readonly',
        (store) => store.get(sha1) as IDBRequest<StoredRom | undefined>,
      )
      return record
    },

    async list() {
      const records = await withStore<StoredRom[]>(
        'readonly',
        (store) => store.getAll() as IDBRequest<StoredRom[]>,
      )
      return records
        .map(({ data: _data, ...meta }) => meta)
        .sort((left, right) => right.addedAt - left.addedAt)
    },

    async remove(sha1) {
      await withStore('readwrite', (store) => store.delete(sha1) as unknown as IDBRequest<undefined>)
    },

    async clear() {
      await withStore('readwrite', (store) => store.clear() as unknown as IDBRequest<undefined>)
    },
  }
}
