# EasyRetroGame

拖入你自己的 ROM，发一条链接，30 秒和朋友开一局。

- **零安装**：网页即玩，单人 / 双人 / 多人房间。
- **游戏文件不出设备**：ROM 只在浏览器内解析，服务端永不接收；不外发、不托管、不分发。
- **联机靠确定性同步**：双方各自运行同一份 wasm 内核，只交换按键，逐帧对齐。

## 快速开始

```bash
corepack enable pnpm
pnpm install
pnpm serve      # 构建 + 启动唯一服务：https://<本机IP>:4173
pnpm verify     # 单命令全量校验
```

`pnpm serve` 是**一个进程、一个端口**：页面与联机信令（`/signal`）同源，不需要反向代理。
必须用 HTTPS —— Web Crypto（ROM 指纹）与 AudioWorklet 都要求安全上下文，
`http://192.168.x.x` 会变成"ROM 校验失败 / 没有声音"。首次访问点一次"继续访问"信任自签证书
（证书自动生成在 `.erg/`；换网段后删掉它重新生成，或设 `ERG_TLS_CERT` / `ERG_TLS_KEY` 用正式证书）。

开发时用 `pnpm dev`（Vite HMR，http://127.0.0.1:5173）；联机调试再单独起信令
`pnpm --filter @erg/server dev`（默认 :8787，Vite 会把 `/signal` 代理过去）。

## 联机（MVP）

流程：房主「邀请联机」→ 创建房间 → 复制邀请链接 → 好友打开链接
（内置游戏零准备；玩自己的 ROM 则**各自提供同一份文件**）
→ 双方「准备开始」→ 开局。开开发者模式（`Ctrl/⌘ + Alt + Shift + D`）可看到
帧号、输入延迟、RTT、卡顿比例与 desync 次数。

- 联机只交换**按键与状态摘要**，不传 ROM、不传画面（服务端也拒绝二进制帧）。
- 双端 ROM 指纹（SHA-1）与内核构建（`coreBuildId`）必须一致，大厅会直接提示不一致的原因。
- 本机双标签验收（不需要 WebRTC）：在链接后加 `&transport=broadcast`。

## 文档

| 文档                         | 内容                                     |
| ---------------------------- | ---------------------------------------- |
| [AGENTS.md](./AGENTS.md)     | AI/人类协作契约、代码边界、红线          |
| [docs/env.md](./docs/env.md) | 环境基线、两条硬约束（无容器、无虚拟化） |
| [docs/adr/](./docs/adr/)     | 架构决策记录                             |
| [tasks/](./tasks/)           | 任务规格与验收                           |
| [golden/](./golden/)         | 确定性黄金值说明                         |
| [fixtures/](./fixtures/)     | 测试 ROM 与私有 ROM 约定                 |

## 进度

MVP 里程碑：`M1 单人可玩` → `M2 联机可玩` → `M3 可验收`（当前：M1 起点，见 `docs/log/2026-11-m1.md`）。

## 版权

本项目**不提供、不分发任何游戏本体**。你需要自行准备合法持有的 ROM。
本项目分发的模拟器内核为开源软件，许可与来源声明见 `THIRD_PARTY_NOTICES.md`（第 22 步落地）。
