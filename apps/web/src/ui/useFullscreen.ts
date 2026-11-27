import { useCallback, useEffect, useState } from 'react'

/**
 * 全屏切换。
 *
 * 为什么要整块 `.stage` 而不是只放画布：只放画布的"真全屏"会把暂停/按键/退出一起藏起来，
 * 玩家一旦进入就找不到出口（尤其手机）。整块进入后，栏位还在，画面吃掉更多空间。
 *
 * 注意平台差异：
 *   - `document.fullscreenEnabled === false`（如 iOS Safari 的 iPhone）直接不显示按钮，
 *     而不是给一个点了没反应的按钮；
 *   - 需要用户手势才能进入，所以只能由点击触发（不能自动全屏）。
 */
export interface FullscreenApi {
  supported: boolean
  active: boolean
  toggle(): void
}

function fullscreenElement(): Element | null {
  const doc = globalThis.document
  if (!doc) return null
  return (
    doc.fullscreenElement ??
    (doc as unknown as { webkitFullscreenElement?: Element }).webkitFullscreenElement ??
    null
  )
}

export function useFullscreen(getTarget: () => HTMLElement | null): FullscreenApi {
  const doc = globalThis.document as
    (Document & { webkitFullscreenEnabled?: boolean; webkitExitFullscreen?: () => Promise<void> }) | undefined

  const supported = Boolean(doc?.fullscreenEnabled ?? doc?.webkitFullscreenEnabled ?? false)
  const [active, setActive] = useState(false)

  useEffect(() => {
    const onChange = (): void => setActive(fullscreenElement() !== null)
    document.addEventListener('fullscreenchange', onChange)
    document.addEventListener('webkitfullscreenchange', onChange)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      document.removeEventListener('webkitfullscreenchange', onChange)
    }
  }, [])

  const toggle = useCallback(() => {
    const target = getTarget()
    if (fullscreenElement()) {
      void doc?.exitFullscreen?.()
      return
    }
    if (!target) return
    const request =
      target.requestFullscreen ??
      (target as unknown as { webkitRequestFullscreen?: () => Promise<void> }).webkitRequestFullscreen
    // 某些浏览器在非用户手势或权限策略下会拒绝，这里吞掉异常并保持按钮状态一致
    void Promise.resolve(request?.call(target)).catch(() => setActive(false))
  }, [doc, getTarget])

  return { supported, active, toggle }
}
