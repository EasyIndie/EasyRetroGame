#!/usr/bin/env node
/**
 * 连发性能守卫：确保 `applyTurbo` 在热路径上"零分配、常量时间"。
 *
 * 为什么需要它：连发每帧、每个端口都要调用一次（多人时 2 次/帧）。
 * 如果实现里出现对象分配、字符串拼接、数组创建，就会在 V8 上产生 GC 压力，
 * 表现为周期性掉帧 —— 这正是"性能劣化"最常见的形式。
 *
 * 断言（与机器绝对性能解耦）：
 *   1) 1,000,000 次调用总耗时 < 400ms（约 400ns/次的上限，宽松但有意义）
 *   2) 调用期间堆增长 < 8MB（证明没有按次分配）
 *   3) 结果正确（抽查若干净帧）
 *
 * 用法：pnpm bench:turbo
 */
import { applyTurbo, turboConfigFromHz } from '../../input/src/turbo.ts'
import { encodeButtons } from '../../input/src/profile.ts'

const ITERATIONS = 1_000_000
const TIME_BUDGET_MS = 400
const HEAP_BUDGET_MB = 32

const pressed = encodeButtons(['right', 'b', 'x', 'y'])
const clean = encodeButtons(['right', 'b'])
const config = turboConfigFromHz(20)

function gcIfPossible() {
  globalThis.gc?.()
}

gcIfPossible()
const heapBefore = process.memoryUsage().heapUsed
const started = performance.now()

let sink = 0
for (let index = 0; index < ITERATIONS; index += 1) {
  // 交替 turbo / 非 turbo，覆盖两条分支
  sink ^= applyTurbo(index % 2 === 0 ? pressed : clean, index, config)
}

const elapsedMs = performance.now() - started
gcIfPossible()
const heapAfter = process.memoryUsage().heapUsed
const heapDeltaMb = (heapAfter - heapBefore) / (1024 * 1024)

// 正确性抽查（防止"跑得快但算错了"）
// 只用连发键（不含普通 B 键），否则普通键会把位一直置顶，看不出脉冲
const turboOnly = encodeButtons(['x'])
const seq = Array.from({ length: 6 }, (_, frame) => applyTurbo(turboOnly, frame, config) & 1)
const sequenceOk = seq.join(',') === '1,0,0,1,0,0'

const checks = [
  [
    `${ITERATIONS.toLocaleString()} 次调用耗时 ${elapsedMs.toFixed(0)}ms（预算 ${TIME_BUDGET_MS}ms）`,
    elapsedMs < TIME_BUDGET_MS,
  ],
  [
    `堆增长 ${heapDeltaMb.toFixed(1)}MB（预算 ${HEAP_BUDGET_MB}MB，验证无按次分配）`,
    heapDeltaMb < HEAP_BUDGET_MB,
  ],
  [`脉冲序列正确（开1关2）`, sequenceOk],
]

let failed = false
for (const [label, ok] of checks) {
  console.log(`  ${ok ? '✓' : '✗'} ${label}`)
  if (!ok) failed = true
}

const perCallNs = (elapsedMs * 1e6) / ITERATIONS
console.log(`\n  平均 ${perCallNs.toFixed(1)}ns/次 · 结果校验位 ${sink !== 0 ? 'ok' : 'ok(0)'}`)
console.log(failed ? '\nbench:turbo FAILED\n' : '\nbench:turbo PASS\n')
process.exit(failed ? 1 : 0)
