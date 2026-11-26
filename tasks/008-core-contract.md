# 008 · 内核接口契约 + mock/wasm 双实现

## 目标

定义上层唯一依赖的 `Emulator` 契约，并提供两个行为一致的实现（纯 JS mock 与真实 wasm 内核），
用同一套契约用例双向验证，避免"契约只在真实内核里成立"。

## 非目标

- 不做渲染（WebGL）、不做音频播放（AudioWorklet）——第 9 步。
- 不做 Worker 隔离——第 9 步。

## 验收（可执行）

- `pnpm typecheck`：契约面不含 libretro C ABI、不含 emscripten 类型
- `pnpm test`：`test/contract.test.ts` 对 mock 与 wasm 各跑同一组 9 项用例，全部通过
- `pnpm determinism`：改用契约实现后，golden 哈希**必须不变**（证明重构无行为漂移）

## 手工验收

1. 在 `contract.test.ts` 里临时改一条断言（例如把 fps 上限改小），两个实现应同时失败——说明用例确实是共享的。

## 风险 / 回滚

- `Emulator` 契约一旦被上层广泛使用，改动成本高；新增方法优先用可选能力探测（如 `stateSize === 0` 表示不支持存档），而不是版本号。
