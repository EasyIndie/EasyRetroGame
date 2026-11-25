/**
 * 手柄按位编码，顺序锁定为 RetroArch joypad 标准位序。
 * 变更位序 = 联机输入不兼容，必须同步升级 PROTOCOL_VERSION。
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
