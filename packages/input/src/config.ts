/**
 * 键位配置：监听改键、预设、持久化、以及"谁用键盘"的输入合成。
 *
 * 核心概念（v2）：
 *   players      = 1 | 2          本机有几个玩家
 *   keyboardPort = 0 | 1          键盘属于哪个玩家（默认玩家 1）
 *   玩家 2 的正常设备是第二支手柄；同一块键盘双人只是显式可选项。
 */
import {
  type InputBits,
  type InputProfile,
  type JoypadButton,
  type KeyboardPort,
  type KeyboardPresetId,
  JOYPAD_BUTTONS,
  type KeyBinding,
  DEFAULT_PROFILE,
  KEYBOARD_PRESETS,
  PROFILE_VERSION,
  bitsFromCodes,
} from './profile.ts'

export const PROFILE_STORAGE_KEY = 'erg.input.profile.v2'
export const PLAYERS_STORAGE_KEY = 'erg.input.players.v2'
export const KEYBOARD_PORT_STORAGE_KEY = 'erg.input.keyboardport.v2'
export const TURBO_HZ_STORAGE_KEY = 'erg.input.turbohz.v1'

export type PlayerCount = 1 | 2

/**
 * 合成最终输入。
 *
 * - 单人：port0 = 手柄1 | 键盘；port1 = 0（**绝不**让键盘泄漏到 port1）
 * - 双人：键盘按 keyboardPort 归到其中一位；另一位用第二支手柄
 */
export function resolveInput(options: {
  keyboard: InputBits
  gamepads: [InputBits, InputBits]
  players: PlayerCount
  keyboardPort: KeyboardPort
  /**
   * 触屏输入（手机/平板）。和键盘一样"属于某个端口的玩家"：
   * 单人时就是 P1；双人时跟随 `keyboardPort` 的归属（触屏是那块屏幕的主人在用）。
   */
  touch?: InputBits
}): [InputBits, InputBits] {
  const { keyboard, gamepads, players, keyboardPort } = options
  const touch = options.touch ?? 0
  if (players === 1) return [((gamepads[0] | keyboard | touch) >>> 0) as InputBits, 0]
  const port0 = (gamepads[0] | ((keyboardPort === 0 ? keyboard | touch : 0) >>> 0)) >>> 0
  const port1 = (gamepads[1] | ((keyboardPort === 1 ? keyboard | touch : 0) >>> 0)) >>> 0
  return [port0 as InputBits, port1 as InputBits]
}

/** 某端口当前实际生效的输入来源（UI 用来说明"谁在控制"）。 */
export function describePortSources(options: {
  players: PlayerCount
  keyboardPort: KeyboardPort
}): Array<{ port: 0 | 1; sources: string[] }> {
  if (options.players === 1) return [{ port: 0, sources: ['键盘', '手柄 1'] }]
  return [
    { port: 0, sources: options.keyboardPort === 0 ? ['键盘', '手柄 1'] : ['手柄 1'] },
    { port: 1, sources: options.keyboardPort === 1 ? ['键盘', '手柄 2'] : ['手柄 2'] },
  ]
}

/** 把某按钮绑定到 `code`（同按钮的旧键会被移除，保证一对一）。 */
export function bindKey(profile: InputProfile, code: string, button: JoypadButton): InputProfile {
  const keyboard: Record<string, JoypadButton> = {}
  for (const [existingCode, existingButton] of Object.entries(profile.keyboard)) {
    if (existingButton === button) continue
    keyboard[existingCode] = existingButton
  }
  keyboard[code] = button
  return { ...profile, preset: 'custom', keyboard }
}

/** 追加一个键到某按钮（允许一个按钮多个键，例如方向键+WASD 都能走）。 */
export function addKey(profile: InputProfile, code: string, button: JoypadButton): InputProfile {
  return { ...profile, preset: 'custom', keyboard: { ...profile.keyboard, [code]: button } }
}

export function unbindKey(profile: InputProfile, code: string): InputProfile {
  const keyboard = { ...profile.keyboard }
  delete keyboard[code]
  return { ...profile, preset: 'custom', keyboard }
}

/** 某按钮当前绑定的所有键（按 JOYPAD_BUTTONS 顺序展示）。 */
export function listBindings(profile: InputProfile): Array<{ button: JoypadButton; codes: string[] }> {
  return JOYPAD_BUTTONS.map((button) => ({
    button,
    codes: Object.entries(profile.keyboard)
      .filter(([, bound]) => bound === button)
      .map(([code]) => code),
  }))
}

