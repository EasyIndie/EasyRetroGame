/**
 * 键位配置：绑定、冲突处理、持久化、玩家数解析。
 *
 * 设计原则：
 *   1. **单人模式必须忽略 port1**：否则 WASD/JK 会意外控制玩家 2（真实 bug，已修）。
 *   2. 同一个端口内一个按钮只能被一个键绑定（避免"射击键被两个键抢"）。
 *   3. 跨端口冲突允许但必须能查出来并提示用户（本地双人时两人抢同一个键会很难受）。
 *   4. 配置存 localStorage，损坏时回退默认值而不是崩溃。
 */
import {
  type InputBits,
  type InputProfile,
  type JoypadButton,
  JOYPAD_BUTTONS,
  type KeyBinding,
  DEFAULT_PROFILE,
  bitsFromCodes,
} from './profile.ts'

export const PROFILE_STORAGE_KEY = 'erg.input.profile.v1'
export const PLAYERS_STORAGE_KEY = 'erg.input.players.v1'

export type PlayerCount = 1 | 2

export interface KeyConflict {
  code: string
  ports: Array<0 | 1>
  buttons: JoypadButton[]
}

/** 某端口所有按键 → 按钮的列表（按 JOYPAD_BUTTONS 顺序，便于 UI 稳定展示）。 */
export function listBindings(
  profile: InputProfile,
  port: 0 | 1,
): Array<{ button: JoypadButton; codes: string[] }> {
  const binding = port === 0 ? profile.port0 : profile.port1
  return JOYPAD_BUTTONS.map((button) => ({
    button,
    codes: Object.entries(binding)
      .filter(([, bound]) => bound === button)
      .map(([code]) => code),
  }))
}

/**
 * 给某个按钮**追加**一个键（与 bindKey 的"替换"语义区分）。
 * 同一个按钮允许有多个键：主流用法是"方向键和 WASD 都能走"，双人时再各自收敛。
 */
export function addKey(profile: InputProfile, port: 0 | 1, code: string, button: JoypadButton): InputProfile {
  const key = port === 0 ? 'port0' : 'port1'
  return { ...profile, [key]: { ...profile[key], [code]: button } }
}

/**
 * 把 `code` 绑到 `button`，并移除该按钮在同端口内的其它键（替换语义）。
 * 返回新 profile（不可变）。
 */
export function bindKey(
  profile: InputProfile,
  port: 0 | 1,
  code: string,
  button: JoypadButton,
): InputProfile {
  const key = port === 0 ? 'port0' : 'port1'
  const next: Record<string, JoypadButton> = {}
  for (const [existingCode, existingButton] of Object.entries(profile[key])) {
    if (existingButton === button) continue // 丢掉同一按钮的旧键
    next[existingCode] = existingButton
  }
  next[code] = button
  return { ...profile, [key]: next }
}

export function unbindKey(profile: InputProfile, port: 0 | 1, code: string): InputProfile {
  const key = port === 0 ? 'port0' : 'port1'
  const next = { ...profile[key] }
  delete next[code]
  return { ...profile, [key]: next }
}

/** 找出被多个端口同时使用的键（单人模式下不构成问题，双人时必须提示）。 */
export function findConflicts(profile: InputProfile): KeyConflict[] {
  const conflicts: KeyConflict[] = []
  const codes = new Set([...Object.keys(profile.port0), ...Object.keys(profile.port1)])
  for (const code of codes) {
    const inPort0 = profile.port0[code]
    const inPort1 = profile.port1[code]
    if (inPort0 && inPort1) {
      conflicts.push({ code, ports: [0, 1], buttons: [inPort0, inPort1] })
    }
  }
  return conflicts
}

/**
 * 合成最终输入。
 * 单人模式只取 port0：这是"M1 里 WASD 也能控制玩家"的根因修复点。
 */
export function resolveInput(options: {
  keyboard: [InputBits, InputBits]
  gamepads: [InputBits, InputBits]
  localPlayers: PlayerCount
}): [InputBits, InputBits] {
  const { keyboard, gamepads, localPlayers } = options
  const port0 = (keyboard[0] | gamepads[0]) >>> 0
  if (localPlayers === 1) return [port0, 0]
  return [port0, (keyboard[1] | gamepads[1]) >>> 0]
}

const isKeyBinding = (value: unknown): value is KeyBinding => {
  if (typeof value !== 'object' || value === null) return false
  return Object.entries(value as Record<string, unknown>).every(
    ([, button]) => typeof button === 'string' && (JOYPAD_BUTTONS as readonly string[]).includes(button),
  )
}

