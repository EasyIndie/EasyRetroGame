import { useDevMode } from '../dev/useDevMode.ts'

/**
 * 「开发者」标签：开发者模式打开时才出现。
 *
 * 为什么需要它：打开后会出现测试入口、伪造内核（`?core=mock`）与运行指标，
 * 没有显式标记的话，截图评审和真实玩家都会把这些当成产品功能。
 */
export function DevBadge() {
  const dev = useDevMode()
  if (!dev) return null
  return (
    <span className="dev-badge" data-testid="dev-badge" title="开发者模式：显示测试入口与运行指标">
      开发者
    </span>
  )
}
