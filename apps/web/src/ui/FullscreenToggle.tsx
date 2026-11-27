import { useEffect } from 'react'
import { useFullscreen } from './useFullscreen.ts'
import { IconFullscreen, IconFullscreenExit } from './icons.tsx'

export interface FullscreenToggleProps {
  /** 返回要全屏的元素（通常就是 .stage 容器） */
  getTarget(): HTMLElement | null
  /** 是否启用 F 快捷键（设置面板打开时应关闭，否则改键会被触发） */
  shortcut?: boolean
}

/**
 * 全屏按钮。浏览器不支持（如 iOS Safari）时不渲染，而不是给个点了没反应的按钮。
 */
export function FullscreenToggle(props: FullscreenToggleProps) {
  const fullscreen = useFullscreen(props.getTarget)

  useEffect(() => {
    if (!props.shortcut || !fullscreen.supported) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.code !== 'KeyF' || event.repeat) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || target?.isContentEditable) return
      event.preventDefault()
      fullscreen.toggle()
    }
    globalThis.addEventListener('keydown', onKeyDown)
    return () => globalThis.removeEventListener('keydown', onKeyDown)
  }, [fullscreen, props.shortcut])

  if (!fullscreen.supported) return null

  return (
    <button
      type="button"
      className="btn-ghost"
      onClick={fullscreen.toggle}
      data-testid="fullscreen-toggle"
      data-active={fullscreen.active ? 'true' : 'false'}
      aria-label={fullscreen.active ? '退出全屏' : '全屏'}
      title={fullscreen.active ? '退出全屏（Esc）' : '全屏'}
    >
      <span className="btn-icon">{fullscreen.active ? <IconFullscreenExit /> : <IconFullscreen />}</span>
      <span className="btn-label">{fullscreen.active ? '退出全屏' : '全屏'}</span>
    </button>
  )
}
