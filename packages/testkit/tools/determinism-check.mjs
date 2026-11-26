#!/usr/bin/env node
/**
 * 确定性黄金校验（ADR 0002 的地基）。
 *
 * 断言：
 *   1. 同一 ROM + 同一输入脚本，跑 N 帧 **3 次**，帧缓冲哈希 / 音频哈希 / 存档哈希全部逐位相同；
 *   2. 存档可恢复：存 → 跑 3 帧 → 恢复 → 再跑 3 帧，帧缓冲与最终状态必须与"从未存档"的路径一致；
 *   3. 结果与 `golden/` 中的基准一致（除非显式 --update）。
 *
 * 用法：
 *   pnpm determinism            # 与 golden 比对，不一致即失败
 *   pnpm determinism --update   # 重新生成 golden（人类审批后才能提交）
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CoreRunner } from './core-runner.mjs'
import { testRomDescriptor } from '../../../scripts/make-test-rom.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../../..')
const GOLDEN_DIR = join(ROOT, 'golden')

const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 ? argv[index + 1] : fallback
}
const coreId = flag('core', 'quicknes')
const frames = Number(flag('frames', '300'))
const update = argv.includes('--update')

/** 固定输入脚本：15 帧按住 B+右，15 帧松开，循环。只依赖帧号，不依赖时间。 */
export const INPUT_SCRIPT = {
  name: 'b-right-hold-15',
  bitsForFrame(frame) {
    return frame % 30 < 15 ? (1 << 0) | (1 << 7) : 0 // RETRO_DEVICE_ID_JOYPAD_B | RIGHT
  },
}

const rollup = (hashes) => createHash('sha256').update(hashes.join('\n')).digest('hex')

function readManifest() {
  const path = join(ROOT, 'packages/emulator-core/cores/manifest.json')
  if (!existsSync(path)) throw new Error('缺少 cores/manifest.json，先执行 pnpm cores:build')
  return JSON.parse(readFileSync(path, 'utf8'))
}

/** 跑一次完整脚本，返回所有可比较的摘要。 */
async function runOnce(coreBuildId) {
  const audioHash = createHash('sha256')
  const runner = await CoreRunner.load({ coreId, buildId: coreBuildId })
  runner.onAudio = (chunk) => audioHash.update(chunk)

  const av = runner.loadRom(testRomDescriptor().rom)
  const frameHashes = []
  for (let frame = 0; frame < frames; frame += 1) {
    runner.setInput(0, INPUT_SCRIPT.bitsForFrame(frame))
    frameHashes.push(runner.runFrame())
  }
  const state = runner.serialize()

  // --- 存档恢复一致性 ---
  const restoredHashes = []
  for (let step = 0; step < 3; step += 1) {
    runner.setInput(0, INPUT_SCRIPT.bitsForFrame(frames + step))
    restoredHashes.push(runner.runFrame())
  }
  const stateAfterAhead = runner.serialize()

  runner.deserialize(state)
  const replayHashes = []
  for (let step = 0; step < 3; step += 1) {
    runner.setInput(0, INPUT_SCRIPT.bitsForFrame(frames + step))
    replayHashes.push(runner.runFrame())
  }
  const stateAfterReplay = runner.serialize()

  const result = {
    frames,
    av: { width: av.baseWidth, height: av.baseHeight, fps: av.fps, sampleRate: av.sampleRate },
    frameBufferHash: rollup(frameHashes),
    audioHash: audioHash.digest('hex'),
    audioBytes: runner.audioChunkBytes,
    stateHash: createHash('sha256').update(state).digest('hex'),
    stateBytes: state.byteLength,
    uniqueFrames: new Set(frameHashes).size,
    restore: {
      frameHashesEqual: restoredHashes.join() === replayHashes.join(),
      stateEqual: Buffer.compare(Buffer.from(stateAfterAhead), Buffer.from(stateAfterReplay)) === 0,
      stateHashAfterReplay: createHash('sha256').update(stateAfterReplay).digest('hex'),
    },
  }

  runner.destroy()
  return result
}

