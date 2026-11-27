/**
 * 主题（亮/暗/跟随系统）。
 *
 * 只做一件事：把选择写到 `<html data-theme="light|dark">`，颜色全部由 CSS 令牌决定。
 * 组件里不判断主题 —— 否则迟早会漏掉某个写死的颜色（第一版就漏了键帽和按钮）。
 */

export type ThemeChoice = 'auto' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

const STORAGE_KEY = 'erg.theme'

export function loadTheme(): ThemeChoice {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (raw === 'light' || raw === 'dark' || raw === 'auto') return raw
  } catch {
    // 隐私模式：按默认处理
  }
  return 'auto'
}

export function saveTheme(choice: ThemeChoice): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, choice)
  } catch {
    // 存不了就只在本次会话生效
  }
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

/** 「跟随系统」时，系统主题变化要跟着变（否则用户切了系统深色，页面还是亮的） */
export function watchSystemTheme(onChange: () => void): () => void {
  const media = globalThis.matchMedia?.('(prefers-color-scheme: dark)')
  if (!media?.addEventListener) return () => {}
  const handler = (): void => onChange()
  media.addEventListener('change', handler)
  return () => media.removeEventListener('change', handler)
}
