/**
 * 键盘输入状态机（纯逻辑，不碰 DOM）。
 * v2：键盘只有一份绑定（属于某个玩家），因此只输出一个位掩码。
 */
import { bitsForProfile } from './config.ts'
import type { InputBits, InputProfile } from './profile.ts'

export class KeyboardState {
  private pressed = new Set<string>()
  private profile: InputProfile

  constructor(profile: InputProfile) {
    this.profile = profile
  }

  setProfile(profile: InputProfile): void {
    this.profile = profile
  }

  get currentProfile(): InputProfile {
    return this.profile
  }

  /** 返回 true 表示该键被绑定（调用方应 preventDefault）。 */
  down(code: string): boolean {
    const bound = this.isBound(code)
    this.pressed.add(code)
    return bound
  }

  up(code: string): void {
    this.pressed.delete(code)
  }

  reset(): void {
    this.pressed.clear()
  }

  isBound(code: string): boolean {
    return code in this.profile.keyboard
  }

  bits(): InputBits {
    return bitsForProfile(this.profile, this.pressed)
  }

  /** 当前被按住的键（调试/HUD 用） */
  get heldCodes(): string[] {
    return [...this.pressed]
  }
}

interface KeyboardTarget {
  addEventListener(type: 'keydown' | 'keyup' | 'blur', listener: (event: never) => void): void
  removeEventListener(type: 'keydown' | 'keyup' | 'blur', listener: (event: never) => void): void
}

/**
 * 绑定到 DOM（或任何兼容 EventTarget）。返回解绑函数。
 * `blur` 时清空按键，避免"切走时按住方向键 → 回来一直往左走"。
 */
export interface AttachKeyboardOptions {
  /**
   * 是否接管按键。返回 false 时既不记录也不 preventDefault ——
   * 用于"设置面板正在等待用户按键"的场景，否则改键会被游戏同时吃掉。
   */
  enabled?(): boolean
}

export function attachKeyboard(
  state: KeyboardState,
  target: KeyboardTarget,
  options: AttachKeyboardOptions = {},
): () => void {
  const enabled = (): boolean => options.enabled?.() ?? true

  const onKeyDown = (event: KeyboardEvent) => {
    if (!enabled()) return
    // 自动重复（按住不放）也必须 preventDefault：
    // 否则方向键/空格会触发页面滚动，表现为"按住就卡/画面抖动"。
    if (state.isBound(event.code)) event.preventDefault()
    if (event.repeat) return
    state.down(event.code)
  }
  const onKeyUp = (event: KeyboardEvent) => {
    if (!enabled()) {
      state.up(event.code)
      return
    }
    state.up(event.code)
  }
  const onBlur = () => {
    state.reset()
  }

  target.addEventListener('keydown', onKeyDown as never)
  target.addEventListener('keyup', onKeyUp as never)
  target.addEventListener('blur', onBlur as never)

  return () => {
    target.removeEventListener('keydown', onKeyDown as never)
    target.removeEventListener('keyup', onKeyUp as never)
    target.removeEventListener('blur', onBlur as never)
  }
}
