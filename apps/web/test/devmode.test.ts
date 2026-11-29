import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 开发者模式开关（运行时状态机）。
 *
 * 这个开关决定了"调试入口/运行指标/伪造内核"是否出现，写错的后果是线上泄露调试信息，
 * 或者反过来——线上出问题时打不开它。所以：初始值、URL 优先级、持久化、通知，逐条断言。
 */

class MemoryStorage {
  private data = new Map<string, string>()
  getItem(key: string): string | null {
    return this.data.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value)
  }
  removeItem(key: string): void {
    this.data.delete(key)
  }
  clear(): void {
    this.data.clear()
  }
}

/** 每个用例都重新加载模块：devmode 在模块顶层读取一次 localStorage / URL */
async function load(options: { search?: string; stored?: string } = {}) {
  vi.resetModules()
  const storage = new MemoryStorage()
  if (options.stored !== undefined) storage.setItem('erg.devmode', options.stored)
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('location', { search: options.search ?? '' })
  vi.stubGlobal('document', { documentElement: { dataset: {} as Record<string, string> } })
  const module = await import('../src/dev/devmode.ts')
  return { ...module, storage }
}

describe('开发者模式', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  it('默认关闭（正式线上就是这样）', async () => {
    const { isDevMode } = await load()
    expect(isDevMode()).toBe(false)
  })

  it('读取 localStorage 里已保存的状态', async () => {
    const { isDevMode } = await load({ stored: '1' })
    expect(isDevMode()).toBe(true)
  })

  it('?dev=1 优先于存储，并写回存储（刷新后仍然生效）', async () => {
    const { isDevMode, storage } = await load({ search: '?dev=1', stored: '0' })
    expect(isDevMode()).toBe(true)
    expect(storage.getItem('erg.devmode')).toBe('1')
  })

  it('?dev=0 可以关掉已保存的开启状态', async () => {
    const { isDevMode, storage } = await load({ search: '?dev=0', stored: '1' })
    expect(isDevMode()).toBe(false)
    expect(storage.getItem('erg.devmode')).toBe('0')
  })

  it('无关参数不影响状态', async () => {
    const { isDevMode } = await load({ search: '?room=ABC123&dev=maybe', stored: '0' })
    expect(isDevMode()).toBe(false)
  })

  it('切换会持久化、通知订阅者、并给 <html> 打标记', async () => {
    const { isDevMode, setDevMode, toggleDevMode, subscribeDevMode } = await load()
    let notified = 0
    const unsubscribe = subscribeDevMode(() => {
      notified += 1
    })

    setDevMode(true)
    expect(isDevMode()).toBe(true)
    expect(globalThis.localStorage.getItem('erg.devmode')).toBe('1')
    expect((globalThis.document.documentElement.dataset as Record<string, string>)['dev']).toBe('1')
    expect(notified).toBe(1)

    toggleDevMode()
    expect(isDevMode()).toBe(false)
    expect((globalThis.document.documentElement.dataset as Record<string, string>)['dev']).toBeUndefined()
    expect(notified).toBe(2)

    unsubscribe()
    setDevMode(true)
    expect(notified).toBe(2)
  })

  it('localStorage 不可用（隐私模式）时不崩，只在本次生效', async () => {
    vi.resetModules()
    vi.stubGlobal('localStorage', undefined)
    vi.stubGlobal('location', { search: '' })
    const { isDevMode, setDevMode } = await import('../src/dev/devmode.ts')
    expect(isDevMode()).toBe(false)
    expect(() => setDevMode(true)).not.toThrow()
    expect(isDevMode()).toBe(true)
  })

  it('快捷键判定只认 Ctrl/⌘ + Alt + Shift + D', async () => {
    const { isDevModeShortcut } = await load()
    const key = (overrides: Partial<KeyboardEvent>) =>
      ({
        code: 'KeyD',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        ...overrides,
      }) as KeyboardEvent

    expect(isDevModeShortcut(key({ ctrlKey: true, altKey: true, shiftKey: true }))).toBe(true)
    expect(isDevModeShortcut(key({ metaKey: true, altKey: true, shiftKey: true }))).toBe(true)
    // 少一个修饰键就不算（否则会和浏览器快捷键/游戏键位打架）
    expect(isDevModeShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(false)
    expect(isDevModeShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false)
    // 别的键不算
    expect(isDevModeShortcut(key({ code: 'KeyF', ctrlKey: true, altKey: true, shiftKey: true }))).toBe(false)
  })
})
