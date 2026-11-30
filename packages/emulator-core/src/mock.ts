/**
 * Mock 内核：纯 JS、确定性、无 wasm 依赖。
 *
 * 用途：
 *   - 在没有内核制品的环境（如刚 clone 未构建）跑通上层逻辑与 UI；
 *   - 作为契约测试的"对照组"，防止契约被真实实现悄悄改写。
 *
 * 行为刻意接近真实 NES：256×224（横向 overscan 打开，与 QuickNES 配置一致）、60fps、48kHz、每帧 800 个采样对；
 * 画面内容由 (帧号, 按键位) 决定，因此同样输入必然同样输出。
 */
import {
  type AvInfo,
  type Emulator,
  type EmulatorOptions,
  type FrameRef,
  EmulatorStateError,
  PixelFormat,
  assertRomHeader,
} from './contract.ts'

const WIDTH = 256
const HEIGHT = 224
const SAMPLES_PER_FRAME = 800
const STATE_MAGIC = 0x4d4f434b // "MOCK"
/**
 * mock 的"电池存档"固定 8KB，且**只在卡带带电池标志（iNES flags6 bit 1）时存在**。
 *
 * 为什么要模拟这个条件：真内核里 QuickNES 只在 `has_battery_ram()` 时暴露 SRAM，
 * 如果 mock 无条件给 8KB，上层就会写出"对 mock 能过、对真 ROM 全失效"的代码。
 */
const MOCK_SRAM_SIZE = 8192

export function createMockEmulator(options: EmulatorOptions = {}): Emulator {
  let loaded = false
  let frame = 0
  let input = [0, 0]
  let checksum = 0
  /** 这份 ROM 是否声明了电池存档（iNES flags6 的 bit 1） */
  let hasBattery = false
  let sram = new Uint8Array(0)

  const avInfo: AvInfo = {
    width: WIDTH,
    height: HEIGHT,
    fps: 60,
    sampleRate: 48_000,
    pixelFormat: PixelFormat.RGB565,
  }

  const pixels = new Uint8Array(WIDTH * HEIGHT * 2)
  const frameRef: FrameRef = {
    width: WIDTH,
    height: HEIGHT,
    pitch: WIDTH * 2,
    format: PixelFormat.RGB565,
    bytes: pixels,
  }

  function ensureLoaded(): void {
    if (!loaded) throw new EmulatorStateError('必须先 loadRom')
  }

  function render(): void {
    // 确定性图案：行随帧号滚动，列随按键位翻转；只用整数运算，跨平台一致
    const shift = frame & 0xff
    const bits = input[0] ?? 0
    for (let y = 0; y < HEIGHT; y += 1) {
      for (let x = 0; x < WIDTH; x += 1) {
        const tone = ((x + y + shift) & 0x1f) * 2 + (bits & 1 ? 16 : 0)
        const value = (tone << 11) | (((y + shift) & 0x3f) << 5) | (x & 0x1f)
        const offset = (y * WIDTH + x) * 2
        pixels[offset] = value & 0xff
        pixels[offset + 1] = (value >> 8) & 0xff
      }
    }
  }

  function emitAudio(): void {
    const listener = options.onAudio
    if (!listener) return
    const chunk = new Int16Array(SAMPLES_PER_FRAME * 2)
    for (let index = 0; index < SAMPLES_PER_FRAME; index += 1) {
      const sample = Math.round(Math.sin(((frame + index) % 64) / 10) * 4000)
      chunk[index * 2] = sample
      chunk[index * 2 + 1] = sample
    }
    listener(chunk)
  }

  return {
    coreId: 'quicknes',
    coreBuildId: options.coreBuildId ?? 'mock',
    avInfo,

    loadRom(rom) {
      assertRomHeader(rom)
      loaded = true
      frame = 0
      input = [0, 0]
      checksum = rom.reduce((acc, byte) => (acc * 31 + byte) >>> 0, 7)
      hasBattery = ((rom[6] ?? 0) & 0x02) !== 0
      sram = hasBattery ? new Uint8Array(MOCK_SRAM_SIZE) : new Uint8Array(0)
      render()
      return avInfo
    },

    reset() {
      ensureLoaded()
      frame = 0
      input = [0, 0]
      render()
    },

    setInput(port, bits) {
      if (port !== 0 && port !== 1) throw new EmulatorStateError(`不支持的端口：${port}`)
      input[port] = bits >>> 0
    },

    get lastFrame() {
      return frameRef
    },

    runFrame() {
      ensureLoaded()
      frame = (frame + 1) >>> 0
      // 有电池的卡带：模拟"程序会写存档"（测试 ROM 每帧 `INC $6000`）。
      // 没有这行，上层就无法验证"读到的 SRAM 是不是活动内存"，只能验证一个死缓冲区。
      if (sram.byteLength > 0) sram[0] = ((sram[0] ?? 0) + 1) & 0xff
      render()
      emitAudio()
      return frameRef
    },

    copyFrame() {
      return Uint8Array.from(pixels)
    },

    get stateSize() {
      return 24
    },

    serialize() {
      ensureLoaded()
      const state = new Uint8Array(24)
      const view = new DataView(state.buffer)
      view.setUint32(0, STATE_MAGIC)
      view.setUint32(4, frame)
      view.setUint32(8, checksum)
      view.setUint32(12, input[0] ?? 0)
      view.setUint32(16, input[1] ?? 0)
      view.setUint32(20, (frame * 2654435761) >>> 0)
      return state
    },

    deserialize(state) {
      ensureLoaded()
      if (state.byteLength !== 24) throw new EmulatorStateError('存档长度非法')
      const view = new DataView(state.buffer, state.byteOffset, state.byteLength)
      if (view.getUint32(0) !== STATE_MAGIC) throw new EmulatorStateError('存档魔数非法')
      frame = view.getUint32(4)
      checksum = view.getUint32(8)
      input = [view.getUint32(12), view.getUint32(16)]
      render()
    },

    get sramSize() {
      return sram.byteLength
    },

    readSram() {
      return Uint8Array.from(sram)
    },

    writeSram(data) {
      ensureLoaded()
      if (sram.byteLength === 0) throw new EmulatorStateError('这份卡带没有电池存档，无法写入')
      if (data.byteLength !== sram.byteLength) {
        throw new EmulatorStateError(
          `电池存档长度不符：期望 ${sram.byteLength} 字节，实际 ${data.byteLength}`,
        )
      }
      sram.set(data)
    },

    destroy() {
      loaded = false
    },
  }
}
