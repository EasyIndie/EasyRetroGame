/**
 * 连发（autofire）。
 *
 * 为什么不依赖内核的 turbo：QuickNES 的连发由核心选项 `quicknes_turbo_enable` 控制，
 * 默认关闭；而其它内核（FCEUmm 等）根本没有 turbo 位。把连发做在输入层有以下好处：
 *   - 与内核无关，换内核行为一致；
 *   - 纯函数、可单测、可确定性回放（只依赖帧号，不依赖真实时间）；
 *   - 联机时双方用同一份输入位，不引入额外状态。
 *
 * 语义：按住连发键 = 以「按 pulseWidth 帧 / 放 pulseWidth 帧」的节奏自动输入对应的普通键。
 * 默认 pulseWidth = 3（60fps 下约 10 次/秒，接近人手连打速度上限）。
 */
import type { InputBits } from './profile.ts'

export const DEFAULT_TURBO_PULSE_WIDTH = 3

// RetroArch joypad 位序：b=0, y=1, a=8, x=9（见 packages/input/src/profile.ts）
const BIT = {
  b: 1 << 0,
  a: 1 << 8,
  x: 1 << 9,
  y: 1 << 1,
}

export interface TurboOptions {
  /** 按住多少帧、松开多少帧（对称） */
  pulseWidth?: number
}

/**
 * 把 turbo 位展开成普通按键脉冲。
 *
 * @param bits  本帧原始输入（含 x/y turbo 位）
 * @param frame 单调递增的帧号（同一帧号必须得到同一结果，保证回放/联机确定性）
 */
export function applyTurbo(bits: InputBits, frame: number, options: TurboOptions = {}): InputBits {
  const pulseWidth = Math.max(1, Math.floor(options.pulseWidth ?? DEFAULT_TURBO_PULSE_WIDTH))
  const turboShoot = (bits & BIT.x) !== 0
  const turboJump = (bits & BIT.y) !== 0
  if (!turboShoot && !turboJump) {
    // 没有 turbo 键按下：顺手清掉 x/y 位，避免它们被内核误当成别的用途
    return (bits & ~(BIT.x | BIT.y)) >>> 0
  }

  const on = Math.floor(frame / pulseWidth) % 2 === 0
  let out = bits & ~(BIT.x | BIT.y)
  if (on) {
    if (turboShoot) out |= BIT.b
    if (turboJump) out |= BIT.a
  }
  return out >>> 0
}

/** 是否按住了连发键（UI/HUD 用） */
export function hasTurbo(bits: InputBits): boolean {
  return (bits & (BIT.x | BIT.y)) !== 0
}

/** 供测试/文档用：某个 turbo 键的脉冲序列 */
export function turboPulseSequence(frames: number, pulseWidth = DEFAULT_TURBO_PULSE_WIDTH): boolean[] {
  return Array.from({ length: frames }, (_, frame) => Math.floor(frame / pulseWidth) % 2 === 0)
}

export const TURBO_BITS = BIT
/** 默认节奏下每秒「按下」次数（60fps 显示器） */
export const TURBO_REFERENCE_RATE_HZ = 60 / (DEFAULT_TURBO_PULSE_WIDTH * 2)
