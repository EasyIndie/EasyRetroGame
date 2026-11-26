/**
 * 最小 libretro 运行器（Node 侧，无 DOM）。
 *
 * 这是"确定性证据"的执行体，也是第 8 步正式 harness 的雏形：
 * 只暴露帧步进、输入注入、帧缓冲、音频、存档序列化。
 *
 * ABI 要点（踩过的坑，见 docs/m1-progress.md）：
 * - Module.addFunction 的签名首位是返回类型：
 *   retro_input_state_t 有 4 参数且返回 int16 → 'iiiii'（不是 'iiii'）。
 * - retro_system_av_info 的 fps/sample_rate 是 double：偏移 24 / 32，结构体共 40 字节。
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG_DIR = resolve(HERE, '..')

export const RETRO_ENVIRONMENT_SET_PIXEL_FORMAT = 10

/** RETRO_PIXEL_FORMAT_* */
export const PixelFormat = { RGB1555: 0, XRGB8888: 1, RGB565: 2 }

export class CoreRunner {
  constructor({ module, coreId, buildId, onAudio }) {
    this.module = module
    this.coreId = coreId
    this.buildId = buildId
    this.pixelFormat = -1
    this.frame = { ptr: 0, width: 0, height: 0, pitch: 0 }
    this.inputBits = [0, 0]
    this.onAudio = onAudio
    this.audioChunkBytes = 0
    this._callbacks = []
    this._registerCallbacks()
  }

  static async load({ coreId, buildId, coresDir } = {}) {
    const dir = coresDir ?? join(PKG_DIR, '../emulator-core/cores')
    const coreDir = join(dir, coreId)
    const mjsPath = join(coreDir, `${coreId}.mjs`)
    const wasmPath = join(coreDir, `${coreId}.wasm`)
    if (!existsSync(mjsPath) || !existsSync(wasmPath)) {
      throw new Error(`缺少内核制品：${mjsPath}（先执行 pnpm cores:build ${coreId}）`)
    }
    const factory = (await import(pathToFileURL(mjsPath).href)).default
    const module = await factory({
      locateFile: (file) => (file.endsWith('.wasm') ? wasmPath : file),
      print: () => {},
      printErr: () => {},
    })
    const runner = new CoreRunner({ module, coreId, buildId })
    runner._init()
    return runner
  }

  _addFunction(fn, signature) {
    const ptr = this.module.addFunction(fn, signature)
    this._callbacks.push(ptr)
    return ptr
  }

  _registerCallbacks() {
    const mod = this.module

    this.envCb = this._addFunction((cmd, data) => {
      if (cmd === RETRO_ENVIRONMENT_SET_PIXEL_FORMAT) {
        this.pixelFormat = mod.HEAP32[data >> 2]
        return 1
      }
      return 0
    }, 'iii')

    this.videoCb = this._addFunction((ptr, width, height, pitch) => {
      this.frame = { ptr, width, height, pitch }
    }, 'viiii')

    this.audioCb = this._addFunction((left, right) => {
      this._emitAudioSample(left, right)
    }, 'vii')

    this.audioBatchCb = this._addFunction((ptr, frames) => {
      const bytes = frames * 4
      this.audioChunkBytes += bytes
      this.onAudio?.(mod.HEAPU8.subarray(ptr, ptr + bytes))
      return frames
    }, 'iii')

    this.inputPollCb = this._addFunction(() => {}, 'v')

    this.inputStateCb = this._addFunction((port, device, _index, id) => {
      if (device !== 1) return 0 // RETRO_DEVICE_JOYPAD
      const bits = this.inputBits[port] ?? 0
      return (bits >> id) & 1
    }, 'iiiii')
  }

  _emitAudioSample(left, right) {
    const buffer = new Int16Array([left, right])
    this.audioChunkBytes += buffer.byteLength
    this.onAudio?.(new Uint8Array(buffer.buffer))
  }

  _init() {
    const mod = this.module
    mod._retro_set_environment(this.envCb)
    mod._retro_init()
    mod._retro_set_video_refresh(this.videoCb)
    mod._retro_set_audio_sample(this.audioCb)
    mod._retro_set_audio_sample_batch(this.audioBatchCb)
    mod._retro_set_input_poll(this.inputPollCb)
    mod._retro_set_input_state(this.inputStateCb)
  }

  loadRom(rom) {
    const mod = this.module
    this._romPtr = mod._malloc(rom.byteLength)
    mod.HEAPU8.set(rom, this._romPtr)
    this._gameInfoPtr = mod._malloc(16)
    mod.HEAPU32[this._gameInfoPtr >> 2] = 0
    mod.HEAPU32[(this._gameInfoPtr >> 2) + 1] = this._romPtr
    mod.HEAPU32[(this._gameInfoPtr >> 2) + 2] = rom.byteLength
    mod.HEAPU32[(this._gameInfoPtr >> 2) + 3] = 0
    const ok = mod._retro_load_game(this._gameInfoPtr)
    if (!ok) throw new Error('retro_load_game failed（mapper 不受支持或 ROM 损坏）')
    return this.avInfo()
  }

  avInfo() {
    const mod = this.module
    const ptr = mod._malloc(40)
    mod._retro_get_system_av_info(ptr)
    const info = {
      baseWidth: mod.HEAPU32[ptr >> 2],
      baseHeight: mod.HEAPU32[(ptr >> 2) + 1],
      maxWidth: mod.HEAPU32[(ptr >> 2) + 2],
      maxHeight: mod.HEAPU32[(ptr >> 2) + 3],
      aspectRatio: mod.HEAPF32[(ptr >> 2) + 4],
      fps: mod.HEAPF64[Math.floor(ptr / 8) + 3],
      sampleRate: mod.HEAPF64[Math.floor(ptr / 8) + 4],
    }
    mod._free(ptr)
    return info
  }

  setInput(port, bits) {
    this.inputBits[port] = bits
  }

  runFrame() {
    this.module._retro_run()
    const { ptr, width, height, pitch } = this.frame
    if (!ptr) throw new Error('retro_run 未产生帧（video_refresh 未被调用）')
    const view = this.module.HEAPU8
    // 逐行只取有效像素（宽 × 2 字节），排除 pitch 尾部填充对哈希的影响
    const hash = createHash('sha256')
    for (let y = 0; y < height; y += 1) {
      hash.update(view.subarray(ptr + y * pitch, ptr + y * pitch + width * 2))
    }
    return hash.digest('hex')
  }

  get serializeSize() {
    return this.module._retro_serialize_size()
  }

  serialize() {
    const size = this.serializeSize
    if (size <= 0) throw new Error('内核不支持存档序列化')
    const ptr = this.module._malloc(size)
    const ok = this.module._retro_serialize(ptr, size)
    if (!ok) throw new Error('retro_serialize failed')
    const copy = Uint8Array.from(this.module.HEAPU8.subarray(ptr, ptr + size))
    this.module._free(ptr)
    return copy
  }

  deserialize(bytes) {
    const ptr = this.module._malloc(bytes.byteLength)
    this.module.HEAPU8.set(bytes, ptr)
    const ok = this.module._retro_unserialize(ptr, bytes.byteLength)
    this.module._free(ptr)
    if (!ok) throw new Error('retro_unserialize failed')
  }

  destroy() {
    const mod = this.module
    if (this._gameInfoPtr) mod._free(this._gameInfoPtr)
    if (this._romPtr) mod._free(this._romPtr)
    for (const ptr of this._callbacks) mod.removeFunction?.(ptr)
    this._callbacks.length = 0
  }
}

export const sha256Hex = (data) => createHash('sha256').update(data).digest('hex')
