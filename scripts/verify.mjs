#!/usr/bin/env node
/**
 * 单命令全量校验。AI 只需要记住：`pnpm verify`
 * 用法：pnpm verify [--strict]
 *   --strict 会把仍未实现的 pending 步骤视为失败（M3 之后 CI 使用）。
 */
import { spawnSync } from 'node:child_process'
import { steps } from './verify.steps.mjs'

const strict = process.argv.includes('--strict')
/**
 * CI 模式：跳过需要真实桌面/GPU 的步骤（真浏览器 e2e、性能预算、生产界面门禁）。
 * 这不是"降低标准"，而是承认 CI runner 没有 GPU：性能阈值是红线，不能为了适应 runner 去调它。
 * 发版前本地必须跑完整的 `pnpm verify`。
 */
const ciMode = process.env.ERG_VERIFY_CI === '1'
const results = []

function run(step) {
  const started = Date.now()
  const result = spawnSync(step.command[0], step.command.slice(1), {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  const durationMs = Date.now() - started
  const ok = result.status === 0
  results.push({ id: step.id, status: ok ? 'PASS' : 'FAIL', durationMs })
  return ok
}

console.log('EasyRetroGame · verify\n')

let failed = false
for (const step of steps) {
  if (step.status === 'pending') {
    const label = `PENDING(step ${step.step})`
    console.log(`\n▶ ${step.id} — ${step.description}`)
    console.log(`  ${label}: 尚未实现，跳过执行`)
    results.push({ id: step.id, status: strict ? 'FAIL' : label, durationMs: 0 })
    if (strict) failed = true
    continue
  }
  if (ciMode && step.ci === 'skip') {
    console.log(`\n▶ ${step.id} — ${step.description}`)
    console.log('  SKIP(CI): 需要真实桌面/GPU，本地 `pnpm verify` 才能跑（见 scripts/verify.steps.mjs）')
    results.push({ id: step.id, status: 'SKIP(CI)', durationMs: 0 })
    continue
  }
  console.log(`\n▶ ${step.id} — ${step.description}`)
  if (!run(step)) failed = true
}

const width = Math.max(...results.map((r) => r.id.length))
console.log('\n── summary ──')
for (const r of results) {
  const time = r.durationMs > 0 ? `${(r.durationMs / 1000).toFixed(1)}s` : '-'
  console.log(`  ${r.id.padEnd(width)}  ${r.status.padEnd(12)} ${time}`)
}

const pendingCount = results.filter((r) => r.status.startsWith('PENDING')).length
if (pendingCount > 0) {
  console.log(`\n仍有 ${pendingCount} 个步骤待实现（见 scripts/verify.steps.mjs）。`)
}

console.log(failed ? '\nverify FAILED\n' : '\nverify OK\n')
process.exit(failed ? 1 : 0)
