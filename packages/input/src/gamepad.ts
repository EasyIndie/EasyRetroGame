/**
 * Gamepad API 映射（纯逻辑）。热插拔由浏览器事件驱动，这里只做"读一帧"。
 */
import { type InputBits, type JoypadButton, encodeButtons } from './profile.ts'

export interface GamepadButtonLike {
  pressed: boolean
  value: number
}

export interface GamepadLike {
  index: number
  id: string
  connected: boolean
  buttons: ArrayLike<GamepadButtonLike>
  axes: ArrayLike<number>
}

/**
 * 标准手柄（Standard Gamepad mapping）按钮索引 → NES 按钮。
 * 采用"右侧按键自然对应"：A(0)=跳跃、B(1)=射击，X(2)/Y(3)=连发射击/连发跳跃
 * （libretro 的 X/Y 位在 QuickNES 里就是 turbo B / turbo A）。
 */
export const STANDARD_GAMEPAD_MAP: Readonly<Record<number, JoypadButton>> = {
  0: 'a', // 跳跃
  1: 'b', // 射击
  2: 'x', // 连发射击
  3: 'y', // 连发跳跃
  4: 'l',
  5: 'r',
  8: 'select',
  9: 'start',
  12: 'up',
  13: 'down',
  14: 'left',
  15: 'right',
}

export const AXIS_DEADZONE = 0.5

function axisPressed(value: number | undefined): -1 | 0 | 1 {
  if (value === undefined) return 0
  if (value <= -AXIS_DEADZONE) return -1
  if (value >= AXIS_DEADZONE) return 1
  return 0
}

/** 读取一个手柄的按键位掩码（同时支持十字键按钮与左摇杆）。 */
export function gamepadBits(
  pad: GamepadLike,
  map: Readonly<Record<number, JoypadButton>> = STANDARD_GAMEPAD_MAP,
): InputBits {
  const pressed: JoypadButton[] = []
  for (const [index, button] of Object.entries(map)) {
    const state = pad.buttons[Number(index)]
    if (state && (state.pressed || state.value >= 0.5)) pressed.push(button)
  }

  const horizontal = axisPressed(pad.axes[0])
  const vertical = axisPressed(pad.axes[1])
  if (horizontal === -1) pressed.push('left')
  if (horizontal === 1) pressed.push('right')
  if (vertical === -1) pressed.push('up')
  if (vertical === 1) pressed.push('down')

  return encodeButtons(pressed)
}

/**
 * 从当前连接的手柄列表里取前两个作为 port0 / port1。
 * 注意：浏览器只在用户手势后才能读到 `navigator.getGamepads()` 的有效数据，
 * 且必须在每帧重新读取（Gamepad 对象是快照，不是活引用）。
 */
export function pollGamepads(getGamepads: () => ArrayLike<GamepadLike | null>): [InputBits, InputBits] {
  const pads = Array.from(getGamepads()).filter((pad): pad is GamepadLike => Boolean(pad?.connected))
  pads.sort((left, right) => left.index - right.index)
  return [pads[0] ? gamepadBits(pads[0]) : 0, pads[1] ? gamepadBits(pads[1]) : 0]
}
