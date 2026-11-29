#!/usr/bin/env node
/**
 * 确定性黄金校验（ADR 0002 的地基），只依赖 `@erg/emulator-core` 的契约，不碰 libretro ABI。
 *
 * 断言：
 *   1. 同一 ROM + 同一输入脚本跑 N 帧 **3 次**，帧缓冲 / 音频 / 存档哈希全部逐位一致；
 *   2. 存档可恢复：存 → 跑 3 帧 → 恢复 → 再跑 3 帧，帧序列与最终状态必须一致；
 *   3. 结果与 `golden/` 基准一致（除非显式 --update）。
 *
 * 覆盖两款 ROM：
 *   1. `minimal-nrom`：我们自己生成的最小 ROM（保证"内核本身"确定）；
 *   2. 内置游戏 `Super Tilt Bro`：真实商业级复杂度 + 自定义 mapper 682，
 *      证明"联机时两个人跑同一份 ROM 会逐帧对齐"这件事对**真的游戏**成立。
 *
 * 用法：pnpm determinism [--update] [--frames N] [--core quicknes]
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { frameRows } from '@erg/emulator-core'
import { loadCoreFromDisk, readManifest } from '@erg/emulator-core/node'
import { buildTestRom } from '@erg/emulator-core/tools/test-rom'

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
const INPUT_SCRIPT = {
  name: 'b-right-hold-15',
  bitsForFrame(frame) {
    return frame % 30 < 15 ? (1 << 0) | (1 << 7) : 0 // JOYPAD_B | JOYPAD_RIGHT
  },
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const rollup = (hexes) => sha256(hexes.join('\n'))

async function runOnce(rom) {
  const audioHash = createHash('sha256')
  let audioBytes = 0
  const { emulator, buildId } = await loadCoreFromDisk({
    coreId,
    onAudio: (chunk) => {
      const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      audioBytes += bytes.byteLength
      audioHash.update(bytes)
    },
  })

  const av = emulator.loadRom(rom)
  const frameHashes = []
  for (let frame = 0; frame < frames; frame += 1) {
    emulator.setInput(0, INPUT_SCRIPT.bitsForFrame(frame))
    const ref = emulator.runFrame()
    const hash = createHash('sha256')
    for (const row of frameRows(ref)) hash.update(row)
    frameHashes.push(hash.digest('hex'))
  }

  const state = emulator.serialize()

  // 存档恢复一致性：向前跑 3 帧 vs 恢复后重跑 3 帧
  const ahead = []
  for (let step = 0; step < 3; step += 1) {
    emulator.setInput(0, INPUT_SCRIPT.bitsForFrame(frames + step))
    const ref = emulator.runFrame()
    const hash = createHash('sha256')
    for (const row of frameRows(ref)) hash.update(row)
    ahead.push(hash.digest('hex'))
  }
  const stateAfterAhead = emulator.serialize()

  emulator.deserialize(state)
  const replay = []
  for (let step = 0; step < 3; step += 1) {
    emulator.setInput(0, INPUT_SCRIPT.bitsForFrame(frames + step))
    const ref = emulator.runFrame()
    const hash = createHash('sha256')
    for (const row of frameRows(ref)) hash.update(row)
    replay.push(hash.digest('hex'))
  }
  const stateAfterReplay = emulator.serialize()
  emulator.destroy()

  return {
    buildId,
    result: {
      frames,
      av: { width: av.width, height: av.height, fps: av.fps, sampleRate: av.sampleRate },
      frameBufferHash: rollup(frameHashes),
      audioHash: audioHash.digest('hex'),
      audioBytes,
      stateHash: sha256(state),
      stateBytes: state.byteLength,
      uniqueFrames: new Set(frameHashes).size,
    },
    restore: {
      framesEqual: ahead.join() === replay.join(),
      stateEqual: Buffer.compare(Buffer.from(stateAfterAhead), Buffer.from(stateAfterReplay)) === 0,
    },
  }
}

const manifest = readManifest()
const core = manifest.cores[coreId]
if (!core) throw new Error(`manifest 中没有 ${coreId}，先执行 pnpm cores:build ${coreId}`)

/** 被测 ROM 列表：名字 + 字节（golden 文件名用它做后缀） */
const ROM_SET = [
  { slug: 'minimal-nrom', name: 'minimal-nrom.nes', bytes: buildTestRom() },
  {
    slug: 'super-tilt-bro',
    name: 'super-tilt-bro.nes',
    bytes: new Uint8Array(readFileSync(join(ROOT, 'apps/web/public/games/super-tilt-bro.nes'))),
  },
]

