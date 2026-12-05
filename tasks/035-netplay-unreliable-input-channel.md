# 035 · 输入通道不可靠化（DataChannel 部分可靠）

## 目标

WebRTC DataChannel 的**输入包**改用"无序 + 不重传"（`ordered:false + maxRetransmits:0`），
消除 SCTP 可靠有序通道的队头阻塞；ROM 直传与握手仍走可靠通道。

## 非目标

- 不改锁步逻辑、不改输入冗余帧数、不改 `PROTOCOL_VERSION`；
- 不动 WebSocket 中继（见 task 036）；
- 不做 rollback / 快照同步。

## 背景

当前 `pc.createDataChannel('erg', { ordered: true })` 是可靠 + 有序 SCTP：一个包丢失会重传
并挡住后面所有包。锁步的 3 帧冗余 + resend 本是为"不可靠+乱序"设计的，在可靠有序通道上
收益被削弱，是公网中继长停顿的根因之一。

## 验收（可执行）

- `pnpm verify` 全绿（含 e2e-netplay / e2e-heavy 真建链用例）；
- `pnpm exec vitest run packages/transport-webrtc packages/netplay/test/lockstep.test.ts`
  通过（lockstep 仿真网络用例继续用不可靠语义跑，desync = 0）；
- 双机实测（同城 + 跨城/丢包注入）单次停顿 p95 ≤ 100ms，输出 `[netplay-quality]` 报告佐证。

## 手工验收（5 分钟）

1. 双机建房→加入→开局，全程流畅无"卡在某一帧等待"；
2. 开发模式退出对局，`[netplay-quality]` 的 `stallRatio.p95 ≤ 3%`。

## 风险 / 回滚

- 不可靠通道下输入包可能丢 → 依赖现有 3 帧冗余 + resend 自愈，必须回归 lockstep 仿真用例；
- ROM/握手若误用同一不可靠通道会导致 ROM 缺块 → 保持独立可靠通道，并补 rom-handoff 单测守住；
- 部分浏览器对 `maxRetransmits` 与 `ordered:false` 组合的支持有差异 → 建链时做能力探测，异常回落可靠通道。
