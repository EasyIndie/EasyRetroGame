/**
 * 信令重连策略（纯函数）。
 *
 * 之前这几个数字（最多重试 5 次、`min(4000, 300 * 2^n)`）直接写死在 `onclose` 里，
 * 没有测试能碰到 —— 而"重连太早会把刚建好的房间丢掉、太晚表现为点了没反应"，
 * 恰好是联机最难现场复现的一类问题。抽成纯函数后可以逐条断言。
 */

export interface RetryContext {
  /** 用户主动关闭（离开房间/退出页面）：绝不重连 */
  closedByUser: boolean
  /** 是否已经有待发送的 hello（没进过房就不用重连） */
  hasPendingHello: boolean
  /** 已经重试过几次 */
  retries: number
}

/** 最多重试次数：超过就放弃，把问题交给 UI 明确提示，而不是无限重连假死 */
export const MAX_RETRIES = 5
const BASE_DELAY_MS = 300
const MAX_DELAY_MS = 4000

export function shouldRetry(context: RetryContext): boolean {
  if (context.closedByUser) return false
  if (!context.hasPendingHello) return false
  return context.retries < MAX_RETRIES
}

/**
 * 第 `retries` 次重试前等待多久（retries 从 1 开始，对应第一次重试）。
 * 指数退避 + 上限：300 / 600 / 1200 / 2400 / 4000。
 */
export function retryDelayMs(retries: number): number {
  if (retries <= 0) return BASE_DELAY_MS
  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** retries)
}
