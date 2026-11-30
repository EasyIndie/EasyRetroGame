/**
 * 触屏输入（纯逻辑，不碰 DOM）。
 *
 * 为什么单独一层：手机上没有键盘，而手机/平板恰恰是"发个链接一起玩"最常见的第二台设备。
 * 之前移动端能打开页面却完全没法操作 —— 点进游戏就是一张不能动的画面。
 *
 * 设计要点：
 *   - 和键盘一样输出**位掩码**，所以它只是 `resolveInput` 的又一个输入源，内核无感知；
 *   - 支持多点同时按（D-pad + 跳）；
 *   - **粘性一帧**：极短轻点可能整帧落在两次采样之间，抬起时若还没被采样过就保留一帧，
 *     与键盘 `KeyboardState` 同样的处理（那个坑曾经导致"点 START 打不开游戏"）。
 */
import { JOYPAD_BUTTONS, type InputBits, type JoypadButton } from './profile.ts'

export interface TouchState {
  /** 按下/抬起某个按钮（重复调用是幂等的） */
  set(button: JoypadButton, pressed: boolean): void
  /** 当前位掩码（每次调用视为一次采样） */
  bits(): InputBits
  /** 清空（例如切到设置面板时，避免"按住跳"一直生效） */
  clear(): void
  /** 当前按住的按钮（UI 用来高亮） */
  pressed(): readonly JoypadButton[]
}

export function createTouchState(): TouchState {
  const held = new Set<JoypadButton>()
  const sticky = new Set<JoypadButton>()
  /** 本次按下之后是否已经被采样过（决定抬起时要不要粘一帧） */
  const sampled = new Set<JoypadButton>()

  return {
    set(button, pressed) {
      if (!JOYPAD_BUTTONS.includes(button)) return
      if (pressed) {
        held.add(button)
        sticky.delete(button)
        sampled.delete(button)
        return
      }
      if (held.has(button) && !sampled.has(button)) sticky.add(button)
      held.delete(button)
      sampled.delete(button)
    },

    bits() {
      let bits = 0
      for (const button of held) {
        bits |= 1 << JOYPAD_BUTTONS.indexOf(button)
        sampled.add(button)
      }
      for (const button of sticky) {
        bits |= 1 << JOYPAD_BUTTONS.indexOf(button)
        // 只交付一帧，之后丢弃
        sampled.add(button)
      }
      sticky.clear()
      return bits
    },

    clear() {
      held.clear()
      sticky.clear()
      sampled.clear()
    },

    pressed() {
      return [...held]
    },
  }
}
