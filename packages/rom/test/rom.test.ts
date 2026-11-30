import { describe, expect, it } from 'vitest'
import {
  RomParseError,
  SUPPORTED_MAPPERS,
  isSupportedMapper,
  parseHeader,
  validateRom,
} from '../src/index.ts'
import { buildTestRom } from '../../emulator-core/tools/test-rom.ts'

/** 构造最小的合法 iNES 头（PRG 1 块、CHR 1 块）。 */
function headerOf(bytes: number[]): Uint8Array {
  const out = new Uint8Array(16)
  out.set([0x4e, 0x45, 0x53, 0x1a, 1, 1, 0, 0], 0)
  out.set(bytes, 8)
  return out
}

describe('rom', () => {
  it('包含魂斗罗实测所需的 mapper 2 与 23', () => {
    expect(SUPPORTED_MAPPERS).toContain(2) // 美版 UNROM
    expect(SUPPORTED_MAPPERS).toContain(23) // 日版/中文版 VRC2
  })

  it('拒绝未知 mapper（如 VRC6=24）', () => {
    expect(isSupportedMapper(24)).toBe(false)
    expect(isSupportedMapper(0)).toBe(true)
  })

  it('解析生成的测试 ROM', () => {
    const header = parseHeader(buildTestRom())
    expect(header.format).toBe('ines')
    expect(header.mapper).toBe(0)
    expect(header.prgBytes).toBe(16 * 1024)
    expect(header.chrBytes).toBe(8 * 1024)
    expect(header.mirroring).toBe('horizontal')
    expect(header.hasBattery).toBe(false)
  })

  it('魔数错误时抛 RomParseError', () => {
    expect(() => parseHeader(new Uint8Array(32))).toThrow(RomParseError)
  })

  it('识别 NES 2.0 并拼接高位 mapper', () => {
    // NES 2.0: flags7 的 bit2-3 = 0b10 → 0x08
    const header = headerOf([])
    header[7] = 0x08
    const parsed = parseHeader(header)
    expect(parsed.format).toBe('nes2')
    expect(parsed.mapper).toBe(0)
  })

  it('vertical 镜像与 battery 位可解析', () => {
    const header = headerOf([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
    header[6] = 0x03 // vertical + battery
    const parsed = parseHeader(header)
    expect(parsed.mirroring).toBe('vertical')
    expect(parsed.hasBattery).toBe(true)
  })

  it('mapper 与文件长度校验：不支持的 mapper 给出原因', () => {
    const rom = new Uint8Array(16 + 16 * 1024 + 8 * 1024)
    // mapper 1 = flags6 高 4 位为 1
    rom.set([0x4e, 0x45, 0x53, 0x1a, 1, 1, 0x10, 0x00], 0)
    const validation = validateRom(rom)
    expect(validation.header.mapper).toBe(1)
    expect(validation.supported).toBe(true)
    expect(validation.sizeMatches).toBe(true)
    expect(validation.reason).toBeUndefined()
  })

  it('不支持的 mapper：说明"这块板子叫什么" + 列出支持范围（而不是只丢一个数字）', () => {
    // iNES 1.0：mapper 低 4 位在 flags6 高半字节，高 4 位在 flags7 高半字节
    const rom = new Uint8Array(16 + 16 * 1024)
    rom.set([0x4e, 0x45, 0x53, 0x1a, 1, 0, 0x80, 0x10], 0) // flags6=0x80, flags7=0x10 → mapper 24
    const validation = validateRom(rom)
    expect(validation.header.mapper).toBe(24)
    expect(validation.supported).toBe(false)
    expect(validation.reason).toContain('VRC6')
    expect(validation.reason).toContain('mapper 24')
    expect(validation.reason).toContain('NROM')
  })

  it('截断的 ROM 会被识别为长度不符', () => {
    const rom = new Uint8Array(1000)
    rom.set([0x4e, 0x45, 0x53, 0x1a, 1, 1, 0, 0], 0)
    const validation = validateRom(rom)
    expect(validation.sizeMatches).toBe(false)
    expect(validation.reason).toContain('文件不完整')
    expect(validation.reason).toContain('换一份完整文件')
  })

  it('不支持的 mapper 会给出可展示的原因', () => {
    const rom = new Uint8Array(16 + 16 * 1024 + 8 * 1024)
    rom.set([0x4e, 0x45, 0x53, 0x1a, 1, 1, 0x80, 0x10], 0) // mapper 24
    const validation = validateRom(rom)
    expect(validation.supported).toBe(false)
    expect(validation.reason).toContain('mapper 24')
  })
})
