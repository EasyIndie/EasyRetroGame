import { describe, expect, it } from 'vitest'
import { MVP_GAME, findGame } from '../src/index.ts'
import { SUPPORTED_MAPPERS } from '@erg/rom'

describe('gamedb', () => {
  it('MVP 游戏支持双人', () => {
    expect(MVP_GAME.maxPlayers).toBe(2)
  })

  it('profile 声明的 mapper 必须被 ROM 层支持', () => {
    for (const mapper of MVP_GAME.mappers) expect(SUPPORTED_MAPPERS).toContain(mapper)
  })

  it('未知 id 返回 undefined 而不是抛错', () => {
    expect(findGame('nope')).toBeUndefined()
  })
})
