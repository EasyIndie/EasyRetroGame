/**
 * `pnpm verify` 的唯一真源。
 *
 * status:
 *   'ready'   -> 必须通过，否则 verify 失败
 *   'pending' -> 尚未实现的步骤，必须在 summary 中显示，且 --strict 时失败
 *
 * ci: 'skip' -> 该步骤需要真实桌面/GPU（真浏览器渲染或性能采样），
 *               `ERG_VERIFY_CI=1` 时跳过并在 summary 里标 SKIP(CI)。
 *               发版前必须在本地跑完整的 `pnpm verify`（这一点写在 README 里）。
 *
 * 把 pending 改成 ready 必须与对应实现放在同一个 PR 里，禁止先改这里后补实现。
 */
export const steps = [
  {
    id: 'format',
    status: 'ready',
    description: 'Prettier 格式检查',
    command: ['prettier', '--check', '.'],
  },
  {
    id: 'worklet-sync',
    status: 'ready',
    description: 'AudioWorklet 资源与源文件一致（防止 dev 下静默无声音）',
    command: ['node', 'scripts/sync-worklet.mjs', '--check'],
  },
  {
    id: 'lint',
    status: 'ready',
    description: 'ESLint (flat config)',
    command: ['eslint', '.'],
  },
  {
    id: 'typecheck',
    status: 'ready',
    description: 'TypeScript 严格类型检查（全部 workspace）',
    command: ['pnpm', '-r', '--if-present', 'typecheck'],
  },
  {
    id: 'unit',
    status: 'ready',
    description: 'Vitest 单元测试（纯 Node、无外网）+ 覆盖率阈值',
    command: ['vitest', 'run', '--coverage'],
  },
  {
    id: 'cores',
    status: 'ready',
    description: '内核制品校验（sha256 + coreBuildId 可重算）',
    command: ['pnpm', 'cores:verify'],
  },
  {
    id: 'determinism',
    status: 'ready',
    description: '确定性黄金哈希（3 次运行逐位一致 + 存档恢复 + 与 golden 比对）',
    command: ['pnpm', 'determinism'],
  },
  {
    id: 'turbo-perf',
    status: 'ready',
    description: '连发热路径性能守卫（零分配、常量时间）',
    command: ['node', '--expose-gc', 'packages/testkit/tools/bench-turbo.mjs'],
  },
  {
    id: 'audio-sim',
    status: 'ready',
    description: '音频管线闭环仿真（丢帧/补静音/音调比摆动/队列延迟）',
    command: ['node', 'packages/testkit/tools/audio-sim.mjs', '--seconds', '40'],
  },
  {
    id: 'e2e-smoke',
    status: 'ready',
    ci: 'skip',
    description: 'Playwright smoke（chromium + webkit）',
    // 快用例并行跑
    command: ['playwright', 'test', '--grep', '@smoke', '--project=chromium', '--project=webkit'],
  },
  {
    /**
     * 联机真链路：真 WebSocket 信令 + 真 WebRTC DataChannel + 中继降级 + ROM 直传。
     *
     * 这是"两台设备之间"的那部分自动化：同一台机器上用两个浏览器上下文模拟两端，
     * 走的是和真机**完全相同**的代码路径（信令、ICE、DataChannel、锁步、直传校验）。
     * 真机仍要人工验收的部分只剩：跨网段的 NAT 打洞、手机浏览器、扫码。
     */
    id: 'e2e-netplay',
    status: 'ready',
    description: '联机真链路：本机双标签 / 真 P2P / 中继降级 / ROM 直传（需要真建链）',
    command: ['node', 'scripts/e2e-netplay.mjs'],
  },
  {
    id: 'e2e-heavy',
    status: 'ready',
    ci: 'skip',
    description: 'Playwright 重用例（观战 / ROM 直传 / 电池存档），串行跑',
    // 这些用例要多页面 + 真 wasm + 传输；和 80 条快用例抢 CPU 会随机超时，
    // 所以放到独立阶段串行执行（仍然是门禁的一部分）。
    command: ['node', 'scripts/e2e-heavy.mjs'],
  },
  {
    id: 'prod-ui',
    status: 'ready',
    ci: 'skip',
    description: '正式版界面门禁（无「开发」标签 / 无测试入口 / 无运行指标）',
    command: ['node', 'packages/testkit/tools/check-prod-ui.mjs'],
  },
  {
    id: 'perf-budget',
    status: 'ready',
    ci: 'skip',
    step: 23,
    description: '性能预算门禁（真内核：FPS / 帧间隔 p95 / 分段耗时 / 补静音 / 内存）',
    command: ['node', 'packages/testkit/tools/check-perf-budget.mjs'],
  },
  {
    id: 'rom-egress',
    status: 'ready',
    step: 22,
    description: '法务安全：出站流量不含 ROM 内容（任意 32 字节窗口）',
    command: ['node', 'packages/testkit/tools/check-rom-egress.mjs'],
  },
]
