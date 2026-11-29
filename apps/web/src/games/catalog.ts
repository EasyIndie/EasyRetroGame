/**
 * 内置免费游戏目录。
 *
 * 为什么内置：BYO ROM 是唯一能站住的法律立场（ADR 0003），但它有个硬摩擦 ——
 * 手上没有 ROM 的人根本进不来。内置**明确授权可再分发**的作品，等于给产品补上
 * 一条"零准备即可开玩"的合法入口。
 *
 * 收录标准（缺一不可）：
 *   0. **必须支持双人**：单人游戏对"邀请朋友一起玩"这个核心场景没有价值，
 *      内置位只留一个（小目录胜过长列表：玩家点进去就应该是对的）；
 *   1. 许可证允许再分发（MIT / Zlib / Unlicense / CC0）——**不收 GPL**，
 *      避免把源码分发义务带进这个仓库（GPL 作品见 docs/games.md 的"未收录"表）；
 *   2. 文件可追溯到上游（仓库 + commit，能从源码按文档步骤重建出同一份字节），
 *      sha1 与字节数写进目录并有用例校验；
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
    /**
     * 主推：**这一个是"让用户爱上产品"的那款**。
     *
     * NES 上的大乱斗：两个人各控制一个角色，把对方打出屏幕。规则三秒看懂、单局一分钟、
     * 双人对抗天然适合"发条链接和朋友开一局"。作者以 WTFPL 发布，允许再分发。
     *
     * 技术前提：它用的是 Rainbow 板（mapper 682），QuickNES 原本不支持 ——
     * 我们以内核补丁的形式补上了（`packages/emulator-core/patches/quicknes-mapper170.patch`）。
     */
    id: 'super-tilt-bro',
    title: 'Super Tilt Bro.',
    author: 'Sylvain Gadrat',
    players: 2,
    blurb: 'NES 大乱斗：把对手打出屏幕就赢。规则三秒看懂，两个人一条链接就能开打。',
    file: '/games/super-tilt-bro.nes',
    sha1: '29b2564ba03f9f10876fa92700468b4a4a10f8a8',
    bytes: 1048592,
    license: { spdx: 'WTFPL', file: '/games/licenses/super-tilt-bro.txt' },
    source: {
      repo: 'sgadrat/super-tilt-bro',
      ref: 'master',
      url: 'https://github.com/sgadrat/super-tilt-bro',
    },
  },
  {
    /**
     * 第一印象首选：**按一下 Start 就能打**。
     *
     * 内置位要同时满足"一个人点进来"和"两个人一起玩"两种场景：
     * 这一款负责后者 —— 打开就是球场、没有菜单迷宫，适合"发条链接，5 秒开打"。
     */
    id: 'table-tennis',
    title: '8-Bit Table Tennis',
    author: 'Michael Billington',
    players: 2,
    blurb: '双人乒乓球：上下移动、A 键发球，先到 11 分获胜（按 Start 直接开打）。',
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
    /**
     * 一个人也能玩的那一款：52 关 + 关卡编辑器，双人同屏是合作模式。
     *
     * 为什么需要它：只有 Pong 的话，"一个人点进来"看到的是一场没人陪的比赛。
     */
    id: 'dabg',
    title: 'Double Action Blaster Guys',
    author: 'NovaSquirrel',
    players: 2,
    blurb: '横版街机射击：52 关、25 种敌人。一个人也能玩，两个人是同屏合作。',
    file: '/games/dabg.nes',
    sha1: '76d4a2216426654d734bbdce9b487a9b3bc1d98d',
    bytes: 32784,
    license: { spdx: 'Zlib', file: '/games/licenses/dabg.txt' },
    source: {
      repo: 'NovaSquirrel/DABG',
      ref: '5ecc60b',
      url: 'https://github.com/NovaSquirrel/DABG',
    },
  },
]

export function findGame(id: string | null | undefined): HomebrewGame | undefined {
  if (!id) return undefined
  return HOMEBREW_GAMES.find((game) => game.id === id)
}

/** 首推（联机演示用它）。目录按"双人优先"排序，取第一个即可 */
export function featuredGame(): HomebrewGame {
  const game = HOMEBREW_GAMES.find((item) => item.players === 2) ?? HOMEBREW_GAMES[0]
  if (!game) throw new Error('内置游戏目录为空')
  return game
}
