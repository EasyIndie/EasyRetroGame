/**
 * 浏览器侧内核加载。
 *
 * 用 Vite 的 `?url` 把仓库里的内核制品作为静态资源发布（不复制、不重新打包），
 * 再用 `createWasmEmulator` 的 locateFile 指向该 URL。
 * 生产环境因此与本地测试使用**同一份** wasm（coreBuildId 才有意义）。
 */
import { createMockEmulator, createWasmEmulator, type Emulator } from '@erg/emulator-core'
import quicknesModuleUrl from '@erg/emulator-core/cores/quicknes/quicknes.mjs?url'
import quicknesWasmUrl from '@erg/emulator-core/cores/quicknes/quicknes.wasm?url'
import manifest from '@erg/emulator-core/cores/manifest.json'

export interface BrowserCoreAssets {
  moduleUrl: string
  wasmUrl: string
  buildId: string
}

export function coreAssets(coreId: string): BrowserCoreAssets {
  if (coreId === 'quicknes') {
    const entry = (manifest as { cores: Record<string, { buildId: string }> }).cores.quicknes
    if (!entry) throw new Error('manifest 中缺少 quicknes')
    return { moduleUrl: quicknesModuleUrl, wasmUrl: quicknesWasmUrl, buildId: entry.buildId }
  }
  throw new Error(`浏览器端暂不支持的内核：${coreId}`)
}

export async function loadEmulator(options: {
  coreId: string
  onAudio?: (chunk: Int16Array) => void
}): Promise<Emulator> {
  if (options.coreId === 'mock') {
    return createMockEmulator(options.onAudio ? { onAudio: options.onAudio } : {})
  }
  const assets = coreAssets(options.coreId)
  return createWasmEmulator({
    coreId: options.coreId,
    coreBuildId: assets.buildId,
    moduleUrl: assets.moduleUrl,
    wasmUrl: assets.wasmUrl,
    ...(options.onAudio ? { onAudio: options.onAudio } : {}),
  })
}

/** 从 URL 读取内核选择（`?core=mock` 用于 e2e；默认真实内核） */
export function requestedCore(search: string = globalThis.location?.search ?? ''): string {
  const params = new URLSearchParams(search)
  return params.get('core') ?? 'quicknes'
}