export function applyPreset(preset: Exclude<KeyboardPresetId, 'custom'>): InputProfile {
  return { version: PROFILE_VERSION, preset, keyboard: KEYBOARD_PRESETS[preset] }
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
  return (
    candidate.version === PROFILE_VERSION &&
    typeof candidate.preset === 'string' &&
    isKeyBinding(candidate.keyboard)
  )
}

/**
 * 读取配置，兼容 v1（旧版 port0/port1 结构）。
 * v1 → v2 迁移：取旧 port0 作为键盘绑定（旧 port1 是"玩家 2 键盘"，属于设计错误，直接丢弃）。
 */
export function migrateProfile(value: unknown): InputProfile {
  if (isValidProfile(value)) return value
  if (typeof value === 'object' && value !== null) {
    const legacy = value as { port0?: unknown; port1?: unknown }
    if (isKeyBinding(legacy.port0)) {
      const keyboard = legacy.port0
      const preset: KeyboardPresetId = matchesPreset(keyboard, 'wasd')
        ? 'wasd'
        : matchesPreset(keyboard, 'arrows')
          ? 'arrows'
          : 'custom'
      return { version: PROFILE_VERSION, preset, keyboard }
    }
  }
  return DEFAULT_PROFILE
}

function matchesPreset(binding: KeyBinding, preset: Exclude<KeyboardPresetId, 'custom'>): boolean {
  const target = KEYBOARD_PRESETS[preset]
  const keys = Object.keys(target)
  return keys.length === Object.keys(binding).length && keys.every((code) => binding[code] === target[code])
}

export function loadProfile(storage: Pick<Storage, 'getItem'> = globalThis.localStorage): InputProfile {
  try {
    const raw = storage.getItem(PROFILE_STORAGE_KEY)
    if (raw) return migrateProfile(JSON.parse(raw))
    // 兼容旧键名
    const legacyRaw = storage.getItem('erg.input.profile.v1')
    if (legacyRaw) return migrateProfile(JSON.parse(legacyRaw))
    return DEFAULT_PROFILE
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
    // 隐私模式/配额不足：不阻塞游戏
  }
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
    /* 忽略 */
  }
}

export function loadKeyboardPort(storage: Pick<Storage, 'getItem'> = globalThis.localStorage): KeyboardPort {
  try {
    return storage.getItem(KEYBOARD_PORT_STORAGE_KEY) === '1' ? 1 : 0
  } catch {
    return 0
  }
}

export function saveKeyboardPort(
  port: KeyboardPort,
  storage: Pick<Storage, 'setItem'> = globalThis.localStorage,
): void {
  try {
    storage.setItem(KEYBOARD_PORT_STORAGE_KEY, String(port))
  } catch {
    /* 忽略 */
  }
}

export function loadTurboHz(storage: Pick<Storage, 'getItem'> = globalThis.localStorage): number {
  try {
    const raw = Number(storage.getItem(TURBO_HZ_STORAGE_KEY))
    return Number.isFinite(raw) && raw >= 5 && raw <= 30 ? raw : 20
  } catch {
    return 20
  }
}

export function saveTurboHz(hz: number, storage: Pick<Storage, 'setItem'> = globalThis.localStorage): void {
  try {
    storage.setItem(TURBO_HZ_STORAGE_KEY, String(hz))
  } catch {
    /* 忽略 */
  }
}

export const KEY_LABELS: Readonly<Record<string, string>> = {
  Semicolon: ';',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Quote: "'",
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
  up: '上',
  down: '下',
  left: '左',
  right: '右',
  b: '射击（B）',
  a: '跳跃（A）',
  x: '连发·射击',
  y: '连发·跳跃',
  start: '开始（Start）',
  select: '选择（Select）',
  l: 'L',
  r: 'R',
}

/** 设置面板里的展示顺序：方向 → 动作 → 系统，符合手柄的物理布局 */
export const BUTTON_DISPLAY_ORDER: readonly JoypadButton[] = [
  'up',
  'down',
  'left',
  'right',
  'b',
  'a',
  'x',
  'y',
  'start',
  'select',
]

export const bitsForProfile = (profile: InputProfile, codes: Iterable<string>): InputBits =>
  bitsFromCodes(profile.keyboard, codes)
