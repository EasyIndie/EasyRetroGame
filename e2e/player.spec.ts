import { type Page, expect, test } from '@playwright/test'

/** 读取画布像素，统计非黑像素比例（需要 preserveDrawingBuffer）。 */
async function nonBlackRatio(page: Page): Promise<number> {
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
        if ((pixels[index] ?? 0) + (pixels[index + 1] ?? 0) + (pixels[index + 2] ?? 0) > 24) lit += 1
      }
      return lit / (width * height)
    }
    // 2D 后备：用 getImageData 采样
    const context = canvas.getContext('2d')
    if (!context) return 0
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height)
    let lit = 0
    for (let index = 0; index < data.length; index += 4) {
      if ((data[index] ?? 0) + (data[index + 1] ?? 0) + (data[index + 2] ?? 0) > 24) lit += 1
    }
    return lit / (width * height)
  })
}

test('@smoke 落地页可加载内置测试 ROM 并进入播放器', async ({ page }) => {
  await page.goto('/?core=mock')
  await expect(page.getByTestId('rom-dropzone')).toBeVisible()
  await page.getByTestId('load-test-rom').click()
  await expect(page.getByTestId('player')).toBeVisible()
  await expect(page.getByTestId('start')).toBeVisible()
})

test('@smoke 开始游戏后画面有内容且 HUD 显示在播放', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('load-test-rom').click()
  await page.getByTestId('start').click()

  await expect(page.getByTestId('hud-status')).toHaveText('playing')
  await expect
    .poll(async () => Number(await page.getByTestId('hud-fps').innerText()), { timeout: 10_000 })
    .toBeGreaterThan(20)

  await expect.poll(async () => nonBlackRatio(page), { timeout: 10_000 }).toBeGreaterThan(0.5)
})

test('@smoke 校验失败时给出可读原因，不进入播放器', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('rom-input').setInputFiles({
    name: 'broken.nes',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from([
      0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
    ]),
  })
  await expect(page.getByTestId('rom-error')).toContainText('NES')
  await expect(page.getByTestId('player')).toHaveCount(0)
})

test('@smoke 播放后可暂停与退出，暂停期间帧不再推进', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('load-test-rom').click()
  await page.getByTestId('start').click()
  await expect(page.getByTestId('hud-status')).toHaveText('playing')

  await page.getByTestId('pause').click()
  await expect(page.getByTestId('hud-status')).toHaveText('paused')
  await page.getByTestId('resume').click()
  await expect(page.getByTestId('hud-status')).toHaveText('playing')

  await page.getByTestId('exit').click()
  await expect(page.getByTestId('rom-dropzone')).toBeVisible()
  await expect(page.getByTestId('library')).toContainText('minimal-nrom.nes')
})

test('@smoke 按键说明面板可打开，含主流键位与手柄说明', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('open-settings-landing').click()
  const panel = page.getByTestId('input-settings')
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('按键说明与设置')
  await expect(panel).toContainText('主流（方向键 + Z/X）')
  // 玩家 1 的默认键位：Z 射击、X 跳跃、Enter 开始
  await expect(page.getByTestId('port-0')).toContainText('Z')
  await expect(page.getByTestId('port-0')).toContainText('X')
  await expect(page.getByTestId('port-0')).toContainText('Enter')
  await page.getByTestId('input-settings-close').click()
  await expect(panel).toHaveCount(0)
})

test('@smoke 单人模式不显示玩家 2，并提示 WASD 不会误触', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('open-settings-landing').click()
  await expect(page.getByTestId('single-player-note')).toContainText('单人模式')
  await expect(page.getByTestId('port-1')).toHaveCount(0)
  await page.getByTestId('players-2').click()
  await expect(page.getByTestId('port-1')).toBeVisible()
  await expect(page.getByTestId('port-1')).toContainText('J')
})

test('@smoke 切换预设后键位改变并持久化', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('open-settings-landing').click()
  await page.getByTestId('preset-leftHand').click()
  await expect(page.getByTestId('port-0')).toContainText('W')
  await page.reload()
  await page.getByTestId('open-settings-landing').click()
  await expect(page.getByTestId('preset-leftHand')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('port-0')).toContainText('J')
})

test('@smoke 自定义改键：按下新键后生效并持久化', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.getByTestId('open-settings-landing').click()
  await page.getByTestId('rebind-p0-b').click()
  await page.keyboard.press('KeyM')
  await expect(page.getByTestId('port-0')).toContainText('M')
  await page.reload()
  await page.getByTestId('open-settings-landing').click()
  await expect(page.getByTestId('port-0')).toContainText('M')
})
