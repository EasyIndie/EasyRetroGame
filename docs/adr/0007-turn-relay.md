# 0007 · TURN 中继（实验性）

- 状态：实验性（2026-12，待产品确认）
- 关联：ADR 0002、ADR 0003、task 032、task 033

## 背景

公网 WebRTC P2P 在严格 NAT / VPN / mDNS 受限环境下会失败，现有降级路径是信令服务器上的
WebSocket 中继。实测 WebSocket 中继在公网长尾下会出现 RTT 抖动和锁步等待；ECS 上部署
coturn 可以提供 UDP 中继候选，减少 TCP 头阻塞。

同时，TURN 是**服务器中继**，会违反 ADR 0003 的“ROM 只能 P2P 直传”边界，不能直接启用。

## 决策

1. TURN 作为**可选**的公网路径，不替换现有 WebSocket 中继；默认前端不配置 TURN。
2. 仅用于输入/控制数据；**ROM 直传在选中 TURN relay 时必须被拒绝**。
3. WebRTC transport 在 `connect()` 结束前采样 selected candidate pair，暴露 `hasRelay`；
   `rom-handoff`、fanout 和 UI 都以它为准，而不是只看 `kind`。
4. 测试阶段使用静态账号 + 安全组限制来源 IP；生产必须改为短时凭证，并监控 TURN 可用性。
5. 是否默认启用，需要真实跨网络样本和产品确认；本 ADR 不把 TURN 作为默认路径。

## 被否决/暂不采用

- **Tailscale**：需要双方安装客户端和账号，破坏零安装/TTH；私密测试可用，不作为公网默认。
- **开放 0.0.0.0/0 的 TURN**：会变成开放中继，有滥用风险；必须先有认证/限速。
- **继续加输入延迟**：只能掩盖停顿，不能改善 RTT/抖动，且牺牲操作手感。
- **TURN over TCP 443**：与现有 nginx HTTPS 冲突，需额外分层/证书方案，暂不采用。

## 后果

- ECS 需开放 UDP 3478 和 relay 端口范围（测试：49160–49200）；
- TURN 仍是中继，RTT 不一定优于同城 WebSocket 中继，需用质量报告对比；
- 多一个服务可用性和凭证管理面；
- 不改变 `PROTOCOL_VERSION`，不改变 SIM 逻辑。

## 更新（2026-12）

- 静态 `user=` 凭证已替换为短时凭证：服务端 `/turn-cred` 签发 `username=<expiry>:erg` +
  `credential=base64(HMAC-SHA1(secret, username))`，coturn 改用 `use-auth-secret` +
  `static-auth-secret`（见 task 036、`apps/server/src/turn-credentials.ts`）。
- 前端默认拉取 `/turn-cred` 并在未配置 TURN 时静默降级为无 TURN；`?ice=none` 仍会禁用。
