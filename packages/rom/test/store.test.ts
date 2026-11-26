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
