# 033 · 联机体验与服务可用性指标

## 目标

建立一套**可采集、可判定、跨 LAN/公网可比**的联机质量指标：

- 客户端每秒采样帧率、卡顿、输入延迟、RTT/抖动、desync；
- 退出对局时在开发者模式输出 S/A/F 质量报告；
- 服务端 `/metrics` 暴露房间、开局、中继、拒绝的聚合计数；
- 用文档明确 S/A/F 和可用性目标，作为后续优化的统一口径。

## 非目标

- 不引入第三方监控/分析服务，不上传按键、ROM、画面或房间身份；
- 不改变 `PROTOCOL_VERSION`、输入延迟算法或 ROM 直传边界；
- 暂时不把体验阈值接入 CI 硬门禁（先积累真实网络样本，再按人类审批收紧）；
- 不实现 TURN/rollback（公网达到 S 的后续独立任务）。

## 实现

- `packages/telemetry/src/netplay-quality.ts`：采样类型、S/A/F 门槛、百分位汇总与判定。
- `NetplaySession.snapshot()` 增加 `jitterMs`、`stallTicks`、`maxStallMs`、`simulatedFrames`。
- `NetplayView` 每秒记录快照；开发者模式下退出时打印 `[netplay-quality]` JSON。
- `apps/server/src/signaling.ts` 增加聚合 `stats()`。
- `apps/server/src/main.ts` 增加 `GET /metrics`，只返回计数，不含房间码/peerId/ROM。
- 指标口径与目标：`docs/quality/netplay-quality.md`。

## 验收（可执行）

```bash
pnpm exec vitest run packages/telemetry/test packages/netplay/test/session.test.ts apps/server/test/signaling.test.ts
pnpm --filter @erg/telemetry typecheck
pnpm --filter @erg/netplay typecheck
pnpm --filter @erg/server typecheck
pnpm verify
```

- 单测覆盖：S/A/F、LAN/公网门槛差异、desync 强制 F、预热窗口、无样本、服务端计数。
- `GET /metrics` 返回 200，字段为聚合计数；`/healthz` 保持原行为。
- 局域网 P2P 应判 S；公网中继 7 帧延迟应判 A 并给出 warning；
  7–10% 卡顿的旧公网数据应判 F/A，不能误报 S。

## 手工验收（5 分钟）

1. 打开 `?dev=1`，局域网开一局 30 秒，退出；控制台应出现 `[netplay-quality]`，评级 S。
2. 公网 ECS 开一局 30 秒，退出；报告应为 A（输入延迟 7 帧）或 S（≤6 帧），不得为 F。
3. `curl -fsS https://game.jokerhub.cn/metrics`；确认 `ok=true`、`roomsCreated`、
   `relayFrames` 等字段存在，且没有任何房间码/peerId。
4. 故意打开一个不存在的房间，`rejects` 增加。

## 风险 / 回滚

- 质量日志只在开发者模式输出，不影响正式版；若观察到日志性能问题，可先关闭打印。
- `/metrics` 是公开只读聚合计数；如被扫描刷量，改由反向代理限制来源或关闭该路径。
- 门槛是体验目标，不是当前承诺的 SLA；单实例 NAS/ECS 的可用性仍受宿主机影响。
