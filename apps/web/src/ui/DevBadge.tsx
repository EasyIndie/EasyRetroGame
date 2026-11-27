import { SHOW_DEV_BADGE } from '../dev/env.ts'

/**
 * 「开发」环境标签。
 *
 * 只在开发版出现：本地调试页和正式站点长得一样时，很容易把测试入口（测试 ROM、
 * 伪造数据、调试指标）当成产品功能，也容易在截图评审时混淆。
 */
export function DevBadge() {
  if (!SHOW_DEV_BADGE) return null
  return (
    <span className="dev-badge" data-testid="dev-badge" title="开发版：包含测试入口与运行指标">
      开发
    </span>
  )
}
