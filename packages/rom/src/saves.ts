/**
 * 电池存档（SRAM）本地库。
 *
 * 边界与 ROM 库一致（ADR 0003）：**只在浏览器本机**，键是 ROM 的 SHA-1，
 * 没有服务端、没有上传、没有跨设备同步。存档是玩家自己打出来的进度，属于本机数据。
 *
 * 为什么不放进 ROM 库那张表：存档会频繁写（每几秒一次），和"ROM 资产"的生命周期不同 ——
 * 删 ROM 时用户可能还想留着进度，反之亦然。分开存、分开删，语义清楚。
 */
export interface SaveRecord {
  /** ROM 的 SHA-1（存档归属于哪份卡带） */
  sha1: string
  data: Uint8Array
  updatedAt: number
}

export interface SaveStore {
  /** 读存档；没有则返回 undefined */
  read(sha1: string): Promise<SaveRecord | undefined>
  /** 写存档（覆盖） */
  write(sha1: string, data: Uint8Array): Promise<void>
  remove(sha1: string): Promise<void>
  list(): Promise<Array<{ sha1: string; bytes: number; updatedAt: number }>>
}

const DB_NAME = 'erg-saves'
const DB_VERSION = 1
const STORE = 'sram'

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
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'sha1' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('无法打开存档库'))
  })
}

/** 创建存档库。`factory` 可注入（测试用 fake-indexeddb）。 */
export function createSaveStore(factory: IDBFactory = globalThis.indexedDB): SaveStore {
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
    async read(sha1) {
      const record = await withStore(
        'readonly',
        (store) => store.get(sha1) as IDBRequest<SaveRecord | undefined>,
      )
      if (!record) return undefined
      // IndexedDB 在不同实现里可能把 Uint8Array 还原成普通数组/其它 TypedArray，统一归一化
      return { ...record, data: new Uint8Array(record.data) }
    },

    async write(sha1, data) {
      // 存一份拷贝：调用方的缓冲区可能是内核内存的视图，之后还会变
      const record: SaveRecord = { sha1, data: Uint8Array.from(data), updatedAt: Date.now() }
      await withStore('readwrite', (store) => store.put(record) as unknown as IDBRequest<IDBValidKey>)
    },

    async remove(sha1) {
      await withStore('readwrite', (store) => store.delete(sha1) as unknown as IDBRequest<undefined>)
    },

    async list() {
      const all = await withStore('readonly', (store) => store.getAll() as IDBRequest<SaveRecord[]>)
      return all.map((record) => ({
        sha1: record.sha1,
        bytes: record.data.byteLength,
        updatedAt: record.updatedAt,
      }))
    },
  }
}
