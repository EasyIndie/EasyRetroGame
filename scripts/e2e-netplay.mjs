#!/usr/bin/env node
/**
 * 联机"真链路"用例：本机双标签（BroadcastChannel）、真 P2P（WebRTC DataChannel）、
 * 中继降级、以及房主→受邀方的 ROM 直传。
 *
 * 这些用例默认在 `pnpm e2e` 里是 **skip** 的（`ERG_NETPLAY=1` 才跑），因为它们要
 * 真的开 WebSocket 信令和 WebRTC 连接；但只要信令服务在跑（Playwright 的 webServer
 * 会自己拉起），**同一台机器上跑得通**——包括真 WebRTC（host 候选走回环即可）。
 *
 * 所以它们可以进 CI：回答的是"两台设备之间的链路代码还活着吗"，
 * 而不仅仅是"纯函数算得对不对"。
 *
 * 分两次起 playwright：rom-handoff 的 P2P 用例属于 heavy 项目（需要独立串行）。
 */
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const PLAYWRIGHT = resolve(ROOT, 'node_modules/.bin/playwright')

const runs = [
  ['e2e/netplay.spec.ts', '--project=chromium'],
  ['e2e/rom-handoff.spec.ts', '--project=heavy', '--grep', '真 P2P'],
]

let failed = false
for (const [spec, ...args] of runs) {
  console.log(`\n▶ netplay: ${spec} ${args.join(' ')}`)
  const result = spawnSync(PLAYWRIGHT, ['test', spec, ...args], {
    cwd: ROOT,
    stdio: 'inherit',
    // 真链路用例必须真的建链：跳过就等于没测
    env: { ...process.env, ERG_NETPLAY: '1' },
  })
  if (result.status !== 0) failed = true
}

process.exit(failed ? 1 : 0)
