#!/usr/bin/env node
/**
 * 把 AudioWorklet 处理器同步到 web 的 public 目录。
 *
 * 为什么需要同步而不是直接 import：
 *   AudioWorklet 必须加载**原样的 JS 文件**。走打包器时，dev 环境的 SPA fallback 会把
 *   请求返回 index.html（导致 addModule 失败 → 静默无声音），生产构建则会被改写。
 *   把文件放到 public 下是最稳的做法：dev/prod 都是同一个 URL、同一份字节。
 *
 * 用法：node scripts/sync-worklet.mjs [--check]
 *   --check：只校验是否一致（CI / pnpm verify 使用），不一致则失败。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const SOURCE = join(ROOT, 'packages/av/src/audio-worklet.js')
const TARGET_DIR = join(ROOT, 'apps/web/public')
const TARGET = join(TARGET_DIR, 'audio-worklet.js')

const check = process.argv.includes('--check')

if (!existsSync(SOURCE)) {
  console.error(`✗ 缺少源文件：${SOURCE}`)
  process.exit(1)
}

if (check) {
  if (!existsSync(TARGET)) {
    console.error('✗ apps/web/public/audio-worklet.js 不存在（node scripts/sync-worklet.mjs）')
    process.exit(1)
  }
  const same = readFileSync(SOURCE).equals(readFileSync(TARGET))
  if (!same) {
    console.error('✗ audio-worklet.js 与源文件不一致（node scripts/sync-worklet.mjs）')
    process.exit(1)
  }
  console.log('✓ audio-worklet.js 已同步')
  process.exit(0)
}

mkdirSync(TARGET_DIR, { recursive: true })
copyFileSync(SOURCE, TARGET)
console.log('✓ apps/web/public/audio-worklet.js 已更新')
