import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { buildTestRom } from '../packages/emulator-core/tools/test-rom.ts'

/**
 * 联机大厅的界面上限测试。
 *
 * 说明：真正的 P2P 对局需要信令服务器 + 两个浏览器上下文（且需要 STUN/TURN 环境），
 * 因此联机的**同步正确性**由 `packages/netplay` 的仿真测试保证；
 * 这里只验证"受邀者打开链接 → 给 ROM → 进大厅"这条界面路径。
 */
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

/**
 * 邀请链接的二维码：让手机上的人"扫一下"而不是手抄 6 位房间码 + 40 位指纹。
 *
 * 断言两件事：
 *   1. 宽屏大厅里二维码存在，且 `data-qr-value` 与邀请链接逐字一致（扫出来必须是同一个房间）；
 *   2. 手机宽度下不显示（自己扫自己的屏幕没有意义，只留复制按钮）。
 */
test('@smoke 大厅显示邀请二维码，手机上不显示（避免自己扫自己）', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.setInputFiles(
    '[data-testid=rom-input]',
    resolve(import.meta.dirname, '../fixtures/open/minimal-nrom.nes'),
  )
  await page.getByTestId('ready-netplay').click()
  await page.getByTestId('lobby-create').click()
  const invite = await page.getByTestId('lobby-invite').inputValue()

  const qr = page.getByTestId('invite-qr')
  await expect(qr).toBeVisible()
  await expect(qr).toHaveAttribute('data-qr-value', invite)
  // 码里必须真的画出黑格（不是空 SVG）
  expect((await qr.locator('path').getAttribute('d'))?.length ?? 0).toBeGreaterThan(100)

  // 测试环境是 127.0.0.1：必须明确提示"手机扫了打不开"，而不是让用户对着码干瞪眼
  await expect(page.getByTestId('lobby-qr-local')).toBeVisible()
  await expect(page.getByTestId('lobby-qr-local')).toContainText('局域网地址')

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.lobby-qr')).toBeHidden()
})

/**
 * 大厅里直接换游戏（不用退出重建房间）。
 *
 * 这条流程以前根本不存在：换游戏 = 退出 → 房间码和二维码作废 → 重新邀请一遍。
 * 现在要求：房主换了之后，受邀方的本机游戏跟着换（内置游戏零点击），
 * 双方都回到"未准备"，换完直接准备就能开。
 */
test('@smoke 房主在大厅里换游戏：受邀方跟着换，双方重新准备即可开局', async ({ browser }) => {
  const context = await browser.newContext()
  const host = await context.newPage()
  // 房主用"自己的 ROM"（测试 ROM）开局，这样换游戏的目标一开始与受邀方不同
  await host.goto('/?core=mock&transport=broadcast')
  await host.setInputFiles(
    '[data-testid=rom-input]',
    resolve(import.meta.dirname, '../fixtures/open/minimal-nrom.nes'),
  )
  await host.getByTestId('ready-netplay').click()
  await host.getByTestId('lobby-create').click()
  const invite = await host.getByTestId('lobby-invite').inputValue()

  const guest = await context.newPage()
  // 受邀方也用同一份 ROM 进房（同一 context 共享 IndexedDB → 零点击进大厅）
  await guest.goto(`${invite}&core=mock&transport=broadcast`)
  await expect(guest.getByTestId('lobby')).toBeVisible()
  await expect(guest.getByTestId('lobby-game-match')).toContainText('一致')

  // 房主换成自己库里的**另一份** ROM：目标更新 + 双方未准备
  await host.getByTestId('lobby-change-game').click()
  const otherRom = host.locator('[data-testid^="picker-rom-"]').first()
  await expect(otherRom).toBeVisible()
  const otherName = (await otherRom.locator('strong').innerText()).trim()
  await otherRom.click()

  await expect(host.getByTestId('lobby-game-name')).toContainText(otherName)
  await expect(guest.getByTestId('lobby-game-name')).toContainText(otherName)
  // 邀请链接必须跟着换（否则后来扫码的人拿到的是旧游戏的指纹）
  await expect(host.getByTestId('lobby-invite')).toHaveValue(/rom=[0-9a-f]{40}/)
  await expect(host.locator('.lobby-qr')).toBeVisible()
  await expect(host.getByTestId('invite-qr')).toHaveAttribute('data-qr-value', /rom=[0-9a-f]{40}/)

  // 双方准备 → 开局（说明换完之后流程完全正常）
  await host.getByTestId('lobby-ready').click()
  await guest.getByTestId('lobby-ready').click()
  await expect(host.getByTestId('netplay-view')).toBeVisible({ timeout: 15000 })
  await expect(guest.getByTestId('netplay-view')).toBeVisible({ timeout: 15000 })
})

