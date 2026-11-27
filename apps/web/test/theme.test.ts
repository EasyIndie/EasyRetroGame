import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 主题解析是纯逻辑（读 localStorage + 系统偏好），
 * 不依赖 DOM：浏览器里的实际换色由 e2e 覆盖。
 */
const store = new Map<string, string>()

beforeEach(() => {
  store.clear()
  vi.resetModules()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  })
})

async function loadModule(dark: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('dark') ? dark : !dark,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  return import('../src/ui/theme.ts')
}

describe('theme · 选择与解析', () => {
  it('未设置时跟随系统', async () => {
    const theme = await loadModule(true)
    expect(theme.loadTheme()).toBe('auto')
    expect(theme.resolveTheme('auto')).toBe('dark')
  })

  it('系统是亮色时 auto 解析为亮色', async () => {
    const theme = await loadModule(false)
    expect(theme.resolveTheme('auto')).toBe('light')
  })

  it('显式选择优先于系统偏好', async () => {
    const theme = await loadModule(true)
    expect(theme.resolveTheme('light')).toBe('light')
    expect(theme.resolveTheme('dark')).toBe('dark')
  })

  it('选择会被持久化，非法值回落到 auto', async () => {
    const theme = await loadModule(true)
    theme.setTheme('light')
    expect(theme.loadTheme()).toBe('light')
    store.set('erg.theme', 'purple')
    expect(theme.loadTheme()).toBe('auto')
  })

  it('setTheme 会通知订阅者（多入口/多标签页保持同步）', async () => {
    const theme = await loadModule(true)
    let notified = 0
    const unsubscribe = theme.subscribeTheme(() => {
      notified += 1
    })
    theme.setTheme('light')
    theme.setTheme('dark')
    unsubscribe()
    theme.setTheme('auto')
    expect(notified).toBe(2)
  })
})
