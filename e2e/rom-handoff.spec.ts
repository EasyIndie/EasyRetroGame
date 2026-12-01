import { expect, test } from '@playwright/test'
import { buildTestRom } from '../packages/emulator-core/tools/test-rom.ts'
import { FIXTURE_ROM, FIXTURE_SHA1 } from './helpers.ts'

/** 与 FIXTURE_ROM 不同的一份（用来验证"选错文件"的就地报错） */
const WRONG_ROM = buildTestRom({ battery: true })

/**
 * ROM 直传（房主 → 受邀方）。
 *
 * 这条**必须**用真 P2P 测：两个独立的浏览器上下文之间没有别的通路
 * （BroadcastChannel 只在同一存储分区内可见），而中继是明令禁止的
 * （走服务器转发 ROM 字节会破坏"服务端零接触"这条唯一可辩护的边界）。
 *
 * 所以默认跳过，跟联机用例一样需要：
 *   pnpm --filter @erg/server dev     # 信令
 *   ERG_NETPLAY=1 pnpm e2e
 */
const enabled = process.env.ERG_NETPLAY === '1'

/**
 * 本机可跑的那一半：同样的 UI 与传输逻辑，只是把传输换成 BroadcastChannel。
 *
 * 为什么需要它：本机 Chromium 的 WebRTC 直连会超时（环境限制），
 * 所以真 P2P 那条只能靠下面 gated 的用例在真机上跑；但"同意 → 传输 → 收到 → 开局"
 * 这条产品路径本身必须天天被跑，否则坏了没人知道。
 *
 * BroadcastChannel 只在**同一存储分区**内可见，所以这里用同一个 context 的两个标签页，
 * 并在房主建房后删掉 IndexedDB —— 模拟"受邀方是一台全新设备"。
 */
test('@smoke ROM 直传：点准备就自动传过去，受邀方不用准备文件就能开局（本机广播）', async ({ browser }) => {
  // 两个页面 + 删索引 + 传输：并行跑套件时要留足时间
  test.setTimeout(180_000)
  const context = await browser.newContext()
  const host = await context.newPage()
  const guest = await context.newPage()

  await host.goto('/?core=mock&transport=broadcast')
  await host.setInputFiles('[data-testid=rom-input]', FIXTURE_ROM)
  await host.getByTestId('ready-netplay').click()
  await host.getByTestId('lobby-create').click()
  const invite = await host.getByTestId('lobby-invite').inputValue()

  /**
   * 房主的 ROM 已在内存里；把库里那一条删掉，模拟"受邀方是一台全新设备"。
   *
   * 用**逐条删除**而不是 `deleteDatabase`：后者在还有连接打开时会一直 pending（blocked），
   * 实测会把浏览器留在半关闭状态，导致下一个用例 `browser.newContext()` 卡死。
   */
  await host.evaluate(
    (sha1) =>
      new Promise<void>((resolve) => {
        const request = indexedDB.open('erg-roms')
        request.onsuccess = () => {
          const db = request.result
          const stores = ['rommeta', 'romdata'].filter((name) => db.objectStoreNames.contains(name))
          if (stores.length === 0) return resolve()
          const transaction = db.transaction(stores, 'readwrite')
          for (const name of stores) transaction.objectStore(name).delete(sha1)
          transaction.oncomplete = () => {
            db.close()
            resolve()
          }
          transaction.onerror = () => {
            db.close()
            resolve()
          }
        }
        request.onerror = () => resolve()
      }),
    FIXTURE_SHA1,
  )

  await guest.goto(`${invite}&core=mock&transport=broadcast`)
  // 没有加入页：打开链接就在大厅里，点准备才会自动接收 ROM
  await expect(guest.getByTestId('lobby')).toBeVisible({ timeout: 20000 })

  // 大厅里就说清楚：需要哪份（名字 + 指纹）以及"点准备会自动接收"
  await expect(guest.getByTestId('handoff-need')).toContainText('3679ae30')
  await expect(guest.getByTestId('lobby-handoff')).toContainText('自动从房主那里接收')

  // 按钮文案就是"知情动作"：一次点击同时准备 + 授权传输，不再有额外的勾选步骤
  await expect(host.getByTestId('lobby-ready')).toHaveText('准备并发送 ROM')
  await expect(guest.getByTestId('lobby-ready')).toHaveText('准备并接收 ROM')

  // 双方点准备 → 服务端下发 start → 两端同时建链 → **自动**传 ROM → 直接开局
  await host.getByTestId('lobby-ready').click()
  await guest.getByTestId('lobby-ready').click()
  await expect(guest.getByTestId('netplay-view')).toBeVisible({ timeout: 30000 })
  await expect(host.getByTestId('netplay-view')).toBeVisible({ timeout: 30000 })

  // G4：接收方只在内存里 —— 库内不应出现这份指纹
  const stored = await guest.evaluate(
    (sha1) =>
      new Promise<boolean>((resolve) => {
        const request = indexedDB.open('erg-roms')
        request.onsuccess = () => {
          const db = request.result
          if (!db.objectStoreNames.contains('rommeta')) return resolve(false)
          const get = db.transaction('rommeta', 'readonly').objectStore('rommeta').get(sha1)
          get.onsuccess = () => resolve(Boolean(get.result))
          get.onerror = () => resolve(false)
        }
        request.onerror = () => resolve(false)
      }),
    FIXTURE_SHA1,
  )
  expect(stored).toBe(false)
})

