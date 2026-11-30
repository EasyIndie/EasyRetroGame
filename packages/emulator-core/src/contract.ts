/**
 * 内核接口契约（唯一真源）。
 *
 * 上层（渲染、音频、联机、测试）只依赖这里，不依赖 libretro C ABI、不依赖 emscripten 细节。
 * 两个实现必须行为一致：
 *   - `createMockEmulator()`   纯 JS，用于无 wasm 的单元测试与 UI 调试；
 *   - `createWasmEmulator()`   真实 libretro core（wasm）。
 * 一致性由 `test/contract.test.ts` 的同一套用例双向验证。
 */

export const SUPPORTED_CORES = ['quicknes', 'fceumm'] as const
export type CoreId = (typeof SUPPORTED_CORES)[number]

export function isSupportedCore(value: string): value is CoreId {
  return (SUPPORTED_CORES as readonly string[]).includes(value)
}

/** RETRO_PIXEL_FORMAT_*（与 libretro 一致，不要改数字） */
export const PixelFormat = {
  RGB1555: 0,
  XRGB8888: 1,
  RGB565: 2,
} as const
export type PixelFormat = (typeof PixelFormat)[keyof typeof PixelFormat]

/** 单像素字节数，按格式固定：RGB1555/RGB565 = 2，XRGB8888 = 4。 */
export function bytesPerPixel(format: PixelFormat): number {
  return format === PixelFormat.XRGB8888 ? 4 : 2
}

export interface AvInfo {
  width: number
  height: number
  fps: number
  sampleRate: number
  pixelFormat: PixelFormat
}

/**
 * 一帧画面。
 * ⚠️ `bytes` 是 wasm 线性内存的**视图**，在下一次 `runFrame()` 或内存增长后失效。
 * 需要跨帧持有请显式拷贝（`copyFrame()`）。
 */
export interface FrameRef {
  width: number
  height: number
  /** 行跨度（字节），可能大于 width × bytesPerPixel */
  pitch: number
  format: PixelFormat
  bytes: Uint8Array
}

export type AudioListener = (chunk: Int16Array) => void

export interface EmulatorOptions {
  /** 内核构建标识（联机握手用）；mock 实现为 'mock' */
  coreBuildId?: string
  onAudio?: AudioListener
}

export interface Emulator {
  readonly coreId: CoreId
  readonly coreBuildId: string
  readonly avInfo: AvInfo

  /** 载入 ROM 字节并返回视频/音频参数。失败抛 EmulatorLoadError。 */
  loadRom(rom: Uint8Array): AvInfo
  /** 复位到开机状态（保留 ROM）。 */
  reset(): void

  /** 设置某个手柄端口的按键位掩码（RetroArch joypad 位序，见 @erg/input）。 */
  setInput(port: number, bits: number): void

  /** 推进一帧。 */
  runFrame(): FrameRef
  /**
   * 最近一次 `runFrame()` 产生的帧（不推进）。
   * 联机时帧推进由会话层驱动，渲染层需要能在"没有推进"的 tick 上重绘同一帧。
   */
  readonly lastFrame: FrameRef
  /** 拷贝当前帧（安全持有）。 */
  copyFrame(): Uint8Array

  /** 存档字节长度（0 表示内核不支持）。 */
  readonly stateSize: number
  serialize(): Uint8Array
  deserialize(state: Uint8Array): void

  /**
   * 电池存档（SRAM / `.sav`）的容量，0 表示这份卡带没有电池存档。
   *
   * 与 `serialize()` 的区别：那是"即时存档"（整个机器状态，跨内核不通用），
   * 这是卡带上的**持久存档**（游戏自己的进度，格式由游戏决定）。
   * 联机时不传输、也不读取本地存档 —— 两侧存档不同会直接导致状态摘要不一致（desync）。
   */
  readonly sramSize: number
  /** 读取电池存档（拷贝，可安全持有）。没有电池存档时返回空数组。 */
  readSram(): Uint8Array
  /** 写入电池存档（必须在 `loadRom()` 之后）。长度不匹配抛 EmulatorStateError。 */
  writeSram(data: Uint8Array): void

  destroy(): void
}

export class EmulatorLoadError extends Error {
  override readonly name = 'EmulatorLoadError'
}

export class EmulatorStateError extends Error {
  override readonly name = 'EmulatorStateError'
}

/** 校验 ROM 头（iNES），不做 mapper 支持性判断（那是 @erg/rom 的职责）。 */
export function assertRomHeader(rom: Uint8Array): void {
  if (rom.byteLength < 16) throw new EmulatorLoadError('ROM 太小（< 16 字节），不是有效的 iNES 文件')
  const magic = [0x4e, 0x45, 0x53, 0x1a]
  for (let index = 0; index < 4; index += 1) {
    if (rom[index] !== magic[index]) throw new EmulatorLoadError('缺少 NES 魔数（NES\\x1a）')
  }
}

/** 逐行有效像素的迭代器：排除 pitch 尾部填充，保证哈希/上传不受行距影响。 */
export function* frameRows(frame: FrameRef): Generator<Uint8Array> {
  const stride = frame.width * bytesPerPixel(frame.format)
  for (let y = 0; y < frame.height; y += 1) {
    const start = y * frame.pitch
    yield frame.bytes.subarray(start, start + stride)
  }
}
