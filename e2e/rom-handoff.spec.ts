import { expect, test } from '@playwright/test'
import { FIXTURE_ROM, FIXTURE_SHA1 } from './helpers.ts'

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
test('@smoke ROM 直传：房主显式同意后传过去，受邀方不用准备文件就能开局（本机广播）', async ({ browser }) => {
  // 两个页面 + 删 IndexedDB + 传输：并行跑套件时要留足时间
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
        request.onblocked = () => resolve()
      }),
    FIXTURE_SHA1,
  )

  await guest.goto(`${invite}&core=mock&transport=broadcast`)
  await expect(guest.getByTestId('join-request-rom')).toBeVisible({ timeout: 20000 })
  await guest.getByTestId('join-request-rom').click()
  await expect(guest.getByTestId('lobby')).toBeVisible({ timeout: 20000 })

  // 未勾选同意时按钮禁用（G3：必须显式同意，不做诱导）
  const send = host.getByTestId('handoff-send')
  await expect(send).toBeVisible({ timeout: 20000 })
  await expect(send).toBeDisabled()
  await host.getByTestId('handoff-consent').check()
  await expect(send).toBeEnabled()
  await send.click()

  await guest.getByTestId('handoff-receive').click()
  await expect(guest.getByTestId('handoff-done')).toBeVisible({ timeout: 30000 })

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

  // 收到之后流程与普通联机完全一致
  await host.getByTestId('lobby-ready').click()
  await guest.getByTestId('lobby-ready').click()
  await expect(host.getByTestId('netplay-view')).toBeVisible({ timeout: 30000 })
  await expect(guest.getByTestId('netplay-view')).toBeVisible({ timeout: 30000 })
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

    // 受邀方：全新设备（库是空的）→ 加入页里选"让房主发给我"
    await guest.goto(invite)
    await expect(guest.getByTestId('join-request-rom')).toBeVisible()
    await guest.getByTestId('join-request-rom').click()
    await expect(guest.getByTestId('lobby')).toBeVisible({ timeout: 20000 })

    // 房主看到发送入口：**未勾选同意时按钮是禁用的**（G3）
    const send = host.getByTestId('handoff-send')
    await expect(send).toBeVisible({ timeout: 20000 })
    await expect(send).toBeDisabled()
    await host.getByTestId('handoff-consent').check()
    await expect(send).toBeEnabled()
    await send.click()

    await guest.getByTestId('handoff-receive').click()
    await expect(guest.getByTestId('handoff-done')).toBeVisible({ timeout: 40000 })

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

    // 收到之后流程与普通联机完全一致
    await host.getByTestId('lobby-ready').click()
    await guest.getByTestId('lobby-ready').click()
    await expect(host.getByTestId('netplay-view')).toBeVisible({ timeout: 30000 })
    await expect(guest.getByTestId('netplay-view')).toBeVisible({ timeout: 30000 })
  })
})
