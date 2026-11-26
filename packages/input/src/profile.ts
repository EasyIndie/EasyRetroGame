/**
 * 手柄位编码与键位映射。
 *
 * 位序锁定为 RetroArch joypad 标准位序（与联机协议共享），**变更即不兼容**。
 */
export const JOYPAD_BUTTONS = [
  'b',
  'y',
  'select',
  'start',
  'up',
  'down',
  'left',
  'right',
  'a',
  'x',
  'l',
  'r',
] as const

export type JoypadButton = (typeof JOYPAD_BUTTONS)[number]
export type InputBits = number

/** `KeyboardEvent.code` → NES 手柄按钮 */
export type KeyBinding = Readonly<Record<string, JoypadButton>>

export interface InputProfile {
  readonly name: string
  readonly port0: KeyBinding
  readonly port1: KeyBinding
}

export function encodeButtons(pressed: Iterable<JoypadButton>): InputBits {
  let bits = 0
  for (const button of pressed) {
    const index = JOYPAD_BUTTONS.indexOf(button)
    if (index < 0) throw new Error(`unknown joypad button: ${button}`)
    bits |= 1 << index
  }
  return bits
}

export function decodeBits(bits: InputBits): JoypadButton[] {
  return JOYPAD_BUTTONS.filter((_, index) => (bits & (1 << index)) !== 0)
}

export function bitsFromCodes(binding: KeyBinding, codes: Iterable<string>): InputBits {
  const pressed: JoypadButton[] = []
  for (const code of codes) {
    const button = binding[code]
    if (button) pressed.push(button)
  }
  return encodeButtons(pressed)
}

/**
 * 默认键位。
 * port0：方向键 + Z(射击/B) + X(跳跃/A) + Enter(Start) + 右 Shift(Select)
 * port1：WASD + J(射击/B) + K(跳跃/A) + I(Start) + U(Select)
 *
 * 选择原因：右手 Z/X 与左手方向键符合键盘玩家的对称习惯；port1 与 port0 无重叠，
 * 支持同一台机器上的本地双人（不需要第二支手柄）。
 */
export const DEFAULT_PROFILE: InputProfile = {
  name: 'default',
  port0: {
    ArrowUp: 'up',
    ArrowDown: 'down',
    ArrowLeft: 'left',
    ArrowRight: 'right',
    KeyZ: 'b',
    KeyX: 'a',
    Enter: 'start',
    ShiftRight: 'select',
  },
  port1: {
    KeyW: 'up',
    KeyS: 'down',
    KeyA: 'left',
    KeyD: 'right',
    KeyJ: 'b',
    KeyK: 'a',
    KeyI: 'start',
    KeyU: 'select',
  },
}

/** 改键：把某个 code 绑到按钮，或传 null 解除绑定。返回新 profile（不可变）。 */
export function rebind(
  profile: InputProfile,
  port: 0 | 1,
  code: string,
  button: JoypadButton | null,
): InputProfile {
  const key = port === 0 ? 'port0' : 'port1'
  const next: Record<string, JoypadButton> = { ...profile[key] }
  if (button === null) delete next[code]
  else next[code] = button
  return { ...profile, [key]: next }
}
