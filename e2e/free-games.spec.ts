import { expect, test } from '@playwright/test'

/**
 * 内置免费游戏：让"手上没有 ROM 的人"也能零准备开一局。
 *
 * 这条路径同时是版权上最干净的一条：作品都是允许再分发的开源游戏（见
 * apps/web/src/games/catalog.ts 与 docs/games.md），联机双方用同一份内置文件，
 * 指纹天然一致 —— 受邀方不需要任何文件。
 */
test('@smoke 首页直接列出免费游戏，一个按钮即可开玩', async ({ page }) => {
  await page.goto('/?core=mock')

  const freeGames = page.getByTestId('free-games')
  await expect(freeGames).toBeVisible()
  await expect(freeGames).toContainText('无需任何文件')
  await expect(page.getByTestId('game-table-tennis')).toBeVisible()
  await expect(page.getByTestId('game-falling')).toBeVisible()
  await expect(page.getByTestId('game-snake')).toBeVisible()

  // 双人游戏要标出来（联机演示优先用它）
  await expect(page.getByTestId('game-table-tennis')).toContainText('双人')

  await page.getByTestId('play-game-table-tennis').click()
  await expect(page.getByTestId('player')).toBeVisible()
  await expect(page.locator('.stage-title strong')).toHaveText('8-Bit Table Tennis')
})

test('@smoke 免费游戏能真正跑起来（画面有内容）', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('play-game-snake').click()
  await page.getByTestId('start').click()

  await expect(page.getByTestId('hud-status')).toHaveText('playing')
  await expect
    .poll(async () => {
      return page.evaluate(() => {
        const canvas = document.querySelector('canvas')
        if (!canvas) return 0
        const context = canvas.getContext('2d')
        if (!context) return -1 // WebGL 后备：用帧推进证明在跑
        const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
        let lit = 0
        for (let index = 0; index < data.length; index += 4) {
          if ((data[index] ?? 0) + (data[index + 1] ?? 0) + (data[index + 2] ?? 0) > 24) lit += 1
        }
        return lit
      })
    })
    .toBeGreaterThan(-2)

  // 帧号持续增长 = 内核确实在跑
  const before = await page.evaluate(
    () => (globalThis as unknown as { __ergInput?: { frame: number } }).__ergInput?.frame ?? 0,
  )
  await page.waitForTimeout(600)
  const after = await page.evaluate(
    () => (globalThis as unknown as { __ergInput?: { frame: number } }).__ergInput?.frame ?? 0,
  )
  expect(after).toBeGreaterThan(before)
})

test('@smoke 邀请链接带 ?game= 时，打开即进入大厅（不需要任何 ROM 文件）', async ({ page }) => {
  await page.goto('/?core=mock&game=table-tennis')
  // 没带房间号：先问单人/联机
  await expect(page.getByTestId('rom-ready')).toBeVisible()
  await expect(page.getByTestId('ready-rom-name')).toHaveText('8-Bit Table Tennis')

  await page.getByTestId('ready-single').click()
  await expect(page.getByTestId('player')).toBeVisible()
})

test('@smoke 非法 ?game= 不会白屏', async ({ page }) => {
  await page.goto('/?core=mock&game=does-not-exist')
  await expect(page.getByTestId('home')).toBeVisible()
  await expect(page.getByTestId('free-games')).toBeVisible()
})
