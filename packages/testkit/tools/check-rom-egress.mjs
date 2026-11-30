#!/usr/bin/env node
/**
 * 法务安全门禁：**服务器永远碰不到 ROM 的任何一段字节**（ADR 0003 G1）。
 *
 * 2026-11 起产品允许"房主 → 受邀方"的 P2P 直传（ADR 0003 第五次决议），
 * 所以规则从"任何出站都不许有 ROM"收窄成"**服务端（/signal、中继）不许有 ROM**"：
 *   - 本脚本跑的场景（单人 + 建房 + 准备）里不存在直传，因此
 *     "所有出站流量零 ROM 字节"依然成立，强度和原来一样；
 *   - 直传路径由 `packages/netplay/test/rom-handoff.test.ts` 与 e2e 覆盖，
 *     并且它只走 DataChannel/广播 —— 中继模式在代码里直接禁用（G2）。
 *
 * 简而言之：这条门禁守的是"我们不转发、不存储用户 ROM"这个可审计事实。
 *
 * 为什么要有这一步：ADR 0003 说"ROM 永不离开设备"，这是整个产品唯一站得住的法律立场。
 * 之前这句话只有文档和人工 review 撑着 —— 有人给遥测加个 `payload`、给错误上报加个
 * `romPreview`、或者把 ROM 塞进 WebRTC 数据通道，测试全绿，法律基础却没了。
 * 这里用真实浏览器跑一遍"单人 + 联机大厅"，把**所有出站字节**抓下来，
 * 逐段比对 ROM 内容；出现任意 32 字节窗口即判定失败。
 *
 * 注意区分两件允许的事：
 *   - ROM 的 **SHA-1 指纹**（40 个十六进制字符）可以发，联机要靠它校验一致性；
 *   - ROM 的**内容**不行，一个字节都不行。
 *
 * 用法：
 *   node packages/testkit/tools/check-rom-egress.mjs          # 自动 build + 起单进程服务 + 断言
 *   ERG_SKIP_BUILD=1 node ...                                 # 复用现有 dist
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../../..')
const PORT = Number(process.env.ERG_EGRESS_PORT ?? 4181)
const ROM_PATH = join(ROOT, 'fixtures/open/minimal-nrom.nes')
/** 比对窗口：32 字节。再短容易撞出假阳性（协议里本来就有大量 ASCII/零字节），再长会漏掉"只泄漏一段" */
const WINDOW = 32

if (!process.env.ERG_SKIP_BUILD) {
  execFileSync('pnpm', ['--filter', '@erg/web', 'build'], { cwd: ROOT, stdio: 'inherit' })
}

const rom = new Uint8Array(readFileSync(ROM_PATH))
if (rom.byteLength < WINDOW * 2) {
  console.error('测试 ROM 太小，无法做窗口比对')
  process.exit(1)
}

const server = spawn(process.execPath, [join(ROOT, 'apps/server/src/main.ts')], {
  cwd: ROOT,
  stdio: 'ignore',
  detached: true,
  env: { ...process.env, ERG_PORT: String(PORT) },
})
server.unref()

