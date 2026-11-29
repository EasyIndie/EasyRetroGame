/**
 * 本机持久化的键名（唯一真源）。
 *
 * 之前散落在各处：`erg.theme` 写在 theme.ts、`erg.devmode` 写在 devmode.ts、
 * `erg.player-tag` 直接写在 App.tsx 的函数体里，输入配置又是另一套（在 @erg/input）。
 * 散落本身不会立刻出错，但"改个前缀"或"清空用户数据"这类操作会漏掉一处，
 * 而漏掉的表现是"设置莫名其妙没保存/没清掉"，很难定位。
 *
 * 约定：`erg.<域>.<名>`，输入相关仍由 `@erg/input` 自己管理（它带版本号与迁移逻辑）。
 */
export const STORAGE_KEYS = {
  theme: 'erg.theme',
  devMode: 'erg.devmode',
  /** 玩家昵称后缀（同一 ROM 的两个人要不撞名） */
  playerTag: 'erg.player-tag',
} as const

/** 清空本机数据时用（不含输入配置：那是 `@erg/input` 的职责） */
export const UI_STORAGE_KEYS = Object.values(STORAGE_KEYS)
