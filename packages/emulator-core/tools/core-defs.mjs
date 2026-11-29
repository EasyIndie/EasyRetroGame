/**
 * 内核构建定义（唯一真源）。
 *
 * build-core.mjs 与 verify-cores.mjs 都从这里取参数，保证"构建"与"校验"不会各说各话：
 * 任何参数改动都会同时改变 coreBuildId，从而在 cores:verify 中立刻暴露。
 */
import { createHash } from 'node:crypto'

export const EMSDK_VERSION = '3.1.64'

/** 编译参数：改动任何一项都会改变 coreBuildId。 */
export const COMPILE_FLAGS = [
  '-std=c++11',
  '-O2',
  '-sMODULARIZE=1',
  '-sEXPORT_ES6=1',
  '-sEXPORT_NAME=createCore',
  '-sALLOW_MEMORY_GROWTH=1',
  '-sINITIAL_MEMORY=33554432',
  '-sFILESYSTEM=0',
  '-sALLOW_TABLE_GROWTH=1',
]

export const EXPORTED_FUNCTIONS = [
  '_retro_init',
  '_retro_deinit',
  '_retro_api_version',
  '_retro_set_environment',
  '_retro_set_video_refresh',
  '_retro_set_audio_sample',
  '_retro_set_audio_sample_batch',
  '_retro_set_input_poll',
  '_retro_set_input_state',
  '_retro_get_system_info',
  '_retro_get_system_av_info',
  '_retro_load_game',
  '_retro_unload_game',
  '_retro_run',
  '_retro_serialize_size',
  '_retro_serialize',
  '_retro_unserialize',
  '_retro_reset',
  '_malloc',
  '_free',
]

export const EXPORTED_RUNTIME_METHODS = [
  'addFunction',
  'removeFunction',
  'HEAPU8',
  'HEAPU16',
  'HEAPU32',
  'HEAP32',
  'HEAPF32',
  'UTF8ToString',
]

/**
 * 每个内核的上游来源与源码清单（显式列出，不依赖各 core 的 Makefile，
 * 避免上游构建系统变更造成"同一 commit 不同产物"）。
 */
export const CORES = {
  quicknes: {
    label: 'QuickNES',
    repo: 'https://github.com/libretro/QuickNES_Core',
    commit: '26bb785c9deddb66a17717b21bb4e328f03ade32',
    sourceDir: 'QuickNES_Core',
    /**
     * 我们对上游做的改动（不是 fork，是**可审计的补丁**）。
     * 目前只有一个：mapper 170（Rainbow 板）—— 内置游戏 Super Tilt Bro 需要它。
     */
    patches: ['patches/quicknes-mapper170.patch'],
    includes: ['.', 'nes_emu', 'libretro', 'libretro/libretro-common/include'],
    sources: [
      'libretro/libretro.cpp',
      'nes_emu/abstract_file.cpp',
      'nes_emu/apu_state.cpp',
      'nes_emu/Blip_Buffer.cpp',
      'nes_emu/Effects_Buffer.cpp',
      'nes_emu/Multi_Buffer.cpp',
      'nes_emu/Nes_Apu.cpp',
      'nes_emu/Nes_Buffer.cpp',
      'nes_emu/Nes_Cart.cpp',
      'nes_emu/Nes_Core.cpp',
      'nes_emu/Nes_Cpu.cpp',
      'nes_emu/nes_data.cpp',
      'nes_emu/Nes_Effects_Buffer.cpp',
      'nes_emu/Nes_Emu.cpp',
      'nes_emu/Nes_File.cpp',
      'nes_emu/Nes_Fme7_Apu.cpp',
      'nes_emu/Nes_Mapper.cpp',
      'nes_emu/Nes_Vrc7.cpp',
      'nes_emu/emu2413.cpp',
      'nes_emu/emu2413_state.cpp',
      'nes_emu/Nes_Namco_Apu.cpp',
      'nes_emu/Nes_Oscs.cpp',
      'nes_emu/Nes_Ppu.cpp',
      'nes_emu/Nes_Ppu_Impl.cpp',
      'nes_emu/Nes_Ppu_Rendering.cpp',
      'nes_emu/Nes_State.cpp',
      'nes_emu/nes_util.cpp',
      'nes_emu/Nes_Vrc6_Apu.cpp',
      'nes_emu/Data_Reader.cpp',
      'nes_emu/nes_ntsc.cpp',
    ],
  },
}

/**
 * coreBuildId = sha256(上游来源 + emsdk 版本 + 编译参数 + 源码清单 + **补丁内容哈希**) 前 16 位。
 *
 * 补丁哈希必须进 buildId：否则"改了内核源码但 buildId 不变"，联机会让两端以为内核一致，
 * determinism / cores:verify 也都会绿 —— 这是最危险的一种静默漂移。
 */
export function computeBuildId(definition, patchHashes = []) {
  const payload = [
    definition.repo,
    definition.commit,
    EMSDK_VERSION,
    ...COMPILE_FLAGS,
    ...EXPORTED_FUNCTIONS,
    ...EXPORTED_RUNTIME_METHODS,
    ...definition.sources,
    ...patchHashes,
  ].join('\n')
  return createHash('sha256').update(payload).digest('hex').slice(0, 16)
}
