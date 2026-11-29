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
  workers: process.env.CI ? 2 : undefined,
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
    // channel: 'chromium' 使用完整浏览器二进制（不依赖 chromium-headless-shell 额外下载）
    { name: 'chromium', use: { ...devices['Desktop Chrome'], channel: 'chromium' } },
    ...(withWebkit ? [{ name: 'webkit', use: { ...devices['Desktop Safari'] } }] : []),
  ],
  webServer: {
    command: 'pnpm --filter @erg/web dev --port 5173 --strictPort',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
})
