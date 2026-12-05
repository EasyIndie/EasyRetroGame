# 034 · TURN UDP 中继与 ROM 安全护栏

## 目标

在 ECS 上部署 coturn，用 UDP relay 作为公网 WebRTC 的可选中继路径；
同时把 TURN 选中的 relay candidate 纳入 ROM 直传的硬护栏。

## 非目标

- 不把 TURN 设为默认 ICE（默认仍是 host/srflx + 现有 WebSocket 降级）；
- 不做 TURN 生产凭证自动化；
- 不改 `PROTOCOL_VERSION`、不改变锁步算法；
- 不替代 P2P；P2P 可用时仍优先。

## 实现

- ECS 安装 coturn，UDP 3478 + relay 49160–49200；
- `WebRtcTransport` 在 connect 完成前采样 selected candidate pair，暴露 `hasRelay`；
- `rom-handoff`、fanout、UI 都拒绝 TURN relay 上的 ROM；
- UI 把 relay candidate 显示为“传输 中继”，不再显示 P2P；
- ADR 0007 记录边界与实验状态。

## 验收

```bash
pnpm exec vitest run packages/netplay/test/rom-handoff.test.ts packages/transport-webrtc/test
pnpm --filter @erg/web typecheck
pnpm verify
```

- TURN relay candidate 地址必须是 ECS 公网 `59.110.25.23`，不能是内网 `172.17.x`；
- 用 `?ice=turn:game.jokerhub.cn:3478|user|pass` 能建立中继链路；
- 如果一方没有 ROM，ROM 直传必须在 TURN 路径上被拒绝，错误提示包含“中继”；
- 质量报告记录 path=relay；不得把 TURN 显示成 P2P。

## 风险 / 回滚

- 静态 TURN 凭证只适用于受 IP 限制的测试；测试后关闭 coturn 或轮换凭证；
- TURN 仍可能引入额外延迟；如果质量不如现有 WebSocket 中继，不默认启用；
- 安全组规则和 coturn 服务需纳入可用性监控。
