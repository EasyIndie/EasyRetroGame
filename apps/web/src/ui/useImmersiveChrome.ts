import { useEffect, useState } from 'react'

/** 全屏下控件保持可见的时长；鼠标/触摸/按键后重新计时 */
const HIDE_AFTER_MS = 2400

/**
 * 全屏沉浸态：进入全屏后短暂显示栏位，随后淡出；任何指针/键盘活动重新唤出。
 *
 * 不做成纯 CSS :hover：触屏没有 hover，而且键盘玩家也找不到隐藏的按钮。
 */
export function useImmersiveChrome(fullscreen: boolean): boolean {
  const [visible, setVisible] = useState(true)

  useEffect(() => {
    if (!fullscreen) {
      setVisible(true)
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const scheduleHide = (): void => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => setVisible(false), HIDE_AFTER_MS)
    }
    const show = (): void => {
      setVisible(true)
      scheduleHide()
    }
    scheduleHide()
    globalThis.addEventListener('pointermove', show, { passive: true })
    globalThis.addEventListener('pointerdown', show, { passive: true })
    globalThis.addEventListener('keydown', show)
    return () => {
      if (timer) clearTimeout(timer)
      globalThis.removeEventListener('pointermove', show)
      globalThis.removeEventListener('pointerdown', show)
      globalThis.removeEventListener('keydown', show)
    }
  }, [fullscreen])

  return fullscreen ? visible : true
}
