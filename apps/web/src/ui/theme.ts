/**
 * 主题（亮/暗/跟随系统）—— 共享 store。
 *
 * 为什么不是每个按钮各存一份 useState：
 *   首页顶栏、播放器顶栏、联机顶栏、受邀加入页都有切换按钮，
 *   各自持有一份 state 的话，将来只要两处同时可见就会显示不同主题。
 *   更麻烦的是"另一个标签页改了主题"，本页不会跟着变。
 *
 * 所以：单一来源（localStorage）+ 订阅（useSyncExternalStore）+ 外部事件（storage / 系统主题）。
 */

export type ThemeChoice = 'auto' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

import { STORAGE_KEYS } from './storage-keys.ts'

const STORAGE_KEY = STORAGE_KEYS.theme

const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

export function loadTheme(): ThemeChoice {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (raw === 'light' || raw === 'dark' || raw === 'auto') return raw
  } catch {
    // 隐私模式：按默认处理
  }
  return 'auto'
}

function systemPrefersDark(): boolean {
  return globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true
}

export function resolveTheme(choice: ThemeChoice): ResolvedTheme {
  if (choice === 'light' || choice === 'dark') return choice
  return systemPrefersDark() ? 'dark' : 'light'
}

export function applyTheme(choice: ThemeChoice): ResolvedTheme {
  const resolved = resolveTheme(choice)
  const root = globalThis.document?.documentElement
  if (root) {
    root.dataset['theme'] = resolved
    root.style.colorScheme = resolved
  }
  return resolved
}

/** 修改主题：写存储 → 立即应用 → 通知所有订阅者（含其它标签页） */
export function setTheme(choice: ThemeChoice): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, choice)
  } catch {
    // 存不了就只在本次会话生效
  }
  applyTheme(choice)
  notify()
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * 外部变化同步：系统主题变化（auto 时）与其它标签页修改（storage 事件）。
 * 只在首次订阅时挂一次全局监听，避免 N 个组件挂 N 份。
 */
let watched = false
export function watchExternalThemeChanges(): void {
  if (watched) return
  watched = true

  const media = globalThis.matchMedia?.('(prefers-color-scheme: dark)')
  media?.addEventListener?.('change', () => {
    if (loadTheme() === 'auto') {
      applyTheme('auto')
      notify()
    }
  })

  globalThis.addEventListener?.('storage', (event) => {
    if (event.key !== STORAGE_KEY) return
    applyTheme(loadTheme())
    notify()
  })
}
