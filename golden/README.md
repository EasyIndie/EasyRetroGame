# golden/

确定性黄金值：同一输入脚本在同一 core 构建上必须产生**逐位相同**的帧缓冲、音频采样与存档哈希。

## 规则

（内容即将由第 4 步 Spike-2 生成）

- 文件名：`<coreId>-<coreBuildId>-<fixture>.json`
- 内容：`{ frameBufferHash, audioHash, stateHash, frames, inputScriptHash }`
- **变更必须人类审批**：CI 发现 golden 变化会在 PR 中标注 `golden-changed`，需要 reviewer 显式确认。
- 禁止为了"让测试过"而更新 golden；先证明是 core 行为变化而非本仓库 bug。

## 用途

1. 跨平台一致性证据（第 19 步矩阵）。
2. 联机 desync 的判定基准（第 16 步）。
3. 性能回归时的行为对照。