let failed = false

for (const rom of ROM_SET) {
  const romSha256 = sha256(rom.bytes)
  const goldenPath = join(GOLDEN_DIR, `${coreId}-${core.buildId}-${rom.slug}.json`)

  console.log(`\n▶ determinism · ${core.label} buildId=${core.buildId} · ${rom.name}`)
  console.log(`  frames=${frames} · input=${INPUT_SCRIPT.name} · romSha256=${romSha256.slice(0, 16)}…`)

  const runs = [await runOnce(rom.bytes), await runOnce(rom.bytes), await runOnce(rom.bytes)]
  const [a, b, c] = runs
  const same = (key) => a.result[key] === b.result[key] && b.result[key] === c.result[key]

  const checks = [
    ['帧缓冲哈希 3 次一致', same('frameBufferHash')],
    ['音频哈希 3 次一致', same('audioHash')],
    ['存档哈希 3 次一致', same('stateHash')],
    ['存档恢复：帧序列一致', a.restore.framesEqual],
    ['存档恢复：后续状态一致', a.restore.stateEqual],
    ['画面确实在变化', a.result.uniqueFrames > 1],
  ]

  const golden = {
    core: coreId,
    coreBuildId: core.buildId,
    coreCommit: core.upstream.commit,
    emsdkVersion: manifest.emsdkVersion,
    rom: { name: rom.name, sha256: romSha256, bytes: rom.bytes.byteLength },
    inputScript: INPUT_SCRIPT.name,
    result: a.result,
  }

  for (const [label, ok] of checks) {
    console.log(`  ${ok ? '✓' : '✗'} ${label}`)
    if (!ok) failed = true
  }

  if (update) {
    mkdirSync(GOLDEN_DIR, { recursive: true })
    writeFileSync(goldenPath, `${JSON.stringify(golden, null, 2)}\n`)
    console.log(`  ✓ golden 已写入 ${goldenPath.replace(`${ROOT}/`, '')}`)
  } else if (!existsSync(goldenPath)) {
    console.log(`  ✗ 缺少 golden：${goldenPath.replace(`${ROOT}/`, '')}（用 pnpm determinism --update 生成）`)
    failed = true
  } else {
    const expected = JSON.parse(readFileSync(goldenPath, 'utf8'))
    const mismatched = []
    for (const key of Object.keys(golden.result)) {
      const actual = JSON.stringify(golden.result[key])
      const want = JSON.stringify(expected.result?.[key])
      if (actual !== want) mismatched.push(`${key}: golden=${want} actual=${actual}`)
    }
    if (expected.coreBuildId !== golden.coreBuildId) mismatched.push('coreBuildId 不同（内核被替换或重编过）')
    if (expected.rom?.sha256 !== romSha256) mismatched.push('rom.sha256 不同（ROM 被改动）')
    if (mismatched.length > 0) {
      console.log('  ✗ 与 golden 不一致：')
      for (const item of mismatched) console.log(`    - ${item}`)
      failed = true
    } else {
      console.log(`  ✓ 与 golden 一致（${goldenPath.replace(`${ROOT}/`, '')}）`)
    }
  }

  console.log(`  frameBuffer=${golden.result.frameBufferHash.slice(0, 16)}…`)
  console.log(`  audio      =${golden.result.audioHash.slice(0, 16)}…`)
  console.log(`  state      =${golden.result.stateHash.slice(0, 16)}… (${golden.result.stateBytes}B)`)
  console.log(`  uniqueFrames=${golden.result.uniqueFrames}/${golden.result.frames}`)
}

console.log(failed ? '\ndeterminism FAILED\n' : '\ndeterminism OK\n')
process.exit(failed ? 1 : 0)
