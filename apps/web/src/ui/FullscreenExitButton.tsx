import { IconFullscreenExit } from './icons.tsx'

/**
 * 全屏下唯一的控件：退出全屏。
 *
 * 全屏态不再渲染顶/底栏，避免浮层遮挡和显隐逻辑；只保留一个明确的退出入口，
 * 桌面也可以按 Esc 或浏览器自带的退出方式。
 */
export function FullscreenExitButton() {
  const exit = (): void => {
    const doc = document as Document & { webkitExitFullscreen?: () => Promise<void> }
    if (doc.exitFullscreen) void doc.exitFullscreen()
    else void doc.webkitExitFullscreen?.()
  }

  return (
    <button
      type="button"
      className="fullscreen-exit"
      onClick={exit}
      data-testid="fullscreen-exit"
      aria-label="退出全屏"
      title="退出全屏（Esc）"
    >
      <IconFullscreenExit size={15} />
      <span>退出全屏</span>
    </button>
  )
}
