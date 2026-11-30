#!/usr/bin/env node
/**
 * 界面快照：把关键页面截到 benchmarks/shots/，用于设计评审与视觉回归对比。
 *
 * 为什么放在仓库里：改样式时"我觉得更好看了"不可靠。固定视口 + 固定数据截图，
 * 前后对比才有依据（也可以直接看图评审，不需要跑真机）。
 *
 * 用法：
 *   pnpm dev            # 另开一个终端
 *   pnpm shots          # 输出到 benchmarks/shots/
 */
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../../..')
const OUT = join(ROOT, 'benchmarks/shots')
const BASE = process.env.ERG_URL ?? 'http://127.0.0.1:5173'

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'laptop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844 },
]

mkdirSync(OUT, { recursive: true })

const browser = await chromium.launch({ channel: 'chromium' })
const written = []

for (const viewport of VIEWPORTS) {
  const page = await browser.newPage({ viewport })
  // 固定暗色主题：截图用于前后对比，如果跟随系统（headless 默认亮色）就会来回变。
  // 注意：这段在浏览器里执行，ESLint 的 Node 环境不认识 window/localStorage。
  await page.addInitScript(() => {
    globalThis.localStorage.setItem('erg.theme', 'dark')
    // 开发者模式：截图里要包含指标面板，才能对比"指标长什么样"
    globalThis.localStorage.setItem('erg.devmode', '1')
  })
  const tag = viewport.name

  // 1. 首页（首次使用：只有一个动作）
  await page.goto(`${BASE}/?core=mock`)
  await page.waitForTimeout(500)
  const landing = join(OUT, `${tag}-01-landing.png`)
  await page.screenshot({ path: landing, fullPage: true })
  written.push(landing)

  // 2. 设置面板（单人 / 双人两种形态）
  await page.getByTestId('open-settings-landing').click()
  await page.waitForTimeout(200)
  const settings = join(OUT, `${tag}-02-settings.png`)
  await page.screenshot({ path: settings })
  written.push(settings)

  await page.getByTestId('players-2').click()
  await page.waitForTimeout(150)
  const settings2 = join(OUT, `${tag}-03-settings-2p.png`)
  await page.screenshot({ path: settings2 })
  written.push(settings2)
  await page.getByTestId('input-settings-close').click()

  // 2.5 键位图（视觉化改键界面）；窄屏下键盘图被隐藏，改截"键位摘要"
  await page.getByTestId('open-settings-landing').click()
  await page.waitForTimeout(200)
  const kbmap = join(OUT, `${tag}-02b-keymap.png`)
  const kbTarget = viewport.width <= 720 ? page.getByTestId('key-summary') : page.getByTestId('keyboard-map')
  await kbTarget.screenshot({ path: kbmap })
  written.push(kbmap)
  await page.getByTestId('input-settings-close').click()

  // 2.8 「准备就绪」：单人 / 联机的分叉页
  await page.getByTestId('load-test-rom').click()
  await page.waitForTimeout(300)
  const ready = join(OUT, `${tag}-02c-rom-ready.png`)
  await page.screenshot({ path: ready })
  written.push(ready)
  await page.getByTestId('ready-single').click()
  await page.waitForTimeout(300)

  // 3. 播放中
  await page.getByTestId('start').click()
  await page.waitForTimeout(1800)
  const playing = join(OUT, `${tag}-04-player.png`)
  await page.screenshot({ path: playing })
  written.push(playing)

  // 4. 详细指标展开
  const toggle = page.getByTestId('hud-toggle')
  if ((await toggle.count()) > 0) {
    await toggle.click()
    await page.waitForTimeout(200)
    const detail = join(OUT, `${tag}-05-player-detail.png`)
    await page.screenshot({ path: detail })
    written.push(detail)
    await toggle.click()
  }

  // 5. 暂停覆盖层
  await page.getByTestId('pause').click()
  await page.waitForTimeout(250)
  const paused = join(OUT, `${tag}-06-paused.png`)
  await page.screenshot({ path: paused })
  written.push(paused)

  // 7. 首页（已有 ROM：一行一个「立即游玩」）
  await page.getByTestId('exit').click()
  await page.waitForTimeout(300)
  const homeLibrary = join(OUT, `${tag}-07-home-library.png`)
  await page.screenshot({ path: homeLibrary, fullPage: true })
  written.push(homeLibrary)

  // 8. 联机大厅（用刚才上传的那份 ROM 发起）
  await page.getByTestId('exit').click()
  await page.waitForTimeout(200)
  await page.locator('li[data-testid^="rom-"] [data-testid^="netplay-"]').first().click()
  await page.waitForTimeout(200)
  const lobbyIdle = join(OUT, `${tag}-08-lobby-idle.png`)
  await page.screenshot({ path: lobbyIdle })
  written.push(lobbyIdle)
  await page.getByTestId('lobby-create').click()
  await page.waitForTimeout(600)
  const lobby = join(OUT, `${tag}-09-lobby.png`)
  await page.screenshot({ path: lobby })
  written.push(lobby)

  await page.close()
}

await browser.close()
console.log(`已生成 ${written.length} 张截图 → ${OUT.replace(`${ROOT}/`, '')}`)
for (const file of written) console.log(`  ${file.replace(`${ROOT}/`, '')}`)
