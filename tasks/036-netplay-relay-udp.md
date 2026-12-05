# 036 · 中继去 TCP：TURN 转正 + WebTransport datagram（可选）

> 状态：TURN 短时凭证已实现（`5b9a971`）+ 丢包/抖动性能验收完成（tc 注入，见 docs/quality/netplay-quality.md）；WebTransport 可选路径待启动；真跨城双机复测仍待做。

## 目标

把"WebRTC 打不通时的降级中继"从 TCP WebSocket 升级为 UDP 承载：

- **主路径 TURN**：短时凭证（TURN REST API / TTL credential）+ 限速，替代当前静态凭证 + IP 白名单；
- **可选路径 WebTransport datagram**（Chrome/Firefox）：自托管 QUIC 中继，Safari/iOS 回落到 TURN 或 WebSocket。

## 非目标

- 不做 rollback、不改锁步；
- 不把 WebTransport 当唯一中继（Safari/iOS datagram 支持滞后）；
- 不改 `PROTOCOL_VERSION`（除非加消息，见风险）。

## 背景

上一轮 TURN"不优于 WebSocket 中继"的结论是在**同城低丢包**下测的——那场景 TCP 与 UDP 本就
接近。真正的差异要测**跨城/丢包/抖动**：TCP 重传导致队头阻塞，UDP 中继没有这个问题。

## 验收（可执行）

- `pnpm verify` 全绿；
- TURN：注入 1–3% 丢包 + 20–40ms 抖动，对比 WebSocket vs TURN，单次停顿 p95 从 >100ms 降到 ≤100ms，
  输出 `[netplay-quality]` 报告佐证；
- WebTransport（可选）：Chrome/Firefox 下 `stun/turn` 不可用时能经 datagram 中继建立对局；
- TURN 凭证有 TTL，过期后无法继续使用（服务端拒绝），单测覆盖。

## 手工验收（5 分钟）

1. 严格 NAT 双机（无 P2P）经 TURN 开局，状态条显示"传输 中继"，ROM 直传被正确拒绝；
2. 关掉 TURN 端口后，仍能经 WebSocket 回落（Safari/iOS 或 WebTransport 不可用环境）。

## 风险 / 回滚

- WebTransport 需边缘开 UDP 443 / HTTP3（当前 nginx 未配置），属部署变更，先做 TURN 主路径；
- TURN 短时凭证若实现错误会退化成开放中继 → 必须有 TTL + 限速 + 单测；
- 新增中继消息需升 `PROTOCOL_VERSION` 并说明兼容策略（红线，需人类审批）。
