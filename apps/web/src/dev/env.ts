/**
 * 运行环境判定。
 *
 * 规则（产品要求）：**开发版**才显示测试入口与运行指标，正式版只显示玩家相关内容。
 * 这样同一个代码库既能被 e2e/开发使用，发布出去又不会让普通玩家看到 FPS、
 * desync、内核构建号这类调试信息。
 */
const env = (import.meta as unknown as { env?: { DEV?: boolean; MODE?: string } }).env

export const IS_DEV = env?.DEV === true || env?.MODE === 'development'

/** 开发版强制显示"开发"标签，避免把本地调试页面误当成正式站点 */
export const SHOW_DEV_BADGE = IS_DEV

/**
 * 测试用入口（内置测试 ROM / mock 内核）只在开发版出现。
 * 正式版没有 `?core=mock`，也不展示"用测试 ROM 试玩"。
 */
export const SHOW_TEST_TOOLS = IS_DEV

/** 运行指标（FPS / 帧耗时 / 卡顿 / desync / RTT / 内核构建号）只在开发版显示 */
export const SHOW_METRICS = IS_DEV
