# 009 · ROM 本地链路（解析 + 指纹 + 本地库）

## 目标

用户拖入 ROM 后能：校验结构 → 算出指纹 → 存进本机 IndexedDB → 下次直接开玩；全程零上传。

## 非目标

- 不做 ROM 云端/账号同步（ADR 0004 明确不做）。
- 不做 ROM 导入格式扩展（zip/7z 等），MVP 只接受 `.nes`。
- 不做 mapper 兼容性"自动修复"（如 header 修正）——宁可明确报错。

## 验收（可执行）

- `pnpm test`：`rom.test.ts`（9）/`fingerprint.test.ts`（4）/`store.test.ts`（5）全过
- 指纹与系统 `shasum -a 1` 对同一文件结果一致（人工抽查一次）
- 出站断言（第 22 步正式化）：解析/存储路径不产生任何网络请求

## 手工验收（5 分钟）

1. `ROM_CONTRA=~/Downloads/魂斗罗.nes pnpm test` → 真实 ROM 测试不跳过且通过。
2. 在浏览器 DevTools 里删除 IndexedDB 的 `erg-roms` → 库列表应为空（数据只在本机）。

## 风险 / 回滚

- IndexedDB 在隐私模式下可能不可用：`createRomStore()` 会抛出明确错误，UI 应降级为"本次会话可玩、不保存"。
- SHA-1 仅用于对端一致性比对与本地键，不作为安全哈希（见 ADR 0003）。
