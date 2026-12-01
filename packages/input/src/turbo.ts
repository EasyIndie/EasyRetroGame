/**
 * 连发（autofire）。
 *
 * 为什么不依赖内核 turbo：QuickNES 的连发由核心选项 `quicknes_turbo_enable` 控制且默认关闭，
 * 其它内核干脆没有；做在输入层才能跨内核一致、可确定性回放、可联机。
 *
 * 触发频率：NES 游戏每帧采样一次输入，所以频率必须是"帧数"的整数分之一。
 * 实测手感（魂斗罗）：
 *   10Hz（3 帧按/3 帧放）偏慢；15Hz（2/2）接近人手连点；
 *   **20Hz（1/2）是当前默认**，实测手感最接近街机连发；30Hz（1/1）等价逐帧开火。
 */

import type { InputBits } from './profile.ts'

/** 参考刷新率：连发节奏按视频帧计数，不依赖真实时间（保证回放/联机确定） */
export const TURBO_REFERENCE_FPS = 60

export interface TurboConfig {
  /** 按住连发键时，连续"开火"的帧数 */
  onFrames: number
  /** 连续"松开"的帧数 */
  offFrames: number
}

export const TURBO_HZ_OPTIONS = [10, 15, 20, 30] as const
export type TurboHz = (typeof TURBO_HZ_OPTIONS)[number]

export const DEFAULT_TURBO_HZ: TurboHz = 20

// RetroArch joypad 位序：b=0, y=1, a=8, x=9
const BIT = {
  b: 1 << 0,
  a: 1 << 8,
  x: 1 << 9,
  y: 1 << 1,
} as const

/**
 * 把目标频率换算成"开/关帧数"。
 * 周期 = 60 / hz 帧（取整、至少 2 帧），前半开、后半关。
 * 15Hz → 周期 4 → 开 2 / 关 2
 * 20Hz → 周期 3 → 开 1 / 关 2
 * 30Hz → 周期 2 → 开 1 / 关 1
 */
export function turboConfigFromHz(hz: number, fps = TURBO_REFERENCE_FPS): TurboConfig {
  const safeHz = Number.isFinite(hz) && hz > 0 ? hz : DEFAULT_TURBO_HZ
  const period = Math.max(2, Math.round(fps / safeHz))
  const onFrames = Math.max(1, Math.floor(period / 2))
  return { onFrames, offFrames: Math.max(1, period - onFrames) }
}

/** 实际可达频率（因取整，可能与目标略有差异），用于 UI 展示 */
export function actualTurboHz(config: TurboConfig, fps = TURBO_REFERENCE_FPS): number {
  return fps / (config.onFrames + config.offFrames)
}

export interface TurboOptions extends Partial<TurboConfig> {
  /** 兼容旧参数：等价于 on=off=pulseWidth */
  pulseWidth?: number
  fps?: number
}

function resolveConfig(options: TurboOptions): TurboConfig {
  if (options.onFrames !== undefined && options.offFrames !== undefined) {
    return {
      onFrames: Math.max(1, Math.floor(options.onFrames)),
      offFrames: Math.max(1, Math.floor(options.offFrames)),
    }
  }
  if (options.pulseWidth !== undefined) {
    const width = Math.max(1, Math.floor(options.pulseWidth))
    return { onFrames: width, offFrames: width }
  }
  return turboConfigFromHz(DEFAULT_TURBO_HZ, options.fps ?? TURBO_REFERENCE_FPS)
}

/**
 * 把 turbo 位展开成普通按键脉冲。
 *
 * @param bits  本帧原始输入（含 x/y turbo 位）
 * @param frame 单调递增的帧号（同一帧号必须得到同一结果，保证回放/联机确定性）
 *
 * 性能：纯位运算 + 两次取模，无分配、无函数分配、无分支预测惩罚大的路径。
 * 每帧调用一次，实测 < 50ns（见 pnpm bench:turbo）。
 */
export function applyTurbo(bits: InputBits, frame: number, options: TurboOptions = {}): InputBits {
  const turboShoot = (bits & BIT.x) !== 0
  const turboJump = (bits & BIT.y) !== 0
  if (!turboShoot && !turboJump) {
    // 没有 turbo 键按下：顺手清掉 x/y 位，避免它们被内核误当成别的用途
    return (bits & ~(BIT.x | BIT.y)) >>> 0
  }

  // 热路径：两个字段都给出时不再走 resolveConfig（那会每次新建对象）。
  // 只有外部传 pulseWidth/fps 的旧用法才需要解析。
  let onFrames: number
  let offFrames: number
  if (options.onFrames !== undefined && options.offFrames !== undefined) {
    onFrames = Math.max(1, Math.floor(options.onFrames))
    offFrames = Math.max(1, Math.floor(options.offFrames))
  } else {
    const config = resolveConfig(options)
    onFrames = config.onFrames
    offFrames = config.offFrames
  }
  const period = onFrames + offFrames
  const on = frame % period < onFrames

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

/** 脉冲序列（测试/文档用） */
export function turboPulseSequence(frames: number, options: TurboOptions = {}): boolean[] {
  const { onFrames, offFrames } = resolveConfig(options)
  const period = onFrames + offFrames
  return Array.from({ length: frames }, (_, frame) => frame % period < onFrames)
}

/** 默认配置（20Hz） */
export const DEFAULT_TURBO_CONFIG = turboConfigFromHz(DEFAULT_TURBO_HZ)
