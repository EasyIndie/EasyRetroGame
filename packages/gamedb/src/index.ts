/**
 * 游戏配置知识库：每款游戏一条 profile（内核、mapper 白名单、人数、已知问题）。
 * 这是产品长期资产的一部分，但**不包含任何 ROM 内容或 ROM 哈希**。
 */
export interface GameProfile {
  id: string
  title: string
  system: 'nes'
  mappers: readonly number[]
  maxPlayers: number
  preferredCore: 'quicknes' | 'fceumm'
}

export const MVP_GAME: GameProfile = {
  id: 'contra-nes',
  title: '魂斗罗 (NES)',
  system: 'nes',
  // 美版/日版均为 UNROM(mapper 2) 或 mapper 0，详见 ADR 0003
  mappers: [0, 2],
  maxPlayers: 2,
  preferredCore: 'quicknes',
}

export const GAMES: readonly GameProfile[] = [MVP_GAME]

export function findGame(id: string): GameProfile | undefined {
  return GAMES.find((game) => game.id === id)
}
