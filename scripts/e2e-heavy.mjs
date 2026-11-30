#!/usr/bin/env node
/**
 * 重用例（观战 / ROM 直传 / 电池存档）串行执行。
 *
 * 为什么每个 spec **单独起一次 playwright**：
 * 这些用例要多页面 + 真 wasm + 传输，实测在同一个浏览器实例里连跑两条时，
 * 第二条会在 `browser.newContext()` 上卡到超时（本机 macOS 13 + Chromium 的可复现现象）。
 * 每次单独起进程 = 每个 spec 一个干净的浏览器，代价只是几秒启动时间。
 *
 * 失败即退出码非 0，供 `pnpm verify` 判定。
 */
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
/** 直接用本地 bin：不依赖 PATH（`pnpm verify` 与直接 `node scripts/...` 都能跑） */
const PLAYWRIGHT = resolve(ROOT, 'node_modules/.bin/playwright')

const specs = ['e2e/spectate.spec.ts', 'e2e/rom-handoff.spec.ts', 'e2e/sram.spec.ts']
let failed = false

for (const spec of specs) {
  console.log(`\n▶ heavy: ${spec}`)
  const result = spawnSync(PLAYWRIGHT, ['test', spec, '--project=heavy'], {
    cwd: ROOT,
    stdio: 'inherit',
  })
  if (result.status !== 0) failed = true
}

process.exit(failed ? 1 : 0)
