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
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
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

const sha256Of = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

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

/**
 * 补丁：在**临时副本**上打，`~/.erg/cores` 里的上游源码保持干净。
 * 这样"上游 commit + 我们的补丁"才是完整的构建输入，也方便审计"我们到底改了上游什么"。
 */
const patchDir = join(PKG_DIR, 'patches')
const patchPaths = (core.patches ?? []).map((name) => join(PKG_DIR, name))
for (const patchPath of patchPaths) {
  if (!existsSync(patchPath)) {
    console.error(`✗ 补丁不存在：${patchPath}`)
    process.exit(1)
  }
}
const patchHashes = patchPaths.map((path) => `${path.split('/').pop()}:${sha256Of(path)}`)
const buildId = computeBuildId(core, patchHashes)
mkdirSync(outDir, { recursive: true })

let workDir = srcDir
if (patchPaths.length > 0) {
  workDir = mkdtempSync(join(tmpdir(), `erg-core-${coreId}-`))
  cpSync(srcDir, workDir, { recursive: true, filter: (source) => !source.includes('/.git/') })
  for (const patchPath of patchPaths) {
    try {
      execFileSync('git', ['apply', '--verbose', patchPath], { cwd: workDir, stdio: 'inherit' })
    } catch {
      console.error(`✗ 打补丁失败：${patchPath}（上游 commit 可能已变）`)
      rmSync(workDir, { recursive: true, force: true })
      process.exit(1)
    }
  }
  console.log(`  patches=${patchPaths.length} → 在临时副本中构建（上游源码保持不变）`)
}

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
execFileSync(join(emsdkDir, 'upstream/emscripten/emcc'), args, { cwd: workDir, stdio: 'inherit' })
if (workDir !== srcDir) rmSync(workDir, { recursive: true, force: true })

const sha256 = (path) => sha256Of(path)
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