test('@smoke 在大厅里选错文件：就地报错并给出两个指纹（不静默失败）', async ({ browser }) => {
  test.setTimeout(120_000)
  const context = await browser.newContext()
  const host = await context.newPage()
  const guest = await context.newPage()

  await host.goto('/?core=mock&transport=broadcast')
  await host.setInputFiles('[data-testid=rom-input]', FIXTURE_ROM)
  await host.getByTestId('ready-netplay').click()
  await host.getByTestId('lobby-create').click()
  const invite = await host.getByTestId('lobby-invite').inputValue()

  await guest.goto(`${invite}&core=mock&transport=broadcast`)
  await expect(guest.getByTestId('lobby')).toBeVisible({ timeout: 20000 })
  // 选一份**不同**的 ROM（带电池的测试 ROM，指纹必然不同）
  await guest.setInputFiles('[data-testid=lobby-rom-input]', {
    name: 'wrong.nes',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(WRONG_ROM),
  })
  await expect(guest.getByTestId('netplay-notice')).toContainText('不一致', { timeout: 15000 })
  await expect(guest.getByTestId('netplay-notice')).toContainText(FIXTURE_SHA1.slice(0, 12))
})

test.describe('ROM 直传（真 P2P，需要信令）', () => {
  test.skip(!enabled, '设置 ERG_NETPLAY=1 并启动信令服务后运行')
  test.slow()

  test('受邀方没有 ROM：房主显式同意后直传，收到即能开局，且不落盘', async ({ browser }) => {
    const hostContext = await browser.newContext()
    const guestContext = await browser.newContext()
    const host = await hostContext.newPage()
    const guest = await guestContext.newPage()

    // 房主：上传自己的 ROM → 邀请联机 → 建房
    await host.goto('/?core=mock')
    await host.setInputFiles('[data-testid=rom-input]', FIXTURE_ROM)
    await host.getByTestId('ready-netplay').click()
    await host.getByTestId('lobby-create').click()
    const invite = await host.getByTestId('lobby-invite').inputValue()

    // 受邀方：全新设备（库是空的）→ 打开链接直接在大厅里
    await guest.goto(invite)
    await expect(guest.getByTestId('lobby')).toBeVisible({ timeout: 20000 })

    // 双方点准备 → 自动建链 + 自动传输（不再需要"发送/接收"两个手动按钮）
    await expect(host.getByTestId('lobby-ready')).toHaveText('准备并发送 ROM', { timeout: 20000 })
    await expect(guest.getByTestId('lobby-ready')).toHaveText('准备并接收 ROM', { timeout: 20000 })
    await host.getByTestId('lobby-ready').click()
    await guest.getByTestId('lobby-ready').click()
    await expect(guest.getByTestId('netplay-view')).toBeVisible({ timeout: 40000 })

    // G4：接收方只在内存里 —— 库内不应出现这份指纹
    const stored = await guest.evaluate(
      (sha1) =>
        new Promise<boolean>((resolve) => {
          const request = indexedDB.open('erg-roms')
          request.onsuccess = () => {
            const db = request.result
            if (!db.objectStoreNames.contains('rommeta')) return resolve(false)
            const get = db.transaction('rommeta', 'readonly').objectStore('rommeta').get(sha1)
            get.onsuccess = () => resolve(Boolean(get.result))
            get.onerror = () => resolve(false)
          }
          request.onerror = () => resolve(false)
        }),
      FIXTURE_SHA1,
    )
    expect(stored).toBe(false)

    await expect(host.getByTestId('netplay-view')).toBeVisible({ timeout: 40000 })
  })
})
