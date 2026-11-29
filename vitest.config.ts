import { defineConfig } from 'vitest/config'

// 单元测试：纯 Node 环境、无外网、无 DOM。
// 浏览器内的渲染/音频/输入由 e2e（Playwright）覆盖。
export default defineConfig({
  test: {
    environment: 'node',
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    reporters: ['default'],
    passWithNoTests: false,
    // 联机仿真跑 900~1200 帧，带覆盖率插桩后会超过默认 5s；给足余量而不是削用例
    testTimeout: 20_000,
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'lcov'],
      include: ['packages/*/src/**/*.ts', 'apps/server/src/**/*.ts', 'apps/web/src/**/*.ts'],
      exclude: [
        // 纯类型/契约文件：没有可执行分支
        '**/src/index.ts',
        '**/*.d.ts',
        // 浏览器专属（在 e2e 里覆盖，node 下跑不到）：不计入覆盖率基线
        'apps/web/src/player/**',
        'apps/web/src/netplay/NetplayView.tsx',
        'apps/web/src/netplay/Lobby.tsx',
        'apps/web/src/netplay/JoinRoom.tsx',
        'apps/web/src/home/**',
        'apps/web/src/ui/**',
        'apps/web/src/App.tsx',
        'apps/web/src/dev/useDevMode.ts',
        'apps/web/src/dev/LoadingTestRom.tsx',
        // 部署入口（HTTPS 静态服务器 + 信令挂载）：由 rom-egress / prod-ui 门禁在真进程里覆盖
        'apps/server/src/main.ts',
        // 浏览器专属：WebGL 渲染器、AudioWorklet 播放器、WebRTC 传输（e2e 覆盖）
        'packages/av/src/renderer.ts',
        'packages/av/src/audio-player.ts',
        'packages/transport-webrtc/src/transport.ts',
      ],
      /**
       * 阈值不是"KPI"，是"防倒退"：低于它说明新增逻辑没有任何测试。
       * 数字取当前实测值下调几个点，留出正常波动的余量。
       */
      thresholds: {
        // 当前实测：lines 80% / branches 82% / functions 86%。
        // 阈值略低于实测（留正常波动余量），作用是"防倒退"而不是 KPI。
        // 加测试后请把这里往上抬一档，别让它变成永久下限。
        lines: 78,
        functions: 84,
        branches: 80,
        statements: 78,
      },
    },
  },
})
