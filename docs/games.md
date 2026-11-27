# 内置免费游戏（合法内容入口）

BYO ROM 是唯一能站住的法律立场（见 `docs/adr/0003-rom-legal-boundary.md`），
但它有个硬摩擦：**手上没有 ROM 的人根本进不来**。

这份清单收录**明确允许再分发**的开源 NES 游戏，作为"零准备即可开玩"的合法入口。
联机时双方用同一份内置文件，指纹天然一致 —— 受邀方不需要任何文件。

## 收录标准（缺一不可）

1. **许可证允许再分发**：MIT / Zlib / CC0 / Unlicense。
   **不收 GPL**（会把源码分发义务带进这个仓库，收益不值这个复杂度）。
2. **可追溯**：上游仓库 + tag/分支 + 文件路径，sha1 与字节数写进 `apps/web/src/games/catalog.ts`。
3. **能跑**：mapper 在内核白名单（0/1/2/3/4/7/23）内，QuickNES 实测 300 帧不崩。
4. **完整**：iNES 头声明的 PRG/CHR 大小必须与文件长度一致（见下方"被排除"里的反例）。

校验由 `apps/web/test/games.test.ts` 自动执行（文件哈希、mapper、许可证、双人游戏存在性）。

## 已收录

| 游戏               | 作者               | 人数 | 大小  | 许可证 | 上游（可审计）                                          |
| ------------------ | ------------------ | ---- | ----- | ------ | ------------------------------------------------------- |
| 8-Bit Table Tennis | Michael Billington | 2    | 40 KB | MIT    | https://github.com/mike42/8bit-table-tennis (v1.0)      |
| Falling            | tragicmuffin       | 1    | 40 KB | MIT    | https://github.com/xram64/falling-nes (master)          |
| openNES Snake      | Sebastian Dine     | 1    | 24 KB | Zlib   | https://github.com/sebastiandine/openNES-Snake (v1.0.9) |

许可证全文随文件一起分发：`apps/web/public/games/licenses/*.txt`。

为什么第一款是双人游戏：联机是这个产品的核心卖点，而内置双人游戏能让"两个人的设备都
没有任何 ROM"时也能立刻对局 —— 这是最能体现价值、也最没有法律风险的演示。

## 评估过但未收录

| 候选                                | 原因                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------ |
| Nova the Squirrel（241★，平台跳跃） | **GPL-3.0**：分发二进制需同时提供对应源码，会把 GPL 义务带进本仓库       |
| Super Tilt Bro（160★，乱斗）        | WTFPL 允许，但仓库不提供成品 ROM，需要 cc65 工具链自行构建（不可复现）   |
| Alter Ego / Streemerz / Lan Master  | 免费发布但**没有明确的可再分发许可**，无法证明我们有权转发布局           |
| Galaxy Patrol                       | MIT 且能运行，但 iNES 头声明 32K PRG + 8K CHR，实际文件多出 8KB，        |
|                                     | 无法通过我们的 ROM 校验（`sizeMatches=false`）→ 不做"改别人的头"这种操作 |
| HonkeyPong（MIT，双人）             | 仓库里没有成品 ROM，需要 cc65 构建                                       |

一句话：**只收录"能证明可再分发 + 能证明可运行"的游戏**，不接受"看起来是免费的"。

## 怎么再加一款

1. 确认许可证允许再分发，且成品 ROM 可下载（Release 资产或仓库文件）；
2. 用 `validateRom()` 校验（iNES 头、mapper 白名单、大小一致性）；
3. 把 ROM 放进 `apps/web/public/games/`，许可证放进 `apps/web/public/games/licenses/`；
4. 在 `apps/web/src/games/catalog.ts` 增加条目（`sha1` 用 `shasum -a 1` 取真实值）；
5. `pnpm exec vitest run apps/web` —— 目录与文件对不上会立刻失败。

## 与"ROM 传输"的区别

内置游戏是**我们自己分发自己有权分发的内容**；把用户的 ROM 转发给朋友是"替用户完成侵权"。
前者扩大可玩内容，后者摧毁唯一可辩护的法律基础（ADR 0003 已四次论证）。
