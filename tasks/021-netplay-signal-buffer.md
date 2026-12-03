# 021 · P2P 建链信令早到缓存

## 问题

房主在双方 ready 后立即创建 `RTCPeerConnection` 并发 offer；受邀方可能还在
ROM 直传/内核加载，尚未执行到 `createWebRtcTransport` 的 `signaling.onSignal` 注册。
旧实现只把信令分发给当前 handler，没有 handler 时直接丢弃 → 房主等 8 秒超时，
最终降级中继，表现就是“同一局域网 P2P 也建不起来”。

## 方案

- `useLobby` 按 peerId 缓存尚未有订阅者的 offer/answer/ICE（上限 64 条）；
- `signalingChannel(peerId).onSignal` 注册时先回放该 peer 的积压信令；
- 离开房间/卸载时清理积压，避免旧房间的 offer 干扰下一次建链。

## 非目标

- 不改信令协议或服务端；
- 不实现 TURN；
- 不改变 P2P 失败后的中继降级策略。

## 验收

- `pnpm verify` 全绿；
- WebRTC 双实例联机用例 P2P 建链正常；
- 失败时仍按原逻辑给出一句具体原因并降级中继。
