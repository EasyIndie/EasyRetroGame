# AGENTS.md

本仓库的**唯一 AI 入口**。开始任何改动前先读完这一屏。

## 1. 目录地图

```
apps/web            Vite + React 前端（唯一用户入口）
apps/server         信令/房间服务（永不接触 ROM、画面、输入流）
packages/protocol   跨端协议真源（手写校验、版本号）
packages/emulator-core  libretro core 的 wasm 封装（帧步进/输入/存档/帧缓冲）
packages/av         帧调度、渲染、音频参数基线
packages/input      手柄位编码（RetroArch 位序，不可改）
packages/rom        iNES 解析、mapper 白名单、本机 IndexedDB（服务端零接触）
packages/netplay    延迟锁步引擎、会话层、desync 检测
packages/hash       可移植同步 SHA-256（前端禁止引 node:crypto）
packages/transport-webrtc / transport-broadcast / transport-loopback  传输实现（同一 Transport 接口）
packages/testkit    headless 运行器、输入脚本、网络仿真（禁止进生产 bundle）
packages/telemetry  性能埋点与百分位算法
fixtures/           脚本生成的开源测试 ROM（不入库）· fixtures/private/ 私有 ROM（gitignore）
golden/             确定性黄金哈希（人类审批才能改）
docs/adr/           决策记录（改架构前必须新增或修改）
docs/deploy-nas.md  NAS 内网部署（反向代理 / systemd / TLS）
deploy/             easyretro.service · 环境变量模板
tasks/NNN-*.md      单个任务规格：目标 · 非目标 · 验收命令 · 风险
scripts/verify.mjs  校验编排；scripts/verify.steps.mjs 是步骤真源
```

## 2. 校验：只有一条命令

```bash
pnpm install     # 首次
# 15 个步骤全绿（format / worklet-sync / lint / typecheck / unit+覆盖率 / cores /
# determinism / turbo-perf / audio-sim / e2e-smoke / e2e-netplay / e2e-heavy /
# prod-ui / perf-budget / rom-egress）
pnpm verify
pnpm verify --strict   # pending 也算失败（当前已无 pending，等价于 verify）
ERG_VERIFY_CI=1 pnpm verify   # CI 子集：跳过 e2e / perf-budget / prod-ui（runner 无 GPU）
ERG_E2E_NO_WEBKIT=1 pnpm e2e  # 某台机器未装 webkit 时临时降级
pnpm serve                    # 唯一服务：构建 + 静态页面 + 信令（https://<IP>:4173，单进程单端口）
pnpm serve:only               # 同上但不重新构建（复用现有 dist）
pnpm --filter @erg/server dev # 只起信令 :8787（开发时配合 pnpm dev 用；e2e 会自己拉起）
node scripts/e2e-netplay.mjs  # 联机真链路：广播双标签 / 真 P2P / 中继降级 / ROM 直传（verify 已含）
```

Playwright 固定 **1.55.0**（1.56 起不支持 macOS 13，见 ADR 0005）。chromium 跑完整浏览器二进制（`channel: 'chromium'`），不需要额外的 headless-shell 下载。

提交前必须 `pnpm verify` 全绿。**不要**自己拼 `eslint` / `tsc` / `vitest` 的组合绕过它。

## 3. 内核构建（本地路径 B，见 ADR 0005）

```bash
# 首次：emsdk 在 ~/.erg/emsdk（3.1.64），上游 core 在 ~/.erg/cores
git clone https://github.com/libretro/QuickNES_Core ~/.erg/cores/QuickNES_Core
EMSDK=~/.erg/emsdk CORE_SRC=~/.erg/cores pnpm cores:build quicknes
pnpm cores:verify        # sha256 + coreBuildId 可重算
pnpm fixtures:build      # 生成无版权争议的测试 ROM（不入库）
```

改内核=改 `packages/emulator-core/tools/core-defs.mjs`，会同时改变 `coreBuildId`，必须重编并提交 manifest + 制品。

## 4. 代码边界（硬约束）

1. **模拟逻辑不得依赖 `requestAnimationFrame` 的 delta**：帧推进只能由 `packages/av` 的固定步长累加器驱动。
2. **模拟运行在 Web Worker 内**：该文件中禁止访问 `document`、`window`、`localStorage`。
3. **ROM 字节永远不离开设备**：除对端握手所需的 SHA-1 外，任何 `fetch`/`WebSocket`/`DataChannel` 载荷都不得包含 ROM 内容。新增网络调用必须在 PR 说明里写明"不含 ROM"。
4. **协议版本与手柄位序一旦发布即冻结**：变更需同时升 `PROTOCOL_VERSION` 并说明兼容策略。
5. `packages/*` 之间只允许通过 `package.json` 的 `exports` 互相引用，禁止 `../../other-package/src` 这类相对穿透。

## 5. AI 三条红线（人类审批才能动）

1. `golden/**` 下的哈希值。
2. `packages/protocol` 的 `PROTOCOL_VERSION` 与消息 schema。
3. 性能阈值（`packages/testkit/tools/check-perf-budget.mjs` 的 `BUDGET`、ADR 中的指标）。

违反以上任一条，PR 会被直接打回，无论 CI 是否绿。

## 6. 私有 ROM 约定

- 仓库内只允许放**开源/自由许可**的测试 ROM，位于 `fixtures/`。
- 私有 ROM（如魂斗罗）只通过环境变量注入：`ROM_CONTRA=/abs/path/to/contra.nes pnpm test`。
- 任何情况下都不得把 `.nes` 文件、其 base64、或其内容片段提交进仓库（`.gitignore` 已覆盖，测试用例也会断言）。

## 7. 工作方式

- **提交身份**：仓库已设本地 `user.name` / `user.email`
  （`wangzhizhou <824219521@qq.com>`，该邮箱已在 GitHub 账号上验证，提交能正常关联）。
  **不要**用 `git -c user.name=...` 另编一个身份 —— 编出来的邮箱不绑账号，提交在 GitHub 上
  会是灰色的"未关联"状态，谁都认不出来。
- **不打 tag、不发 release**：`main` 直推（快速迭代期）。提交信息是第一手变更记录，
  `CHANGELOG.md` 按版本段落合并。
- **一个 task 一个 commit**：`tasks/NNN-slug.md` 存在才动手；提交信息引用编号，如 `feat(netplay): lockstep engine (task 009)`。
- 一次只做一件事；跨任务的重构必须先写 ADR。
- 不确定时**先写失败测试**，再实现。
- 不要引入新依赖来"顺便美化代码"：新增依赖需在 PR 描述里给出体积与必要性说明。
- 不要修改 `.npmrc` 的 `save-exact`，不要放宽 `tsconfig` 的严格选项。

## 8. 当前阶段

v0.2：已发布 v0.1（M1/M2/M3 结项），当前重点是「房主 → 受邀方 ROM 直传」与合集管理。
进度与限制见 `CHANGELOG.md`；过程记录见 `docs/log/`。新功能仍按
issue → task → failing test → PR → 门禁 → 5 分钟人工验收 推进。
