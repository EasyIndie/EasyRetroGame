# 内置免费游戏（合法内容入口）

BYO ROM 是唯一能站住的法律立场（见 `docs/adr/0003-rom-legal-boundary.md`），
但它有个硬摩擦：**手上没有 ROM 的人根本进不来**。

这份清单收录**明确允许再分发**的开源 NES 游戏，作为"零准备即可开玩"的合法入口。
联机时双方用同一份内置文件，指纹天然一致 —— 受邀方不需要任何文件。

## 收录标准（缺一不可）

0. **必须支持双人同时玩**：单人游戏对"邀请朋友一起玩"没有任何价值。
   内置位**只放一款** —— 玩家点进去就应该是那个对的游戏，长列表只会让人多选一次。
1. **许可证允许再分发**：MIT / Zlib / CC0 / Unlicense。
   **不收 GPL**（会把源码分发义务带进这个仓库，收益不值这个复杂度）。
2. **可追溯**：上游仓库 + commit，且**能从源码重建出逐字节相同的文件**（步骤写在下面），
   sha1 与字节数写进 `apps/web/src/games/catalog.ts`。
3. **能跑**：mapper 在内核白名单（0/1/2/3/4/7/23）内，QuickNES 实测 300 帧不崩。
4. **完整**：iNES 头声明的 PRG/CHR 大小必须与文件长度一致（见下方"被排除"里的反例）。

校验由 `apps/web/test/games.test.ts` 自动执行（文件哈希、mapper、许可证、双人、目录规模）。

## 已收录（1 款）

| 游戏                       | 作者         | 人数 | 大小  | 许可证 | 上游（可审计）                                 |
| -------------------------- | ------------ | ---- | ----- | ------ | ---------------------------------------------- |
| Double Action Blaster Guys | NovaSquirrel | 2    | 32 KB | Zlib   | https://github.com/NovaSquirrel/DABG (5ecc60b) |

许可证全文随文件一起分发：`apps/web/public/games/licenses/dabg.txt`（zlib，Copyright 2012-2014 NovaSquirrel）。

### 为什么是它

- **双人同屏**：标题菜单里直接问 "Player 1 / Player 2 / Both"，两人各用一个手柄，
  一起打同一张图 —— 这正好是本产品"邀请朋友一起玩"的最短演示路径，不需要任何解释。
- **是一个完整游戏**：52 关、25 种敌人、多种过关目标，还自带关卡编辑器；
  不是"能跑起来的技术 demo"。
- **无内容版权风险**：NovaSquirrel 的原创作品，人物/美术/音乐/关卡全部原创，
  zlib 许可允许我们再分发（含二进制）。
- **小**：32 KB，NROM（mapper 0）+ CHR RAM，任何内核都能跑，加载几乎不耗时。
- **可复现**：仓库里就有装配源码，两条命令即可重建出逐字节相同的 ROM（见下）。

### 怎么重建这份 ROM（可审计）

```bash
git clone https://github.com/NovaSquirrel/DABG.git && cd DABG
git checkout 5ecc60b                      # 本目录记录的 commit
ca65 dabg.s -o dabg.o                     # cc65 2.19 / ca65 V2.18
ld65 -C nrom256.x dabg.o -o dabg.nes
shasum -a 1 dabg.nes
# 76d4a2216426654d734bbdce9b487a9b3bc1d98d  dabg.nes   (32784 字节)
```

同样的源码 + 同样的 ca65/ld65 版本重建两次得到的字节完全一致；换工具链版本可能变，
所以 sha1 一旦记录就不要再动文件（用例会拦）。

## 曾经收录、现已移除（只留一款双人游戏）

| 游戏               | 移除原因                                             |
| ------------------ | ---------------------------------------------------- |
| 8-Bit Table Tennis | 双人但玩法就是乒乓球，作为"和朋友一起玩"的门面太单薄 |
| Falling            | 单人，且与"邀请朋友"场景无关                         |
| openNES Snake      | 单人，同上                                           |

一句话：**内置位是给"两个人"的**，单人游戏放进来只会稀释这个入口。

## 评估过但未收录

| 候选                                             | 原因                                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Nova the Squirrel（241★，平台跳跃）              | **GPL-3.0**：分发二进制需同时提供对应源码，会把 GPL 义务带进本仓库                    |
| Super Tilt Bro（160★，乱斗，itch 4.57/125 评分） | 最想收的一款、**双人乱斗**、WTFPL：但仓库不提供成品 ROM； itch 只发 RAINBOW mapper 的 |
|                                                  | 512KB 版本（QuickNES 不支持该 mapper），可运行的 UNROM 版必须用 6502-gcc 自行构建     |
| Alter Ego / Streemerz / Lan Master               | 免费发布但**没有明确的可再分发许可**，无法证明我们有权转发布局                        |
| Galaxy Patrol                                    | MIT 且能运行，但 iNES 头声明 32K PRG + 8K CHR，实际文件多出 8KB，                     |
|                                                  | 无法通过我们的 ROM 校验（`sizeMatches=false`）→ 不做"改别人的头"这种操作              |
| HonkeyPong（MIT，双人）                          | 仓库里没有成品 ROM，需要 cc65 构建                                                    |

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
