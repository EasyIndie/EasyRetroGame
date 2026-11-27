import { type Page, expect, test } from '@playwright/test'

/**
 * 真浏览器双实例联机验收（需要信令服务 + WebRTC）。
 *
 *   ERG_NETPLAY=1 pnpm --filter @erg/server dev   # 终端 A：信令
 *   ERG_NETPLAY=1 pnpm e2e                        # 终端 B
 *
 * 默认跳过：CI 没有 STUN/TURN 与稳定信令环境，联机的确定性由
 * packages/netplay 的仿真测试保证；这条用例用于真机/局域网验收。
 */
const enabled = process.env.ERG_NETPLAY === '1'

/**
 * 本机双标签（BroadcastChannel 传输）——不依赖 WebRTC/STUN，可在任何环境跑：
 * 验证"信令建房 → 双方就绪 → 会话推进 → desync=0"整条链路。
 */
test.describe('netplay · 本机双标签（广播传输）', () => {
  test.skip(!enabled, '设置 ERG_NETPLAY=1 并启动信令服务后运行')

  test('两个标签页建房→加入→开局，帧号同步推进且无 desync', async ({ browser }) => {
    // 注意：BroadcastChannel 只在**同一存储分区**内可见（Playwright 的独立 BrowserContext
    // 之间是隔离的），所以这里必须用同一个 context 的两个标签页。
    const context = await browser.newContext()
    const host = await context.newPage()
    const guest = await context.newPage()

    await host.goto('/?core=mock&transport=broadcast')
    await host.getByTestId('load-test-rom').click()
    await host.getByTestId('exit').click()
    await host.getByTestId('landing-netplay').click()
    await host.getByTestId('lobby-create').click()
    const roomCode = (await host.getByTestId('lobby').locator('.count').innerText()).trim()

    await guest.goto(`/?core=mock&room=${roomCode}&transport=broadcast`)
    await guest.getByTestId('load-test-rom').click()
    await expect(guest.getByTestId('lobby-ready')).toBeEnabled({ timeout: 15000 })

    await host.getByTestId('lobby-ready').click()
    await guest.getByTestId('lobby-ready').click()

    await expect(host.getByTestId('netplay-sync')).toBeVisible({ timeout: 20000 })
    await expect(guest.getByTestId('netplay-sync')).toBeVisible({ timeout: 20000 })

    const frameOf = async (page: Page): Promise<number> => {
      const text = await page.getByTestId('netplay-sync').innerText()
      const match = text.match(/帧\s*(\d+)/)
      return match ? Number(match[1]) : 0
    }
    await expect.poll(async () => frameOf(host), { timeout: 25000 }).toBeGreaterThan(120)
    await expect.poll(async () => frameOf(guest), { timeout: 25000 }).toBeGreaterThan(120)
    const [hostFrame, guestFrame] = await Promise.all([frameOf(host), frameOf(guest)])
    expect(Math.abs(hostFrame - guestFrame)).toBeLessThanOrEqual(12)
    await expect(host.getByTestId('netplay-sync')).toContainText('desync 0')
    await expect(guest.getByTestId('netplay-sync')).toContainText('desync 0')

    await context.close()
  })
})

test.describe('netplay · 双实例 WebRTC', () => {
  test.skip(!enabled, '设置 ERG_NETPLAY=1 并启动信令服务后运行')

  test('两个浏览器上下文建房→加入→开局，双方帧号同步推进', async ({ browser }) => {
    const hostContext = await browser.newContext()
    const guestContext = await browser.newContext()
    const host = await hostContext.newPage()
    const guest = await guestContext.newPage()

    // 房主：加载 ROM → 点"联机开一局" → 建房
    await host.goto('/?core=mock')
    await host.getByTestId('load-test-rom').click()
    await host.getByTestId('exit').click()
    await host.getByTestId('landing-netplay').click()
    await host.getByTestId('lobby-create').click()
    const roomCode = (await host.getByTestId('lobby').locator('.count').innerText()).trim()
    expect(roomCode).toMatch(/^[A-Z0-9]{6}$/)

    // 受邀者：打开邀请链接 → 给 ROM → 自动进大厅
    await guest.goto(`/?core=mock&room=${roomCode}`)
    await guest.getByTestId('load-test-rom').click()
    await expect(guest.getByTestId('lobby')).toBeVisible({ timeout: 15000 })
    await expect(host.getByTestId('lobby')).toContainText('玩家', { timeout: 15000 })

    // 双方就绪 → 开局
    await expect(host.getByTestId('lobby-ready')).toBeEnabled({ timeout: 15000 })
    await host.getByTestId('lobby-ready').click()
    await expect(guest.getByTestId('lobby-ready')).toBeEnabled({ timeout: 15000 })
    await guest.getByTestId('lobby-ready').click()

    await expect(host.getByTestId('netplay-sync')).toBeVisible({ timeout: 30000 })
    await expect(guest.getByTestId('netplay-sync')).toBeVisible({ timeout: 30000 })

    // 帧号必须持续推进且两端口径接近
    const frameOf = async (page: Page): Promise<number> => {
      const text = await page.getByTestId('netplay-sync').innerText()
      const match = text.match(/帧\s*(\d+)/)
      return match ? Number(match[1]) : 0
    }
    await expect.poll(async () => frameOf(host), { timeout: 30000 }).toBeGreaterThan(60)
    await expect.poll(async () => frameOf(guest), { timeout: 30000 }).toBeGreaterThan(60)
    const [hostFrame, guestFrame] = await Promise.all([frameOf(host), frameOf(guest)])
    expect(Math.abs(hostFrame - guestFrame)).toBeLessThanOrEqual(12)

    // 不允许出现 desync
    await expect(host.getByTestId('netplay-sync')).toContainText('desync 0')

    await context.close()
  })
})

