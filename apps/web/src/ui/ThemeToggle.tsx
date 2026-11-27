import { useEffect, useState } from 'react'
import {
  type ResolvedTheme,
  type ThemeChoice,
  applyTheme,
  loadTheme,
  resolveTheme,
  saveTheme,
  watchSystemTheme,
} from './theme.ts'

const NEXT: Record<ThemeChoice, ThemeChoice> = { auto: 'light', light: 'dark', dark: 'auto' }

const LABEL: Record<ThemeChoice, string> = {
  auto: '跟随系统',
  light: '亮色',
  dark: '暗色',
}

const ICON: Record<ResolvedTheme, string> = { light: '☀', dark: '☾' }

/**
 * 主题切换：暗 → 亮 → 跟随系统。
 *
 * 放在按钮上而不是设置面板里：换主题是"看一眼"的操作，
 * 藏在两层菜单里没人会去点；它也不影响对局，随时可切。
 */
export function ThemeToggle() {
  const [choice, setChoice] = useState<ThemeChoice>(() => loadTheme())
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolveTheme(loadTheme()))

  useEffect(() => {
    setResolved(applyTheme(choice))
  }, [choice])

  useEffect(() => {
    return watchSystemTheme(() => {
      if (choice === 'auto') setResolved(applyTheme('auto'))
    })
  }, [choice])

  const next = NEXT[choice]
  return (
    <button
      type="button"
      className="btn-ghost theme-toggle"
      onClick={() => {
        saveTheme(next)
        setChoice(next)
      }}
      title={`当前：${LABEL[choice]}（点击切换为${LABEL[next]}）`}
      aria-label={`主题：${LABEL[choice]}`}
      data-testid="theme-toggle"
      data-theme-choice={choice}
    >
      <span aria-hidden="true">{ICON[resolved]}</span>
      <span className="theme-toggle-label">{LABEL[choice]}</span>
    </button>
  )
}
