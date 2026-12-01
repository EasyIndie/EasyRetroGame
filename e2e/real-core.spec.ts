import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'

/**
 * 真内核（QuickNES wasm）在浏览器里的冒烟。
 *
 * 为什么单独一条：其余用例全部走 `?core=mock`（快、稳、不依赖 wasm），
 * 于是"真 wasm 能不能在浏览器里加载并出画面"其实没有任何自动覆盖 ——
 * 内核制品换版本、CSP 头、wasm MIME、内存增长任何一处坏了，测试都还是绿的。
 *
 * 这条用**真的 ROM + 真的内核**跑几百帧，断言：
 *   1. 画布上有内容（不是全黑）；
 *   2. 帧号持续增长（内核没卡死）；
 *   3. 缩放与后端信息正常（WebGL2 或 Canvas2D 后备都算通过）。
 */
test('@smoke 真内核：fixture ROM 用 QuickNES 跑起来并持续出帧', async ({ page }) => {
  await page.goto('/') // 不带 ?core=mock → 真内核
  await page.getByTestId('rom-list').waitFor()

  // 测试 ROM 的画面每帧都在变（程序每帧写调色板），非黑像素占比稳定可断言
  await page.setInputFiles(
    '[data-testid=rom-input]',
    resolve(import.meta.dirname, '../fixtures/open/minimal-nrom.nes'),
  )
  await page.getByTestId('ready-single').click()
  await expect(page.getByTestId('player')).toBeVisible({ timeout: 30_000 })

  // wasm 编译 + 首帧在慢机器上可能吃几秒，给足余量
  await page.getByTestId('start').click()
  await expect(page.getByTestId('hud-status')).toHaveText('playing', { timeout: 30_000 })

  // 1) 画面有内容（测试 ROM 每帧重写调色板，非黑像素应占多数）
  await expect
    .poll(
      async () => {
        return page.evaluate(() => {
          const canvas = document.querySelector('canvas')
          if (!canvas) return 0
          const gl = canvas.getContext('webgl2')
          if (gl && !gl.isContextLost()) {
            const width = gl.drawingBufferWidth
            const height = gl.drawingBufferHeight
            const pixels = new Uint8Array(width * height * 4)
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
            let lit = 0
            for (let index = 0; index < pixels.length; index += 4) {
              if ((pixels[index] ?? 0) + (pixels[index + 1] ?? 0) + (pixels[index + 2] ?? 0) > 24) {
                lit += 1
              }
            }
            return lit / (width * height)
          }
          // WebKit/无 WebGL2 时走 2D 后备
          const context = canvas.getContext('2d')
          if (!context) return 0
          const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
          let lit = 0
          for (let index = 0; index < data.length; index += 4) {
            if ((data[index] ?? 0) + (data[index + 1] ?? 0) + (data[index + 2] ?? 0) > 24) lit += 1
          }
          return lit / (data.length / 4)
        })
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0.2)

  // 2) 帧号持续推进（真内核的帧计数来自 turbo 计数器，与 mock 无关）
  //
  // 用 poll 而不是"睡 1.2 秒再比一次"：webkit 走 Canvas2D 后备 + 并行跑套件时帧率会掉到
  // 十几帧，固定窗口会偶发不达标。这里只关心"确实在前进"，给足时间（最多 15 秒）。
  const frameOf = () =>
    page.evaluate(() => (globalThis as unknown as { __ergInput?: { frame: number } }).__ergInput?.frame ?? 0)
  const before = await frameOf()
  await expect.poll(async () => (await frameOf()) - before, { timeout: 15_000 }).toBeGreaterThan(20)

  // 3) 渲染后端与缩放可用（内核 av 信息正确 → 渲染器算出 >0 的缩放）
  const hud = await page.locator('.hud').innerText()
  expect(hud).toMatch(/rgb565|rgba|canvas2d/)
  expect(await page.locator('canvas').count()).toBe(1)
})
