import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it } from 'vitest'
import { createSaveStore } from '../src/saves.ts'

describe('save store（电池存档，IndexedDB）', () => {
  let store: ReturnType<typeof createSaveStore>

  beforeEach(() => {
    // 每个用例一个全新数据库，避免相互污染
    store = createSaveStore(new IDBFactory() as unknown as IDBFactory)
  })

  it('写入后可按 ROM 指纹读回，字节完全一致', async () => {
    const data = Uint8Array.from([1, 2, 3, 250, 0, 99])
    await store.write('rom-a', data)
    const record = await store.read('rom-a')
    expect(record?.sha1).toBe('rom-a')
    expect([...(record?.data ?? [])]).toEqual([1, 2, 3, 250, 0, 99])
  })

  it('存的是拷贝：调用方之后再改缓冲区，不影响已存的存档', async () => {
    // 关键不变量：传给 write 的通常是内核内存的视图，之后游戏还会继续改写它
    const data = Uint8Array.from([9, 9, 9])
    await store.write('rom-b', data)
    data[0] = 0
    const record = await store.read('rom-b')
    expect(record?.data[0]).toBe(9)
  })

  it('同一 ROM 再写一次是覆盖（存档不是追加）', async () => {
    await store.write('rom-c', Uint8Array.from([1, 1]))
    await store.write('rom-c', Uint8Array.from([7]))
    const record = await store.read('rom-c')
    expect([...(record?.data ?? [])]).toEqual([7])
    expect(await store.list()).toHaveLength(1)
  })

  it('不同 ROM 的存档互不干扰', async () => {
    await store.write('rom-d', Uint8Array.from([4]))
    await store.write('rom-e', Uint8Array.from([5]))
    expect([...((await store.read('rom-d'))?.data ?? [])]).toEqual([4])
    expect([...((await store.read('rom-e'))?.data ?? [])]).toEqual([5])
  })

  it('删除后读不到（用户要能清掉进度）', async () => {
    await store.write('rom-f', Uint8Array.from([1]))
    await store.remove('rom-f')
    expect(await store.read('rom-f')).toBeUndefined()
  })

  it('list 给出占用情况（设置页/诊断用）', async () => {
    await store.write('rom-g', Uint8Array.from([1, 2, 3]))
    const list = await store.list()
    expect(list).toHaveLength(1)
    expect(list[0]?.sha1).toBe('rom-g')
    expect(list[0]?.bytes).toBe(3)
    expect(list[0]?.updatedAt).toBeGreaterThan(0)
  })
})
