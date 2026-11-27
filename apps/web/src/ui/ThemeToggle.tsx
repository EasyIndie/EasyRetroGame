import { useEffect, useSyncExternalStore } from 'react'
import { IconMoon, IconSun } from './icons.tsx'
import {
  type ThemeChoice,
  loadTheme,
  resolveTheme,
  setTheme,
  subscribeTheme,
  watchExternalThemeChanges,
} from './theme.ts'

const NEXT: Record<ThemeChoice, ThemeChoice> = { auto: 'light', light: 'dark', dark: 'auto' }

const LABEL: Record<ThemeChoice, string> = {
  auto: '跟随系统',
  light: '亮色',
  dark: '暗色',
}

/**
 * 主题切换：暗 → 亮 → 跟随系统。
 *
 * 状态来自共享 store（useSyncExternalStore），而不是组件自己的 useState ——
 * 页面里可能有多个入口，另一个标签页改了主题本页也要跟着变。
 */
export function ThemeToggle() {
  const choice = useSyncExternalStore(subscribeTheme, loadTheme, () => 'auto' as ThemeChoice)
  const resolved = resolveTheme(choice)

  useEffect(() => {
    watchExternalThemeChanges()
  }, [])

  const next = NEXT[choice]
  return (
    <button
      type="button"
      className="btn-ghost theme-toggle"
      onClick={() => setTheme(next)}
      title={`当前：${LABEL[choice]}（点击切换为${LABEL[next]}）`}
      aria-label={`主题：${LABEL[choice]}`}
      data-testid="theme-toggle"
      data-theme-choice={choice}
    >
      <span className="btn-icon">{resolved === 'dark' ? <IconMoon /> : <IconSun />}</span>
      <span className="theme-toggle-label">{LABEL[choice]}</span>
    </button>
  )
}
