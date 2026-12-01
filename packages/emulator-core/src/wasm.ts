/**
 * 真实 libretro core 的 wasm 实现。
 *
 * 设计要点：
 *   - 上层只看到 `Emulator` 契约，看不到 libretro 的 C ABI 与 emscripten glue；
 *   - 回调签名首位是返回类型（`retro_input_state_t` = 'iiiii'），写错会在 retro_run
 *     抛 "null function or function signature mismatch"（见 docs/log/2026-11-m1.md）；
 *   - `retro_system_av_info` 的 fps/sample_rate 是 double（偏移 24/32，共 40 字节）。
 */
import {
  type AudioListener,
  type AvInfo,
  type CoreId,
  type Emulator,
  type EmulatorOptions,
  type FrameRef,
  EmulatorLoadError,
  EmulatorStateError,
  type PixelFormat,
  assertRomHeader,
  bytesPerPixel,
} from './contract.ts'

const RETRO_ENVIRONMENT_SET_PIXEL_FORMAT = 10
const RETRO_ENVIRONMENT_GET_VARIABLE = 15

const RETRO_DEVICE_JOYPAD = 1
/** libretro 的 `RETRO_MEMORY_SAVE_RAM`（数值固定，见 libretro.h） */
const RETRO_MEMORY_SAVE_RAM = 0

/** emscripten 模块的最小表面（只声明我们用到的部分）。 */
interface CoreModule {
  addFunction(fn: (...args: number[]) => number | void, signature: string): number
  removeFunction?(ptr: number): void
  _malloc(bytes: number): number
  _free(ptr: number): void
  HEAPU8: Uint8Array
  HEAP16: Int16Array
  HEAP32: Int32Array
  HEAPU32: Uint32Array
  HEAPF32: Float32Array
  HEAPF64: Float64Array

  _retro_init(): void
  _retro_deinit(): void
  _retro_api_version(): number
  _retro_set_environment(cb: number): void
  _retro_set_video_refresh(cb: number): void
  _retro_set_audio_sample(cb: number): void
  _retro_set_audio_sample_batch(cb: number): void
  _retro_set_input_poll(cb: number): void
  _retro_set_input_state(cb: number): void
  _retro_get_system_av_info(ptr: number): void
  _retro_load_game(ptr: number): number
  _retro_unload_game(): void
  _retro_run(): void
  _retro_reset(): void
  _retro_serialize_size(): number
  _retro_serialize(ptr: number, size: number): number
  _retro_unserialize(ptr: number, size: number): number
  _retro_get_memory_data(id: number): number
  _retro_get_memory_size(id: number): number
}

export interface WasmCoreSource {
  coreId: string
  /** 内核 JS glue 的 URL / 文件路径（Browser: URL, Node: file URL 亦可） */
  moduleUrl: string | URL
  /** core.wasm 的 URL / 文件路径 */
  wasmUrl: string | URL
  coreBuildId?: string
}

interface CreateOptions extends EmulatorOptions, WasmCoreSource {}

function toImportSpecifier(url: string | URL): string {
  const value = url instanceof URL ? url.href : url
  return value.startsWith('file:') ? value : value
}

export async function createWasmEmulator(options: CreateOptions): Promise<Emulator> {
  const factory = (await import(/* @vite-ignore */ toImportSpecifier(options.moduleUrl))) as {
    default: (config?: Record<string, unknown>) => Promise<CoreModule>
  }
  const wasmUrl = options.wasmUrl instanceof URL ? options.wasmUrl.href : options.wasmUrl
  const module = await factory.default({
    locateFile: (file: string) => (file.endsWith('.wasm') ? wasmUrl : file),
    print: () => {},
    printErr: () => {},
  })
  return new WasmEmulator(module, options)
}

class WasmEmulator implements Emulator {
  readonly coreId: CoreId
  readonly coreBuildId: string

  private readonly module: CoreModule
  private readonly callbacks: number[] = []
  private readonly audioListener: AudioListener | undefined

  private input: number[] = [0, 0]
  private frame: FrameRef
  private pixelFormat: PixelFormat = 0
  private loaded = false
  private romPtr = 0
  private gameInfoPtr = 0
  private av: AvInfo

  constructor(module: CoreModule, options: CreateOptions) {
    this.module = module
    this.coreId = options.coreId as CoreId
    this.coreBuildId = options.coreBuildId ?? 'unknown'
    this.audioListener = options.onAudio
    this.av = { width: 0, height: 0, fps: 0, sampleRate: 0, pixelFormat: 0 }
    this.frame = { width: 0, height: 0, pitch: 0, format: 0, bytes: new Uint8Array(0) }
    this.registerCallbacks()
    module._retro_set_environment(this.addCallback((cmd, data) => this.onEnvironment(cmd, data), 'iii'))
    module._retro_init()
    module._retro_set_video_refresh(
      this.addCallback((ptr, width, height, pitch) => this.onVideo(ptr, width, height, pitch), 'viiii'),
    )
    module._retro_set_audio_sample(this.addCallback((left, right) => this.onAudioSample(left, right), 'vii'))
    module._retro_set_audio_sample_batch(
      this.addCallback((ptr, frames) => this.onAudioBatch(ptr, frames), 'iii'),
    )
    module._retro_set_input_poll(this.addCallback(() => {}, 'v'))
    module._retro_set_input_state(
      this.addCallback((port, device, _index, id) => this.onInputState(port, device, id), 'iiiii'),
    )
  }

