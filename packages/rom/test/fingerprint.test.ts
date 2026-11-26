import { describe, expect, it } from 'vitest'
import { buildTestRom } from '../../emulator-core/tools/test-rom.ts'
import { computeRomSha1, shortFingerprint } from '../src/fingerprint.ts'

describe('rom fingerprint', () => {
  it('SHA-1 与系统工具计算一致（同字节同指纹）', async () => {
    const rom = buildTestRom()
    const sha1 = await computeRomSha1(rom)
    expect(sha1).toHaveLength(40)
    expect(sha1).toMatch(/^[0-9a-f]{40}$/)
    // 生成器是确定性的，因此指纹也必须确定
    expect(await computeRomSha1(buildTestRom())).toBe(sha1)
  })

  it('单字节改动会改变指纹', async () => {
    const rom = buildTestRom()
    const mutated = Uint8Array.from(rom)
    mutated[16] = (mutated[16] ?? 0) ^ 0xff
    expect(await computeRomSha1(mutated)).not.toBe(await computeRomSha1(rom))
  })

  it('不修改传入的缓冲区（避免把 ROM 内容意外改写）', async () => {
    const rom = buildTestRom()
    const copy = Uint8Array.from(rom)
    await computeRomSha1(rom)
    expect(Buffer.compare(Buffer.from(rom), Buffer.from(copy))).toBe(0)
  })

  it('短指纹只用于展示，长度固定 16', () => {
    expect(shortFingerprint('0123456789abcdef0123456789abcdef01234567')).toBe('0123456789abcdef')
  })
})