/**
 * 中继传输（走信令服务器转发）：任何网络都能连上，是 P2P 失败时的降级路径。
 * 这条用例证明"即使 WebRTC 完全不可用，联机依然能跑通"。
 */
test.describe('netplay · 中继传输（无 P2P）', () => {
  test.skip(!enabled, '设置 ERG_NETPLAY=1 并启动信令服务后运行')

  test('强制 relay：建房→加入→开局，帧号推进且无 desync', async ({ browser }) => {
    const context = await browser.newContext()
    const host = await context.newPage()
    const guest = await context.newPage()

    await host.goto('/?core=mock&transport=relay')
    await host.getByTestId('load-test-rom').click()
    await host.getByTestId('exit').click()
    await host.getByTestId('landing-netplay').click()
    await host.getByTestId('lobby-create').click()
    const roomCode = (await host.getByTestId('lobby').locator('.count').innerText()).trim()

    await guest.goto(`/?core=mock&room=${roomCode}&transport=relay`)
    await guest.getByTestId('load-test-rom').click()
    await expect(guest.getByTestId('lobby-ready')).toBeEnabled({ timeout: 15000 })
    await host.getByTestId('lobby-ready').click()
    await guest.getByTestId('lobby-ready').click()

    await expect(host.getByTestId('netplay-sync')).toBeVisible({ timeout: 20000 })
    await expect(host.getByTestId('netplay-transport')).toContainText('中继')

    const frameOf = async (page: Page): Promise<number> => {
      const text = await page.getByTestId('netplay-sync').innerText()
      const match = text.match(/帧\s*(\d+)/)
      return match ? Number(match[1]) : 0
    }
    await expect.poll(async () => frameOf(host), { timeout: 25000 }).toBeGreaterThan(120)
    await expect.poll(async () => frameOf(guest), { timeout: 25000 }).toBeGreaterThan(120)
    await expect(host.getByTestId('netplay-sync')).toContainText('desync 0')

    await context.close()
  })
})

/**
 * 自动降级：默认 auto 模式先试 P2P；连不上（本机沙箱 100% 连不上）应自动切中继并给出提示，
 * 玩家不需要做任何操作。这条用例恰好利用了本机 WebRTC 不可用这一事实。
 */
test.describe('netplay · P2P 失败自动降级', () => {
  test.skip(!enabled, '设置 ERG_NETPLAY=1 并启动信令服务后运行')

  test('auto 模式：P2P 超时后自动切中继，仍能开局', async ({ browser }) => {
    const context = await browser.newContext()
    const host = await context.newPage()
    const guest = await context.newPage()

    await host.goto('/?core=mock')
    await host.getByTestId('load-test-rom').click()
    await host.getByTestId('exit').click()
    await host.getByTestId('landing-netplay').click()
    await host.getByTestId('lobby-create').click()
    const roomCode = (await host.getByTestId('lobby').locator('.count').innerText()).trim()

    await guest.goto(`/?core=mock&room=${roomCode}`)
    await guest.getByTestId('load-test-rom').click()
    await expect(guest.getByTestId('lobby-ready')).toBeEnabled({ timeout: 15000 })
    await host.getByTestId('lobby-ready').click()
    await guest.getByTestId('lobby-ready').click()

    // 8s P2P 超时 + 切中继 → 状态条应显示"传输 中继"
    await expect(host.getByTestId('netplay-transport')).toContainText('中继', { timeout: 30000 })
    const frameOf = async (page: Page): Promise<number> => {
      const text = await page.getByTestId('netplay-sync').innerText()
      const match = text.match(/帧\s*(\d+)/)
      return match ? Number(match[1]) : 0
    }
    await expect.poll(async () => frameOf(host), { timeout: 25000 }).toBeGreaterThan(60)

    await context.close()
  })
})
