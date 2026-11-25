# docs/env.md — 开发环境基线

> 采集时间：见 git 首次提交。此文件是后续所有 ADR 的环境前提，变更需说明原因。

## 实测环境（开发机）

| 项           | 值                                    | 结论                                                    |
| ------------ | ------------------------------------- | ------------------------------------------------------- |
| macOS        | 13.7.8 (Ventura), build 22H730        | ✅ 满足 Playwright（≥ macOS 12）与 Node 24              |
| CPU 架构     | `x86_64`（Intel）                     | ⚠️ 影响项见下                                           |
| Node         | v24.18.0                              | ✅ 满足 `engines >= 22`                                 |
| pnpm         | 12.23.0（经 `corepack enable pnpm`）  | ✅ 无需 sudo                                            |
| npm          | 11.16.0                               | 仅用于 corepack 引导                                    |
| git          | 2.39.2 (Apple Git-143)                | ✅                                                      |
| python3      | 3.9.6（系统自带）                     | ⚠️ 若用本地 emsdk，需确认其要求（emsdk 3.1.x 兼容 3.9） |
| make         | GNU Make 3.81                         | ✅ 够用（libretro core Makefile）                       |
| clang        | Apple clang 14.0.3                    | ✅ 原生编译；wasm 编译不使用它                          |
| Xcode CLT    | `/Library/Developer/CommandLineTools` | ✅                                                      |
| Homebrew     | 7.0.15                                | ✅ 可用（注意新版 formula 可能放弃 macOS 13）           |
| GitHub CLI   | 2.93.0，账号 `wangzhizhou` 已登录     | ✅ 可用 GitHub Actions                                  |
| emcc / emsdk | 未安装                                | — 见 ADR 0005                                           |
| Docker       | **不使用**                            | 见下                                                    |

## 两条硬约束（不可被后续 ADR 推翻，除非用户明确改变）

1. **不使用任何容器**：Docker Desktop 最新版已不支持本机 macOS 版本，且本项目构建链路不需要容器。
2. **不使用任何本地虚拟化/模拟执行环境**：QEMU / Lima / UTM / Colima / Podman 一律排除（性能不可接受）。需要 Linux 环境时只允许 `GitHub Actions` 远端 runner。

## Apple 官方方案评估（结论：不可用）

| 方案                       | 要求                                                                       | 本机             |
| -------------------------- | -------------------------------------------------------------------------- | ---------------- |
| `apple/container`          | Apple silicon + macOS 26+（上游 README 明示不支持旧版 macOS）              | ❌               |
| `Virtualization.framework` | macOS 11+；Linux 客户机仅限 Apple silicon（Intel Mac 只能跑 macOS 客户机） | ❌ 无 Linux 能力 |

## wasm 构建路径（决定见 ADR 0005）

- **A（默认）**：GitHub Actions `ubuntu` runner 编译 core → Release 资产（附 sha256 + 源码 commit），本地只下载产物。
- **B（离线备选）**：本地原生 `emsdk`，版本 pin 到与本机兼容的版本；不使用容器。

## 老 macOS 注意事项

- Homebrew 已逐步放弃 macOS 13，**优先使用官方 tarball / corepack /项目内置脚本**，不要把 brew 作为唯一来源。
- Playwright 浏览器二进制下载到 `~/Library/Caches/ms-playwright`，如遇版本不兼容，先降 Playwright 版本而不是升级系统。
