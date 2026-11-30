import type { JoypadButton } from '@erg/input'
import type { TouchState } from '@erg/input'

/**
 * 触屏控制器：D-pad + B/A + START/SELECT。
 *
 * 只在触屏设备出现（`pointer: coarse`），桌面上不占地方。
 * 按钮用 `pointerdown/pointerup` 而不是 `click`：click 要等抬起才触发，
 * 打动作游戏会明显迟滞；pointer 事件还能正确处理"按着方向键再按跳"。
 */
export interface TouchControlsProps {
  touch: TouchState
  /** 按住时的高亮（来自 touch.pressed()，由父组件在每次渲染时传入） */
  pressed?: readonly JoypadButton[]
  disabled?: boolean
}

const DPAD: Array<{ button: JoypadButton; label: string; className: string }> = [
  { button: 'up', label: '↑', className: 'pad-up' },
  { button: 'left', label: '←', className: 'pad-left' },
  { button: 'right', label: '→', className: 'pad-right' },
  { button: 'down', label: '↓', className: 'pad-down' },
]

export function TouchControls(props: TouchControlsProps) {
  const isPressed = (button: JoypadButton): boolean => props.pressed?.includes(button) ?? false

  const bind = (button: JoypadButton) => ({
    // 阻止长按选中文字/弹出系统菜单
    onContextMenu: (event: React.MouseEvent) => event.preventDefault(),
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      event.preventDefault()
      // 捕获指针：手指滑出按钮时仍然能收到 pointerup（否则"按住方向键滑出去"会卡住）
      // 注意要接住异常：合成事件/已失效的 pointerId 会抛 NotFoundError，不能因此吞掉按下
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId)
      } catch {
        // 忽略：没有活动指针时无法捕获，按下仍然照常处理
      }
      props.touch.set(button, true)
    },
    onPointerUp: (event: React.PointerEvent<HTMLButtonElement>) => {
      event.preventDefault()
      props.touch.set(button, false)
    },
    onPointerCancel: () => props.touch.set(button, false),
    onPointerLeave: (event: React.PointerEvent<HTMLButtonElement>) => {
      // 手指滑出按钮（没有 capture 的设备）也要松开，避免"卡住一直往右走"
      if (event.buttons === 0) props.touch.set(button, false)
    },
  })

  return (
    <div className="touch-pad" data-testid="touch-controls" aria-hidden={props.disabled ? true : undefined}>
      <div className="touch-dpad">
        {DPAD.map((item) => (
          <button
            key={item.button}
            type="button"
            className={`touch-key ${item.className}${isPressed(item.button) ? ' is-on' : ''}`}
            aria-label={item.label}
            data-testid={`touch-${item.button}`}
            disabled={props.disabled}
            {...bind(item.button)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="touch-system">
        <button
          type="button"
          className={`touch-key touch-small${isPressed('select') ? ' is-on' : ''}`}
          aria-label="选择"
          data-testid="touch-select"
          disabled={props.disabled}
          {...bind('select')}
        >
          SELECT
        </button>
        <button
          type="button"
          className={`touch-key touch-small${isPressed('start') ? ' is-on' : ''}`}
          aria-label="开始"
          data-testid="touch-start"
          disabled={props.disabled}
          {...bind('start')}
        >
          START
        </button>
      </div>

      <div className="touch-actions">
        <button
          type="button"
          className={`touch-key touch-round${isPressed('b') ? ' is-on' : ''}`}
          aria-label="射击"
          data-testid="touch-b"
          disabled={props.disabled}
          {...bind('b')}
        >
          B
        </button>
        <button
          type="button"
          className={`touch-key touch-round${isPressed('a') ? ' is-on' : ''}`}
          aria-label="跳跃"
          data-testid="touch-a"
          disabled={props.disabled}
          {...bind('a')}
        >
          A
        </button>
      </div>
    </div>
  )
}
