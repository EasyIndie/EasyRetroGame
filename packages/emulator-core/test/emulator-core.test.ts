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