  /**
   * 内核选项（libretro core options）。
   *
   * QuickNES 默认**左右各裁 8px、上下各裁 8px**（overscan），输出 240×224。
   * 这对不少游戏是致命的：把球拍、血条、边缘文字画在那 16px 里的游戏会直接"看不见"。
   * 实测 8-Bit Table Tennis 的两支球拍在 x≈4 与 x≈248 —— 裁掉后玩家看到的是一个空球场，
   * 反馈就是"进游戏后不会玩、按键没反应"。
   *
   * 这里实现 `RETRO_ENVIRONMENT_GET_VARIABLE`，把横向 overscan 打开（输出 256 宽），
   * 纵向保持裁掉（NES 上下 8 行常常是垃圾数据）。
   */
  private static readonly CORE_OPTIONS: Record<string, string> = {
    quicknes_use_overscan_h: 'enabled',
    quicknes_use_overscan_v: 'disabled',
  }

  private optionStrings = new Map<string, number>()

  private writeCString(text: string): number {
    const bytes = new TextEncoder().encode(`${text}\0`)
    const pointer = this.module._malloc(bytes.length)
    this.module.HEAPU8.set(bytes, pointer)
    return pointer
  }

  private registerCallbacks(): void {
    // 选项值只需各写一次，之后每次 GET_VARIABLE 复用同一块内存
    for (const [key, value] of Object.entries(WasmEmulator.CORE_OPTIONS)) {
      this.optionStrings.set(key, this.writeCString(value))
    }
  }

  /** `RETRO_ENVIRONMENT_GET_VARIABLE`：data 指向 `struct retro_variable { const char* key; const char* value; }` */
  private handleGetVariable(data: number): number {
    const keyPointer = this.module.HEAPU32[data >> 2] as number
    if (!keyPointer) return 0
    const key = this.readCString(keyPointer)
    const valuePointer = this.optionStrings.get(key)
    if (valuePointer === undefined) return 0
    this.module.HEAPU32[(data + 4) >> 2] = valuePointer
    return 1
  }

  private readCString(pointer: number): string {
    const heap = this.module.HEAPU8
    let end = pointer
    while (end < heap.length && heap[end] !== 0) end += 1
    return new TextDecoder().decode(heap.subarray(pointer, end))
  }

  private addCallback(fn: (...args: number[]) => number | void, signature: string): number {
    const ptr = this.module.addFunction(fn, signature)
    this.callbacks.push(ptr)
    return ptr
  }

  private onEnvironment(cmd: number, data: number): number {
    if (cmd === RETRO_ENVIRONMENT_GET_VARIABLE) return this.handleGetVariable(data)
    if (cmd === RETRO_ENVIRONMENT_SET_PIXEL_FORMAT) {
      this.pixelFormat = this.module.HEAP32[data >> 2] as PixelFormat
      this.av = { ...this.av, pixelFormat: this.pixelFormat }
      return 1
    }
    return 0
  }

  private onVideo(ptr: number, width: number, height: number, pitch: number): void {
    const stride = width * bytesPerPixel(this.pixelFormat)
    this.frame = {
      width,
      height,
      pitch,
      format: this.pixelFormat,
      bytes: this.module.HEAPU8.subarray(ptr, ptr + Math.max(pitch * height, stride)),
    }
  }

  private onAudioSample(left: number, right: number): void {
    if (!this.audioListener) return
    this.audioListener(Int16Array.from([left, right]))
  }

  private onAudioBatch(ptr: number, frames: number): number {
    if (this.audioListener) {
      const samples = frames * 2
      this.audioListener(this.module.HEAP16.subarray(ptr >> 1, (ptr >> 1) + samples))
    }
    return frames
  }

  private onInputState(port: number, device: number, id: number): number {
    if (device !== RETRO_DEVICE_JOYPAD) return 0
    return ((this.input[port] ?? 0) >> id) & 1
  }

  get avInfo(): AvInfo {
    return this.av
  }

