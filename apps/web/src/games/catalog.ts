/**
 * 内置免费游戏目录。
 *
 * 为什么内置：BYO ROM 是唯一能站住的法律立场（ADR 0003），但它有个硬摩擦 ——
 * 手上没有 ROM 的人根本进不来。内置**明确授权可再分发**的作品，等于给产品补上
 * 一条"零准备即可开玩"的合法入口。
 *
 * 收录标准（缺一不可）：
 *   1. 许可证允许再分发（MIT / Zlib / Unlicense / CC0）——**不收 GPL**，
 *      避免把源码分发义务带进这个仓库（GPL 作品见 docs/games.md 的"未收录"表）；
 *   2. 文件可追溯到上游（仓库/Release + tag），sha1 与字节数写进目录并有用例校验；
 *   3. mapper 在内核白名单内（0/1/2/3/4/7/23），能被 QuickNES 正确运行；
 *   4. 至少能玩 1 分钟不崩（回归用例会跑 300 帧并检查画面有内容）。
 *
 * 联机价值：双方用的是同一份内置 ROM，指纹天然一致 —— 受邀方**不需要任何文件**。
 */
export interface HomebrewGame {
  /** URL 里用的标识（`?game=<id>`） */
  id: string
  title: string
  author: string
  /** 玩家人数：2 表示支持双人（联机推荐） */
  players: 1 | 2
  /** 一句话说明（首页卡片上展示） */
  blurb: string
  /** public 下的静态路径 */
  file: string
  sha1: string
  bytes: number
  license: { spdx: string; file: string }
  /** 上游出处（可审计） */
  source: { repo: string; ref: string; url: string }
}

export const HOMEBREW_GAMES: HomebrewGame[] = [
  {
    id: 'table-tennis',
    title: '8-Bit Table Tennis',
    author: 'Michael Billington',
    players: 2,
    blurb: '双人乒乓球：上下移动、A 键发球，先到 11 分获胜。',
    file: '/games/table-tennis.nes',
    sha1: 'ddd61f415e365646e96054de77a4b1d1d7d06790',
    bytes: 40976,
    license: { spdx: 'MIT', file: '/games/licenses/table-tennis.txt' },
    source: {
      repo: 'mike42/8bit-table-tennis',
      ref: 'v1.0',
      url: 'https://github.com/mike42/8bit-table-tennis',
    },
  },
  {
    id: 'falling',
    title: 'Falling',
    author: 'tragicmuffin',
    players: 1,
    blurb: '落方块解谜：左右移动、消除整行，越到后面越快。',
    file: '/games/falling.nes',
    sha1: '5e85705b07aa931f729d6b7a85d4cd4b686f5e2f',
    bytes: 40976,
    license: { spdx: 'MIT', file: '/games/licenses/falling.txt' },
    source: {
      repo: 'xram64/falling-nes',
      ref: 'master',
      url: 'https://github.com/xram64/falling-nes',
    },
  },
  {
    id: 'snake',
    title: 'openNES Snake',
    author: 'Sebastian Dine',
    players: 1,
    blurb: '经典贪吃蛇：吃得越多越长，撞墙即结束。',
    file: '/games/snake.nes',
    sha1: '33523d9c756ec9402a1ef71342ded870e77c9faa',
    bytes: 24592,
    license: { spdx: 'Zlib', file: '/games/licenses/snake.txt' },
    source: {
      repo: 'sebastiandine/openNES-Snake',
      ref: 'v1.0.9',
      url: 'https://github.com/sebastiandine/openNES-Snake',
    },
  },
]

export function findGame(id: string | null | undefined): HomebrewGame | undefined {
  if (!id) return undefined
  return HOMEBREW_GAMES.find((game) => game.id === id)
}

/** 双人优先（联机演示用它），否则第一个 */
export function featuredGame(): HomebrewGame {
  const game = HOMEBREW_GAMES.find((item) => item.players === 2) ?? HOMEBREW_GAMES[0]
  if (!game) throw new Error('内置游戏目录为空')
  return game
}
