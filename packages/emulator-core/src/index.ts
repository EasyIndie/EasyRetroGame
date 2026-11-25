/**
 * 内核层公共契约（第 8 步实现完整接口）。
 * 内核为未修改的上游 libretro core 编译产物，通过 ABI 动态加载；
 * coreBuildId 是联机握手与确定性校验的唯一身份。
 */
export const SUPPORTED_CORES = ['quicknes', 'fceumm'] as const

export type CoreId = (typeof SUPPORTED_CORES)[number]

export function isSupportedCore(value: string): value is CoreId {
  return (SUPPORTED_CORES as readonly string[]).includes(value)
}
