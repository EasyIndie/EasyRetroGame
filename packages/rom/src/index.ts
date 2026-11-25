/**
 * ROM 只在浏览器内解析，绝不上传（见 ADR 0003）。
 * MVP 只承诺 mapper 0/1/2/3/4/7，其中魂斗罗(美版)为 mapper 2。
 */
export const SUPPORTED_MAPPERS = [0, 1, 2, 3, 4, 7] as const

export type MapperId = (typeof SUPPORTED_MAPPERS)[number]

export function isSupportedMapper(mapper: number): mapper is MapperId {
  return (SUPPORTED_MAPPERS as readonly number[]).includes(mapper)
}

export interface RomHeader {
  /** 'NES\x1A' 魔数 */
  magic: string
  prgBanks: number
  chrBanks: number
  mapper: number
}
