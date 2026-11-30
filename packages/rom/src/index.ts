/**
 * ROM 只在浏览器内解析，绝不上传（见 ADR 0003）。
 *
 * mapper 白名单 = "我们用 QuickNES 实测跑通过的 mapper"，不是"理论上支持"：
 *   0  NROM      1  MMC1     2  UNROM/UOROM   3  CNROM    4  MMC3     7  AxROM
 *   23 VRC2b/VRC4（魂斗罗日版/中文版实测使用）
 */
export * from './fingerprint.ts'
export * from './store.ts'
export * from './saves.ts'

export const SUPPORTED_MAPPERS = [0, 1, 2, 3, 4, 7, 23] as const

export type MapperId = (typeof SUPPORTED_MAPPERS)[number]

export function isSupportedMapper(mapper: number): mapper is MapperId {
  return (SUPPORTED_MAPPERS as readonly number[]).includes(mapper)
}

export type RomFormat = 'ines' | 'nes2'

export interface RomHeader {
  format: RomFormat
  prgBytes: number
  chrBytes: number
  mapper: number
  mirroring: 'horizontal' | 'vertical' | 'four-screen'
  hasBattery: boolean
  hasTrainer: boolean
}

export class RomParseError extends Error {
  override readonly name = 'RomParseError'
}

const NES_MAGIC = [0x4e, 0x45, 0x53, 0x1a]

/** 解析 iNES 1.0 / NES 2.0 头。只读前 16 字节，不触碰 PRG/CHR。 */
export function parseHeader(rom: Uint8Array): RomHeader {
  if (rom.byteLength < 16) throw new RomParseError('文件太小（< 16 字节），不是 iNES 文件')
  for (let index = 0; index < 4; index += 1) {
    if (rom[index] !== NES_MAGIC[index]) throw new RomParseError('缺少 NES 魔数（NES\\x1a）')
  }

  const flags6 = rom[6] ?? 0
  const flags7 = rom[7] ?? 0
  const isNes2 = (flags7 & 0x0c) === 0x08

  let mapper = (flags7 & 0xf0) | (flags6 >> 4)
  let prgBanks = rom[4] ?? 0
  let chrBanks = rom[5] ?? 0

  if (isNes2) {
    mapper |= ((rom[8] ?? 0) & 0x0f) << 8
    prgBanks |= ((rom[9] ?? 0) & 0x0f) << 8
    chrBanks |= ((rom[9] ?? 0) & 0xf0) << 4
  }

  const mirroringBits = flags6 & 0x0b
  const mirroring: RomHeader['mirroring'] =
    mirroringBits & 0x08 ? 'four-screen' : mirroringBits & 0x01 ? 'vertical' : 'horizontal'

  return {
    format: isNes2 ? 'nes2' : 'ines',
    prgBytes: prgBanks * 16 * 1024,
    chrBytes: chrBanks * 8 * 1024,
    mapper,
    mirroring,
    hasBattery: (flags6 & 0x02) !== 0,
    hasTrainer: (flags6 & 0x04) !== 0,
  }
}

export interface RomValidation {
  header: RomHeader
  supported: boolean
  /** 人类可读的问题说明（UI 直接展示） */
  reason?: string
  /** 声明的 PRG+CHR 是否与实际文件长度吻合（截断/篡改检测） */
  sizeMatches: boolean
}

/**
 * mapper 号 → 常见叫法。用户看到 "mapper 24 暂不支持" 是没有信息量的；
 * 说出"这块板子叫什么"才知道是不是自己这台机器的能力问题。
 */
const MAPPER_NAMES: Record<number, string> = {
  0: 'NROM',
  1: 'MMC1',
  2: 'UNROM',
  3: 'CNROM',
  4: 'MMC3',
  5: 'MMC5',
  7: 'AxROM',
  9: 'MMC2',
  10: 'MMC4',
  11: 'Color Dreams',
  19: 'Namco 163',
  21: 'VRC4a/c',
  23: 'VRC2/VRC4',
  24: 'VRC6',
  25: 'VRC4b/d',
  30: 'UNROM-512',
  69: 'Sunsoft FME-7',
  85: 'VRC7',
  163: 'FC 小霸王',
  682: 'Rainbow 板（Super Tilt Bro）',
}

/** 名字 + 编号，UI 直接用 */
export function describeMapper(mapper: number): string {
  const name = MAPPER_NAMES[mapper]
  return name ? `${name}（mapper ${mapper}）` : `mapper ${mapper}`
}

export function validateRom(rom: Uint8Array): RomValidation {
  const header = parseHeader(rom)
  const expected = 16 + (header.hasTrainer ? 512 : 0) + header.prgBytes + header.chrBytes
  const sizeMatches = rom.byteLength === expected
  const supported = isSupportedMapper(header.mapper)

  if (!supported) {
    return {
      header,
      supported,
      sizeMatches,
      reason:
        `这份 ROM 用的是 ${describeMapper(header.mapper)}，当前内核还跑不了。` +
        `目前支持 ${SUPPORTED_MAPPERS.map((item) => describeMapper(item)).join('、')}。`,
    }
  }
  if (!sizeMatches) {
    return {
      header,
      supported,
      sizeMatches,
      reason:
        `文件不完整：头部声明应为 ${expected} 字节，实际 ${rom.byteLength} 字节` +
        `（多半是下载被截断，或头部被改过）。换一份完整文件再试。`,
    }
  }
  return { header, supported, sizeMatches }
}
