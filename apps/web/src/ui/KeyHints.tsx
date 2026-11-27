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
}

const GROUPS: Group[] = [
  { buttons: ['up', 'down', 'left', 'right'], label: '移动' },
  { buttons: ['b'], label: '射击' },
  { buttons: ['a'], label: '跳跃' },
  { buttons: ['x', 'y'], label: '连发' },
  { buttons: ['start', 'select'], label: '开始' },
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
        return (
          <span key={group.label} className={codes.length === 0 ? 'hint-off' : undefined}>
            {codes.length === 0 ? (
              <em>未绑定</em>
            ) : (
              codes.map((code) => <kbd key={code}>{displayName(code)}</kbd>)
            )}
            {group.label}
          </span>
        )
      })}
    </>
  )
}
