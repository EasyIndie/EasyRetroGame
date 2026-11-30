import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it } from 'vitest'
import { buildTestRom } from '../../emulator-core/tools/test-rom.ts'
import { createRomStore } from '../src/store.ts'
import type { RomHeader } from '../src/index.ts'

const header: RomHeader = {
  format: 'ines',
  prgBytes: 16 * 1024,
  chrBytes: 8 * 1024,
  mapper: 0,
  mirroring: 'horizontal',
  hasBattery: false,
  hasTrainer: false,
}

describe('rom store (IndexedDB)', () => {
  let store: ReturnType<typeof createRomStore>
  const rom = buildTestRom()

  beforeEach(() => {
    // 每个用例一个全新数据库，避免相互污染
    store = createRomStore(new IDBFactory() as unknown as IDBFactory)
  })

  it('写入后可按 SHA-1 读取，字节完全一致', async () => {
    await store.put({ sha1: 'abc123', name: 'demo.nes', bytes: rom.byteLength, header }, rom)
    const loaded = await store.get('abc123')
    expect(loaded?.name).toBe('demo.nes')
    expect(loaded?.data.byteLength).toBe(rom.byteLength)
    expect(Buffer.compare(Buffer.from(loaded!.data), Buffer.from(rom))).toBe(0)
  })

  it('同 SHA-1 重复写入是覆盖而不是新增', async () => {
    await store.put({ sha1: 'dup', name: 'a.nes', bytes: 1, header }, rom)
    await store.put({ sha1: 'dup', name: 'b.nes', bytes: 1, header }, rom)
    const list = await store.list()
    expect(list).toHaveLength(1)
    expect(list[0]?.name).toBe('b.nes')
  })

  it('list 不返回 ROM 内容，只返回元数据（避免无意间把内容带进 UI 状态）', async () => {
    await store.put({ sha1: 'meta', name: 'x.nes', bytes: rom.byteLength, header }, rom)
    const [meta] = await store.list()
    expect(meta).toBeDefined()
    expect('data' in meta!).toBe(false)
    expect(meta?.header.mapper).toBe(0)
  })

  it('remove 与 clear 生效（用户可随时清除本地副本）', async () => {
    await store.put({ sha1: 'one', name: '1.nes', bytes: 1, header }, rom)
    await store.put({ sha1: 'two', name: '2.nes', bytes: 1, header }, rom)
    await store.remove('one')
    expect(await store.get('one')).toBeUndefined()
    expect(await store.list()).toHaveLength(1)
    await store.clear()
    expect(await store.list()).toHaveLength(0)
  })

  it('未知 SHA-1 返回 undefined 而不是抛错', async () => {
    expect(await store.get('nope')).toBeUndefined()
  })
})

describe('rom store v2：元数据与字节分表', () => {
  it('list() 只读元数据（不把 ROM 字节读进内存）', async () => {
    const store = createRomStore(new IDBFactory() as unknown as IDBFactory)
    const rom = buildTestRom()
    await store.put({ sha1: 'aa', name: 'a.nes', bytes: rom.byteLength, header }, rom)
    await store.put({ sha1: 'bb', name: 'b.nes', bytes: rom.byteLength, header }, rom)

    const list = await store.list()
    expect(list).toHaveLength(2)
    // 关键不变量：元数据里没有 data 字段（大库时这是"不炸内存"的前提）
    for (const meta of list) expect('data' in meta).toBe(false)
    expect(await store.get('aa')).toHaveProperty('data')
  })

  it('totals() 给出条数与占用（不读取字节）', async () => {
    const store = createRomStore(new IDBFactory() as unknown as IDBFactory)
    const rom = buildTestRom()
    await store.put({ sha1: 'cc', name: 'c.nes', bytes: 100, header }, rom)
    await store.put({ sha1: 'dd', name: 'd.nes', bytes: 50, header }, rom)
    expect(await store.totals()).toEqual({ count: 2, bytes: 150 })
  })

  it('删除同时清掉元数据与字节（不留孤儿数据占空间）', async () => {
    const store = createRomStore(new IDBFactory() as unknown as IDBFactory)
    const rom = buildTestRom()
    await store.put({ sha1: 'ee', name: 'e.nes', bytes: rom.byteLength, header }, rom)
    await store.remove('ee')
    expect(await store.list()).toHaveLength(0)
    expect(await store.get('ee')).toBeUndefined()
    expect(await store.totals()).toEqual({ count: 0, bytes: 0 })
  })

  it('v1 旧库（单表 roms + data）升级时自动迁移，数据不丢', async () => {
    const factory = new IDBFactory() as unknown as IDBFactory
    const rom = buildTestRom()

    // 手动造一个 v1 库：一张存 {..., data} 的 roms 表
    await new Promise<void>((resolve, reject) => {
      const request = factory.open('erg-roms', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('roms', { keyPath: 'sha1' })
      request.onsuccess = () => {
        const db = request.result
        const transaction = db.transaction('roms', 'readwrite')
        transaction.objectStore('roms').put({
          sha1: 'legacy-1',
          name: 'old.nes',
          bytes: rom.byteLength,
          header,
          addedAt: 1,
          data: rom,
        })
        transaction.oncomplete = () => {
          db.close()
          resolve()
        }
        transaction.onerror = () => reject(transaction.error)
      }
      request.onerror = () => reject(request.error)
    })

    const store = createRomStore(factory)
    const list = await store.list()
    expect(list).toHaveLength(1)
    expect(list[0]?.name).toBe('old.nes')
    const loaded = await store.get('legacy-1')
    expect(loaded?.data.byteLength).toBe(rom.byteLength)
    expect([...(loaded?.data ?? [])].slice(0, 4)).toEqual([0x4e, 0x45, 0x53, 0x1a])
  })
})
