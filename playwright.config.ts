import { defineConfig, devices } from '@playwright/test'

// macOS 13 (Ventura) 满足 Playwright 1.55 的最低系统要求（1.56 起不再支持 mac13）。
// webkit 使用 Playwright 的 mac13 frozen 构建（webkit_mac13_special），已在本机安装并验证通过。
// 若某台机器上尚未下载 webkit，用 ERG_E2E_NO_WEBKIT=1 临时降级为只跑 chromium。
// 完整矩阵（3 OS × 3 浏览器）在第 19 步发版前手动执行。
const withWebkit = process.env.ERG_E2E_NO_WEBKIT !== '1'

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  /**
   * 并行度要压住：一批用例要真起 wasm 内核 + 2~3 个页面（联机/观战/直传/存档），
   * 不设上限时本机会跑到 CPU 数量那么多的 worker，互相抢 CPU → 随机超时。
   * 重用例另有 `heavy` 项目串行跑（见下方 projects）。
   */
  workers: 3,
  /** 单条用例超时：重内核用例在并行下会慢到 20s+，默认 30s 太紧 */
  timeout: 45_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    trace: 'on-first-retry',
    /**
     * e2e 默认打开「开发者模式」（运行时的 localStorage 开关，`erg.devmode=1`）。
     *
     * 以前靠构建期 `import.meta.env.DEV` 自动开启，现在没有这层区别了：
     * 测试要用的 `?core=mock`、指标面板、内置测试 ROM 全部挂在这个开关后面，
     * 所以在浏览器上下文初始化时直接把它打开——用例本身不用每处都写一遍。
     * 想验证"关掉开发者模式后是什么样"的用例，自己 `localStorage.clear()` 即可。
     */
    /**
     * 关掉后台标签页的定时器节流。
     *
     * 联机用例天生要"两个标签页同时跑"：被切到后台的那个会被 Chromium 限流到 1 次/秒，
     * 于是锁步的另一端永远等不到输入 —— 表现是"帧号卡住不动"，看起来像产品坏了。
     */
    launchOptions: {
      args: [
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
      ],
    },
    storageState: {
      cookies: [],
      origins: [
        {
          origin: 'http://127.0.0.1:5173',
          localStorage: [{ name: 'erg.devmode', value: '1' }],
        },
      ],
    },
  },
  projects: [
    /**
     * 重用例（多个页面 + 真 wasm + 传输）单独作为一个**串行**项目跑。
     *
     * 为什么拆：它们在并行时会互相抢 CPU，实测会随机 45s 超时；
     * 而它们覆盖的恰恰是最关键的三条路径（观战、ROM 直传、电池存档）。
     * 拆出去之后它们仍然是门禁的一部分，只是不跟 80 条快用例抢资源。
     */
    {
      name: 'heavy',
      testMatch: /(spectate|rom-handoff|sram)\.spec\.ts/,
      fullyParallel: false,
      workers: 1,
      use: { ...devices['Desktop Chrome'], channel: 'chromium' },
    },
    {
      name: 'chromium',
      testIgnore: /(spectate|rom-handoff|sram)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], channel: 'chromium' },
    },
    ...(withWebkit
      ? [
          {
            name: 'webkit',
            testIgnore: /(spectate|rom-handoff|sram)\.spec\.ts/,
            use: { ...devices['Desktop Safari'] },
          },
        ]
      : []),
  ],
  /**
   * 两个服务：Vite（页面）+ 信令（大厅/联机用例依赖 `/signal` 代理）。
   *
   * 之前只起 Vite，大厅用例靠"开发者本机恰好开着 :8787"才绿 —— 典型的隐式依赖，
   * 在 CI 上 100% 失败（ECONNREFUSED 127.0.0.1:8787）。现在由 Playwright 自己拉起。
   */
  webServer: [
    {
      command: 'pnpm --filter @erg/web dev --port 5173 --strictPort',
      url: 'http://127.0.0.1:5173',
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      command: 'ERG_SIGNAL_ONLY=1 pnpm --filter @erg/server dev',
      // 用 port 而不是 url：这个服务只接受 WebSocket，普通 GET 会返回 426（Playwright 会判定"没就绪"）
      port: 8787,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
})