export function isValidProfile(value: unknown): value is InputProfile {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<InputProfile>
  return typeof candidate.name === 'string' && isKeyBinding(candidate.port0) && isKeyBinding(candidate.port1)
}

/** 读取持久化配置；任何异常/损坏都回退默认值（不允许因为配置坏了就打不开游戏）。 */
export function loadProfile(storage: Pick<Storage, 'getItem'> = globalThis.localStorage): InputProfile {
  try {
    const raw = storage.getItem(PROFILE_STORAGE_KEY)
    if (!raw) return DEFAULT_PROFILE
    const parsed: unknown = JSON.parse(raw)
    return isValidProfile(parsed) ? parsed : DEFAULT_PROFILE
  } catch {
    return DEFAULT_PROFILE
  }
}

export function saveProfile(
  profile: InputProfile,
  storage: Pick<Storage, 'setItem'> = globalThis.localStorage,
): void {
  try {
    storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile))
  } catch {
    // 隐私模式/配额不足：不阻塞游戏，仅本次会话生效
  }
}

/** 预设：默认用主流（RetroArch 风格），另给一个左手/无方向键布局。 */
export const PRESETS: Readonly<Record<'mainstream' | 'leftHand', InputProfile>> = {
  mainstream: DEFAULT_PROFILE,
  leftHand: {
    name: 'leftHand',
    port0: {
      KeyW: 'up',
      KeyS: 'down',
      KeyA: 'left',
      KeyD: 'right',
      KeyJ: 'b',
      KeyK: 'a',
      KeyI: 'start',
      KeyU: 'select',
    },
    port1: {
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
      KeyZ: 'b',
      KeyX: 'a',
      Enter: 'start',
      ShiftRight: 'select',
    },
  },
}

/** 判断当前配置是否与某个预设完全一致（UI 用来高亮"自定义"）。 */
export function detectPreset(profile: InputProfile): 'mainstream' | 'leftHand' | 'custom' {
  const same = (left: KeyBinding, right: KeyBinding) => {
    const leftKeys = Object.keys(left)
    const rightKeys = Object.keys(right)
    return leftKeys.length === rightKeys.length && leftKeys.every((key) => left[key] === right[key])
  }
  if (same(profile.port0, PRESETS.mainstream.port0) && same(profile.port1, PRESETS.mainstream.port1)) {
    return 'mainstream'
  }
  if (same(profile.port0, PRESETS.leftHand.port0) && same(profile.port1, PRESETS.leftHand.port1)) {
    return 'leftHand'
  }
  return 'custom'
}

export function loadPlayerCount(storage: Pick<Storage, 'getItem'> = globalThis.localStorage): PlayerCount {
  try {
    return storage.getItem(PLAYERS_STORAGE_KEY) === '2' ? 2 : 1
  } catch {
    return 1
  }
}

export function savePlayerCount(
  count: PlayerCount,
  storage: Pick<Storage, 'setItem'> = globalThis.localStorage,
): void {
  try {
    storage.setItem(PLAYERS_STORAGE_KEY, String(count))
  } catch {
    // 忽略：仅本次会话生效
  }
}

export function resetProfile(): InputProfile {
  return DEFAULT_PROFILE
}

/** 键码 → 人类可读名称（UI 展示用；只覆盖默认键位与常见键） */
export const KEY_LABELS: Readonly<Record<string, string>> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Enter: 'Enter',
  ShiftRight: '右 Shift',
  ShiftLeft: '左 Shift',
  Space: '空格',
  Escape: 'Esc',
}

export function keyLabel(code: string): string {
  if (KEY_LABELS[code]) return KEY_LABELS[code]!
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit\d$/.test(code)) return code.slice(5)
  return code
}

export const BUTTON_LABELS: Readonly<Record<JoypadButton, string>> = {
  a: 'A（跳跃）',
  b: 'B（射击）',
  select: 'Select',
  start: 'Start（开始/暂停）',
  up: '上',
  down: '下',
  left: '左',
  right: '右',
  x: 'X（连发）',
  y: 'Y（连发）',
  l: 'L',
  r: 'R',
}

export const bitsForPort = (profile: InputProfile, port: 0 | 1, codes: Iterable<string>): InputBits =>
  bitsFromCodes(port === 0 ? profile.port0 : profile.port1, codes)
