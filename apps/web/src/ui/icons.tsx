/**
 * 图标集：全部是**内联 SVG**，不使用系统表情/符号字符。
 *
 * 为什么不用 emoji（🔊 ⏸ ☾ …）：
 *   同一个字符在 Windows / macOS / Android / Linux 上是四套完全不同的字形，
 *   大小、基线、留白都不一致，按钮会出现"图标忽大忽小、上下不齐"；
 *   有些平台还没有对应字形，直接显示成豆腐块。
 *   SVG 用 `currentColor` + 统一 16px 视框，跨平台与主题都一致。
 *
 * 约定：`size` 默认 16，`stroke` 宽度 1.6（细线风，和界面 1px 边框协调）；
 * 所有图标都不带文字语义，可访问名由外层按钮的 aria-label 提供。
 */
import type { SVGProps } from 'react'

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'width' | 'height'> {
  size?: number
}

function base(props: IconProps) {
  const { size = 16, ...rest } = props
  return {
    viewBox: '0 0 24 24',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    focusable: false,
    ...rest,
  }
}

/** 播放（继续） */
export function IconPlay(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** 暂停 */
export function IconPause(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="7" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none" />
      <rect x="13.4" y="5" width="3.6" height="14" rx="1" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** 键盘（按键设置） */
export function IconKeyboard(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="2.5" y="6" width="19" height="12" rx="2.5" />
      <path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M8 14h8" />
    </svg>
  )
}

/** 有声音 */
export function IconVolume(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4 9.5h3l4.5-3.5v12L7 14.5H4z" />
      <path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />
    </svg>
  )
}

/** 静音 */
export function IconVolumeOff(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4 9.5h3L11.5 6v12L7 14.5H4z" />
      <path d="M15.5 9.5l5 5M20.5 9.5l-5 5" />
    </svg>
  )
}

/** 重置（重来一局） */
export function IconReset(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4 12a8 8 0 1 0 2.6-5.9" />
      <path d="M4 4v4.5h4.5" />
    </svg>
  )
}

/** 删除（垃圾桶） */
export function IconTrash(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4.5 7h15" />
      <path d="M9.5 7V5.5A1.5 1.5 0 0 1 11 4h2a1.5 1.5 0 0 1 1.5 1.5V7" />
      <path d="M6.5 7l.8 12.1A2 2 0 0 0 9.3 21h5.4a2 2 0 0 0 2-1.9L17.5 7" />
      <path d="M10 11v6M14 11v6" />
    </svg>
  )
}

/** 关闭 / 退出 */
export function IconClose(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    </svg>
  )
}

/** 进入全屏 */
export function IconFullscreen(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
    </svg>
  )
}

/** 退出全屏 */
export function IconFullscreenExit(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
    </svg>
  )
}

/** 亮色主题 */
export function IconSun(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4" />
    </svg>
  )
}

/** 暗色主题 */
export function IconMoon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" />
    </svg>
  )
}

/** 品牌标记 */
export function IconLogo(props: IconProps) {
  return (
    <svg {...base(props)} strokeWidth={0}>
      <rect x="4" y="4" width="7" height="7" rx="1.6" fill="currentColor" />
      <rect x="13" y="4" width="7" height="7" rx="1.6" fill="currentColor" opacity="0.45" />
      <rect x="4" y="13" width="7" height="7" rx="1.6" fill="currentColor" opacity="0.45" />
      <rect x="13" y="13" width="7" height="7" rx="1.6" fill="currentColor" />
    </svg>
  )
}

/** 文件 + 加号（添加本地文件；不是"下载"） */
export function IconFilePlus(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
      <path d="M12 11v6M9 14h6" />
    </svg>
  )
}
