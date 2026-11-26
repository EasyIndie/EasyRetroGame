# EasyRetroGame

拖入你自己的 ROM，发一条链接，30 秒和朋友开一局。

- **零安装**：网页即玩，单人 / 双人 / 多人房间。
- **游戏文件不出设备**：ROM 只在浏览器内解析，服务端永不接收；不外发、不托管、不分发。
- **联机靠确定性同步**：双方各自运行同一份 wasm 内核，只交换按键，逐帧对齐。

## 快速开始

```bash
corepack enable pnpm
pnpm install
pnpm dev        # 本机 http://127.0.0.1:5173
pnpm dev:lan    # 局域网 https://<本机IP>:5173（自签证书，供其它设备访问）
pnpm verify     # 单命令全量校验
```

局域网必须用 HTTPS：Web Crypto（ROM 指纹）与 AudioWorklet 都要求安全上下文，
`http://192.168.x.x` 会导致"ROM 校验失败 / 没有声音"。首次访问需在浏览器里信任自签证书。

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

MVP 里程碑：`M1 单人可玩` → `M2 联机可玩` → `M3 可验收`（当前：M1 起点，见 `docs/m1-progress.md`）。

## 版权

本项目**不提供、不分发任何游戏本体**。你需要自行准备合法持有的 ROM。
本项目分发的模拟器内核为开源软件，许可与来源声明见 `THIRD_PARTY_NOTICES.md`（第 22 步落地）。