const manifest = readManifest()
const core = manifest.cores[coreId]
if (!core) throw new Error(`manifest 中没有 ${coreId}，先执行 pnpm cores:build ${coreId}`)

const rom = testRomDescriptor()
const goldenPath = join(GOLDEN_DIR, `${coreId}-${core.buildId}-${rom.name.replace(/\.nes$/, '')}.json`)

console.log(`▶ determinism · ${core.label} buildId=${core.buildId} · ${rom.name}`)
console.log(`  frames=${frames} · input=${INPUT_SCRIPT.name} · romSha256=${rom.sha256.slice(0, 16)}…`)

const runs = []
for (let index = 0; index < 3; index += 1) runs.push(await runOnce(core.buildId))

const [a, b, c] = runs
const same = (key) => a[key] === b[key] && b[key] === c[key]
const checks = [
  ['帧缓冲哈希 3 次一致', same('frameBufferHash')],
  ['音频哈希 3 次一致', same('audioHash')],
  ['存档哈希 3 次一致', same('stateHash')],
  ['存档恢复：帧序列一致', a.restore.frameHashesEqual],
  ['存档恢复：后续状态一致', a.restore.stateEqual],
  ['画面确实在变化（uniqueFrames > 1）', a.uniqueFrames > 1],
]

const golden = {
  core: coreId,
  coreBuildId: core.buildId,
  coreCommit: core.upstream.commit,
  emsdkVersion: manifest.emsdkVersion,
  rom: { name: rom.name, sha256: rom.sha256, bytes: rom.bytes },
  inputScript: INPUT_SCRIPT.name,
  result: {
    frames: a.frames,
    av: a.av,
    frameBufferHash: a.frameBufferHash,
    audioHash: a.audioHash,
    audioBytes: a.audioBytes,
    stateHash: a.stateHash,
    stateBytes: a.stateBytes,
    uniqueFrames: a.uniqueFrames,
  },
}

let failed = false
for (const [label, ok] of checks) {
  console.log(`  ${ok ? '✓' : '✗'} ${label}`)
  if (!ok) failed = true
}

if (update) {
  mkdirSync(GOLDEN_DIR, { recursive: true })
  writeFileSync(goldenPath, `${JSON.stringify(golden, null, 2)}\n`)
  console.log(`  ✓ golden 已写入 ${goldenPath}`)
} else if (!existsSync(goldenPath)) {
  console.log(`  ✗ 缺少 golden：${goldenPath}（用 pnpm determinism --update 生成）`)
  failed = true
} else {
  const expected = JSON.parse(readFileSync(goldenPath, 'utf8'))
  const mismatched = []
  for (const key of Object.keys(golden.result)) {
    const actual = JSON.stringify(golden.result[key])
    const want = JSON.stringify(expected.result?.[key])
    if (actual !== want) mismatched.push(`${key}\n      golden: ${want}\n      actual: ${actual}`)
  }
  if (expected.coreBuildId !== golden.coreBuildId) mismatched.push('coreBuildId')
  if (expected.rom?.sha256 !== rom.sha256) mismatched.push('rom.sha256')
  if (mismatched.length > 0) {
    console.log('  ✗ 与 golden 不一致：')
    for (const item of mismatched) console.log(`    - ${item}`)
    failed = true
  } else {
    console.log(`  ✓ 与 golden 一致（${goldenPath.replace(`${ROOT}/`, '')}）`)
  }
}

console.log(`\n  frameBuffer=${golden.result.frameBufferHash.slice(0, 16)}…`)
console.log(`  audio      =${golden.result.audioHash.slice(0, 16)}…`)
console.log(`  state      =${golden.result.stateHash.slice(0, 16)}… (${golden.result.stateBytes}B)`)
console.log(`  uniqueFrames=${golden.result.uniqueFrames}/${golden.result.frames}`)
console.log(failed ? '\ndeterminism FAILED\n' : '\ndeterminism OK\n')
process.exit(failed ? 1 : 0)
