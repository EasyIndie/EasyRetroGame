#!/usr/bin/env node
/**
 * 确定性构建 wasm 内核（ADR 0005 路径 B：本地原生 emsdk，不使用容器/虚拟机）。
 *
 * 目标：给定 (core commit, emsdk 版本, 编译参数) 三元组，任何机器上产出**字节相同**的
 *      core.wasm 与 core.mjs。这是 coreBuildId 可信的前提，也是联机确定性的根。
 *
 * 用法：
 *   pnpm cores:build quicknes
 *   EMSDK=$HOME/.erg/emsdk CORE_SRC=$HOME/.erg/cores pnpm cores:build quicknes
 *
 * 前置：emsdk 已 activate 到 core-defs 里的版本；上游源码已 clone 到 CORE_SRC 且 commit 一致。
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  COMPILE_FLAGS,
  CORES,
  EMSDK_VERSION,
  EXPORTED_FUNCTIONS,
  EXPORTED_RUNTIME_METHODS,
  computeBuildId,
} from './core-defs.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG_DIR = resolve(HERE, '..')

const coreId = process.argv[2]
const core = CORES[coreId]
if (!core) {
  console.error(`unknown core: ${coreId}. available: ${Object.keys(CORES).join(', ')}`)
  process.exit(1)
}

const emsdkDir = resolve(process.env.EMSDK ?? join(process.env.HOME ?? '', '.erg/emsdk'))
const coreSrcDir = resolve(process.env.CORE_SRC ?? join(process.env.HOME ?? '', '.erg/cores'))
const srcDir = join(coreSrcDir, core.sourceDir)
const outDir = join(PKG_DIR, 'cores', coreId)

if (!existsSync(join(emsdkDir, 'upstream/emscripten/emcc'))) {
  console.error(`✗ emsdk not found at ${emsdkDir}（需安装并 activate ${EMSDK_VERSION}）`)
  process.exit(1)
}
if (!existsSync(srcDir)) {
  console.error(`✗ core source not found at ${srcDir}`)
  console.error(`  git clone ${core.repo} && git checkout ${core.commit}`)
  process.exit(1)
}

const actualCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: srcDir, encoding: 'utf8' }).trim()
if (actualCommit !== core.commit) {
  console.error(`✗ 上游 commit 不符：期望 ${core.commit}，实际 ${actualCommit}`)
  console.error('  可复现构建要求源码与定义完全一致，请先 git checkout 到定义中的 commit。')
  process.exit(1)
}
// 脏工作区会产出与 commit 不同的 wasm，但 buildId 不变 —— 联机会误判"内核一致"
const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: srcDir, encoding: 'utf8' }).trim()
if (dirty) {
  console.error('✗ 上游源码工作区不干净（有未提交修改），拒绝构建：')
  console.error(dirty.split('\n').slice(0, 10).join('\n'))
  console.error('  先 git stash / git checkout -- . 再重试，否则 coreBuildId 不再代表真正的二进制。')
  process.exit(1)
}

const buildId = computeBuildId(core)
mkdirSync(outDir, { recursive: true })

const args = [
  ...COMPILE_FLAGS,
  ...core.includes.flatMap((include) => ['-I', include]),
  ...core.sources,
  `-sEXPORTED_FUNCTIONS=${JSON.stringify(EXPORTED_FUNCTIONS)}`,
  `-sEXPORTED_RUNTIME_METHODS=${JSON.stringify(EXPORTED_RUNTIME_METHODS)}`,
  '-o',
  join(outDir, `${coreId}.mjs`),
]

console.log(`▶ building ${core.label} @ ${core.commit.slice(0, 12)} with emsdk ${EMSDK_VERSION}`)
console.log(`  buildId=${buildId}`)
execFileSync(join(emsdkDir, 'upstream/emscripten/emcc'), args, { cwd: srcDir, stdio: 'inherit' })

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
const wasmPath = join(outDir, `${coreId}.wasm`)
const mjsPath = join(outDir, `${coreId}.mjs`)
const artifacts = {
  wasm: { file: `${coreId}.wasm`, sha256: sha256(wasmPath), bytes: readFileSync(wasmPath).byteLength },
  mjs: { file: `${coreId}.mjs`, sha256: sha256(mjsPath) },
}

const manifestPath = join(PKG_DIR, 'cores/manifest.json')
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { cores: {} }
manifest.emsdkVersion = EMSDK_VERSION
manifest.compileFlags = COMPILE_FLAGS
manifest.cores = {
  ...manifest.cores,
  [coreId]: {
    label: core.label,
    upstream: { repo: core.repo, commit: core.commit },
    buildId,
    artifacts,
  },
}
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

console.log(
  `✓ ${coreId}: wasm ${(artifacts.wasm.bytes / 1024).toFixed(0)}KB sha256=${artifacts.wasm.sha256.slice(0, 16)}…`,
)
console.log('✓ manifest updated')
