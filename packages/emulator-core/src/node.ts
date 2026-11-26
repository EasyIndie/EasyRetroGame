/**
 * Node 专用入口（测试 / CI / 本地工具）：从磁盘加载内核制品。
 * 不要从 `index.ts` 导出，避免把 node:fs 带进浏览器 bundle。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Emulator, EmulatorOptions } from './contract.ts'
import { createWasmEmulator } from './wasm.ts'

export interface CoreManifestEntry {
  label: string
  upstream: { repo: string; commit: string }
  buildId: string
  artifacts: {
    wasm: { file: string; sha256: string; bytes: number }
    mjs: { file: string; sha256: string }
  }
}

export interface CoreManifest {
  emsdkVersion: string
  compileFlags: string[]
  cores: Record<string, CoreManifestEntry>
}

export const defaultCoresDir = resolve(import.meta.dirname, '../cores')

export function readManifest(coresDir = defaultCoresDir): CoreManifest {
  const path = join(coresDir, 'manifest.json')
  if (!existsSync(path)) throw new Error(`缺少内核清单：${path}（先执行 pnpm cores:build）`)
  return JSON.parse(readFileSync(path, 'utf8')) as CoreManifest
}

export function readRom(path: string): Uint8Array {
  if (!existsSync(path)) throw new Error(`ROM 不存在：${path}`)
  return new Uint8Array(readFileSync(path))
}

/** 从磁盘加载真实内核，返回满足 `Emulator` 契约的实例。 */
export async function loadCoreFromDisk(options: {
  coreId: string
  coresDir?: string
  onAudio?: EmulatorOptions['onAudio']
}): Promise<{ emulator: Emulator; buildId: string; commit: string }> {
  const coresDir = options.coresDir ?? defaultCoresDir
  const manifest = readManifest(coresDir)
  const entry = manifest.cores[options.coreId]
  if (!entry) throw new Error(`manifest 中没有内核 ${options.coreId}`)

  const dir = join(coresDir, options.coreId)
  const emulator = await createWasmEmulator({
    coreId: options.coreId,
    coreBuildId: entry.buildId,
    moduleUrl: pathToFileURL(join(dir, entry.artifacts.mjs.file)),
    wasmUrl: pathToFileURL(join(dir, entry.artifacts.wasm.file)),
    ...(options.onAudio ? { onAudio: options.onAudio } : {}),
  })
  return { emulator, buildId: entry.buildId, commit: entry.upstream.commit }
}
