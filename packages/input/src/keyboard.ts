/**
 * 键盘输入状态机（纯逻辑，不碰 DOM）。
 * DOM 绑定由 `attachKeyboard` 完成，便于在 Node 里直接测试状态机。
 */
import { type InputBits, type InputProfile, bitsFromCodes } from './profile.ts'

export class KeyboardState {
  private pressed = new Set<string>()
  private profile: InputProfile

  constructor(profile: InputProfile) {
    this.profile = profile
  }

  setProfile(profile: InputProfile): void {
    this.profile = profile
  }

  /** 返回 true 表示该键被绑定（调用方应 preventDefault，避免页面滚动/快捷键冲突）。 */
  down(code: string): boolean {
    this.pressed.add(code)
    return this.isBound(code)
  }

  up(code: string): void {
    this.pressed.delete(code)
  }

  reset(): void {
    this.pressed.clear()
  }

  /** 被绑定的键码集合（用于 preventDefault 判断，避免重复查找）。 */
  isBound(code: string): boolean {
    return code in this.profile.port0 || code in this.profile.port1
  }

  bits(port: 0 | 1): InputBits {
    const binding = port === 0 ? this.profile.port0 : this.profile.port1
    return bitsFromCodes(binding, this.pressed)
  }

  /** 两端口一起取，方便帧循环一次调用。 */
  snapshot(): [InputBits, InputBits] {
    return [this.bits(0), this.bits(1)]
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
export function attachKeyboard(state: KeyboardState, target: KeyboardTarget): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat) return
    if (state.down(event.code)) event.preventDefault()
  }
  const onKeyUp = (event: KeyboardEvent) => {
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
