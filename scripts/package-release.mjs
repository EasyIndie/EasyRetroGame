#!/usr/bin/env node
/**
 * 生成 NAS 用的**自包含**发布目录 `release/`：
 * 不要求 NAS 上安装 pnpm、构建工具或 npm 依赖。
 *
 * 目录结构（运行时只需要 Node 22.18+）：
 *   apps/web/dist                         构建好的前端（含 wasm、audio-worklet）
 *   apps/server/src                       服务端 TypeScript（Node 直接剥离类型）
 *   apps/server/package.json
 *   apps/server/node_modules/ws
 *   apps/server/node_modules/@erg/protocol -> ../../../../packages/protocol（symlink）
 *   packages/protocol                     协议源码（被上面的 symlink 引用）
 *
 * 关键：protocol 必须通过 symlink 指到 node_modules 之外——Node 拒绝在
 * node_modules 目录下做 TypeScript 类型剥离（ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING）。
 *
 * 用法：
 *   pnpm release:nas
 *   ERG_SKIP_BUILD=1 pnpm release:nas
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RELEASE = join(ROOT, 'release')
const DIST = join(ROOT, 'apps/web/dist')

if (!process.env.ERG_SKIP_BUILD) {
  execFileSync('pnpm', ['--filter', '@erg/web', 'build'], { cwd: ROOT, stdio: 'inherit' })
}
if (!existsSync(join(DIST, 'index.html'))) {
  console.error('缺少 apps/web/dist/index.html，先执行 pnpm --filter @erg/web build')
  process.exit(1)
}

const wsDir = join(ROOT, 'apps/server/node_modules/ws')
if (!existsSync(wsDir)) {
  console.error('缺少 ws 依赖（先 pnpm install）')
  process.exit(1)
}

rmSync(RELEASE, { recursive: true, force: true })
mkdirSync(join(RELEASE, 'apps/server/node_modules/@erg'), { recursive: true })
mkdirSync(join(RELEASE, 'apps/web'), { recursive: true })
mkdirSync(join(RELEASE, 'packages'), { recursive: true })

cpSync(DIST, join(RELEASE, 'apps/web/dist'), { recursive: true })
cpSync(join(ROOT, 'apps/server/src'), join(RELEASE, 'apps/server/src'), { recursive: true })
cpSync(join(ROOT, 'apps/server/package.json'), join(RELEASE, 'apps/server/package.json'))
cpSync(join(ROOT, 'packages/protocol'), join(RELEASE, 'packages/protocol'), {
  recursive: true,
  filter: (source) => !source.includes('/test/'),
})
// 与 pnpm 的 workspace link 一致：protocol 的真实路径在 node_modules 之外
symlinkSync('../../../../packages/protocol', join(RELEASE, 'apps/server/node_modules/@erg/protocol'))
cpSync(wsDir, join(RELEASE, 'apps/server/node_modules/ws'), { recursive: true, dereference: true })

writeFileSync(
  join(RELEASE, 'README.txt'),
  `EasyRetroGame release\n\n运行（Node 22.18+）：\n  node apps/server/src/main.ts\n\n常用环境变量：\n  ERG_PORT=4173\n  ERG_HOST=0.0.0.0\n  ERG_HTTP=0        # 1 = 反向代理模式（HTTP 上游）\n  ERG_TLS_CERT/ERG_TLS_KEY（正式证书）\n  ERG_TLS_SAN（自签证书额外域名/IP）\n\n健康检查：GET /healthz\n`,
)

console.log(`✓ release/ 已生成（${RELEASE}）`)