const base = `https://127.0.0.1:${PORT}`
const failures = []
const checks = []
const record = (name, ok, detail) => {
  checks.push({ name, ok, detail })
  if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ''}`)
}

/** 出站载荷统一成 Buffer，便于做字节窗口比对 */
const outbound = []
let outboundBytes = 0
const addOutbound = (label, data) => {
  const buffer =
    typeof data === 'string'
      ? Buffer.from(data, 'utf8')
      : Buffer.from(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength ?? data.length)
  if (buffer.byteLength === 0) return
  outboundBytes += buffer.byteLength
  outbound.push({ label, buffer })
}

const browser = await chromium.launch({ channel: 'chromium' })
try {
  // 等 HTTPS 服务就绪（自签证书，用 TCP 探活即可）
  const net = await import('node:net')
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const ok = await new Promise((done) => {
      const socket = net.connect({ port: PORT, host: '127.0.0.1' }, () => {
        socket.end()
        done(true)
      })
      socket.on('error', () => done(false))
    })
    if (ok) break
    await new Promise((done) => setTimeout(done, 250))
  }

  const context = await browser.newContext({ ignoreHTTPSErrors: true })
  const page = await context.newPage()

  // 1) 所有 HTTP 出站（含 POST body / beacon）
  context.on('request', (request) => {
    const body = request.postDataBuffer()
    if (body) addOutbound(`request:${request.method()} ${request.url()}`, body)
    // URL 本身也算出站（有人会把内容塞进 query）
    addOutbound(`url:${request.url()}`, Buffer.from(request.url(), 'utf8'))
  })
  // 2) 所有 WebSocket 发送帧（联机信令 / 中继 / 未来的任何通道）
  page.on('websocket', (socket) => {
    addOutbound(`ws-url:${socket.url()}`, Buffer.from(socket.url(), 'utf8'))
    socket.on('framesent', (frame) => addOutbound('ws-sent', frame.payload))
  })

  await page.goto(`${base}/?dev=0`)
  await page.waitForTimeout(600)

  // 单人：上传 ROM → 开始 → 跑一会儿（这段最容易有人偷偷把"调试数据"发出去）
  await page.setInputFiles('[data-testid=rom-input]', ROM_PATH)
  await page.waitForTimeout(400)
  await page.getByTestId('ready-single').click()
  await page.waitForTimeout(500)
  await page.getByTestId('start').click()
  await page.waitForTimeout(1500)
  await page.getByTestId('pause').click()
  await page.waitForTimeout(300)

  // 联机：建房（信令 WebSocket 开始发消息）。这一步必须真的走通，
  // 否则"没采到什么"会被误读成"很干净" —— 所以用显式等待，走不通就失败。
  await page.getByTestId('exit').click()
  await page.getByTestId('rom-list').waitFor({ timeout: 15_000 })
  // 用**刚上传的那份 ROM** 建房（`landing-netplay` 是「我的 ROM」第一行的邀请按钮），
  // 这样握手里出现的指纹就是被测 ROM 的指纹，比对才有意义
  const netplayButton = page.getByTestId('landing-netplay')
  await netplayButton.waitFor({ timeout: 15_000 })
  await netplayButton.click()
  const create = page.getByTestId('lobby-create')
  await create.waitFor({ timeout: 15_000 })
  await create.click()
  await page.getByTestId('lobby').waitFor({ timeout: 20_000 })
  await page.waitForTimeout(1500)

  const wsPayloads = outbound.filter(({ label }) => label.startsWith('ws-'))
  record('出站流量已采集（>0 字节，说明钩子有效）', outboundBytes > 0, `${outboundBytes} bytes`)
  record('信令通道真的建立了（否则这条门禁什么都没测）', wsPayloads.length > 0, `${wsPayloads.length} 帧`)

  // 逐窗口比对 ROM 内容（滑动步长 8：既够密，又不会把 24KB 的 ROM 变成 O(n·m) 的大开销）
  const findLeak = (buffer) => {
    if (buffer.byteLength < WINDOW) return null
    for (let offset = 0; offset + WINDOW <= rom.byteLength; offset += 8) {
      const needle = Buffer.from(rom.subarray(offset, offset + WINDOW))
      if (buffer.includes(needle)) return offset
    }
    return null
  }

  // 自检：塞一段 ROM 给检测器，必须命中。
  // 否则"0 泄漏"可能只是检测器写错了 —— 那种门禁比没有更危险（给人虚假的安全感）。
  const selfCheck = findLeak(Buffer.concat([Buffer.from('prefix'), Buffer.from(rom.subarray(0, WINDOW))]))
  record('检测器自检：故意塞入 ROM 字节会被判定为泄漏', selfCheck === 0)

  const leaks = []
  for (const { label, buffer } of outbound) {
    const offset = findLeak(buffer)
    if (offset !== null) leaks.push(`${label} 含 ROM 偏移 ${offset} 起的 ${WINDOW} 字节`)
    if (leaks.length >= 3) break
  }

  record('出站流量不含 ROM 内容（任意 32 字节窗口）', leaks.length === 0, leaks.join(' / '))
  record(
    '出站总量在合理范围（< 64KB，没有偷偷上传大块数据）',
    outboundBytes < 64 * 1024,
    `${outboundBytes} bytes`,
  )

  // 指纹是允许出站的（联机靠它校验双方一致）—— 断言"发的是指纹，不是内容"
  const sha1 = execFileSync('shasum', ['-a', '1', ROM_PATH], { encoding: 'utf8' }).split(' ')[0]
  const sendsFingerprint = wsPayloads.some(({ buffer }) => buffer.includes(Buffer.from(sha1, 'utf8')))
  record('联机握手发的是指纹（SHA-1），不是 ROM 内容', sendsFingerprint, sha1)

  await context.close()
} finally {
  await browser.close()
  try {
    process.kill(-server.pid, 'SIGTERM')
  } catch {
    // 已经退出
  }
}

for (const check of checks) {
  console.log(`  ${check.ok ? '✓' : '✗'} ${check.name}${check.detail ? ` (${check.detail})` : ''}`)
}

if (failures.length > 0) {
  console.error(`\nROM 出站门禁失败（${failures.length} 项）：\n  - ${failures.join('\n  - ')}`)
  process.exit(1)
}
if (!existsSync(join(ROOT, 'apps/web/dist/index.html'))) process.exit(1)
console.log(
  `\nROM 出站门禁通过（${checks.length} 项，共检查 ${outbound.length} 条出站载荷 / ${outboundBytes} 字节）`,
)
