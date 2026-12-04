import { expect, test } from '@playwright/test'
import { buildTestRom } from '../packages/emulator-core/tools/test-rom.ts'

/**
 * 合集场景：一次导入整批 ROM，然后靠搜索/筛选找到要玩的那一份。
 *
 * 真实痛点：用户手里是"一整包 ROM"（几百上千个），
 * 逐个拖入不现实，列表全量渲染会卡，找不到目标就只能肉眼滚。
 * 这条用例走的是用户真实路径：多选导入 → 看汇总 → 搜索 → 筛选 → 直接开玩。
 */
const PLAIN = buildTestRom()
const BATTERY = buildTestRom({ battery: true })
/** mapper 24（VRC6）：白名单外，导入时应当被标为"不支持"而不是静默失败 */
const VRC6 = (() => {
  const bytes = new Uint8Array(buildTestRom())
  bytes[6] = 0x80 // flags6 高半字节 = mapper 低 4 位
  bytes[7] = 0x10 // flags7 高半字节 = mapper 高 4 位
  return bytes
})()

test('@smoke 批量导入 + 搜索 + 筛选：合集里也能立刻找到要玩的那一份', async ({ page }) => {
  await page.goto('/?core=mock')
  await expect(page.getByTestId('home')).toBeVisible()

  await page.setInputFiles('[data-testid=rom-input]', [
    { name: 'contra.nes', mimeType: 'application/octet-stream', buffer: Buffer.from(PLAIN) },
    { name: 'zelda-save.nes', mimeType: 'application/octet-stream', buffer: Buffer.from(BATTERY) },
    { name: 'vrc6-game.nes', mimeType: 'application/octet-stream', buffer: Buffer.from(VRC6) },
    // 重复文件（同指纹）：应当被跳过，并计入"重复"
    { name: 'contra-copy.nes', mimeType: 'application/octet-stream', buffer: Buffer.from(PLAIN) },
  ])

  // 汇总必须说清楚"进来了几个、跳过了几个、哪些没进来"
  const summary = page.getByTestId('import-summary')
  await expect(summary).toContainText('新增 2')
  await expect(summary).toContainText('重复跳过 1')
  await expect(summary).toContainText('不支持 1')
  // 跑不了的也入库（带原因），所以"总共 3 份"而不是 2
  await expect(page.getByTestId('rom-usage')).toContainText('3 份')
  await expect(summary).toContainText('VRC6')
  await page.getByTestId('import-summary-close').click()

  // 默认只显示可玩项；不支持的仍入库，可通过「不支持/全部」筛选查看
  await expect(page.getByTestId('rom-filter-playable')).toHaveClass(/is-on/)
  await expect(page.getByTestId('rom-count')).toHaveText('2 / 3')
  await expect(page.locator('li[data-testid^="rom-"]')).toHaveCount(2)

  // 搜索：名称子串（合集用户最关心"我导了多少、怎么找"）
  const search = page.getByTestId('rom-search-input')
  await search.fill('contra')
  // 命中数 / 总数：搜索时内置游戏也一起过滤（否则看起来像搜索没生效）
  await expect(page.getByTestId('rom-count')).toHaveText('1 / 3') // 库里 3 份（含那份不支持的）
  await expect(page.getByTestId('library-no-result')).toHaveCount(0)

  // 搜索不区分大小写，中文/英文都走文件名
  await search.fill('ZELDA')
  await expect(page.locator('li[data-testid^="rom-"]')).toHaveCount(1)
  await expect(page.locator('li[data-testid^="rom-"]')).toContainText('zelda-save.nes')

  // 筛选"不支持"：跑不了的也留在库里（合集用户常用这条路清理：筛出来 → 全选 → 删掉）
  await search.fill('')
  await page.getByTestId('rom-filter-unsupported').click()
  await expect(page.locator('li[data-testid^="rom-"]')).toHaveCount(1)
  await expect(page.locator('li[data-testid^="rom-"]')).toContainText('vrc6-game.nes')
  // 跑不了的不能点"立即游玩"（点了再报错等于让用户白点一次）
  await expect(page.locator('li[data-testid^="rom-"] [data-testid^="play-"]')).toBeDisabled()

  // 筛回"全部"后能直接开玩（说明筛选用的是同一份数据，不是假列表）
  await page.getByTestId('rom-filter-all').click()
  await search.fill('zelda')
  await page.locator('li[data-testid^="rom-"] [data-testid^="play-"]').first().click()
  await expect(page.getByTestId('player')).toBeVisible()
})

test('@smoke 大库分页：列表不会一次铺开所有 ROM', async ({ page }) => {
  // 25 份足够跨过当前 10 行/页的分页边界；每份改一个 PRG 字节，避免指纹重复。
  const many = Array.from({ length: 25 }, (_, index) => {
    const bytes = new Uint8Array(PLAIN)
    bytes[16 + (index % 4096)] = index + 1
    return {
      name: `paged-${String(index).padStart(2, '0')}.nes`,
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(bytes),
    }
  })

  await page.goto('/?core=mock')
  await page.setInputFiles('[data-testid=rom-input]', many)
  await expect(page.getByTestId('import-summary')).toContainText('新增 25')
  await expect(page.getByTestId('rom-count')).toHaveText('25 / 25')

  const rows = page.locator('li[data-testid^="rom-"]')
  await expect(page.getByTestId('rom-page')).toHaveText('第 1 / 3 页')
  await expect(rows).toHaveCount(10)

  // 大库可能有几百页：可以直接跳页，不必一页页点
  await page.getByTestId('rom-page-input').fill('3')
  await page.getByTestId('rom-page-input').press('Enter')
  await expect(page.getByTestId('rom-page')).toHaveText('第 3 / 3 页')
  await expect(rows).toHaveCount(5)
  await expect(page.getByTestId('rom-next-page')).toBeDisabled()

  await page.getByTestId('rom-prev-page').click()
  await expect(page.getByTestId('rom-page')).toHaveText('第 2 / 3 页')
  await expect(rows).toHaveCount(10)

  // 搜索会回到第一页；只有一个结果时不再显示分页器
  await page.getByTestId('rom-search-input').fill('paged-24')
  await expect(page.getByTestId('rom-page')).toHaveCount(0)
  await expect(rows).toHaveCount(1)
})
