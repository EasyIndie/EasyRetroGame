import { useSyncExternalStore } from 'react'
import { isDevMode, subscribeDevMode } from './devmode.ts'

/**
 * 订阅"开发者模式"开关。
 *
 * 用 `useSyncExternalStore` 而不是 context：开关可能在任何页面被翻转
 * （首页底部、设置面板、甚至另一个标签页），订阅同一份 localStorage 最省心，
 * 也不会因为漏传 Provider 而出现"同一个开关两处状态不一致"。
 */
export function useDevMode(): boolean {
  return useSyncExternalStore(subscribeDevMode, isDevMode, () => false)
}
