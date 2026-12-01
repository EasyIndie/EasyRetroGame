import { describe, expect, it } from 'vitest'
import { displayName } from '../src/app/display-name.ts'
import { STORAGE_KEYS } from '../src/ui/storage-keys.ts'

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem(key: string): string | null {
      return data.get(key) ?? null
    },
    setItem(key: string, value: string): void {
      data.set(key, value)
    },
  }
}

describe('display-name', () => {
  it('同一份存储里昵称稳定，并带 ROM 指纹前 4 位', () => {
    const storage = memoryStorage()
    const first = displayName('abcdef01', storage)
    expect(first).toMatch(/^玩家-abcd\d{2}$/)
    expect(displayName('abcdef01', storage)).toBe(first)
    expect(storage.data.get(STORAGE_KEYS.playerTag)).toMatch(/^\d{4}$/)
  })

  it('不同 ROM 的两个人仍然共享同一个本机后缀（同一台设备）', () => {
    const storage = memoryStorage()
    const a = displayName('aaaa1111', storage)
    const b = displayName('bbbb2222', storage)
    expect(a.slice(3 + 4)).toBe(b.slice(3 + 4))
  })

  it('隐私模式下 getItem/setItem 抛错也不崩（仍返回可读名字）', () => {
    const storage = {
      getItem(): string {
        throw new Error('denied')
      },
      setItem(): void {
        throw new Error('denied')
      },
    }
    expect(displayName('abcdef01', storage)).toMatch(/^玩家-abcd\d{2}$/)
  })
})
