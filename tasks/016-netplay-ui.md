# 016 · WebRTC 传输 + 房间 UI + 联机接入

## 目标

玩家能：建房 → 复制邀请链接 → 好友打开链接（先给 ROM）→ 双方就绪 → 开局对打，
HUD 显示同步状态（帧号/输入延迟/RTT/卡顿比例/desync 次数）。

## 非目标

- 不做 TURN 服务器（生产可配 coturn；MVP 用公共 STUN）
- 不做 >2 人、不做观战
- 不做 desync 自动恢复（MVP：检测 + 提示）

## 验收（可执行）

- `ERG_NETPLAY=1 pnpm e2e`：
  - **本机双标签（BroadcastChannel 传输）**：建房→加入→就绪→开局，
    双方帧号 >120 且相差 ≤12，`desync 0` ✅ 已通过
  - 双浏览器上下文 WebRTC：本机沙箱环境**无法运行 WebRTC**（连页面内两个
    RTCPeerConnection 直连都超时），故该用例在本地会失败，需在真机/局域网验收
- 单元：`packages/transport-webrtc`（信令顺序、入队、超时、关闭）、
  `packages/transport-broadcast`（消息过滤、hello 握手、关闭后抛错）

## 踩到的坑

1. **ICE candidate 被丢**：先 `createOffer()` 再挂 `onicecandidate`，最早的候选全丢 →
   连接永远停在 connecting。必须**先挂事件再协商**。
2. **StrictMode 双挂载**：清理时只 `leave()` 没把 `clientRef` 置空 → 第二次挂载拿到已关闭的
   客户端，"受邀者"永远收不到房间消息（表现为"信令连接异常"）。
3. **auto-join 用 ref 去重**：StrictMode 重挂载后 ref 仍为 true → 不再加入。
   改为每次挂载都新建客户端并加入（旧连接在清理时已 leave）。
4. **联机版漏了音频超时**：`createAudioPlayer` 在无音频设备时永不 resolve →
   整个联机流程卡在"正在建立连接"。
5. **`node:crypto` 泄漏到前端**：会话用 `createHash` 计算状态摘要 → Vite externalize →
   整页白屏。抽了可移植的 `@erg/hash`（同步 SHA-256，有 Node crypto 对照测试）。
6. **https 页面连 ws://** 会被混合内容拦截：信令改走同源 `/signal`，由 Vite/反向代理转发。

## 手工验收（真机）

```bash
pnpm --filter @erg/server dev      # 信令 :8787
pnpm dev:lan                        # https://<LAN IP>:5173
```

两台设备各自打开页面 → 各自提供**同一份 ROM** → 房主建 → 复制链接 → 对端就绪 → 开局。
