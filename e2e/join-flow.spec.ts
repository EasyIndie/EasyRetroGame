import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'

/** 仓库自带的免费游戏（内容合法、可复现），用来扮演"用户自己的 ROM" */
const USER_ROM = resolve(import.meta.dirname, '../fixtures/open/minimal-nrom.nes')

/**
 * 受邀方体验：打开邀请链接**从来不需要先选文件**。
 *
 * 本机已有匹配 ROM → 零点击进大厅；
 * 本机没有 → 也直接进大厅，点准备时自动从房主那里接收（详见 rom-handoff.spec.ts）。
 */
test.describe('邀请链接 · ROM 解析', () => {
  test('本机已有同一份 ROM 时，打开邀请链接零点击进大厅', async ({ context }) => {
    const host = await context.newPage()
    await host.goto('/?core=mock&transport=broadcast')
    // 走真实路径：上传文件（会进 IndexedDB）→ 准备就绪页直接选"邀请联机"
    await host.setInputFiles('[data-testid=rom-input]', USER_ROM)
    await expect(host.getByTestId('rom-ready')).toBeVisible()
    await host.getByTestId('ready-netplay').click()
    await host.getByTestId('lobby-create').click()
    await expect(host.getByTestId('lobby-invite')).toHaveValue(/rom=[0-9a-f]{40}/)
    const invite = await host.getByTestId('lobby-invite').inputValue()

    // 同一 context 共享 IndexedDB → 受邀者应自动载入 ROM 并进大厅
    const guest = await context.newPage()
    await guest.goto(`${invite}&transport=broadcast`)
    await expect(guest.getByTestId('lobby')).toBeVisible({ timeout: 10000 })
    await expect(guest.getByTestId('lobby-handoff')).toHaveCount(0)
  })
})

/**
 * 回归：从邀请链接进来、退出对局后，再点「邀请联机」不能被送回**旧房间码**。
 * 早期实现把邀请链接里的房间码存成只读的 URL 快照，退出时清不掉，
 * 于是新建房间时会被塞回那个（多半已过期的）房间。
 */
test('@smoke 退出对局后不再沿用邀请链接里的房间码', async ({ page }) => {
  // 打开邀请链接直接进大厅（不再有加入页）
  await page.goto('/?core=mock&room=ZZZZZZ')
  await expect(page.getByTestId('lobby')).toBeVisible()
  await expect(page.getByTestId('lobby')).toContainText('ZZZZZZ')

  // 离开房间 → 回到「邀请联机」空态（还没建房）
  await page.getByTestId('lobby-leave').click()
  await expect(page.getByTestId('lobby-create')).toBeVisible()

  // 返回首页后重新发起联机：新建的房间码不能是旧房间
  await page.getByText('返回', { exact: true }).click()
  await expect(page.getByTestId('home')).toBeVisible()
  // 没有 ROM 时不能建房（房主是这份 ROM 的来源）
  await page.setInputFiles(
    '[data-testid=rom-input]',
    resolve(import.meta.dirname, '../fixtures/open/minimal-nrom.nes'),
  )
  await page.getByTestId('ready-netplay').click()
  await page.getByTestId('lobby-create').click()
  await expect(page.getByTestId('lobby')).toBeVisible()
  await expect(page.getByTestId('lobby')).not.toContainText('ZZZZZZ')
})

/**
 * 离开对局必须真的回到首页。
 *
 * 这是一个真机发现的 bug：从邀请链接进来的玩家打完点「离开对局」，
 * 会因为 "自动打开内置游戏" 的 effect 再次触发而被送回"单人或联机"选择页 ——
 * 表现就是"点离开对局退不出来"。
 */
test('@smoke 从邀请链接进房打完一局后，离开对局回到首页（不是准备页）', async ({ context }) => {
  const host = await context.newPage()
  await host.goto('/?core=mock&transport=broadcast')
  await host.setInputFiles(
    '[data-testid=rom-input]',
    resolve(import.meta.dirname, '../fixtures/open/minimal-nrom.nes'),
  )
  await host.getByTestId('ready-netplay').click()
  await host.getByTestId('lobby-create').click()
  const invite = await host.getByTestId('lobby-invite').inputValue()

  const guest = await context.newPage()
  await guest.goto(`${invite}&core=mock&transport=broadcast`)
  await expect(guest.getByTestId('lobby')).toBeVisible({ timeout: 10000 })

  await host.getByTestId('lobby-ready').click()
  await guest.getByTestId('lobby-ready').click()
  await expect(guest.getByTestId('netplay-view')).toBeVisible({ timeout: 15000 })

  await guest.getByTestId('netplay-leave').click()
  await expect(guest.getByTestId('home')).toBeVisible({ timeout: 10000 })
  // 不能再冒出来"自己玩 / 和朋友玩"的选择页
  await expect(guest.getByTestId('rom-ready')).toHaveCount(0)

  // 房主必须看到"对方主动离开"，而不是进入断线重连宽限
  await expect(host.getByTestId('netplay-sync')).toContainText('对方已离开对局', { timeout: 10000 })
  await expect(host.getByTestId('netplay-retry')).toHaveCount(0)
})
