#!/usr/bin/env node
/**
 * 校验核心制品：
 *   1. 每个产物的 sha256 与 manifest 一致（防替换/防手改）；
 *   2. manifest 里的 buildId 能由 `核心定义 + emsdk 版本 + 编译参数` 重算出来（防"改了参数没重编"）；
 *   3. wasm 字节数与 manifest 一致。
 *
 * 用法：pnpm cores:verify
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CORES, EMSDK_VERSION, computeBuildId } from './core-defs.mjs'

const sha256Of = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG_DIR = resolve(HERE, '..')
const manifestPath = join(PKG_DIR, 'cores/manifest.json')

if (!existsSync(manifestPath)) {
  console.error('✗ cores/manifest.json 不存在，先执行 pnpm cores:build')
  process.exit(1)
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
const errors = []

if (manifest.emsdkVersion !== EMSDK_VERSION) {
  errors.push(`emsdkVersion 不一致：manifest=${manifest.emsdkVersion} defs=${EMSDK_VERSION}`)
}

for (const [coreId, entry] of Object.entries(manifest.cores)) {
  const definition = CORES[coreId]
  if (!definition) {
    errors.push(`${coreId}: 未在 core-defs.mjs 中定义，manifest 出现了来路不明的内核`)
    continue
  }

  const expectedBuildId = computeBuildId(
    definition,
    (definition.patches ?? []).map((name) => `${name.split('/').pop()}:${sha256Of(join(PKG_DIR, name))}`),
  )
  if (entry.buildId !== expectedBuildId) {
    errors.push(`${coreId}: buildId 与定义不符（manifest=${entry.buildId} 期望=${expectedBuildId}）`)
  }

  const dir = join(PKG_DIR, 'cores', coreId)
  for (const kind of ['wasm', 'mjs']) {
    const artifact = entry.artifacts[kind]
    const path = join(dir, artifact.file)
    if (!existsSync(path)) {
      errors.push(`${coreId}: 缺少产物 ${artifact.file}`)
      continue
    }
    if (kind === 'wasm' && readFileSync(path).byteLength !== artifact.bytes) {
      errors.push(`${coreId}: wasm 字节数与 manifest 不一致`)
    }
    const actual = sha256(path)
    if (actual !== artifact.sha256) {
      errors.push(
        `${coreId}: ${artifact.file} sha256 不匹配\n   manifest: ${artifact.sha256}\n   actual  : ${actual}`,
      )
    }
  }

  if (!errors.some((e) => e.startsWith(coreId))) {
    console.log(
      `✓ ${coreId}: ${entry.label} buildId=${entry.buildId} wasm=${(entry.artifacts.wasm.bytes / 1024).toFixed(0)}KB ${entry.artifacts.wasm.sha256.slice(0, 16)}…`,
    )
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(`✗ ${error}`)
  console.error('\ncores:verify FAILED')
  process.exit(1)
}

console.log('\ncores:verify OK')
