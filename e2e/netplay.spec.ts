import { type Page, expect, test } from '@playwright/test'
import { FIXTURE_SHA1, hostRoom, joinRoomWithFixtureRom } from './helpers.ts'

/**
 * 真浏览器双实例联机验收（需要信令服务 + WebRTC）。
 *
 *   pnpm --filter @erg/server dev     # 终端 A：信令（Vite dev 会把 /signal 代理过去）
 *   ERG_NETPLAY=1 pnpm e2e            # 终端 B
 *
 * 正式形态（单进程单端口）用 `pnpm serve`：页面与 /signal 同源，本条用例的协议路径完全相同。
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
    const roomCode = await hostRoom(host)

    // 同一个 context 共享 IndexedDB：受邀方打开邀请链接即命中同一份 ROM（零点击进大厅）
    await guest.goto(`/?core=mock&room=${roomCode}&rom=${FIXTURE_SHA1}&transport=broadcast`)
    await expect(guest.getByTestId('lobby-ready')).toBeEnabled({ timeout: 15000 })

    // 双方都必须能看到对方的准备状态（曾经完全看不到，导致不知道在等谁）
    await expect(host.getByTestId('peer-ready-peer')).toHaveText('未准备')
    await expect(guest.getByTestId('peer-ready-peer')).toHaveText('未准备')

    // 被邀请方先准备：房主应立刻看到，并提示"正在等对方/等你"
    await guest.getByTestId('lobby-ready').click()
    await expect(host.getByTestId('peer-ready-peer')).toHaveText('已准备')
    await expect(guest.getByTestId('peer-ready-self')).toHaveText('已准备')
    await expect(host.getByTestId('lobby-hint')).toContainText('对方已准备')
    await expect(guest.getByTestId('lobby-hint')).toContainText('正在等对方')

    // 房主再准备 → 开局
    await host.getByTestId('lobby-ready').click()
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
    /**
     * 两端帧号不该差太远 —— 真正的 desync 会差出几百帧，这里用 30 帧（0.5 秒）做粗筛。
     * 别设成个位数：CI runner 只有 2 核，两个上下文抢 CPU 时帧号本来就会抖 15 帧左右，
     * 卡太紧只会让人觉得"联机坏了"，而实际上链路完全正常。
     */
    expect(Math.abs(hostFrame - guestFrame)).toBeLessThanOrEqual(30)
    await expect(host.getByTestId('netplay-sync')).toContainText('不同步 0')
    await expect(guest.getByTestId('netplay-sync')).toContainText('不同步 0')

    await context.close()
  })

  /**
   * 回滚模式（?rollback=1）的端到端覆盖。
   *
   * 单测已用仿真网络验过"预测→回滚→状态收敛"，这里保证**浏览器里的接线**也是通的：
   * 会话按回滚引擎构造、帧号能推进、哈希比对不报不同步、HUD 能显示回滚计数。
   * 广播传输没有网络延迟 → 预测永远正确 → 回滚次数应为 0（不为 0 反而是 bug）。
   */
  test('回滚模式（?rollback=1）：帧号推进、无 desync、回滚计数可见', async ({ browser }) => {
    const context = await browser.newContext()
    const host = await context.newPage()
    const guest = await context.newPage()

    await host.goto('/?core=mock&transport=broadcast&rollback=1')
    const roomCode = await hostRoom(host)
    await guest.goto(`/?core=mock&room=${roomCode}&rom=${FIXTURE_SHA1}&transport=broadcast&rollback=1`)
    await expect(guest.getByTestId('lobby-ready')).toBeEnabled({ timeout: 15000 })

    await host.getByTestId('lobby-ready').click()
    await guest.getByTestId('lobby-ready').click()
    await expect(host.getByTestId('netplay-sync')).toContainText('同步正常', { timeout: 20000 })

    const frameOf = async (page: Page): Promise<number> => {
      const text = await page.getByTestId('netplay-sync').innerText()
      const match = text.match(/帧\s*(\d+)/)
      return match ? Number(match[1]) : 0
    }
    // 回滚模式下本地输入立即生效 → 不等待对端，帧号应该稳定推进
    await expect.poll(async () => frameOf(host), { timeout: 25000 }).toBeGreaterThan(120)
    await expect.poll(async () => frameOf(guest), { timeout: 25000 }).toBeGreaterThan(120)

    // 回滚模式没有锁步输入延迟（HUD 应显示 0 帧）
    await expect(host.getByTestId('netplay-sync')).toContainText('输入延迟 0 帧')
    // HUD 新增的回滚计数（广播传输无延迟，预测永远正确 → 0）
    await expect(host.getByTestId('netplay-sync')).toContainText('回滚 0')
    await expect(host.getByTestId('netplay-sync')).toContainText('不同步 0')
    await expect(guest.getByTestId('netplay-sync')).toContainText('不同步 0')

    await context.close()
  })

  test('对局中重开游戏：房主点重开，两端帧号归零后继续同步推进', async ({ browser }) => {
    const context = await browser.newContext()
    const host = await context.newPage()
    const guest = await context.newPage()
    await host.goto('/?core=mock&transport=broadcast')
    const roomCode = await hostRoom(host)
    await guest.goto(`/?core=mock&room=${roomCode}&rom=${FIXTURE_SHA1}&transport=broadcast`)
    await expect(guest.getByTestId('lobby-ready')).toBeEnabled({ timeout: 15000 })
    await host.getByTestId('lobby-ready').click()
    await guest.getByTestId('lobby-ready').click()
    await expect(host.getByTestId('netplay-sync')).toContainText('同步正常', { timeout: 20000 })

    const frameOf = async (page: Page): Promise<number> => {
      const text = await page.getByTestId('netplay-sync').innerText()
      const match = text.match(/帧\s*(\d+)/)
      return match ? Number(match[1]) : 0
    }
    await expect.poll(async () => frameOf(host), { timeout: 25000 }).toBeGreaterThan(120)
    await expect.poll(async () => frameOf(guest), { timeout: 25000 }).toBeGreaterThan(120)

    await expect(host.getByTestId('netplay-restart')).toBeEnabled({ timeout: 5000 })
    await host.getByTestId('netplay-restart').click()
    // 重开后帧号应回到低位（HUD 250ms 节流，用 poll 等它反映出来）
    await expect.poll(async () => frameOf(host), { timeout: 10000 }).toBeLessThan(60)
    await expect.poll(async () => frameOf(guest), { timeout: 10000 }).toBeLessThan(60)
    // 然后继续同步推进
    await expect.poll(async () => frameOf(host), { timeout: 20000 }).toBeGreaterThan(60)
    await expect.poll(async () => frameOf(guest), { timeout: 20000 }).toBeGreaterThan(60)
    const [hostFrame, guestFrame] = await Promise.all([frameOf(host), frameOf(guest)])
    expect(Math.abs(hostFrame - guestFrame)).toBeLessThanOrEqual(30)
    await expect(host.getByTestId('netplay-sync')).toContainText('不同步 0')
    await expect(guest.getByTestId('netplay-sync')).toContainText('不同步 0')

    // 受邀方也能请求重开（经信令发 restart 给房主执行）
    await expect(guest.getByTestId('netplay-restart')).toBeEnabled({ timeout: 5000 })
    await guest.getByTestId('netplay-restart').click()
    await expect.poll(async () => frameOf(guest), { timeout: 10000 }).toBeLessThan(60)
    await expect.poll(async () => frameOf(host), { timeout: 10000 }).toBeLessThan(60)
    await expect.poll(async () => frameOf(host), { timeout: 20000 }).toBeGreaterThan(60)
    await expect.poll(async () => frameOf(guest), { timeout: 20000 }).toBeGreaterThan(60)
    await expect(host.getByTestId('netplay-sync')).toContainText('不同步 0')
    await expect(guest.getByTestId('netplay-sync')).toContainText('不同步 0')
    await context.close()
  })

  test('受邀方掉线后重新打开邀请链接：自动回到中断的对局并追帧同步', async ({ browser }) => {
    const context = await browser.newContext()
    const host = await context.newPage()
    const guest = await context.newPage()
    await host.goto('/?core=mock&transport=broadcast')
    const roomCode = await hostRoom(host)
    const invite = `/?core=mock&room=${roomCode}&rom=${FIXTURE_SHA1}&transport=broadcast`
    await guest.goto(invite)
    await expect(guest.getByTestId('lobby-ready')).toBeEnabled({ timeout: 15000 })
    await host.getByTestId('lobby-ready').click()
    await guest.getByTestId('lobby-ready').click()
    await expect(host.getByTestId('netplay-sync')).toContainText('同步正常', { timeout: 20000 })

    const frameOf = async (page: Page): Promise<number> => {
      const text = await page.getByTestId('netplay-sync').innerText()
      const match = text.match(/帧\s*(\d+)/)
      return match ? Number(match[1]) : 0
    }
    await expect.poll(async () => frameOf(host), { timeout: 25000 }).toBeGreaterThan(120)
    await expect.poll(async () => frameOf(guest), { timeout: 25000 }).toBeGreaterThan(120)
    const hostFrameBefore = await frameOf(host)

    // 模拟掉线：直接关掉受邀方标签页
    await guest.close()
    // 房主保持对局暂停等待（不销毁），听到对方断线提示
    await expect(host.getByTestId('netplay-sync')).toContainText('对方', { timeout: 10000 })

    // 重新打开邀请链接（同一 context 共享 ROM 库，新标签页会拿到新 peerId 补位）
    const guestAgain = await context.newPage()
    await guestAgain.goto(invite)
    await expect(guestAgain.getByTestId('netplay-view')).toBeVisible({ timeout: 20000 })
    await expect(guestAgain.getByTestId('netplay-sync')).toContainText('同步正常', { timeout: 25000 })

    // 房主没有从头重开：帧号在掉线前的基础上继续推进
    await expect.poll(async () => frameOf(host), { timeout: 20000 }).toBeGreaterThan(hostFrameBefore)
    await expect.poll(async () => frameOf(guestAgain), { timeout: 20000 }).toBeGreaterThan(120)
    const [hostFrame, guestFrame] = await Promise.all([frameOf(host), frameOf(guestAgain)])
    expect(Math.abs(hostFrame - guestFrame)).toBeLessThanOrEqual(40)
    await expect(host.getByTestId('netplay-sync')).toContainText('不同步 0')
    await expect(guestAgain.getByTestId('netplay-sync')).toContainText('不同步 0')
    await context.close()
  })

  test('对方浏览器切到后台时，状态说明是后台而不是网络问题', async ({ browser }) => {
    const context = await browser.newContext()
    const host = await context.newPage()
    const guest = await context.newPage()

    await host.goto('/?core=mock&transport=broadcast')
    const roomCode = await hostRoom(host)
    await guest.goto(`/?core=mock&room=${roomCode}&rom=${FIXTURE_SHA1}&transport=broadcast`)
    await expect(guest.getByTestId('lobby-ready')).toBeEnabled({ timeout: 15000 })
    await host.getByTestId('lobby-ready').click()
    await guest.getByTestId('lobby-ready').click()
    await expect(host.getByTestId('netplay-sync')).toContainText('同步正常', { timeout: 20000 })

    // 模拟真实的 visibilitychange：后台标签页的 rAF/定时器会被浏览器节流。
    await guest.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(host.getByTestId('netplay-sync')).toContainText('对方浏览器在后台', { timeout: 5000 })

    await guest.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(host.getByTestId('netplay-sync')).toContainText('同步正常', { timeout: 5000 })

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
    const roomCode = await hostRoom(host)

    // 受邀者：打开邀请链接 → 给 ROM → 自动进大厅（独立上下文，库是空的）
    await joinRoomWithFixtureRom(guest, `/?core=mock&room=${roomCode}`)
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
    /**
     * 两端帧号不该差太远 —— 真正的 desync 会差出几百帧，这里用 30 帧（0.5 秒）做粗筛。
     * 别设成个位数：CI runner 只有 2 核，两个上下文抢 CPU 时帧号本来就会抖 15 帧左右，
     * 卡太紧只会让人觉得"联机坏了"，而实际上链路完全正常。
     */
    expect(Math.abs(hostFrame - guestFrame)).toBeLessThanOrEqual(30)

    // 不允许出现 desync
    await expect(host.getByTestId('netplay-sync')).toContainText('不同步 0')

    await hostContext.close()
    await guestContext.close()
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
    // 内置双人游戏：「邀请联机」直接进大厅（不再有开发版"试玩"入口）
    const roomCode = await hostRoom(host)

    await joinRoomWithFixtureRom(guest, `/?core=mock&room=${roomCode}&transport=relay`)
    await expect(guest.getByTestId('lobby-ready')).toBeEnabled({ timeout: 15000 })
    // 双方都必须能看到对方的准备状态（曾经完全看不到，导致不知道在等谁）
    await expect(host.getByTestId('peer-ready-peer')).toHaveText('未准备')
    await expect(guest.getByTestId('peer-ready-peer')).toHaveText('未准备')

    // 被邀请方先准备：房主应立刻看到，并提示"正在等对方/等你"
    await guest.getByTestId('lobby-ready').click()
    await expect(host.getByTestId('peer-ready-peer')).toHaveText('已准备')
    await expect(guest.getByTestId('peer-ready-self')).toHaveText('已准备')
    await expect(host.getByTestId('lobby-hint')).toContainText('对方已准备')
    await expect(guest.getByTestId('lobby-hint')).toContainText('正在等对方')

    // 房主再准备 → 开局
    await host.getByTestId('lobby-ready').click()
    // 等 session 真正跑起来（“同步正常”来自 describeSession，只有 live 非空才会出现），
    // 而不是只等状态条可见（状态条在“正在连接”阶段就已渲染，此时 transport 标签还未确定）。
    await expect(host.getByTestId('netplay-sync')).toContainText('同步正常', { timeout: 20000 })
    await expect(host.getByTestId('netplay-transport')).toContainText('中继')

    const frameOf = async (page: Page): Promise<number> => {
      const text = await page.getByTestId('netplay-sync').innerText()
      const match = text.match(/帧\s*(\d+)/)
      return match ? Number(match[1]) : 0
    }
    await expect.poll(async () => frameOf(host), { timeout: 25000 }).toBeGreaterThan(120)
    await expect.poll(async () => frameOf(guest), { timeout: 25000 }).toBeGreaterThan(120)
    await expect(host.getByTestId('netplay-sync')).toContainText('不同步 0')

    // 对局中也能打开按键设置（曾经完全无法调整）
    await host.getByTestId('netplay-settings').click()
    await expect(host.getByTestId('input-settings')).toBeVisible()
    await host.getByTestId('input-settings-close').click()
    await expect(host.getByTestId('input-settings')).toBeHidden()

    // 全屏只保留画面和退出按钮
    await host.bringToFront()
    await host.getByTestId('fullscreen-toggle').click()
    await expect.poll(() => host.evaluate(() => document.fullscreenElement?.className ?? null)).toBe('stage')
    await expect(host.getByTestId('fullscreen-exit')).toBeVisible()
    await expect(host.locator('.stage-bar-top')).toBeHidden()
    await host.getByTestId('fullscreen-exit').click()
    await expect.poll(() => host.evaluate(() => document.fullscreenElement?.className ?? null)).toBeNull()

    await context.close()
  })
})

