import { describe, expect, it } from 'vitest'
import {
  type Emulator,
  type EmulatorOptions,
  EmulatorLoadError,
  EmulatorStateError,
  PixelFormat,
  bytesPerPixel,
  frameRows,
} from '../src/contract.ts'
import { createMockEmulator } from '../src/mock.ts'
import { loadCoreFromDisk } from '../src/node.ts'
import { TEST_ROM, buildTestRom } from './helpers/test-rom.ts'

/** 带电池存档的 ROM（MMC1 + flags6 bit 1），并且程序每帧会 `INC $6000` */
const BATTERY_ROM = buildTestRom({ battery: true })

/**
 * 同一套契约用例，对 mock 与真实 wasm 双向验证。
 * 只在其中一个实现里成立的行为，就是契约漏洞。
 */
const implementations: Array<{ label: string; create(options?: EmulatorOptions): Promise<Emulator> }> = [
  { label: 'mock', create: async (options) => createMockEmulator(options) },
  {
    label: 'wasm(quicknes)',
    create: async (options) => (await loadCoreFromDisk({ coreId: 'quicknes', ...options })).emulator,
  },
]

for (const implementation of implementations) {
  describe(`emulator contract · ${implementation.label}`, () => {
    it('未 loadRom 时推进帧应报错', async () => {
      const emulator = await implementation.create()
      expect(() => emulator.runFrame()).toThrow(EmulatorStateError)
    })

    it('loadRom 返回合理的视频/音频参数', async () => {
      const emulator = await implementation.create()
      const av = emulator.loadRom(TEST_ROM)
      expect(av.width).toBeGreaterThan(0)
      expect(av.height).toBeGreaterThan(0)
      expect(av.fps).toBeGreaterThan(50)
      expect(av.fps).toBeLessThan(70)
      expect(av.sampleRate).toBeGreaterThanOrEqual(22050)
      expect([PixelFormat.RGB1555, PixelFormat.XRGB8888, PixelFormat.RGB565]).toContain(av.pixelFormat)
      expect(emulator.avInfo.width).toBe(av.width)
      emulator.destroy()
    })

    it('没有电池的卡带：SRAM 容量为 0，写入必须被拒绝（不能悄悄丢掉存档）', async () => {
      const emulator = await implementation.create()
      emulator.loadRom(TEST_ROM)
      expect(emulator.sramSize).toBe(0)
      expect(emulator.readSram()).toHaveLength(0)
      expect(() => emulator.writeSram(new Uint8Array(0))).toThrow(EmulatorStateError)
      emulator.destroy()
    })

    it('有电池的卡带：SRAM 可读、可写、且与内核侧内存是同一块（不是空壳）', async () => {
      const emulator = await implementation.create()
      emulator.loadRom(BATTERY_ROM)
      expect(emulator.sramSize).toBeGreaterThan(0)

      // 程序每帧 INC $6000：先清零（真内核刚载入时 SRAM 是未初始化的 0xFF，
      // 直接比较会因为回绕而失效），再跑几帧 —— 读回来的 SRAM 必须真的变了。
      // 这条断言的价值在于排除"返回一块新分配的零缓冲区"这种假实现。
      emulator.writeSram(new Uint8Array(emulator.sramSize))
      const before = emulator.readSram()
      expect(before[0]).toBe(0)
      for (let index = 0; index < 8; index += 1) emulator.runFrame()
      const after = emulator.readSram()
      expect(after[0]).toBeGreaterThan(0)

      // 写入 → 读回一致（上层持久化就是靠这条路径）
      const payload = after.map((_, index) => (index * 7 + 3) & 0xff)
      emulator.writeSram(Uint8Array.from(payload))
      expect([...emulator.readSram()]).toEqual([...payload])

      // 长度不符必须报错，而不是按最短长度悄悄写一半
      expect(() => emulator.writeSram(new Uint8Array(3))).toThrow(EmulatorStateError)
      emulator.destroy()
    })

    it('非法 ROM 头应抛 EmulatorLoadError', async () => {
      const emulator = await implementation.create()
      expect(() => emulator.loadRom(new Uint8Array(32))).toThrow(EmulatorLoadError)
      emulator.destroy()
    })

    it('runFrame 返回与 avInfo 匹配、逐行可读的帧', async () => {
      const emulator = await implementation.create()
      const av = emulator.loadRom(TEST_ROM)
      const frame = emulator.runFrame()
      expect(frame.width).toBe(av.width)
      expect(frame.height).toBe(av.height)
      expect(frame.format).toBe(av.pixelFormat)
      expect(frame.pitch).toBeGreaterThanOrEqual(frame.width * bytesPerPixel(frame.format))
      const rows = [...frameRows(frame)]
      expect(rows).toHaveLength(frame.height)
      expect(rows[0]?.byteLength).toBe(frame.width * bytesPerPixel(frame.format))
      emulator.destroy()
    })

    it('相同输入序列产生相同帧内容（确定性）', async () => {
      const emulator = await implementation.create()
      emulator.loadRom(TEST_ROM)
      const run = (): string[] => {
        const frames: string[] = []
        for (let frame = 0; frame < 10; frame += 1) {
          emulator.setInput(0, frame < 5 ? 1 : 0)
          frames.push(Buffer.from(emulator.copyFrame()).toString('base64'))
        }
        return frames
      }
      const first = run()
      emulator.reset()
      expect(run()).toEqual(first)
      emulator.destroy()
    })

    it('画面随帧变化（不是卡死的静态帧）', async () => {
      const emulator = await implementation.create()
      emulator.loadRom(TEST_ROM)
      const frames = new Set<string>()
      for (let frame = 0; frame < 60; frame += 1) {
        emulator.runFrame()
        frames.add(Buffer.from(emulator.copyFrame()).toString('base64'))
      }
      expect(frames.size).toBeGreaterThan(1)
      emulator.destroy()
    })

    it('存档可序列化并恢复（帧序列一致）', async () => {
      const emulator = await implementation.create()
      emulator.loadRom(TEST_ROM)
      for (let frame = 0; frame < 20; frame += 1) emulator.runFrame()

      expect(emulator.stateSize).toBeGreaterThan(0)
      const state = emulator.serialize()
      expect(state.byteLength).toBe(emulator.stateSize)

      const ahead: string[] = []
      for (let frame = 0; frame < 5; frame += 1) {
        emulator.runFrame()
        ahead.push(Buffer.from(emulator.copyFrame()).toString('base64'))
      }

      emulator.deserialize(state)
      const replay: string[] = []
      for (let frame = 0; frame < 5; frame += 1) {
        emulator.runFrame()
        replay.push(Buffer.from(emulator.copyFrame()).toString('base64'))
      }
      expect(replay).toEqual(ahead)
      emulator.destroy()
    })

    it('音频回调按帧产出样本', async () => {
      let samples = 0
      const emulator = await implementation.create({ onAudio: (chunk) => (samples += chunk.length) })
      emulator.loadRom(TEST_ROM)
      for (let frame = 0; frame < 10; frame += 1) emulator.runFrame()
      expect(samples).toBeGreaterThan(0)
      emulator.destroy()
    })

    it('destroy 后不再接受推进', async () => {
      const emulator = await implementation.create()
      emulator.loadRom(TEST_ROM)
      emulator.runFrame()
      emulator.destroy()
      expect(() => emulator.runFrame()).toThrow()
    })
  })
}
