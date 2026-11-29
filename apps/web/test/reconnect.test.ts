import { describe, expect, it } from 'vitest'
import { MAX_RETRIES, retryDelayMs, shouldRetry } from '../src/netplay/reconnect.ts'

/**
 * 信令重连策略。
 *
 * 这些数字以前写死在 `onclose` 里，没有任何测试能碰到：
 * 重连太早会把刚建好的房间丢掉，太晚则表现为"点了准备没反应"，
 * 而这两种故障都极难在现场复现。
 */
describe('是否重连', () => {
  const inRoom = { closedByUser: false, hasPendingHello: true, retries: 0 }

  it('用户主动离开：绝不重连（否则"离开房间"会被自己连回去）', () => {
    expect(shouldRetry({ ...inRoom, closedByUser: true })).toBe(false)
  })

  it('还没进过房：不用重连', () => {
    expect(shouldRetry({ ...inRoom, hasPendingHello: false })).toBe(false)
  })

  it('连接异常且在重试额度内：重连', () => {
    expect(shouldRetry(inRoom)).toBe(true)
    expect(shouldRetry({ ...inRoom, retries: MAX_RETRIES - 1 })).toBe(true)
  })

  it('达到上限：放弃重连（宁可让 UI 明说，也不要无限重连假死）', () => {
    expect(shouldRetry({ ...inRoom, retries: MAX_RETRIES })).toBe(false)
    expect(shouldRetry({ ...inRoom, retries: MAX_RETRIES + 3 })).toBe(false)
  })
})

describe('退避时长', () => {
  it('指数退避：300 / 600 / 1200 / 2400 / 4000', () => {
    expect([1, 2, 3, 4, 5].map(retryDelayMs)).toEqual([600, 1200, 2400, 4000, 4000])
  })

  it('封顶 4 秒：网络长期不可用时不至于越等越久', () => {
    for (const retries of [5, 6, 20]) expect(retryDelayMs(retries)).toBe(4000)
  })

  it('非法输入不产生 0 或 NaN 延迟（0 会变成忙等）', () => {
    expect(retryDelayMs(0)).toBe(300)
    expect(retryDelayMs(-5)).toBe(300)
  })
})
