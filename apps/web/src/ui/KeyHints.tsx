import type { InputProfile, JoypadButton } from '@erg/input'
import { keyLabel } from '@erg/input'

/**
 * 游戏内键位提示（底栏）。
 *
 * 关键点：**必须从当前 profile 推导**，不能写死。
 * 早期版本把 `W A S D / J / K / L ;` 直接写进 JSX，改键后提示还是旧键位，
 * 玩家会以为改键没生效（实际情况正相反：改生效了，提示没跟上）。
 */

const DISPLAY: Record<string, string> = {
  Space: 'Space',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Minus: '−',
  Equal: '=',
  Enter: 'Enter',
  ShiftLeft: 'Shift',
  ShiftRight: 'R-Shift',
  ControlLeft: 'Ctrl',
  ControlRight: 'R-Ctrl',
  AltLeft: 'Alt',
  AltRight: 'R-Alt',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
}

const displayName = (code: string): string => DISPLAY[code] ?? keyLabel(code)

interface Group {
  buttons: JoypadButton[]
  label: string
  /** 可选功能：没绑定就不显示，避免底栏被"未绑定"塞满 */
  optional?: boolean
}

/**
 * 每个功能**单独一组**。
 *
 * 早期把 x/y 合成「连发」、start/select 合成「开始」，
 * 结果渲染成 `L ; 连发` 和 `I U 开始` —— 两组键挤在一起共用一个标签，
 * 用户看不出哪个键对应哪个功能（截图反馈："连在一起让人迷惑"）。
 */
const GROUPS: Group[] = [
  { buttons: ['up', 'down', 'left', 'right'], label: '移动' },
  { buttons: ['b'], label: '射击' },
  { buttons: ['a'], label: '跳跃' },
  { buttons: ['x'], label: '连射', optional: true },
  { buttons: ['y'], label: '连跳', optional: true },
  { buttons: ['start'], label: '开始' },
  { buttons: ['select'], label: '选择' },
]

export interface KeyHintsProps {
  profile: InputProfile
}

export function KeyHints({ profile }: KeyHintsProps) {
  const entries = Object.entries(profile.keyboard)

  return (
    <>
      {GROUPS.map((group) => {
        const codes = entries.filter(([, button]) => group.buttons.includes(button)).map(([code]) => code)
        if (codes.length === 0 && group.optional) return null
        return (
          <span
            key={group.label}
            className={`hint-group${codes.length === 0 ? ' hint-off' : ''}`}
            data-testid={`hint-${group.label}`}
          >
            <span className="hint-keys">
              {codes.length === 0 ? (
                <em>未绑定</em>
              ) : (
                codes.map((code) => <kbd key={code}>{displayName(code)}</kbd>)
              )}
            </span>
            <span className="hint-label">{group.label}</span>
          </span>
        )
      })}
    </>
  )
}
