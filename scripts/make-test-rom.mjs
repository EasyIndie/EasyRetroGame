#!/usr/bin/env node
/**
 * 生成"最小 NROM 测试 ROM"（mapper 0，16KB PRG + 8KB CHR）。
 *
 * 为什么自己生成：仓库不能包含任何商业 ROM（ADR 0003）。我们需要一个**确定性、无版权争议、
 * 且行为可预测**的 ROM 来验证内核加载、逐帧运行、存档序列化与跨平台哈希一致性。
 *
 * 程序行为（每帧一次）：
 *   1. 关 NMI / 关渲染，等两个 vblank；
 *   2. 开背景渲染，把 RAM 里的颜色值写入调色板 $3F00；
 *   3. 主循环：每帧 +1 颜色并向 $3F00 写入 → 帧帧画面不同（可检出丢帧/重复帧）。
 * 因此它同时是一个"帧推进探针"：如果模拟器的 vblank 时序错了，颜色变化节奏就会错。
 *
 * 用法：pnpm fixtures:build  → 写出 fixtures/open/minimal-nrom.nes
 */
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

const PRG_BASE = 0x8000
const code = []
const labels = new Map()
const fixups = []

const db = (...bytes) => code.push(...bytes)
const label = (name) => labels.set(name, code.length)
const absolute = (name) => fixups.push({ kind: 'abs', at: code.push(0x4c) - 1, name })
const relative = (opcode, name) => {
  code.push(opcode, 0)
  fixups.push({ kind: 'rel', at: code.length - 1, name })
}

// ---- 程序 ----
db(0x78) // SEI
db(0xd8) // CLD
db(0xa2, 0xff) // LDX #$FF
db(0x9a) // TXS
db(0xa9, 0x00) // LDA #$00
db(0x8d, 0x00, 0x20) // STA $2000  (关 NMI)
db(0x8d, 0x01, 0x20) // STA $2001  (关渲染)

label('wait_vblank_1')
db(0x2c, 0x02, 0x20) // BIT $2002
relative(0x10, 'wait_vblank_1') // BPL

label('wait_vblank_2')
db(0x2c, 0x02, 0x20) // BIT $2002
relative(0x10, 'wait_vblank_2') // BPL

db(0xa9, 0x0a) // LDA #$0A
db(0x8d, 0x01, 0x20) // STA $2001  (开背景渲染)

label('main')
db(0xa9, 0x00) // LDA #$00
db(0x8d, 0x01, 0x20) // STA $2001  (forced blank：安全写入调色板)
db(0xe6, 0x00) // INC $00
db(0xa9, 0x3f) // LDA #$3F
db(0x8d, 0x06, 0x20) // STA $2006
db(0xa9, 0x00) // LDA #$00
db(0x8d, 0x06, 0x20) // STA $2006
db(0xa5, 0x00) // LDA $00
db(0x8d, 0x07, 0x20) // STA $2007
db(0xa9, 0x0a) // LDA #$0A
db(0x8d, 0x01, 0x20) // STA $2001  (恢复渲染)

label('wait_vblank_loop')
db(0x2c, 0x02, 0x20) // BIT $2002
relative(0x10, 'wait_vblank_loop') // BPL
absolute('main') // JMP main

label('nmi')
db(0x40) // RTI
label('irq')
db(0x40) // RTI

// ---- 修复引用 ----
for (const fixup of fixups) {
  const target = labels.get(fixup.name)
  if (target === undefined) throw new Error(`unresolved label: ${fixup.name}`)
  if (fixup.kind === 'abs') {
    const address = PRG_BASE + target
    code[fixup.at + 1] = address & 0xff
    code[fixup.at + 2] = (address >> 8) & 0xff
  } else {
    const offset = target - (fixup.at + 1)
    if (offset < -128 || offset > 127) throw new Error(`branch out of range: ${fixup.name}`)
    code[fixup.at] = offset & 0xff
  }
}
if (code.length > 0xfffa - PRG_BASE) throw new Error('program too large for NROM')

// ---- PRG ROM (16KB) ----
const prg = Buffer.alloc(0x4000)
Buffer.from(code).copy(prg, 0)
const vector = (offset, name) => {
  const address = PRG_BASE + labels.get(name)
  prg.writeUInt16LE(address, offset)
}
vector(0x3ffa, 'nmi') // NMI vector
vector(0x3ffc, 'main') // RESET vector
vector(0x3ffe, 'irq') // IRQ/BRK vector

// ---- CHR ROM (8KB)：确定性棋盘格图案，让画面非空 ----
const chr = Buffer.alloc(0x2000)
for (let tile = 0; tile < 512; tile += 1) {
  for (let row = 0; row < 8; row += 1) {
    const pattern = (row + tile) % 2 === 0 ? 0b10101010 : 0b01010101
    chr.writeUInt8(pattern, tile * 16 + row)
    chr.writeUInt8(pattern, tile * 16 + row + 8)
  }
}

// ---- iNES 头 ----
const header = Buffer.alloc(16)
header.write('NES\x1a', 0, 'latin1')
header.writeUInt8(1, 4) // 1 × 16KB PRG
header.writeUInt8(1, 5) // 1 × 8KB CHR
header.writeUInt8(0x00, 6) // mapper 0, 水平镜像, 无 trainer
header.writeUInt8(0x00, 7) // mapper 0 (高 4 位), NES 1.0

const rom = Buffer.concat([header, prg, chr])
const outDir = join(ROOT, 'fixtures/open')
mkdirSync(outDir, { recursive: true })
const outPath = join(outDir, 'minimal-nrom.nes')
writeFileSync(outPath, rom)

const sha1 = createHash('sha1').update(rom).digest('hex')
const sha256 = createHash('sha256').update(rom).digest('hex')
console.log(`✓ ${outPath}`)
console.log(`  ${rom.byteLength} bytes · sha1=${sha1} · sha256=${sha256.slice(0, 16)}…`)
console.log('  用途：内核加载 / 逐帧推进 / 存档序列化 / 跨平台确定性哈希')
