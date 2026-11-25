# 001 · 仓库骨架与单命令校验

## 目标

建立 pnpm workspace + 严格 TS + 单命令 `pnpm verify`，让 AI 与人只需记住一条命令即可自证改动正确。

## 非目标

- 不实现任何模拟逻辑、不引入 UI 组件库、不引入 Turbopack/Turbo 等额外构建编排。
- 不配置部署、不配置 CDN。

## 验收（可执行）

- `pnpm install && pnpm verify` → 末尾输出 `verify OK`
- `pnpm verify --strict` → 因存在 pending 步骤而失败（这是预期行为，证明 pending 不被静默忽略）
- `git ls-files | grep -Ei '\.nes$'` → 无输出

## 手工验收（5 分钟）

1. `pnpm dev` 打开 http://127.0.0.1:5173，看到落地页与 ROM 拖拽占位区。
2. 页面底部显示目标游戏、帧率基线、协议版本、mapper 白名单。

## 风险 / 回滚

- 若 pnpm 12 的 `allowBuilds` 配置变更，安装会以 `ERR_PNPM_IGNORED_BUILDS` 失败；改 `pnpm-workspace.yaml` 的 `allowBuilds` 即可，不要改为全局忽略脚本。
