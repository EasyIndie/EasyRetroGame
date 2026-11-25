import { defineConfig } from 'vitest/config'

// 单元测试：纯 Node 环境、无外网、无 DOM。
// 浏览器内的渲染/音频/输入由 e2e（Playwright）覆盖。
export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    reporters: ['default'],
    passWithNoTests: false,
  },
})