  loadRom(rom: Uint8Array): AvInfo {
    assertRomHeader(rom)
    const mod = this.module
    this.romPtr = mod._malloc(rom.byteLength)
    mod.HEAPU8.set(rom, this.romPtr)
    this.gameInfoPtr = mod._malloc(16)
    mod.HEAPU32[this.gameInfoPtr >> 2] = 0
    mod.HEAPU32[(this.gameInfoPtr >> 2) + 1] = this.romPtr
    mod.HEAPU32[(this.gameInfoPtr >> 2) + 2] = rom.byteLength
    mod.HEAPU32[(this.gameInfoPtr >> 2) + 3] = 0
    if (mod._retro_load_game(this.gameInfoPtr) !== 1) {
      // 失败时不能把 wasm 内存留给下一次加载：调用方（usePlayer/NetplayView）拿到的
      // 是抛出的异常，没有机会再 destroy() 这个实例。
      this.releaseRomPointers()
      throw new EmulatorLoadError('retro_load_game 失败：mapper 不受支持或 ROM 损坏')
    }
    this.loaded = true

    const infoPtr = mod._malloc(40)
    mod._retro_get_system_av_info(infoPtr)
    const base = infoPtr >> 2
    this.av = {
      width: mod.HEAPU32[base] ?? 0,
      height: mod.HEAPU32[base + 1] ?? 0,
      fps: mod.HEAPF64[Math.floor(infoPtr / 8) + 3] ?? 0,
      sampleRate: mod.HEAPF64[Math.floor(infoPtr / 8) + 4] ?? 0,
      pixelFormat: this.pixelFormat,
    }
    mod._free(infoPtr)
    return this.av
  }

  reset(): void {
    if (!this.loaded) throw new EmulatorStateError('必须先 loadRom')
    this.module._retro_reset()
  }

  setInput(port: number, bits: number): void {
    if (port < 0 || port > 1) throw new EmulatorStateError(`不支持的端口：${port}`)
    this.input[port] = bits >>> 0
  }

  get lastFrame(): FrameRef {
    return this.frame
  }

  runFrame(): FrameRef {
    if (!this.loaded) throw new EmulatorStateError('必须先 loadRom')
    this.module._retro_run()
    if (this.frame.width === 0) throw new EmulatorStateError('retro_run 未产生帧')
    return this.frame
  }

  copyFrame(): Uint8Array {
    return Uint8Array.from(this.frame.bytes.subarray(0, this.frame.pitch * this.frame.height))
  }

  get stateSize(): number {
    return this.loaded ? this.module._retro_serialize_size() : 0
  }

  serialize(): Uint8Array {
    const size = this.stateSize
    if (size <= 0) throw new EmulatorStateError('内核不支持存档序列化')
    const ptr = this.module._malloc(size)
    try {
      if (this.module._retro_serialize(ptr, size) !== 1) throw new EmulatorStateError('retro_serialize 失败')
      return Uint8Array.from(this.module.HEAPU8.subarray(ptr, ptr + size))
    } finally {
      this.module._free(ptr)
    }
  }

  deserialize(state: Uint8Array): void {
    const ptr = this.module._malloc(state.byteLength)
    try {
      this.module.HEAPU8.set(state, ptr)
      if (this.module._retro_unserialize(ptr, state.byteLength) !== 1) {
        throw new EmulatorStateError('retro_unserialize 失败（存档与内核不匹配？）')
      }
    } finally {
      this.module._free(ptr)
    }
  }

  get sramSize(): number {
    if (!this.loaded) return 0
    return this.module._retro_get_memory_size(RETRO_MEMORY_SAVE_RAM)
  }

  readSram(): Uint8Array {
    const size = this.sramSize
    if (size <= 0) return new Uint8Array(0)
    // QuickNES 只在卡带有电池 RAM 时返回指针（has_battery_ram()），否则 size 为 0
    const ptr = this.module._retro_get_memory_data(RETRO_MEMORY_SAVE_RAM)
    if (!ptr) return new Uint8Array(0)
    return Uint8Array.from(this.module.HEAPU8.subarray(ptr, ptr + size))
  }

  writeSram(data: Uint8Array): void {
    const size = this.sramSize
    if (size <= 0) throw new EmulatorStateError('这份卡带没有电池存档，无法写入')
    if (data.byteLength !== size) {
      throw new EmulatorStateError(`电池存档长度不符：期望 ${size} 字节，实际 ${data.byteLength}`)
    }
    const ptr = this.module._retro_get_memory_data(RETRO_MEMORY_SAVE_RAM)
    if (!ptr) throw new EmulatorStateError('内核没有暴露电池存档指针')
    this.module.HEAPU8.set(data, ptr)
  }

  private releaseRomPointers(): void {
    if (this.gameInfoPtr) this.module._free(this.gameInfoPtr)
    if (this.romPtr) this.module._free(this.romPtr)
    this.gameInfoPtr = 0
    this.romPtr = 0
  }

  destroy(): void {
    if (this.loaded) {
      this.module._retro_unload_game()
      this.module._retro_deinit()
      this.loaded = false
    }
    this.releaseRomPointers()
    // 核心选项字符串是小块 malloc：每个实例两次，但反复开关游戏不能累积
    for (const pointer of this.optionStrings.values()) this.module._free(pointer)
    this.optionStrings.clear()
    for (const ptr of this.callbacks) this.module.removeFunction?.(ptr)
    this.callbacks.length = 0
  }
}
