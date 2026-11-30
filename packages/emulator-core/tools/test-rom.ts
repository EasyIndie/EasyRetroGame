/**
 * 最小 NROM 测试 ROM 生成器（mapper 0，16KB PRG + 8KB CHR），纯函数、无宿主依赖。
 *
 * 为什么自己生成：仓库不能包含任何商业 ROM（ADR 0003）。我们需要一个
 * **确定性、无版权争议、行为可预测**的 ROM 来验证内核加载、逐帧推进、存档序列化
 * 与跨平台哈希一致性。
 *
 * 程序行为（每帧一次）：等两个 vblank → forced blank 下把 RAM 里的颜色值写入 $3F00
 * → 恢复渲染 → 主循环每帧 +1 颜色。因此帧帧画面不同，可检出丢帧/重复帧。
 * 注意：渲染开启时写 $2006/$2007 会被 PPU 忽略（表现像"模拟器卡死"）。
 *
 * `battery: true` 时额外声明电池存档（iNES flags6 bit 1），并让程序每帧 `INC $6000`：
 * 这样"从内核侧读出来的 SRAM"与"程序真的写过"可以对照，避免测试只验证了一个空缓冲区。
 */

const PRG_BASE = 0x8000

export interface TestRom {
  name: string
  bytes: number
  sha1: string
  sha256: string
  rom: Uint8Array
}

export interface TestRomOptions {
  /**
   * 生成"带电池存档"的变体：mapper 1（MMC1）+ flags6 bit 1。
   *
   * 为什么不用 NROM：QuickNES 只在对 SRAM 有分页需求的 mapper 里 `enable_sram()`，
   * NROM 的 $6000-$7FFF 根本不映射 —— 会让"写存档"变成静默丢弃，
   * 于是测出来的只是"能读写一块死缓冲区"，而不是"能读写内核的活动内存"。
   * MMC1 常开 SRAM（也是塞尔达/银河战士这类真实电池游戏用的板子），正好覆盖真实路径。
   */
  battery?: boolean
}

/** 生成 ROM 字节（同样的输入永远得到同样的字节）。 */
export function buildTestRom(options: TestRomOptions = {}): Uint8Array {
  const battery = options.battery === true
  const code: number[] = []
  const labels = new Map<string, number>()
  const fixups: Array<{ kind: 'abs' | 'rel'; at: number; name: string }> = []

  const db = (...bytes: number[]) => code.push(...bytes)
  const label = (name: string) => labels.set(name, code.length)
  const jump = (name: string) => {
    code.push(0x4c, 0, 0)
    fixups.push({ kind: 'abs', at: code.length - 2, name })
  }
  const branch = (opcode: number, name: string) => {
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
  if (battery) db(0xee, 0x00, 0x60) // INC $6000（电池存档第 0 字节，用于验证 SRAM 可读写）
  db(0xa9, 0x0a) // LDA #$0A
  db(0x8d, 0x01, 0x20) // STA $2001 (恢复渲染)

  label('wait_loop')
  db(0x2c, 0x02, 0x20) // BIT $2002
  branch(0x10, 'wait_loop')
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

  const prg = new Uint8Array(0x4000)
  prg.set(code, 0)
  const vector = (offset: number, name: string) => {
    const address = PRG_BASE + (labels.get(name) ?? 0)
    prg[offset] = address & 0xff
    prg[offset + 1] = (address >> 8) & 0xff
  }
  vector(0x3ffa, 'nmi')
  vector(0x3ffc, 'main')
  vector(0x3ffe, 'irq')

  const chr = new Uint8Array(0x2000)
  for (let tile = 0; tile < 512; tile += 1) {
    for (let row = 0; row < 8; row += 1) {
      const pattern = (row + tile) % 2 === 0 ? 0b10101010 : 0b01010101
      chr[tile * 16 + row] = pattern
      chr[tile * 16 + row + 8] = pattern
    }
  }

  const header = new Uint8Array(16)
  header.set([0x4e, 0x45, 0x53, 0x1a], 0) // "NES\x1a"
  header[4] = 1 // 1 × 16KB PRG
  header[5] = 1 // 1 × 8KB CHR
  // 电池变体：mapper 低 4 位 = 1（MMC1）+ bit1 = 电池；普通变体：mapper 0、无电池
  header[6] = battery ? 0x12 : 0x00
  header[7] = 0x00 // NES 1.0

  const rom = new Uint8Array(header.byteLength + prg.byteLength + chr.byteLength)
  rom.set(header, 0)
  rom.set(prg, 16)
  rom.set(chr, 16 + prg.byteLength)
  return rom
}
