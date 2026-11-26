/**
 * 手柄位编码 + 键位布局。
 *
 * 位序锁定为 RetroArch joypad 标准位序（与联机协议共享），**变更即不兼容**。
 *
 * 重要设计修正（v2）：
 *   键盘不是"玩家 2 的控制器"，键盘是**某一个玩家**的输入设备。
 *   现实中两个人不可能共享一块键盘同时玩（四只手），所以：
 *     - 键盘 = 一份键位配置（属于 keyboardPort 指定的那个玩家）
 *     - 玩家 2 的正常输入设备是**第二支手柄**
 *     - "两人抢一块键盘"只作为显式选项保留（回合制游戏仍可用），且 UI 明确提示不推荐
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

/** 键盘归属的玩家端口 */
export type KeyboardPort = 0 | 1

export const PROFILE_VERSION = 2

export type KeyboardPresetId = 'arrows' | 'wasd' | 'custom'

export interface InputProfile {
  version: typeof PROFILE_VERSION
  /** 键位布局名（仅用于 UI 展示与预设识别） */
  preset: KeyboardPresetId
  /** 键盘绑定（一份，属于 keyboardPort 玩家） */
  keyboard: KeyBinding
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
 * 两种主流键盘布局，对应"左手方向 / 右手方向"两类玩家的习惯：
 *   wasd（**默认**，左手方向键）：左手 WASD 移动 + 右手 J/K 射击跳跃
 *   arrows（右手方向键，RetroArch/FCEUX 风格）：右手方向键 + 左手 Z/X 射击跳跃
 * 两者都只描述**一个玩家**怎么用键盘，不是两个玩家。
 */
export const KEYBOARD_PRESETS: Readonly<Record<Exclude<KeyboardPresetId, 'custom'>, KeyBinding>> = {
  wasd: {
    KeyW: 'up',
    KeyS: 'down',
    KeyA: 'left',
    KeyD: 'right',
    KeyJ: 'b', // 射击
    KeyK: 'a', // 跳跃
    KeyL: 'x', // 连发射击（libretro X 位 = QuickNES turbo B）
    Semicolon: 'y', // 连发跳跃（libretro Y 位 = QuickNES turbo A）
    KeyI: 'start',
    KeyU: 'select',
  },
  arrows: {
    ArrowUp: 'up',
    ArrowDown: 'down',
    ArrowLeft: 'left',
    ArrowRight: 'right',
    KeyZ: 'b', // 射击
    KeyX: 'a', // 跳跃
    KeyC: 'x', // 连发射击
    KeyV: 'y', // 连发跳跃
    Enter: 'start',
    ShiftRight: 'select',
  },
}

export const DEFAULT_PROFILE: InputProfile = {
  version: PROFILE_VERSION,
  preset: 'wasd',
  keyboard: KEYBOARD_PRESETS.wasd,
}

/** 改键：把某个 code 绑到按钮，或传 null 解除绑定。返回新 profile（不可变）。 */
export function rebind(profile: InputProfile, code: string, button: JoypadButton | null): InputProfile {
  const keyboard: Record<string, JoypadButton> = { ...profile.keyboard }
  if (button === null) delete keyboard[code]
  else keyboard[code] = button
  return { ...profile, preset: 'custom', keyboard }
}
