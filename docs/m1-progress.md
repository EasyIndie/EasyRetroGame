# M1 进度

> 里程碑定义：`M1 单人可玩` → `M2 联机可玩` → `M3 可验收`

## 已完成

### 第 1 步 · 仓库骨架 ✅

- pnpm workspace（11 个 package + 2 个 app），TS strict（`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`verbatimModuleSyntax`）。
- **`pnpm verify`** 单命令校验：format → lint → typecheck → unit → e2e-smoke + 3 个 pending 占位（determinism / perf-budget / rom-egress）。
- `pnpm verify --strict` 在存在 pending 时失败 —— 保证"未实现"不会被静默跳过。
- `AGENTS.md`（AI 唯一入口 + 三条红线）、`tasks/` 模板与 001–003 任务规格。
- CI：`guard`（禁止 ROM 入库 + golden 变更告警）+ `verify` 两个 job。

**当前校验结果**

```
format       PASS
lint         PASS
typecheck    PASS   (14 workspaces)
unit         PASS   (29 tests, 12 files)
determinism  PENDING(step 4)
e2e-smoke    PASS   (chromium + webkit, 落地页渲染)
perf-budget  PENDING(step 23)
rom-egress   PENDING(step 22)
```

### 第 2 步 · ADR 基线 ✅

`docs/adr/0001–0005`：内核与前端、联机模型、ROM 边界、产品范围、构建环境。
其中 0005 固化两条用户决策的硬约束：**不使用容器**、**不使用任何本地虚拟化（含 QEMU）**。

## 环境事实（影响后续步骤）

- macOS 13.7.8 / Intel x86_64 / Node 24.18.0 / pnpm 12.23.0（corepack）/ python 3.9.6 / make 3.81 / gh 已认证 `wangzhizhou`。
- **Playwright 被钉在 1.55.0**：1.56 起不支持 macOS 13；webkit 使用 Playwright 的 `webkit_mac13_special` 构建，本地已实测通过。
- **Docker 与 QEMU 均不可用**（ADR 0005），`emsdk` 本地路径存在 Python 3.9 兼容风险。
- 因此第 3 步默认走 **A 路径：GitHub Actions 构建 wasm**，本机只下载产物并用 `coreBuildId` + sha256 校验。

## 遇到的坑（已解决，记录给后续 AI）

1. `pnpm 12` 把"忽略构建脚本"从警告升级为错误 `ERR_PNPM_IGNORED_BUILDS`，且配置项从 `onlyBuiltDependencies`（数组）改为 `allowBuilds`（mapping）：写在 `pnpm-workspace.yaml`，形如 `allowBuilds: { esbuild: true }`。
2. `allowImportingTsExtensions` 必须开启，否则 workspace 内 `.ts` 直接引用会 TS5097。
3. Playwright 用 `channel: 'chromium'` 复用完整浏览器，规避额外的 headless-shell 下载（本机网络较慢）。
4. 本机网络下载 Playwright 浏览器很慢（约 1 MB/6s）；已装好 chromium 318MB + webkit 77MB，后续无需重下。
5. chromium 需用 `channel: 'chromium'` 复用完整浏览器，否则默认去下 85MB 的 headless-shell。

## 下一步（第 3 步 · Spike-1）

- 建 `.github/workflows/build-cores.yml`：emsdk 固定版本 + QuickNES/FCEUmm → Release 资产（sha256 + `coreBuildId` + 源码 commit）。
- `scripts/fetch-cores.mjs`：下载 + 校验 + 写入 `packages/emulator-core/cores/manifest.json`。
- 通过闸门条件：同一 core 两次构建字节一致。

**待你确认**：是否授权我创建 GitHub 仓库并推送（`gh repo create`），因为 A 路径依赖远端 CI。若暂不推送，我先用 B 路径（本地 emsdk，版本 pin 到兼容 Python 3.9 的 3.1.x）跑通，待仓库就绪再切回 A。
