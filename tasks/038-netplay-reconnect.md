# 038 · 断线重连与追帧

> 状态：**已实现**（`2501244` + `cce13d4`）。追帧原语（snapshot-request → snapshot）+ WebRTC ICE restart
> （`WebRtcTransport.restart()`：房主重建 DataChannel 带 `iceRestart:true` 重新 offer）+ NetplayView 自动重连/追帧接线。
> 真实跨网络（WiFi↔4G）验证待真实 P2P 环境；单测 + e2e-netplay 已绿。

## 目标（方向）

网络瞬断（≤15s，如 WiFi↔4G 切换）后自动恢复对局：ICE restart / DataChannel 重协商 +
帧号对齐 + 输入日志追帧。当前 10 秒宽限只是"暂停等待 + 到期结束对局"，不重建通道。

## 启动 gate（必须全部满足才动工）

1. task 037 快照同步完成（追帧依赖快照对齐）；
2. 先写失败测试：模拟断网 15s，断言"对局恢复"而非"对方已离开"；
3. 若新增重连消息需升 `PROTOCOL_VERSION`（红线，人类审批）。

## 非目标

- 不做跨洋/弱网专项（移动端只做"不劣化"）；
- 不做 4 人、中途观战。

## 验收（届时补齐为可执行命令）

- 模拟断网 15s 恢复 e2e + `pnpm verify` 全绿。
