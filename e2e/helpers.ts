import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, type Page } from '@playwright/test'

/**
 * e2e 公共入口。
 *
 * 内置免费游戏已下架（ADR 0004 追加），所以"开一局"必须有一份 ROM。
 * 这里统一用仓库自带的最小测试 ROM（无版权争议、可复现），
 * 这样用例不依赖任何外部资产，也不会因为"内置目录换人"而集体变红。
 */
export const FIXTURE_ROM = resolve(import.meta.dirname, '../fixtures/open/minimal-nrom.nes')
/** 与 FIXTURE_ROM 对应的 SHA-1（邀请链接里的 `?rom=` 用它，才能在本机库命中） */
export const FIXTURE_SHA1 = createHash('sha1').update(readFileSync(FIXTURE_ROM)).digest('hex')

/** 首页拖入测试 ROM（走真实用户路径） */
export async function uploadFixtureRom(page: Page): Promise<void> {
  await page.setInputFiles('[data-testid=rom-input]', FIXTURE_ROM)
  await expect(page.getByTestId('rom-ready')).toBeVisible()
}

/** 单人开一局：上传 → 准备页选"自己玩" → 播放器就绪 */
export async function startSinglePlayer(page: Page): Promise<void> {
  await uploadFixtureRom(page)
  await page.getByTestId('ready-single').click()
  await expect(page.getByTestId('player')).toBeVisible()
}

/** 房主开联机房间：上传 → 准备页选"邀请联机" → 建房 */
export async function hostRoom(page: Page): Promise<string> {
  await uploadFixtureRom(page)
  await page.getByTestId('ready-netplay').click()
  await page.getByTestId('lobby-create').click()
  const code = (await page.getByTestId('lobby').locator('.count').innerText()).trim()
  expect(code).toMatch(/^[A-Z0-9]{6}$/)
  return code
}

/**
 * 受邀方加入（**独立存储分区**的上下文：库是空的）。
 *
 * 现在打开邀请链接就**直接进大厅**（不需要先过一屏选文件）：
 * 没有 ROM 时大厅里点准备会自动从房主那里接收；
 * 这条辅助函数用于"我要自己带文件"的用例 —— 在大厅里就地选文件。
 */
export async function joinRoomWithFixtureRom(page: Page, url: string): Promise<void> {
  // 受邀方已经不再提供"自己选文件"入口：先在首页把测试 ROM 放进本机库，
  // 再打开邀请链接，让它走"本机已有同一份 → 直接进大厅"的真实路径。
  await page.goto('/?core=mock')
  await page.setInputFiles('[data-testid=rom-input]', FIXTURE_ROM)
  await expect(page.getByTestId('rom-ready')).toBeVisible()
  // 测试调用方有时只拼 room/transport，不带 rom；补上指纹让 App 从库中自动载入
  const target = new URL(url, 'http://127.0.0.1:5173')
  target.searchParams.set('rom', FIXTURE_SHA1)
  await page.goto(`${target.pathname}${target.search}`)
  await expect(page.getByTestId('lobby')).toBeVisible({ timeout: 20000 })
  // 先把 pick 上报到服务端：否则房主可能仍把对端当成“没有 ROM”，在 relay 下误拒绝开局
  await expect(page.getByTestId('lobby-game-match')).toContainText('一致', { timeout: 20000 })
  await expect(page.getByTestId('lobby-ready')).toBeEnabled({ timeout: 20000 })
}
