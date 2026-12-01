# 第三方软件声明（THIRD_PARTY_NOTICES）

本文件列出 EasyRetroGame **运行时分发**的第三方组件。修改依赖时请同步更新。

仓库自身代码以 **GPL-2.0** 发布（见 `LICENSE`）；**游戏本体（ROM）不随本项目分发**，见 ADR 0003。

---

## 1. 模拟器内核：QuickNES（GPL-2.0）

| 项目     | 值                                                                     |
| -------- | ---------------------------------------------------------------------- |
| 名称     | QuickNES_Core（libretro 版）                                           |
| 上游     | <https://github.com/libretro/QuickNES_Core>                            |
| 提交     | `26bb785c9deddb66a17717b21bb4e328f03ade32`                             |
| 许可     | **GNU GPL v2.0**（见上游仓库 `LICENSE`）                               |
| 我们分发 | `packages/emulator-core/cores/quicknes/quicknes.wasm` + `quicknes.mjs` |
| 构建方式 | 本地 emsdk 3.1.64，参数见 `packages/emulator-core/tools/core-defs.mjs` |

**修改说明**：上游源码未做任何补丁；我们只通过 `-sEXPORTED_FUNCTIONS` 导出
libretro 标准符号，并在运行期把两个内核选项设为
`quicknes_use_overscan_h=enabled` / `quicknes_use_overscan_v=disabled`（否则 240×224
会裁掉画面左右各 8 像素，乒乓球拍/标题直接消失）。

**GPL-2.0 义务**（v0.1 的合规做法）：

1. 随分发提供 GPL-2.0 全文 —— 见上游 `LICENSE`，或 <https://www.gnu.org/licenses/old-licenses/gpl-2.0.txt>；
2. 提供完整对应源码：即上表的上游提交（未修改），加上上表的构建参数与工具链版本；
3. 保留版权声明（内核产物中已包含 emscripten 生成的注释与版权头）。

> ⚠️ 如果将来要做**闭源分发或商业发行**，这条许可需要重新评估（见 `docs/milestone-v0.1.md` §8）。

内核上游本身基于 QuickNES（by Shay Green / blargg）与 FCEUmm 等社区工作，
其历史声明见上游仓库的 `LICENSE` 与源码文件头。

---

## 2. 内置免费游戏（可再分发，随包分发）

| 游戏                       | 许可 | 来源                                                    | 文件                                     |
| -------------------------- | ---- | ------------------------------------------------------- | ---------------------------------------- |
| 8-Bit Table Tennis         | MIT  | <https://github.com/mike42/8bit-table-tennis>（`v1.0`） | `apps/web/public/games/table-tennis.nes` |
| Double Action Blaster Guys | Zlib | <https://github.com/NovaSquirrel/DABG>（`5ecc60b`）     | `apps/web/public/games/dabg.nes`         |

许可全文随文件放在 `apps/web/public/games/licenses/`。目录元数据（许可、指纹、字节数）
在 `apps/web/src/games/catalog.ts`，由单测校验，改文件必须同时改目录。

选择标准（见 `docs/games.md`）：许可为 MIT / Zlib / CC0 / Unlicense / WTFPL，**不收 GPL 游戏**，
且必须支持双人。

---

## 3. 前端与服务端依赖

| 组件              | 版本   | 许可                         | 用途                              |
| ----------------- | ------ | ---------------------------- | --------------------------------- |
| React / React DOM | 19.3.1 | MIT                          | 界面                              |
| qrcode-generator  | 2.0.4  | MIT                          | 邀请二维码矩阵（自绘 SVG）        |
| ws                | 8.23.0 | MIT                          | 服务端 WebSocket（信令/中继）     |
| Emscripten 运行时 | 3.1.64 | MIT / University of Illinois | 内核 wasm 胶水层（由 emsdk 生成） |

开发期依赖（Playwright、Vitest、ESLint、Prettier、TypeScript、Turborepo 等）不随产物分发，
许可见各自仓库，均为 MIT / Apache-2.0 系列。

---

## 4. 测试资产（随仓库分发，但不进产物）

- `fixtures/open/minimal-nrom.nes`：由本仓库脚本生成（`scripts/make-test-rom.mjs`），无第三方版权。
- `golden/*.json`：本仓库跑出来的确定性哈希，不含任何 ROM 内容。

---

## 5. 不包含什么

- **不含任何商业 ROM**，也不含其哈希库；服务端**没有接收 ROM 的能力**（门禁 `rom-egress` 守着）。
- 不含模拟器 UI 的第三方皮肤/字体（图标全部为手写内联 SVG）。
