import { useEffect, useState } from 'react'

/** 全屏下控件保持可见的时长；在边缘活动后重新计时 */
const HIDE_AFTER_MS = 2400

/** 只有靠近顶部/底部边缘的指针活动才唤出控件；中间的游戏输入不打扰沉浸 */
const EDGE_ZONE_PX = 56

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
    const reveal = (): void => {
      setVisible(true)
      scheduleHide()
    }
    const onPointer = (event: PointerEvent): void => {
      const edge = EDGE_ZONE_PX
      if (event.clientY <= edge || event.clientY >= globalThis.innerHeight - edge) reveal()
    }
    scheduleHide()
    globalThis.addEventListener('pointermove', onPointer, { passive: true })
    globalThis.addEventListener('pointerdown', onPointer, { passive: true })
    return () => {
      if (timer) clearTimeout(timer)
      globalThis.removeEventListener('pointermove', onPointer)
      globalThis.removeEventListener('pointerdown', onPointer)
    }
  }, [fullscreen])

  return fullscreen ? visible : true
}
