import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'

/**
 * 观战模式。
 *
 * 设计要点（为什么值得单测这一条链路）：
 *  - 观众**不占玩家位**、不参与"准备好了没"的判定，也不会因为在看就让对局卡住；
 *  - 观众跑的是同一份内核 + 同一份 ROM 的**锁步**副本，不是视频流 ——
 *    所以他能看到和玩家一致的画面，也不需要额外带宽（只收输入包）；
 *  - 观战必须**在大厅里就位**：我们的观战是锁步副本（从第 0 帧跑同一串输入），
 *    中途进场需要"状态快照 + 帧号对齐"，暂不支持，服务端会明确拒绝并说明原因。
 */
const USER_ROM = resolve(import.meta.dirname, '../fixtures/open/minimal-nrom.nes')

test('@smoke 第三人以观众身份加入：不占玩家位、能看到对局画面', async ({ browser }) => {
  // 三个页面各自载入内核 + 大厅，比单页用例慢得多：给足时间，别让它在并行下随机超时
  test.setTimeout(150_000)
  const context = await browser.newContext()
  const host = await context.newPage()
  await host.goto('/?core=mock&transport=broadcast')
  await host.setInputFiles('[data-testid=rom-input]', USER_ROM)
  await host.getByTestId('ready-netplay').click()
  await host.getByTestId('lobby-create').click()
  const invite = await host.getByTestId('lobby-invite').inputValue()
  const code = new URL(invite).searchParams.get('room')

  const guest = await context.newPage()
  await guest.goto(`${invite}&core=mock&transport=broadcast`)
  await expect(guest.getByTestId('lobby')).toBeVisible({ timeout: 20000 })

  // 房主能看到"复制观战链接"入口
  await expect(host.getByTestId('lobby-copy-spectate')).toBeVisible()

  // 观众在大厅里就位（开局前）：以观众身份加入，不占玩家位
  const watcher = await context.newPage()
  await watcher.goto(`${invite}&spectate=1&core=mock&transport=broadcast&dev=1`)
  // 三个页面 + 信令往返，在并行跑套件时比单跑慢得多：所有跨页面断言都给足时间
  await expect(watcher.getByTestId('lobby-spectators')).toContainText('观众', { timeout: 20000 })
  // 观众没有"准备开始"按钮，也不占玩家位（P2 仍然在等另一个玩家）
  await expect(watcher.getByTestId('lobby-ready')).toHaveCount(0)
  await expect(host.getByTestId('lobby-spectators')).toContainText('观众', { timeout: 20000 })

  // 两位玩家准备 → 三人同时开局
  await host.getByTestId('lobby-ready').click()
  await guest.getByTestId('lobby-ready').click()
  await expect(host.getByTestId('netplay-view')).toBeVisible({ timeout: 15000 })
  await expect(guest.getByTestId('netplay-view')).toBeVisible({ timeout: 15000 })
  await expect(watcher.getByTestId('netplay-view')).toBeVisible({ timeout: 15000 })
  await expect(watcher.locator('.stage-title')).toContainText('观战', { timeout: 20000 })
  await expect(watcher.getByTestId('netplay-sync')).toContainText('观战中', { timeout: 20000 })
  // 观众不该有键位提示（他不打球，提示只会误导）
  await expect(watcher.getByTestId('key-hints')).toHaveCount(0)

  /**
   * 帧号在推进 = 观众真的在跑锁步副本（不是一张静止图，也不是占位画面）。
   *
   * 注意：同一浏览器里多个标签页只有一个前台标签能跑 rAF，后台标签会被节流，
   * 所以"帧号在涨"只能在后打开（=前台）的那一页上断言，也不能断言"同步正常"。
   */
  const readFrame = async (page: typeof host): Promise<number> => {
    const text = (await page.getByTestId('netplay-sync').innerText()).match(/帧 (\d+)/)
    return text ? Number(text[1]) : -1
  }
  /**
   * 只断言"跑过 10 帧"这一个事实，**不**断言持续增长：
   * 后台标签会被浏览器节流（rAF 停摆），并行跑测试时观众页常常就是后台页，
   * 持续增长会让这条用例随机红。帧号能到 10 已经证明它真的在跑锁步副本。
   */
  await expect.poll(() => readFrame(watcher), { timeout: 15000 }).toBeGreaterThan(10)

  // 观众不打断对局：玩家的页面仍然停在"对局中"（不是错误页/大厅）
  await expect(host.getByTestId('netplay-canvas')).toBeVisible()
  await expect(guest.getByTestId('netplay-canvas')).toBeVisible()
  expect(code).toMatch(/^[A-Z0-9]{6}$/)
})