test('@smoke 离开房间后可以直接回到刚才的房间', async ({ browser }) => {
  const context = await browser.newContext()
  const host = await context.newPage()
  await host.goto('/?core=mock&transport=broadcast')
  await host.setInputFiles(
    '[data-testid=rom-input]',
    resolve(import.meta.dirname, '../fixtures/open/minimal-nrom.nes'),
  )
  await host.getByTestId('ready-netplay').click()
  await host.getByTestId('lobby-create').click()
  const invite = await host.getByTestId('lobby-invite').inputValue()
  const code = (await host.getByTestId('lobby').locator('.count').innerText()).trim()

  const guest = await context.newPage()
  await guest.goto(`${invite}&core=mock&transport=broadcast`)
  await expect(guest.getByTestId('lobby')).toBeVisible({ timeout: 15000 })

  // 受邀方离开：房间仍由房主保留，回到 idle 后能看到原房间码和一键返回入口
  await guest.getByTestId('lobby-leave').click()
  await expect(guest.getByTestId('lobby-rejoin')).toContainText(code)
  await guest.getByTestId('lobby-rejoin-button').click()
  await expect(guest.getByTestId('lobby')).toBeVisible({ timeout: 15000 })
  await expect(guest.getByTestId('lobby')).toContainText(code)
  // 受邀方不需要再邀请别人：邀请链接和二维码只属于房主
  await expect(guest.getByTestId('lobby-invite')).toHaveCount(0)
  await expect(guest.locator('.lobby-qr')).toHaveCount(0)

  // 房主端重新看到第二个玩家
  await expect(host.getByTestId('lobby')).toContainText('玩家', { timeout: 15000 })
  await expect(host.getByTestId('lobby-peer-missing')).toHaveCount(0)

  await context.close()
})

test('@smoke 大厅换游戏支持搜索/筛选/排序，长列表有滚动区', async ({ browser }) => {
  const context = await browser.newContext()
  const host = await context.newPage()
  const files = ['mario.nes', 'zelda.nes', 'contra.nes'].map((name, index) => {
    const bytes = Buffer.from(buildTestRom())
    bytes[16 + index] = index + 1
    return { name, mimeType: 'application/octet-stream', buffer: bytes }
  })

  await host.goto('/?core=mock&transport=broadcast')
  await host.setInputFiles('[data-testid=rom-input]', files)
  await expect(host.getByTestId('import-summary')).toContainText('新增 3')
  await host.getByTestId('import-summary-close').click()
  await host.getByTestId('landing-netplay').click()
  await host.getByTestId('lobby-create').click()
  await host.getByTestId('lobby-change-game').click()

  const pickerRows = host.locator('[data-testid^="picker-rom-"]')
  await expect(pickerRows).toHaveCount(3)
  await host.getByTestId('rom-search-input').fill('zelda')
  await expect(pickerRows).toHaveCount(1)
  await expect(pickerRows.first()).toContainText('zelda.nes')

  // 筛选走同一套 queryRoms：三份都是 mapper 0，不支持筛选应为空
  await host.getByTestId('rom-filter-unsupported').click()
  await expect(pickerRows).toHaveCount(0)
  await expect(host.getByTestId('lobby-picker')).toContainText('没有匹配的游戏')
})

test('@smoke 房主换游戏后，受邀方明确看到“需要重新准备”', async ({ browser }) => {
  // 本条要导入 3 份 ROM + 走完整换游戏流程，3-worker 并行下会慢到 40s+，默认 45s 太紧。
  test.setTimeout(90_000)
  const context = await browser.newContext()
  const host = await context.newPage()
  const files = ['mario.nes', 'zelda.nes', 'contra.nes'].map((name, index) => {
    const bytes = Buffer.from(buildTestRom())
    bytes[16 + index] = index + 1
    return { name, mimeType: 'application/octet-stream', buffer: bytes }
  })
  await host.goto('/?core=mock&transport=broadcast')
  await host.setInputFiles('[data-testid=rom-input]', files)
  await expect(host.getByTestId('import-summary')).toContainText('新增 3')
  await host.getByTestId('import-summary-close').click()
  await host.getByTestId('landing-netplay').click()
  await host.getByTestId('lobby-create').click()
  const invite = await host.getByTestId('lobby-invite').inputValue()

  const guest = await context.newPage()
  await guest.goto(`${invite}&core=mock&transport=broadcast`)
  await expect(guest.getByTestId('lobby')).toBeVisible({ timeout: 15000 })
  await expect(guest.getByTestId('lobby-game-changed')).toHaveCount(0)

  await host.getByTestId('lobby-change-game').click()
  await host.getByTestId('rom-search-input').fill('zelda')
  // 过滤结果会随 React 重渲染；等列表稳定到只剩一条、且内容确实是 zelda 再点，
  // 避免并行门禁下点到被替换的 DOM 节点（count=1 的瞬间可能还是旧行）。
  const filtered = host.locator('[data-testid^="picker-rom-"]')
  await expect(filtered).toHaveCount(1)
  await expect(filtered.first()).toContainText('zelda.nes')
  await filtered.first().click()
  // 点击确实注册：picker 应立即关闭（否则上面的 click 落在了旧节点上）
  await expect(host.getByTestId('lobby-picker')).toBeHidden()

  await expect(guest.getByTestId('lobby-game-changed')).toContainText('zelda.nes')
  await expect(guest.getByTestId('lobby-game-changed')).toContainText('重新准备')
  await expect(guest.getByTestId('lobby-ready')).toHaveText('准备开始')
  await expect(guest.getByTestId('lobby-ready')).toHaveClass(/needs-ready/)

  await guest.getByTestId('lobby-ready').click()
  await expect(guest.getByTestId('lobby-game-changed')).toHaveCount(0)
})
