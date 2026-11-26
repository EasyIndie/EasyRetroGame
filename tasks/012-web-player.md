# 012 · 播放器 UI + HUD

## 目标

用户从落地页拖入 ROM（或点内置测试 ROM）→ 校验 → 进入播放器 → 开始游戏，全过程零上传。

## 非目标

- 不做全屏 API、虚拟手柄、键位设置面板（改键逻辑已在 @erg/input，UI 留到 v0.2）。
- 不做联机入口（第 14/17 步）。

## 验收（可执行）

- `pnpm e2e`：4 个 @smoke 用例 × 2 浏览器全过
  - 加载内置测试 ROM 进入播放器
  - 开始后 HUD 显示 playing、FPS > 20、画布非黑像素 > 50%
  - 非法 ROM 给出含 "NES" 的可读错误且不进播放器
  - 暂停/继续/退出，退出后本机 ROM 库出现该条目
- `pnpm --filter @erg/web build`：产物含独立 `audio-worklet-*.js`（不得内联为 data: URL）

## 手工验收（5 分钟）

1. `pnpm dev` 打开页面，点"内置测试 ROM 试玩" → 开始 → 看到滚动画面。
2. 刷新页面 → 本机 ROM 列表中仍有该条目（IndexedDB），点一下即可再玩。
3. 删除条目后刷新，列表为空（证明只在本机）。

## 风险 / 回滚

- AudioWorklet 需真实 URL：`assetsInlineLimit: 0` 必须保留，否则会被内联为 data: URL 而在部分浏览器被拒。
- ROM 播放依赖 `?core=quicknes`；e2e 使用 `?core=mock` 以避免 wasm 加载与版权内容。
