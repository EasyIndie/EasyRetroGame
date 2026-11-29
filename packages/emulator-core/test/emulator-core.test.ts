import { describe, expect, it } from 'vitest'
import { SUPPORTED_CORES, isSupportedCore } from '../src/index.ts'

describe('emulator-core', () => {
  it('每个受支持内核都有明确 id', () => {
    for (const core of SUPPORTED_CORES) expect(core).toMatch(/^[a-z]+$/)
  })

  it('拒绝未知内核', () => {
    expect(isSupportedCore('mesen')).toBe(false)
    expect(isSupportedCore('quicknes')).toBe(true)
  })
})

/**
 * 回归：内核选项必须真的被接受（`RETRO_ENVIRONMENT_GET_VARIABLE`）。
 *
 * QuickNES 默认把左右各 8px、上下各 8px 当 overscan 裁掉（输出 240×224）。
 * 8-Bit Table Tennis 的两支球拍正好画在 x≈4 / x≈248 —— 被裁掉后玩家看到的是一个空球场，
 * 反馈原话是"进游戏后不会玩、按了键没反应"。这类"画面上少了东西"的问题，
 * 靠 determinism（只验证一致性）和 e2e（只验证有画面）都抓不到，必须单独断言输出几何。
 */
describe('内核选项（overscan）', () => {
  it('真内核输出 256×224：横向不裁，纵向裁掉上下各 8 行', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const { loadCoreFromDisk } = await import('../src/node.ts')
    const rom = new Uint8Array(
      readFileSync(resolve(import.meta.dirname, '../../../fixtures/open/minimal-nrom.nes')),
    )
    const { emulator } = await loadCoreFromDisk({ coreId: 'quicknes', onAudio: () => {} })
    const av = emulator.loadRom(rom)
    expect({ width: av.width, height: av.height }).toEqual({ width: 256, height: 224 })
  })
})
