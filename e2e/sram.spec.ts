import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { buildTestRom } from '../packages/emulator-core/tools/test-rom.ts'

/**
 * 电池存档（SRAM）自动保存 / 自动恢复。
 *
 * 用**自己生成**的带电池测试 ROM（MMC1 + flags6 bit1，程序每帧 `INC $6000`）：
 * 不依赖任何商业 ROM，也不依赖内置游戏目录（那两个都是无电池的 NROM，
 * 正好用来验证"没有存档的卡带不显示存档标记、也不写 IndexedDB"）。
 */
const BATTERY_ROM = buildTestRom({ battery: true })
/** 库里的行用指纹前 8 位做 testid（见 Home.tsx） */
const BATTERY_SHA1 = createHash('sha1').update(BATTERY_ROM).digest('hex')
const BATTERY_FILE = {
  name: 'battery.nes',
  mimeType: 'application/octet-stream',
  buffer: Buffer.from(BATTERY_ROM),
}

/** 直接读 IndexedDB 里的存档记录（不经过 UI，避免"自己证明自己"） */
async function readStoredSave(page: Page): Promise<number | null> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('erg-saves')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      if (!db.objectStoreNames.contains('sram')) return null
      const record = await new Promise<{ data: Uint8Array } | undefined>((resolve, reject) => {
        const request = db.transaction('sram', 'readonly').objectStore('sram').getAll()
        request.onsuccess = () => resolve((request.result as Array<{ data: Uint8Array }>)[0])
        request.onerror = () => reject(request.error)
      })
      return record ? new Uint8Array(record.data).byteLength : null
    } finally {
      db.close()
    }
  })
}

test('@smoke 带电池的 ROM：进度自动存到本机，重开一局自动恢复', async ({ page }) => {
  // 用 mock 内核：这条测的是"持久化接线"（恢复/落盘/不落盘），
  // SRAM 语义本身由 packages/emulator-core 的契约测试对 mock 与真内核**双向**验证，
  // 在这里再跑一遍真 wasm 只会在并行时制造超时。
  test.slow()
  await page.goto('/?core=mock')
  await page.setInputFiles('[data-testid=rom-input]', BATTERY_FILE)
  await expect(page.getByTestId('rom-ready')).toBeVisible()
  await page.getByTestId('ready-single').click()
  await page.getByTestId('start').click()

  // 有电池存档 → 显示"自动存档"，且启动时还没有恢复过
  const chip = page.getByTestId('sram-chip')
  await expect(chip).toBeVisible()
  await expect(chip).toHaveAttribute('data-restored', '0')

  // 跑一会儿让游戏写进 SRAM，然后按暂停（暂停是最自然的落盘点）
  await page.waitForTimeout(1200)
  await page.getByTestId('pause').click()
  await expect.poll(async () => readStoredSave(page), { timeout: 5000 }).toBeGreaterThan(0)

  const savedBytes = await readStoredSave(page)
  expect(savedBytes).toBeGreaterThan(0)

  // 回到首页再进同一份 ROM：必须恢复本地存档（data-restored=1）
  await page.getByTestId('exit').click()
  await expect(page.getByTestId('home')).toBeVisible()
  // 只点"我的 ROM"（内置游戏是无电池的 NROM，用它验证不了恢复）
  await page.getByTestId(`play-${BATTERY_SHA1.slice(0, 8)}`).click()
  await page.getByTestId('start').click()
  await expect(page.getByTestId('sram-chip')).toHaveAttribute('data-restored', '1')
})

test('没有电池的 ROM：不显示存档标记，也不写 IndexedDB', async ({ page }) => {
  await page.goto('/?core=mock')
  await page.setInputFiles(
    '[data-testid=rom-input]',
    resolve(import.meta.dirname, '../fixtures/open/minimal-nrom.nes'),
  )
  await page.getByTestId('ready-single').click()
  await page.getByTestId('start').click()
  await page.waitForTimeout(800)
  await page.getByTestId('pause').click()

  // 测试 ROM（NROM，无电池）不该出现存档标记
  await expect(page.getByTestId('sram-chip')).toHaveCount(0)
  expect(await readStoredSave(page)).toBeNull()
})
