/**
 * Gamepad API 映射（纯逻辑）。热插拔由浏览器事件驱动，这里只做"读一帧"。
 */
import { JOYPAD_BUTTONS, type InputBits, type JoypadButton } from './profile.ts'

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

/** 按钮 → 位（预计算，避免热路径上每次查 JOYPAD_BUTTONS.indexOf） */
const BUTTON_BIT = Object.fromEntries(JOYPAD_BUTTONS.map((button, index) => [button, 1 << index])) as Record<
  JoypadButton,
  number
>

/** 默认映射的 [按钮索引, NES 按钮] 预计算，避免每帧 Object.entries */
const STANDARD_ENTRIES: ReadonlyArray<readonly [number, JoypadButton]> = Object.entries(
  STANDARD_GAMEPAD_MAP,
).map(([index, button]) => [Number(index), button] as const)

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
  const entries =
    map === STANDARD_GAMEPAD_MAP
      ? STANDARD_ENTRIES
      : Object.entries(map).map(([index, button]) => [Number(index), button] as const)
  let bits = 0
  for (const [index, button] of entries) {
    const state = pad.buttons[index]
    if (state && (state.pressed || state.value >= 0.5)) bits |= BUTTON_BIT[button]
  }

  const horizontal = axisPressed(pad.axes[0])
  const vertical = axisPressed(pad.axes[1])
  if (horizontal === -1) bits |= BUTTON_BIT.left
  if (horizontal === 1) bits |= BUTTON_BIT.right
  if (vertical === -1) bits |= BUTTON_BIT.up
  if (vertical === 1) bits |= BUTTON_BIT.down

  return bits >>> 0
}

/**
 * 从当前连接的手柄列表里取前两个作为 port0 / port1。
 * 注意：浏览器只在用户手势后才能读到 `navigator.getGamepads()` 的有效数据，
 * 且必须在每帧重新读取（Gamepad 对象是快照，不是活引用）。
 */
export function pollGamepads(getGamepads: () => ArrayLike<GamepadLike | null>): [InputBits, InputBits] {
  const source = getGamepads()
  // 没有手柄是桌面端的常态：先数一遍，别为 0 个手柄分配/排序数组
  const pads: GamepadLike[] = []
  for (let index = 0; index < source.length; index += 1) {
    const pad = source[index]
    if (pad?.connected) pads.push(pad)
  }
  if (pads.length === 0) return [0, 0]
  pads.sort((left, right) => left.index - right.index)
  return [gamepadBits(pads[0]!), pads[1] ? gamepadBits(pads[1]) : 0]
}
