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

/**
 * 受邀方专用加入页：一屏只做"选你自己的 ROM"。
 * 以前受邀方落在完整的落地页上（营销文案 + 游戏库 + 测试 ROM），反馈是"不知道该点哪"。
 */
test('@smoke 受邀方看到专用加入页：显示需要哪份 ROM，且不提供下载', async ({ page }) => {
  await page.goto('/?core=mock&room=ABCDEF&rom=0123456789abcdef0123456789abcdef01234567&name=Contra.nes')

  await expect(page.getByTestId('join-screen')).toBeVisible()
  await expect(page.getByTestId('join-rom-name')).toHaveText('Contra.nes')
  await expect(page.getByTestId('join-screen')).toContainText('0123456789ab')

  // 落地页上那些与本任务无关的入口不应出现（避免"不知道该点哪"）
  await expect(page.getByTestId('rom-list')).toHaveCount(0)
  await expect(page.locator('.hero-lede')).toHaveCount(0)

  // 只有"自己选文件"这一条路，没有下载/同步入口
  await expect(page.getByTestId('rom-dropzone')).toBeVisible()
  await expect(page.getByTestId('join-screen')).toContainText('不提供下载')
})

test('@smoke 邀请页拒绝不匹配的 ROM（并给出两个指纹）', async ({ page }) => {
  await page.goto('/?core=mock&room=ABCDEF&rom=0123456789abcdef0123456789abcdef01234567')
  // 内置测试 ROM 的指纹必然不同
  await page.getByTestId('load-test-rom').click()
  await expect(page.getByTestId('rom-error')).toContainText('不一致')
  await expect(page.getByTestId('rom-error')).toContainText('0123456789ab')
  await expect(page.getByTestId('lobby')).toHaveCount(0)
})

/**
 * 开发者模式：运行时开关，只有键盘快捷键（e2e 的浏览器上下文默认打开，见 playwright.config.ts）。
 * 打开时页面必须显式标出「开发者」，关掉后所有调试入口一起消失。
 */
test('@smoke 快捷键切换开发者模式：标签与指标一起出现/消失', async ({ page }) => {
  await page.goto('/?core=mock')
  await expect(page.getByTestId('dev-badge')).toHaveText('开发者')

  // 页面上不该再有开关（那是给自己看的入口，不占普通用户的版面）
  await expect(page.getByRole('switch')).toHaveCount(0)

  const shortcut = 'Control+Alt+Shift+KeyD'
  await page.keyboard.press(shortcut)
  await expect(page.getByTestId('dev-badge')).toHaveCount(0)
  await expect(page.getByTestId('dev-tools')).toHaveCount(0)

  // 再按一次：立刻回来（不需要刷新）
  await page.keyboard.press(shortcut)
  await expect(page.getByTestId('dev-badge')).toHaveText('开发者')
})
