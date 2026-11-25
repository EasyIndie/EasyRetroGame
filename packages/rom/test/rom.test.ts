import { describe, expect, it } from 'vitest'
import { SUPPORTED_MAPPERS, isSupportedMapper } from '../src/index.ts'

describe('rom', () => {
  it('包含魂斗罗美版所需的 mapper 2', () => {
    expect(SUPPORTED_MAPPERS).toContain(2)
  })

  it('拒绝未知 mapper（如 VRC6=24）', () => {
    expect(isSupportedMapper(24)).toBe(false)
    expect(isSupportedMapper(0)).toBe(true)
  })
})
