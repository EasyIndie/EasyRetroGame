# 003 · Spike-1 内核可构建性

## 目标

产出可复现、可校验的 `quicknes.wasm` 与 `fceumm.wasm`，并给出 `coreBuildId`。
决定采用路径 A（GitHub Actions 构建）或 B（本地原生 emsdk）。

## 非目标

- 不实现 JS harness（第 8 步）。
- 不追求体积优化。

## 验收（可执行）

- `pnpm cores:verify` → 校验已下载产物的 sha256 与 `coreBuildId` 清单一致
- 同一 core 连续构建两次（CI 或本地）→ 产物字节完全一致（`shasum -a 256` 相同）
- `coreBuildId` = sha256(core commit + emsdk 版本 + 编译参数) 的前 16 位

## 手工验收（5 分钟）

1. 在浏览器 DevTools 中加载 wasm，确认可 `WebAssembly.instantiate`。
2. 打印 `coreBuildId`，与清单一致。

## 风险 / 回滚

- 若 CI 构建耗时过长，可缓存 emsdk 与 ccache；若为可选性差异导致不可复现，退回固定 docker 之外的方案是被禁止的（见 ADR 0005），应改为固定 build 目录挂载顺序与时间戳剥离（`ZERO_AR_DATE`）。
