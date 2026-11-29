import js from '@eslint/js'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '**/*.d.ts',
      'packages/emulator-core/cores/**',
      'fixtures/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    /**
     * React Hooks 规则：effect 依赖写错不会让类型检查失败，但会变成运行期 bug
     * （我们踩过：`usePlayer` 的 effect 依赖里带上 profile，改一次键位就把整局 dispose 掉）。
     * 这两条规则能把这类问题提前到 lint 阶段。
     */
    files: ['apps/web/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      // 用 error 而不是 warn：warn 在 CI 里不会失败，等于没有这条规则
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  {
    // 这些文件里含 `page.evaluate()` 的浏览器上下文代码
    files: [
      '**/tools/bench-browser.mjs',
      '**/tools/bench-turbo.mjs',
      // 这些脚本里有 `page.evaluate()` 的浏览器上下文代码（在页面里跑）
      '**/tools/check-perf-budget.mjs',
      '**/tools/check-rom-egress.mjs',
      '**/tools/check-prod-ui.mjs',
    ],
    languageOptions: {
      globals: {
        performance: 'readonly',
        requestAnimationFrame: 'readonly',
        document: 'readonly',
        globalThis: 'readonly',
        fetch: 'readonly',
      },
    },
  },
  {
    files: ['**/audio-worklet.js'],
    languageOptions: {
      globals: { AudioWorkletProcessor: 'readonly', registerProcessor: 'readonly', sampleRate: 'readonly' },
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: {
        console: 'readonly',
        process: 'readonly',
        URL: 'readonly',
        Buffer: 'readonly',
        TextDecoder: 'readonly',
        TextEncoder: 'readonly',
        setTimeout: 'readonly',
      },
    },
  },
)
