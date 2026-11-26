#!/usr/bin/env node
/**
 * 最小 NROM 测试 ROM 生成器（mapper 0，16KB PRG + 8KB CHR）。
 *
 * 为什么自己生成：仓库不能包含任何商业 ROM（ADR 0003）。我们需要一个
 * **确定性、无版权争议、行为可预测**的 ROM 来验证内核加载、逐帧推进、存档序列化
 * 与跨平台哈希一致性。
 *
 * 程序行为（每帧一次）：
 *   1. 等两个 vblank；
 *   2. forced blank（$2001=0）下把 RAM 里的颜色值写入调色板 $3F00，再恢复渲染；
 *   3. 主循环：每帧 +1 颜色 → 帧帧画面不同（可检出丢帧/重复帧）。
 * 注意：渲染开启时写 $2006/$2007 会被 PPU 忽略，必须 forced blank —— 否则画面恒定，
 *       看起来像"模拟器卡死"。
 *
 * CLI：pnpm fixtures:build  → fixtures/open/minimal-nrom.nes
 */
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

const PRG_BASE = 0x8000

/** 生成 ROM 字节（纯函数，同样的输入永远得到同样的字节）。 */
export function buildTestRom() {
  const code = []
  const labels = new Map()
  const fixups = []

  const db = (...bytes) => code.push(...bytes)
  const label = (name) => labels.set(name, code.length)
  const jump = (name) => {
    code.push(0x4c, 0, 0)
    fixups.push({ kind: 'abs', at: code.length - 2, name })
  }
  const branch = (opcode, name) => {
    code.push(opcode, 0)
    fixups.push({ kind: 'rel', at: code.length - 1, name })
  }

  db(0x78) // SEI
  db(0xd8) // CLD
  db(0xa2, 0xff) // LDX #$FF
  db(0x9a) // TXS
  db(0xa9, 0x00) // LDA #$00
  db(0x8d, 0x00, 0x20) // STA $2000 (关 NMI)
  db(0x8d, 0x01, 0x20) // STA $2001 (关渲染)

  label('wait_1')
  db(0x2c, 0x02, 0x20) // BIT $2002
  branch(0x10, 'wait_1') // BPL

  label('wait_2')
  db(0x2c, 0x02, 0x20) // BIT $2002
  branch(0x10, 'wait_2') // BPL

  label('main')
  db(0xa9, 0x00) // LDA #$00
  db(0x8d, 0x01, 0x20) // STA $2001 (forced blank)
  db(0xe6, 0x00) // INC $00
  db(0xa9, 0x3f) // LDA #$3F
  db(0x8d, 0x06, 0x20) // STA $2006
  db(0xa9, 0x00) // LDA #$00
  db(0x8d, 0x06, 0x20) // STA $2006
  db(0xa5, 0x00) // LDA $00
  db(0x8d, 0x07, 0x20) // STA $2007
  db(0xa9, 0x0a) // LDA #$0A
  db(0x8d, 0x01, 0x20) // STA $2001 (恢复渲染)

  label('wait_loop')
  db(0x2c, 0x02, 0x20) // BIT $2002
  branch(0x10, 'wait_loop') // BPL
  jump('main')

  label('nmi')
  db(0x40) // RTI
  label('irq')
  db(0x40) // RTI

  for (const fixup of fixups) {
    const target = labels.get(fixup.name)
    if (target === undefined) throw new Error(`unresolved label: ${fixup.name}`)
    if (fixup.kind === 'abs') {
      const address = PRG_BASE + target
      code[fixup.at] = address & 0xff
      code[fixup.at + 1] = (address >> 8) & 0xff
    } else {
      const offset = target - (fixup.at + 1)
      if (offset < -128 || offset > 127) throw new Error(`branch out of range: ${fixup.name}`)
      code[fixup.at] = offset & 0xff
    }
  }
  if (code.length > 0xfffa - PRG_BASE) throw new Error('program too large for NROM')

  const prg = Buffer.alloc(0x4000)
  Buffer.from(code).copy(prg, 0)
  const vector = (offset, name) => prg.writeUInt16LE(PRG_BASE + labels.get(name), offset)
  vector(0x3ffa, 'nmi')
  vector(0x3ffc, 'main')
  vector(0x3ffe, 'irq')

  const chr = Buffer.alloc(0x2000)
  for (let tile = 0; tile < 512; tile += 1) {
    for (let row = 0; row < 8; row += 1) {
      const pattern = (row + tile) % 2 === 0 ? 0b10101010 : 0b01010101
      chr.writeUInt8(pattern, tile * 16 + row)
      chr.writeUInt8(pattern, tile * 16 + row + 8)
    }
  }

  const header = Buffer.alloc(16)
  header.write('NES\x1a', 0, 'latin1')
  header.writeUInt8(1, 4) // 1 × 16KB PRG
  header.writeUInt8(1, 5) // 1 × 8KB CHR
  header.writeUInt8(0x00, 6) // mapper 0 / 水平镜像 / 无 trainer
  header.writeUInt8(0x00, 7) // NES 1.0 / mapper 高 4 位

  return Buffer.concat([header, prg, chr])
}

export function testRomDescriptor() {
  const rom = buildTestRom()
  return {
    name: 'minimal-nrom.nes',
    bytes: rom.byteLength,
    sha1: createHash('sha1').update(rom).digest('hex'),
    sha256: createHash('sha256').update(rom).digest('hex'),
    rom,
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const descriptor = testRomDescriptor()
  const outDir = join(ROOT, 'fixtures/open')
  mkdirSync(outDir, { recursive: true })
  const outPath = join(outDir, descriptor.name)
  writeFileSync(outPath, descriptor.rom)
  console.log(`✓ ${outPath}`)
  console.log(
    `  ${descriptor.bytes} bytes · sha1=${descriptor.sha1} · sha256=${descriptor.sha256.slice(0, 16)}…`,
  )
  console.log('  用途：内核加载 / 逐帧推进 / 存档序列化 / 跨平台确定性哈希')
}
