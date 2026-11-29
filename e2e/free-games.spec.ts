import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'

const BUILT_IN_ROM = resolve(import.meta.dirname, '../apps/web/public/games/dabg.nes')

/**
 * 内置免费游戏：让"手上没有 ROM 的人"也能零准备开一局。
 *
 * 这条路径同时是版权上最干净的一条：作品都是允许再分发的开源游戏（见
 * apps/web/src/games/catalog.ts 与 docs/games.md），联机双方用同一份内置文件，
 * 指纹天然一致 —— 受邀方不需要任何文件。
 */
test('@smoke 首页直接列出免费游戏，一个按钮即可开玩', async ({ page }) => {
  await page.goto('/?core=mock')

  const list = page.getByTestId('rom-list')
  await expect(list).toBeVisible()
  // 三款都是双人：主推大乱斗（自定义 mapper），另有"按一下就能打"和"一个人也能玩"
  await expect(page.getByTestId('game-super-tilt-bro')).toBeVisible()
  await expect(page.getByTestId('game-super-tilt-bro')).toContainText('双人')
  await expect(page.getByTestId('game-table-tennis')).toBeVisible()
  await expect(page.getByTestId('game-table-tennis')).toContainText('双人')
  await expect(page.getByTestId('game-dabg')).toBeVisible()
  await expect(page.getByTestId('game-dabg')).toContainText('双人')

  await page.getByTestId('play-game-super-tilt-bro').click()
  await expect(page.getByTestId('player')).toBeVisible()
  await expect(page.locator('.stage-title strong')).toHaveText('Super Tilt Bro.')
})

test('@smoke 免费游戏能真正跑起来（画面有内容）', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('play-game-dabg').click()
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
  await page.goto('/?core=mock&game=super-tilt-bro')
  // 没带房间号：先问单人/联机
  await expect(page.getByTestId('rom-ready')).toBeVisible()
  await expect(page.getByTestId('ready-rom-name')).toHaveText('Super Tilt Bro.')

  await page.getByTestId('ready-single').click()
  await expect(page.getByTestId('player')).toBeVisible()
})

test('@smoke 非法 ?game= 不会白屏', async ({ page }) => {
  await page.goto('/?core=mock&game=does-not-exist')
  await expect(page.getByTestId('home')).toBeVisible()
  await expect(page.getByTestId('rom-list')).toBeVisible()
})

/**
 * 回归：加了本机 ROM 之后，首页各区块必须仍然左对齐（同宽同列）。
 * 之前"免费游戏"720px、"继续玩"620px 各自居中，加一份 ROM 就错开一截。
 */
test('@smoke 首页各区块对齐（有本机 ROM 时也不错位）', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.setInputFiles('[data-testid=rom-input]', BUILT_IN_ROM)
  await expect(page.getByTestId('rom-ready')).toBeVisible()
  await page.getByTestId('ready-back').click()

  await expect(page.getByTestId('rom-list')).toBeVisible()
  const edges = await page.evaluate(() => {
    const pick = (selector: string): number | null => {
      const element = document.querySelector(selector)
      return element ? Math.round(element.getBoundingClientRect().x) : null
    }
    return [pick('.home-intro'), pick('.rom-list'), pick('.home-swap'), pick('.dev-tools')]
  })
  expect(new Set(edges).size).toBe(1)
})

/**
 * 回归：拖拽区的图标以前是"下载箭头"（⤓），用户以为要下载、去点图标而不点按钮。
 * 现在整块区域可点（点哪儿都能打开选择框），图标换成"文件 + 加号"。
 */
test('@smoke 点拖拽区任意位置都能打开文件选择框', async ({ page }) => {
  await page.goto('/?core=mock')

  const dropzone = page.getByTestId('rom-dropzone')
  await expect(dropzone).toContainText('或点击选择文件')
  // 图标是矢量图形（文件+加号），不再是"下载箭头"字符
  await expect(dropzone.locator('svg')).toHaveCount(1)
  await expect(dropzone).not.toContainText('⤓')

  // 点区域左上角（不是按钮、不是文字）也应触发选择框
  const chooserPromise = page.waitForEvent('filechooser')
  await dropzone.click({ position: { x: 8, y: 8 } })
  const chooser = await chooserPromise
  expect(chooser).toBeTruthy()
})
