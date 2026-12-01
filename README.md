# EasyRetroGame

拖入你自己的 ROM，发一条链接，30 秒和朋友开一局。**当前版本 v0.1.0**（见 [CHANGELOG](./CHANGELOG.md)）。

- **零安装**：网页即玩，单人 / 双人 / 多人房间。
- **游戏文件不出设备**：ROM 只在浏览器内解析，服务端永不接收；不外发、不托管、不分发。
- **联机靠确定性同步**：双方各自运行同一份 wasm 内核，只交换按键，逐帧对齐。

## 快速开始

```bash
corepack enable pnpm
pnpm install    # 装依赖，并自动生成 fixtures/ 下的测试 ROM（不入库）
pnpm serve      # 构建 + 启动唯一服务：https://<本机IP>:4173
pnpm verify     # 单命令全量校验（15 步：含确定性、法务出站、性能预算门禁、联机真链路）
```

> **CI 与本地不完全等价**：GitHub runner 没有 GPU，`e2e-smoke / e2e-heavy / perf-budget / prod-ui`
> 这 4 步在 CI 里标 `SKIP(CI)`（性能阈值是红线，不会为了适配 runner 去调低）。
> **发版前必须在本地跑完整的 `pnpm verify`**。
>
> 联机真链路（`e2e-netplay`）**在 CI 里照常跑**：同一台机器上用两个浏览器上下文模拟两端，
> 走的信令、ICE、DataChannel、锁步、ROM 直传校验和真机完全相同。真机仍要人工验收的只剩：
> 跨网段 NAT 打洞、手机浏览器、扫码。

`pnpm serve` 是**一个进程、一个端口**：页面与联机信令（`/signal`）同源，不需要反向代理。
必须用 HTTPS —— Web Crypto（ROM 指纹）与 AudioWorklet 都要求安全上下文，
`http://192.168.x.x` 会变成"ROM 校验失败 / 没有声音"。首次访问点一次"继续访问"信任自签证书
（证书自动生成在 `.erg/`；换网段后删掉它重新生成，或设 `ERG_TLS_CERT` / `ERG_TLS_KEY` 用正式证书）。

开发时用 `pnpm dev`（Vite HMR，http://127.0.0.1:5173）；联机调试再单独起信令
`pnpm --filter @erg/server dev`（默认 :8787，Vite 会把 `/signal` 代理过去）。
`pnpm e2e` 会自己拉起这两个服务，不需要手工准备环境。

## 联机（MVP）

流程：房主「邀请联机」→ 创建房间 → 复制邀请链接 → 好友打开链接
（内置游戏零准备；玩自己的 ROM 则**各自提供同一份文件**）
→ 双方「准备开始」→ 开局。开开发者模式（`Ctrl/⌘ + Alt + Shift + D`）可看到
帧号、输入延迟、RTT、卡顿比例与 desync 次数。

- 联机只交换**按键与状态摘要**，不传 ROM、不传画面（服务端也拒绝二进制帧）。
- 双端 ROM 指纹（SHA-1）与内核构建（`coreBuildId`）必须一致，大厅会直接提示不一致的原因。
- 本机双标签验收（不需要 WebRTC）：在链接后加 `&transport=broadcast`。

## 现在能玩什么 / 不能玩什么

| 能做                                   | 不能做（写在这里，免得你踩坑）                      |
| -------------------------------------- | --------------------------------------------------- |
| 单人玩 NES（键盘 / 手柄 / 手机触屏）   | 只支持 mapper `0/1/2/3/4/7/23` 的卡带               |
| 一条链接或一张二维码邀请双人联机       | 观战必须在大厅就位，**不能中途进场**                |
| 大厅里直接换游戏，换完重新准备即可开局 | 联机不读也不写电池存档（单人存档才持久化）          |
| 观战（不占玩家位，画面与玩家逐帧一致） | 联机没有 rollback，卡就是等对端                     |
| 带电池的卡带自动存档（本机 IndexedDB） | 没有账号：换浏览器 / 清站点数据 = 换身份            |
| 内置 2 款免费双人游戏，零准备可玩      | 没有 TURN 时严格 NAT 只能走中继；移动端不承诺 60fps |

达不到的情况都会**说清楚原因**（比如"这份 ROM 用的是 VRC6（mapper 24），当前内核还跑不了"），
不会黑屏或静默失败。完整限制与验收清单见 [docs/milestone-v0.1.md](./docs/milestone-v0.1.md)。

## 文档

| 文档                                               | 内容                                     |
| -------------------------------------------------- | ---------------------------------------- |
| [AGENTS.md](./AGENTS.md)                           | AI/人类协作契约、代码边界、红线          |
| [CHANGELOG.md](./CHANGELOG.md)                     | 每个版本能做什么/不能做什么              |
| [docs/milestone-v0.1.md](./docs/milestone-v0.1.md) | v0.1 的终点定义、结项清单、backlog       |
| [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) | 第三方许可（内核 GPL-2.0、内置游戏等）   |
| [docs/env.md](./docs/env.md)                       | 环境基线、两条硬约束（无容器、无虚拟化） |
| [docs/adr/](./docs/adr/)                           | 架构决策记录                             |
| [docs/ui.md](./docs/ui.md)                         | 界面与交互约定                           |
| [docs/games.md](./docs/games.md)                   | 内置游戏收录标准                         |
| [tasks/](./tasks/)                                 | 任务规格与验收                           |
| [golden/](./golden/)                               | 确定性黄金值说明                         |
| [fixtures/](./fixtures/)                           | 测试 ROM 与私有 ROM 约定                 |

## 进度

三个里程碑（`M1 单人可玩` → `M2 联机可玩` → `M3 可验收`）**已全部完成**，进入 v0.1 收尾：
终点的定义、收尾清单与 v0.2 backlog 都在 [docs/milestone-v0.1.md](./docs/milestone-v0.1.md)。
M1/M2 的过程记录保留在 [docs/log/](./docs/log/)。

## 状态

**快速迭代中**：不维护 tag 与 release，`main` 直推。想知道"这一版能做什么"看
[CHANGELOG.md](./CHANGELOG.md)，版本号在 `package.json` 里。

## 许可

- 本项目代码以 **GPL-2.0** 发布，全文见 [LICENSE](./LICENSE)。
  选择它的直接理由：项目随包分发 **QuickNES**（libretro core，GPL-2.0），
  用同一许可最省事，也不会在"这是不是一个可再分发的整体"上留模糊地带。
- 第三方组件、内核上游提交与构建参数见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## 版权（游戏本体）

本项目**不提供、不分发、不托管任何游戏本体**：

- 你需要自行准备合法持有的 ROM；仓库里没有任何 `.nes` 文件（CI 守卫强制）。
- 联机时 ROM 只在**两台用户设备之间**直传（WebRTC），我们的服务器永不接收、不存储、不转发；
  接收方只在内存里持有，退出即丢。
- 该能力的存在与边界（以及为什么中继模式下禁用）记录在
  [ADR 0003](./docs/adr/0003-rom-legal-boundary.md) 的第五次决议里。
