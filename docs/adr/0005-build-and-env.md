# ADR 0005 · 构建与运行环境（无容器 / 无虚拟化）

- 状态：已接受（硬约束）
- 日期：2026-11

## 背景

开发机为 **macOS 13.7.8 (Ventura) / Intel x86_64**（见 `docs/env.md`）。

- Docker Desktop 最新版已不再支持该 macOS 版本；旧版 Docker Desktop 亦不可靠。
- Apple 官方替代品不可用：`apple/container` 要求 Apple silicon + macOS 26；`Virtualization.framework` 在 Intel Mac 上不支持 Linux 客户机。
- 用户明确要求：**不使用 QEMU 等模拟/虚拟化方案**（性能不可接受）。

## 决策

1. **本仓库不使用任何容器**：无 Dockerfile、无 docker-compose、无 devcontainer。
2. **本仓库不使用任何本地虚拟化**：QEMU / Lima / UTM / Colima / Podman / Vagrant 一律禁止。
3. 需要 Linux 时，唯一允许的执行环境是 **GitHub Actions 远端 runner**（`ubuntu-24.04`）。
4. 本地依赖尽量"零安装"：
   - pnpm 通过 `corepack`（Node 自带）提供；
   - 单元测试与类型检查纯 Node；
   - 需要 Linux 或高版本工具的构建（如 wasm 内核）交给 CI。
5. **wasm 内核构建路径（第 3 步落定）**：
   - 主路径 **A**：GitHub Actions 编译 core → 上传为 Release 资产（附 `sha256` + 源码 commit + emsdk 版本）→ 本地用 `scripts/fetch-cores.mjs` 下载并校验。本地因此**不需要任何编译器**。
   - 备选 **B**：本地原生 `emsdk`（版本 pin），仅在本机 Python/macOS 版本兼容时使用；仍然不使用容器。
6. **制品可信性**：所有 `.wasm` 必须能通过 `coreBuildId`（= core commit + emsdk 版本 + 编译参数的哈希）与 sha256 双向校验；CI 重新构建必须字节一致（可复现构建），否则阻断合并。

## 理由

- 环境限制是客观的，绕开它的成本（性能、维护）远大于收益。
- "CI 构建 + 本地下载"同时解决了另一个问题：**确定性**。所有人拿到的 core 是同一份产物，`coreBuildId` 才有意义。

## 后果

- 修改内核参数必须走 PR + CI，不能在本地"改了试试"（这是好事）。
- 本地 E2E 浏览器版本受 macOS 13 限制：Playwright 固定为 **1.55.0**（1.56 起不再支持 mac13），WebKit 使用 Playwright 的 `webkit_mac13_special` 构建；CI 上跑完整 chromium + webkit。
- 任何"需要 Linux"的新需求，先问：能否用 Node 原生实现？不能则进 CI，不进本机。

## 实施记录（2026-11）

- 因"先留本地、功能验收后再推送"，当前**实际启用路径 B**：`~/.erg/emsdk`（3.1.64）+ `~/.erg/cores`（上游 commit 由 `core-defs.mjs` 锁定）。
- 已实测：两次独立构建字节完全一致；`pnpm cores:verify` 可校验 sha256 并能重算 `coreBuildId`。
- 仓库**提交 wasm 制品**（379KB），使离线环境也能跑测试；制品身份由 manifest 的 sha256 + buildId 保证。
- 推送仓库后切换/补充路径 A（CI 构建 + Release 资产），两者必须产出一致的 sha256，否则视为构建不可复现并阻断合并。
- 记录：emsdk 新版本要求 Python ≥3.10，本机系统 Python 为 3.9.6，通过 `EMSDK_PYTHON=python3.12` 解决，不影响系统环境。
