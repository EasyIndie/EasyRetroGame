/**
 * 键盘输入状态机（纯逻辑，不碰 DOM）。
 * v2：键盘只有一份绑定（属于某个玩家），因此只输出一个位掩码。
 */
import { bitsForProfile } from './config.ts'
import type { InputBits, InputProfile } from './profile.ts'

export class KeyboardState {
  private pressed = new Set<string>()
  /**
   * 极短按键的"粘性"处理。
   *
   * 问题：一次快速的按下-抬起（自动化 `press()`、触屏轻点、机械键盘快速连点）
   * 可能两件事都发生在两帧之间 —— 等到采样时键已经抬起，这一帧就完全丢了，
   * 表现为"按了没反应"（实测：压着 10ms 点 START 打不开乒乓球游戏的开局画面）。
   *
   * 做法：抬起时若本次按下还没被任何一帧采样过，就把这一帧的按下状态保留一次，
   * 采样后立刻清掉。既不会粘键，也保证每次按下至少生效 1 帧。
   */
  private sticky = new Set<string>()
  /** 本次按下之后是否已经有帧采样过（用于判断要不要粘一帧） */
  private sampledSinceDown = new Set<string>()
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
    this.sticky.delete(code)
    return bound
  }

  up(code: string): void {
    if (this.pressed.delete(code)) {
      // 还没被采样过 → 保留一帧，避免"按了没反应"
      if (!this.sampledSinceDown.has(code)) this.sticky.add(code)
    }
    this.sampledSinceDown.delete(code)
  }

  reset(): void {
    this.pressed.clear()
    this.sticky.clear()
    this.sampledSinceDown.clear()
  }

  isBound(code: string): boolean {
    return code in this.profile.keyboard
  }

  bits(): InputBits {
    for (const code of this.pressed) this.sampledSinceDown.add(code)
    const active = this.sticky.size > 0 ? new Set([...this.pressed, ...this.sticky]) : this.pressed
    const bits = bitsForProfile(this.profile, active)
    this.sticky.clear()
    return bits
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
