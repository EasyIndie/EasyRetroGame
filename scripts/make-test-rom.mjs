#!/usr/bin/env node
/**
 * 写出最小 NROM 测试 ROM（无版权争议，可复现生成）。
 * 生成逻辑在 packages/emulator-core/tools/test-rom.ts，测试与 CI 直接复用同一函数。
 *
 * 用法：pnpm fixtures:build  → fixtures/open/minimal-nrom.nes
 */
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildTestRom } from '../packages/emulator-core/tools/test-rom.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

const rom = buildTestRom()
const outDir = join(ROOT, 'fixtures/open')
mkdirSync(outDir, { recursive: true })
const outPath = join(outDir, 'minimal-nrom.nes')
writeFileSync(outPath, rom)

const sha1 = createHash('sha1').update(rom).digest('hex')
const sha256 = createHash('sha256').update(rom).digest('hex')
console.log(`✓ ${outPath}`)
console.log(`  ${rom.byteLength} bytes · sha1=${sha1} · sha256=${sha256.slice(0, 16)}…`)
console.log('  用途：内核加载 / 逐帧推进 / 存档序列化 / 跨平台确定性哈希')
