import { expect, test } from '@playwright/test'

test('@smoke 落地页可渲染并显示 MVP 目标游戏', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'EasyRetroGame' })).toBeVisible()
  await expect(page.getByTestId('rom-dropzone')).toBeVisible()
  await expect(page.getByTestId('build-meta')).toContainText('魂斗罗')
  await expect(page.getByTestId('build-meta')).toContainText('mapper 白名单')
})
