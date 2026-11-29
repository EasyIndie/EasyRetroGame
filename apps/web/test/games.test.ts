import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HOMEBREW_GAMES, findGame } from '../src/games/catalog.ts'
import { SUPPORTED_MAPPERS, parseHeader, validateRom } from '@erg/rom'

/**
 * 内置游戏的"可再分发 + 可运行"是硬约束，必须机器校验：
 *   - 文件存在、字节数与 sha1 与目录一致（防止有人换了文件却没更新指纹）；
 *   - iNES 头合法、mapper 在内核白名单内（否则 QuickNES 跑不起来）；
 *   - 每款都带许可证文件，且许可证是允许再分发的（MIT/Zlib/CC0）。
 */
const PUBLIC_DIR = resolve(import.meta.dirname, '../public')

describe('内置免费游戏目录', () => {
  it('每款游戏的字节数与 sha1 与文件一致', () => {
    for (const game of HOMEBREW_GAMES) {
      const bytes = new Uint8Array(readFileSync(join(PUBLIC_DIR, game.file)))
      expect(bytes.byteLength, `${game.id} 字节数`).toBe(game.bytes)
      expect(createHash('sha1').update(bytes).digest('hex'), `${game.id} sha1`).toBe(game.sha1)
    }
  })

  it('每款游戏的 mapper 都在内核白名单内，且能通过 ROM 校验', () => {
    for (const game of HOMEBREW_GAMES) {
      const bytes = new Uint8Array(readFileSync(join(PUBLIC_DIR, game.file)))
      const header = parseHeader(bytes)
      expect(SUPPORTED_MAPPERS).toContain(header.mapper)
      const validation = validateRom(bytes)
      expect(validation.supported, `${game.id} 不受支持：${validation.reason}`).toBe(true)
      expect(validation.sizeMatches).toBe(true)
    }
  })

  it('每款游戏都带许可证文件，且许可证允许再分发', () => {
    const allowed = ['MIT', 'Zlib', 'CC0-1.0', 'Unlicense', 'WTFPL']
    for (const game of HOMEBREW_GAMES) {
      expect(allowed).toContain(game.license.spdx)
      const text = readFileSync(join(PUBLIC_DIR, game.license.file), 'utf8')
      expect(text.length).toBeGreaterThan(100)
      expect(text).toMatch(/copyright/i)
    }
  })

  it('每款都支持双人（内置游戏只为"和朋友一起玩"存在）', () => {
    for (const game of HOMEBREW_GAMES) {
      expect(game.players, `${game.id} 必须是双人游戏`).toBe(2)
    }
  })

  it('目录保持精简（内置位不堆列表）', () => {
    expect(HOMEBREW_GAMES.length).toBeGreaterThan(0)
    expect(HOMEBREW_GAMES.length).toBeLessThanOrEqual(3)
  })

  it('id 唯一，findGame 可用', () => {
    const ids = new Set(HOMEBREW_GAMES.map((game) => game.id))
    expect(ids.size).toBe(HOMEBREW_GAMES.length)
    const first = HOMEBREW_GAMES[0]!
    expect(findGame(first.id)?.title).toBe(first.title)
    expect(findGame('nope')).toBeUndefined()
  })
})
