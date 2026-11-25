# ADR 0001 · 内核与前端方案

- 状态：已接受
- 日期：2026-11（MVP 起点）
- 决策者：产品负责人 + 工程

## 背景

产品需要"网页里跑老游戏 + 跨平台行为一致 + 可联机"。跨平台一致性不能靠"看起来一样"，必须能**逐位验证**：同一条输入脚本，在不同 OS/浏览器上产出的帧缓冲、音频采样、存档字节必须完全相同。

候选：

| 方案 | 联机可行性 | 许可是 | 跨平台一致性 |
|---|---|---|---|
| A. EmulatorJS（GPL-3.0 前端 + RetroArch core） | 有官方 netplay（自托管服务 + WebRTC） | GPL-3.0，传染整个前端 | 未知，无逐帧步进 API |
| B. CloudRetro（服务端模拟 + 视频串流） | 支持多人同房 | Apache-2.0 | 由服务器保证，但延迟高、成本高、服务端运行用户 ROM 有法律风险 |
| C. jsnes 等纯 JS 模拟器 | 需自己实现 | MIT | JS 确定性强，但兼容性与性能天花板低 |
| **D. 自研薄前端 + 未修改的 libretro core（wasm）** | 需自己实现（本仓库实现） | harness 自有许可；core 为 GPL/LGPL | CPU 行为由 wasm 保证逐位一致，前端可完全控制帧步进 |

## 决策

采用 **D**：

1. 内核使用上游 libretro core（首选 QuickNES，备选 FCEUmm），编译为独立 `.wasm`，**不修改源码**。
2. 仓库自研"薄前端"（harness），通过 wasm 导出/导入（ABI）加载 core，只暴露：
   `loadRom / reset / runFrame / setInput / getFramebuffer / getAudioSamples / serialize / deserialize / coreBuildId`。
3. 内核**版本锁死**：emsdk 版本 + core commit + 编译参数固定，产出 `coreBuildId`；联机双方 `coreBuildId` 必须相同。
4. 前端（apps/web）与 harness 使用自有许可，避免 GPL-3.0 传染；分发 core 时提供源码链接与许可声明。

## 理由

- **只有逐帧步进 + 存档序列化才能做延迟锁步与后续 rollback**；EmulatorJS/Nostalgist 不暴露这两个能力，等于把最核心的联机质量交给不可控的黑盒。
- GPL-3.0 传染性与"未来可能闭源"的产品预期冲突。
- 薄前端代码量可控（估计 1500 行以内），AI 可完整理解，符合"小而美"。

## 后果

- 需要自己承担 core 构建、wasm 加载、渲染/音频胶水（第 3、6 步）。
- 需要自己实现联机（第 14–16 步）。
- 换来：确定性可验证、协议自主、许可干净、体积可控。

## 被否决方案的关键原因

- **A**：GPL-3.0 传染 + 无可控帧步进 + 上游 netplay 稳定性问题（issue 区可见 canvas 错乱、连接无提示等）。
- **B**：延迟与服务端成本；服务端运行用户 ROM 触及我们不接受的法律风险。
- **C**：无法支撑后续多机种与高精度需求。
