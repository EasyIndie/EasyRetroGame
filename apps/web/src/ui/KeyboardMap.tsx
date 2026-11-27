import type { InputProfile, JoypadButton } from '@erg/input'
import { keyLabel } from '@erg/input'

/**
 * 键盘键位图（视觉化键位表）。
 *
 * 为什么做成键盘：改键界面上罗列"上=W / 下=S …"需要用户在脑子里拼出布局，
 * 而一张键盘图能直接看出"我右手是空的""方向键区没被占用"，
 * 也能一眼发现两个动作撞到同一个键。
 *
 * 视觉约定：**有绑定的键染上功能色**（移动=琥珀、射击=红、跳跃=橙、连发=蓝、系统=紫），
 * 键帽上是大写键名，下方小字是该键在当前游戏里的作用。未绑定的键保持中性灰。
 */

interface KeyDef {
  code: string
  /** 显示宽度：单位是 1 个标准键 */
  size?: number
}

const rows: KeyDef[][] = [
  [
    { code: 'Escape' },
    { code: 'Digit1' },
    { code: 'Digit2' },
    { code: 'Digit3' },
    { code: 'Digit4' },
    { code: 'Digit5' },
    { code: 'Digit6' },
    { code: 'Digit7' },
    { code: 'Digit8' },
    { code: 'Digit9' },
    { code: 'Digit0' },
    { code: 'Minus' },
    { code: 'Equal' },
    { code: 'Backspace', size: 2 },
  ],
  [
    { code: 'Tab', size: 1.5 },
    { code: 'KeyQ' },
    { code: 'KeyW' },
    { code: 'KeyE' },
    { code: 'KeyR' },
    { code: 'KeyT' },
    { code: 'KeyY' },
    { code: 'KeyU' },
    { code: 'KeyI' },
    { code: 'KeyO' },
    { code: 'KeyP' },
    { code: 'BracketLeft' },
    { code: 'BracketRight' },
    { code: 'Backslash', size: 1.5 },
  ],
  [
    { code: 'CapsLock', size: 1.75 },
    { code: 'KeyA' },
    { code: 'KeyS' },
    { code: 'KeyD' },
    { code: 'KeyF' },
    { code: 'KeyG' },
    { code: 'KeyH' },
    { code: 'KeyJ' },
    { code: 'KeyK' },
    { code: 'KeyL' },
    { code: 'Semicolon' },
    { code: 'Quote' },
    { code: 'Enter', size: 2.25 },
  ],
  [
    { code: 'ShiftLeft', size: 2.25 },
    { code: 'KeyZ' },
    { code: 'KeyX' },
    { code: 'KeyC' },
    { code: 'KeyV' },
    { code: 'KeyB' },
    { code: 'KeyN' },
    { code: 'KeyM' },
    { code: 'Comma' },
    { code: 'Period' },
    { code: 'Slash' },
    { code: 'ShiftRight', size: 2.75 },
  ],
  [
    { code: 'ControlLeft', size: 1.5 },
    { code: 'AltLeft', size: 1.5 },
    { code: 'Space', size: 6 },
    { code: 'AltRight', size: 1.5 },
    { code: 'ControlRight', size: 1.5 },
  ],
]

/** 方向键不在主键盘区，单独一排（右手方向键布局会用到） */
const extrasRow: KeyDef[] = [
  { code: 'ArrowUp' },
  { code: 'ArrowLeft' },
  { code: 'ArrowDown' },
  { code: 'ArrowRight' },
]

/** 功能 → 颜色 + 中文短标签 */
const FUNCTION: Record<JoypadButton, { className: string; label: string }> = {
  up: { className: 'kb-move', label: '上' },
  down: { className: 'kb-move', label: '下' },
  left: { className: 'kb-move', label: '左' },
  right: { className: 'kb-move', label: '右' },
  b: { className: 'kb-fire', label: '射击' },
  a: { className: 'kb-jump', label: '跳跃' },
  x: { className: 'kb-turbo', label: '连射' },
  y: { className: 'kb-turbo', label: '连跳' },
  start: { className: 'kb-sys', label: '开始' },
  select: { className: 'kb-sys', label: '选择' },
  l: { className: 'kb-sys', label: 'L' },
  r: { className: 'kb-sys', label: 'R' },
}

/**
 * 键帽上的显示名。
 *
 * `keyLabel()` 对修饰键/符号键会回退成 `KeyboardEvent.code`（如 `BracketLeft`、`ControlLeft`），
 * 直接放进 28px 的键帽里会被截断成 `cketLe…` —— 键位图最不能出的问题就是"看不清是哪个键"。
 */
const DISPLAY: Record<string, string> = {
  Escape: 'Esc',
  // 不依赖符号字体：⌫ 在部分系统上会缺字形，这里直接用可读文字
  Backspace: 'Back',
  Tab: 'Tab',
  CapsLock: 'Caps',
  Enter: 'Enter',
  ShiftLeft: 'Shift',
  ShiftRight: 'Shift',
  ControlLeft: 'Ctrl',
  ControlRight: 'Ctrl',
  AltLeft: 'Alt',
  AltRight: 'Alt',
  Space: 'Space',
  Minus: '−',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
}

const displayName = (code: string): string => DISPLAY[code] ?? keyLabel(code)

const layoutCodes = new Set([...rows, extrasRow].flat().map((key) => key.code))

function Key({ keyDef, profile }: { keyDef: KeyDef; profile: InputProfile }) {
  const button = profile.keyboard[keyDef.code]
  const fn = button ? FUNCTION[button] : undefined
  return (
    <span
      className={`keycap${fn ? ` is-bound ${fn.className}` : ''}`}
      // 只有"加宽键"（Backspace/Tab/Space…）才需要内联 flexGrow；
      // 全部内联会让下方"方向键"那一排的 38px 固定宽度失效（被 flex-grow 撑开）。
      style={keyDef.size && keyDef.size !== 1 ? { flexGrow: keyDef.size } : undefined}
      title={fn ? `${displayName(keyDef.code)} = ${fn.label}` : displayName(keyDef.code)}
    >
      <span className="keycap-name">{displayName(keyDef.code)}</span>
      {fn ? <span className="keycap-fn">{fn.label}</span> : null}
    </span>
  )
}

export interface KeyboardMapProps {
  profile: InputProfile
}

export function KeyboardMap({ profile }: KeyboardMapProps) {
  // 布局之外的键（极少数自定义键）也要能看到，否则"我绑了却没显示"会让人以为没生效
  const outside = Object.keys(profile.keyboard).filter((code) => !layoutCodes.has(code))
  return (
    <div className="kbmap" data-testid="keyboard-map" aria-label="当前键位图">
      {rows.map((row) => (
        <div className="kbmap-row" key={row[0]?.code ?? 'row'}>
          {row.map((keyDef) => (
            <Key key={keyDef.code} keyDef={keyDef} profile={profile} />
          ))}
        </div>
      ))}
      <div className="kbmap-row kbmap-row-extra">
        {extrasRow.map((keyDef) => (
          <Key key={keyDef.code} keyDef={keyDef} profile={profile} />
        ))}
        {outside.length > 0 && outside.map((code) => <Key key={code} keyDef={{ code }} profile={profile} />)}
        <span className="kbmap-legend">
          移动 <i className="kb-dot kb-move" /> 射击 <i className="kb-dot kb-fire" /> 跳跃{' '}
          <i className="kb-dot kb-jump" /> 连发 <i className="kb-dot kb-turbo" /> 系统{' '}
          <i className="kb-dot kb-sys" />
        </span>
      </div>
    </div>
  )
}
