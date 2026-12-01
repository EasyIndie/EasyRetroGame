# 2026-12 · 代码审查问题落地记录

对应 `2026-11-code-review.md` 之后的一轮复审。原则不变：不引入新框架/依赖，只补边界与门禁。

## 已修

### 法务 / 正确性

- **G1 在模块边界强制**：`rom-handoff.ts` 的 `assertRomSafeTransport()` 拒绝 relay；
  `fanout.hasRelay` 让“房主同时连 P2P 玩家 + relay 观众”也无法把 ROM 交给服务器。
  新增单测与 e2e「中继 + 无 ROM：只报错一次，不无限重试」。
- **启动一次守卫**：`NetplayView` 用 `startGuard` 替代 `starting` 依赖，失败后停在错误态并给
  「重试连接」；建链中卸载会设置 `cancelledRef` 并回收 transport/wasm/renderer/audio。
- **宽限真正结束对局**：掉线时 `session.setPaused(true)`；10 秒后 dispose 并显示结束原因。
  WebRTC 的 `onStateChange` 接进同一套状态，`'left'` 不再走宽限。
- **音频节拍**：`simulatedFrames` 单调计数 + `audioFrameOffset` 重新锚定；`AudioPlayer.pause/resume`
  不再清零 `playedFrames`；静音期间回落到墙钟且不推送音频。修复恢复时 4× 快进与静音后冻结。
- **服务端房间回收**：按 `lastActivityAt` 而不是 `createdAt`；新增 `sweep()` 便于测试。
- **ROM 接收边界**：校验 `sha1/name/bytes/chunks`、块索引与块大小；发送端每 8 块让出事件循环。

### 门禁 / 测试

- `check-prod-ui` 增加 gzip/identity 两种 `If-None-Match → 304` 断言。
- `determinism` 增加 MMC1 + 电池存档 ROM，并生成新 golden。
- e2e：真内核双标签联机（desync=0）、暂停期间帧号不变、恢复/静音速度合理。
- 单测：lockstep 恶意输入包、rom-handoff relay/非法 offer、signaling TTL、fanout hasRelay、
  protocol peer/target 长度、display-name。

### 性能 / 精练

- `pollGamepads` 无手柄时不再分配/排序；`gamepadBits` 预计算索引与位表。
- `StreamResampler` 直接写 Int16Array（去掉 `number[] + push + from`）。
- `applyTurbo` 在标准配置下不再每次分配配置对象。
- 锁步 `history`/`localHashes` 取最旧 key 不再 `Math.min(...keys)`。
- `useRomLibrary` 返回值 `useMemo`，避免 App 的 effect/回调每次渲染重建。
- 删除 `LoadingTestRom`、`onRomUploaded`、`handleSignal`、`fingerprint`、`sameHash`、
  `autoFilledFrames`、`FanoutTransport.add`、`usePlayer` 的 netplay 分支、`inputDelayFrames`。
- `wasm.ts` 释放 core option 字符串，`loadRom` 失败回收指针；加载失败时销毁实例。

### NAS 部署

- `main.ts` 支持 `ERG_HTTP=1`（反向代理）与 `ERG_HOST`，新增 `/healthz`；
- 自签证书 SAN 覆盖所有局域网 IPv4 + 主机名 + `ERG_TLS_SAN`；
- 新增 `docs/deploy-nas.md`、systemd/env 模板与 `pnpm deploy:nas`。

### 文档 / 配置

- README / AGENTS / THIRD_PARTY_NOTICES / milestone / Lobby 文案与当前 v0.2 行为一致。
- ADR 0003 追加第六次修订（G3 单击知情同意；G1 模块边界）。
- CI 增加 pnpm cache；`check-prod-ui` 不再 `pkill` 整个 main.ts 进程。
- `.npmrc` 删除已无效的 `enable-pre-post-scripts` 与错误注释。
- 跨包相对穿透改为 package exports（`@erg/testkit/simulated-network`、`@erg/av/audio-plan`）。

## 未做（明确保留）

- 真正的传输层重连（DataChannel 断开后重建）——需要重协商与帧号对齐，属于 v0.2 的“中途状态快照”。
- 服务端 Origin 白名单 / 按 IP 限流 —— 自托管 MVP 暂不做，已在复审记录里列为硬化项。
- 观战中途进场（`FanoutTransport.add` 已删除，等快照同步方案一起加回）。
