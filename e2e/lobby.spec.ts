import { expect, test } from '@playwright/test'

/**
 * 联机大厅的界面上限测试。
 *
 * 说明：真正的 P2P 对局需要信令服务器 + 两个浏览器上下文（且需要 STUN/TURN 环境），
 * 因此联机的**同步正确性**由 `packages/netplay` 的仿真测试保证；
 * 这里只验证"受邀者打开链接 → 给 ROM → 进大厅"这条界面路径。
 */
test('@smoke 邀请链接：打开后提示加入房间，给 ROM 后进入大厅', async ({ page }) => {
  await page.goto('/?core=mock&room=ABCDEF')
  await expect(page.getByTestId('join-banner')).toContainText('ABCDEF')

  await page.getByTestId('load-test-rom').click()
  await expect(page.getByTestId('lobby')).toBeVisible()
  await expect(page.getByTestId('lobby-invite')).toHaveValue(/room=ABCDEF/)
  await expect(page.getByTestId('lobby-invite')).toHaveValue(/^https?:\/\//)
})