/**
 * 自动降级：默认 auto 模式先试 P2P；连不上应自动切中继并给出提示，玩家不需要做任何操作。
 *
 * 这里**主动屏蔽 RTCPeerConnection** 来制造"P2P 必失败"，而不是依赖"本机沙箱连不上"
 * ——后者会随环境变化（同一台机器有时能连上），让用例时好时坏。
 */
test.describe('netplay · P2P 失败自动降级', () => {
  test.skip(!enabled, '设置 ERG_NETPLAY=1 并启动信令服务后运行')

  test('auto 模式：P2P 不可用时自动切中继，仍能开局', async ({ browser }) => {
    const context = await browser.newContext()
    // 让 P2P 必然失败：把 RTCPeerConnection 变成"一构造就抛异常"
    await context.addInitScript(() => {
      // @ts-expect-error 测试里故意移除，模拟不支持 WebRTC 的环境
      delete globalThis.RTCPeerConnection
    })
    const host = await context.newPage()
    const guest = await context.newPage()

    await host.goto('/?core=mock')
    // 内置双人游戏：「邀请联机」直接进大厅（不再有开发版"试玩"入口）
    const roomCode = await hostRoom(host)

    // 同一个 context 共享 IndexedDB：受邀方打开邀请链接即命中同一份 ROM
    await guest.goto(`/?core=mock&room=${roomCode}&rom=${FIXTURE_SHA1}`)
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

/**
 * 真内核 + 真锁步（不是 mock）。
 *
 * 其余联机用例都用 `?core=mock` 图快；但“两端跑同一个 wasm、逐帧一致”才是产品的
 * 核心承诺。这里用最小 NROM 跑两个标签页，断言帧号推进且 desync=0。
 */
test.describe('netplay · 真内核（广播传输）', () => {
  test.skip(!enabled, '设置 ERG_NETPLAY=1 并启动信令服务后运行')

  test('真 wasm 双标签：帧号同步推进，desync=0', async ({ browser }) => {
    test.setTimeout(120_000)
    const context = await browser.newContext()
    const host = await context.newPage()
    const guest = await context.newPage()
    await host.goto('/?transport=broadcast')
    const roomCode = await hostRoom(host)

    await guest.goto(`/?room=${roomCode}&rom=${FIXTURE_SHA1}&transport=broadcast`)
    await expect(guest.getByTestId('lobby-ready')).toBeEnabled({ timeout: 30_000 })
    // 等受邀方的 ROM 身份通过 pick 上报到服务端，避免房主把它当成“没有 ROM”而发起直传
    await expect(guest.getByTestId('lobby-game-match')).toContainText('一致')
    await expect(guest.getByTestId('lobby-ready')).toHaveText('准备开始')

    await host.getByTestId('lobby-ready').click()
    await guest.getByTestId('lobby-ready').click()
    await expect(host.getByTestId('netplay-sync')).toBeVisible({ timeout: 45_000 })
    await expect(guest.getByTestId('netplay-sync')).toBeVisible({ timeout: 45_000 })

    const frameOf = async (page: Page): Promise<number> => {
      const text = await page.getByTestId('netplay-sync').innerText()
      const match = text.match(/帧\s*(\d+)/)
      return match ? Number(match[1]) : 0
    }
    await expect.poll(async () => frameOf(host), { timeout: 45_000 }).toBeGreaterThan(60)
    await expect.poll(async () => frameOf(guest), { timeout: 45_000 }).toBeGreaterThan(60)
    const [hostFrame, guestFrame] = await Promise.all([frameOf(host), frameOf(guest)])
    expect(Math.abs(hostFrame - guestFrame)).toBeLessThanOrEqual(30)
    await expect(host.getByTestId('netplay-sync')).toContainText('不同步 0')
    await expect(guest.getByTestId('netplay-sync')).toContainText('不同步 0')

    await context.close()
  })
})

/**
 * 中继模式禁止 ROM 直传（G1）。
 *
 * 受邀方没有 ROM 且只能走中继时，启动应当**失败一次并说明原因**，
 * 而不是无限重连（那会泄露传输/回调，表现为页面一直“正在连接…”）。
 */
test.describe('netplay · 中继禁止 ROM 直传', () => {
  test.skip(!enabled, '设置 ERG_NETPLAY=1 并启动信令服务后运行')

  test('没有 ROM + 只能中继：给出一次明确错误，不无限重试', async ({ browser }) => {
    const hostContext = await browser.newContext()
    const guestContext = await browser.newContext()
    const host = await hostContext.newPage()
    const guest = await guestContext.newPage()

    await host.goto('/?core=mock&transport=relay')
    const roomCode = await hostRoom(host)
    // 受邀方本机没有 ROM（独立上下文），只能靠直传；但链路是中继 → 必须拒绝
    await guest.goto(`/?core=mock&room=${roomCode}&transport=relay`)
    await expect(guest.getByTestId('lobby-ready')).toBeEnabled({ timeout: 20_000 })

    await host.getByTestId('lobby-ready').click()
    await guest.getByTestId('lobby-ready').click()

    await expect(guest.getByTestId('netplay-error')).toContainText('中继', { timeout: 20_000 })
    await expect(host.getByTestId('netplay-error')).toContainText('中继', { timeout: 20_000 })
    // 失败后停在错误态（有“重试”按钮），不是一直“正在连接…”或自动循环
    await expect(guest.getByTestId('netplay-retry')).toBeVisible()
    await expect(guest.getByTestId('netplay-retry')).toHaveCount(1)

    await hostContext.close()
    await guestContext.close()
  })
})
