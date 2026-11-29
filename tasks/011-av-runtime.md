# 011 · 帧时钟 + 音频管线 + 渲染器

## 目标

把"帧推进由真实时间驱动""音频不漂移""任意浏览器都能出画"这三件事做成可测试的模块。

## 非目标

- 不上 Worker（依据：runFrame p95 = 0.14ms，占帧预算 1%，见 docs/log/2026-11-m1.md）。
- 不做 CRT 着色器/滤镜链（MVP 只要整数缩放的清晰像素）。
- 不做音频后端的自动切换（AudioWorklet 不可用则静音降级，不退回 ScriptProcessor）。

## 验收（可执行）

- `pnpm test`：`clock.test.ts`(8) + `audio-buffer.test.ts`(14) 全过
- 10 分钟模拟：60Hz / 144Hz / 59.94Hz 显示器下，帧数与理论值误差 ≤ 2 帧，且 droppedFrames = 0
- 挂起 5s 后只补 `maxCatchUpFrames` 帧并记录丢弃（不产生补帧风暴）
- 重采样跨块相位连续：分两块处理与一次处理的总输出长度差 ≤ 2 帧
- `pnpm e2e`：chromium（WebGL2 路径）与 webkit（2D 后备路径）都能读到非黑画面

## 手工验收（5 分钟）

1. 播放时 HUD 的 FPS 稳定在 60.0，帧耗时 p95 < 2ms，缩放显示 ×N。
2. 静音/取消静音不产生爆音，音频水位在 100% 附近小幅波动。
3. 切到别的标签页 5 秒再回来：画面继续，丢帧数增加但不会"快进"。

## 风险 / 回滚

- 若某浏览器 WebGL2 上下文一创建就是 lost（实测 Playwright WebKit mac13 如此），必须走 2D 后备；
  因此探测必须用**临时画布**，否则真实画布被 webgl2 占用后 `getContext('2d')` 返回 null。
