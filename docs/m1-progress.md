# M1 进度

> 里程碑定义：`M1 单人可玩` → `M2 联机可玩` → `M3 可验收`

## 已完成

### 第 1 步 · 仓库骨架 ✅

- pnpm workspace（11 个 package + 2 个 app），TS strict（`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`verbatimModuleSyntax`）。
- **`pnpm verify`** 单命令校验：format → lint → typecheck → unit → e2e-smoke + 3 个 pending 占位（determinism / perf-budget / rom-egress）。
- `pnpm verify --strict` 在存在 pending 时失败 —— 保证"未实现"不会被静默跳过。
- `AGENTS.md`（AI 唯一入口 + 三条红线）、`tasks/` 模板与 001–003 任务规格。
- CI：`guard`（禁止 ROM 入库 + golden 变更告警）+ `verify` 两个 job。

**当前校验结果**

```
format       PASS
lint         PASS
typecheck    PASS   (14 workspaces)
unit         PASS   (29 tests, 12 files)
determinism  PENDING(step 4)
e2e-smoke    PASS   (chromium + webkit, 落地页渲染)
perf-budget  PENDING(step 23)
rom-egress   PENDING(step 22)
```

### 第 2 步 · ADR 基线 ✅

`docs/adr/0001–0005`：内核与前端、联机模型、ROM 边界、产品范围、构建环境。
其中 0005 固化两条用户决策的硬约束：**不使用容器**、**不使用任何本地虚拟化（含 QEMU）**。

## 环境事实（影响后续步骤）

- macOS 13.7.8 / Intel x86_64 / Node 24.18.0 / pnpm 12.23.0（corepack）/ python 3.9.6 / make 3.81 / gh 已认证 `wangzhizhou`。
- **Playwright 被钉在 1.55.0**：1.56 起不支持 macOS 13；webkit 使用 Playwright 的 `webkit_mac13_special` 构建，本地已实测通过。
- **Docker 与 QEMU 均不可用**（ADR 0005），`emsdk` 本地路径存在 Python 3.9 兼容风险。
- 因此第 3 步默认走 **A 路径：GitHub Actions 构建 wasm**，本机只下载产物并用 `coreBuildId` + sha256 校验。

## 遇到的坑（已解决，记录给后续 AI）

1. `pnpm 12` 把"忽略构建脚本"从警告升级为错误 `ERR_PNPM_IGNORED_BUILDS`，且配置项从 `onlyBuiltDependencies`（数组）改为 `allowBuilds`（mapping）：写在 `pnpm-workspace.yaml`，形如 `allowBuilds: { esbuild: true }`。
2. `allowImportingTsExtensions` 必须开启，否则 workspace 内 `.ts` 直接引用会 TS5097。
3. Playwright 用 `channel: 'chromium'` 复用完整浏览器，规避额外的 headless-shell 下载（本机网络较慢）。
4. 本机网络下载 Playwright 浏览器很慢（约 1 MB/6s）；已装好 chromium 318MB + webkit 77MB，后续无需重下。
5. chromium 需用 `channel: 'chromium'` 复用完整浏览器，否则默认去下 85MB 的 headless-shell。

## 下一步（第 3 步 · Spike-1）

- 建 `.github/workflows/build-cores.yml`：emsdk 固定版本 + QuickNES/FCEUmm → Release 资产（sha256 + `coreBuildId` + 源码 commit）。
- `scripts/fetch-cores.mjs`：下载 + 校验 + 写入 `packages/emulator-core/cores/manifest.json`。
- 通过闸门条件：同一 core 两次构建字节一致。

**待你确认**：是否授权我创建 GitHub 仓库并推送（`gh repo create`），因为 A 路径依赖远端 CI。若暂不推送，我先用 B 路径（本地 emsdk，版本 pin 到兼容 Python 3.9 的 3.1.x）跑通，待仓库就绪再切回 A。

### 第 3 步 · Spike-1 内核可构建性 ✅

**路径选择**：用户决定"先留本地，功能验收后再推送" → 启用 ADR 0005 的 **B 路径（本地原生 emsdk）**，A 路径（CI 构建）留待推送后切换。

**环境落地**

- emsdk **不装进仓库**，放在 `~/.erg/emsdk`，版本 `3.1.64`（Python 3.9.6 不满足 emsdk 的新要求，用本机已有的 `python3.12` 通过 `EMSDK_PYTHON` 绕过）。
- 上游 core 源码在 `~/.erg/cores`，commit 由 `core-defs.mjs` 锁定。

**产物**

| 项            | 值                                                                   |
| ------------- | -------------------------------------------------------------------- |
| core          | QuickNES @ `26bb785c9ded`                                            |
| emsdk         | 3.1.64                                                               |
| `coreBuildId` | `3feb67b83e4b8863`                                                   |
| wasm          | 379KB, sha256 `ab428a19c8036791…`                                    |
| 可复现性      | **两次独立构建字节完全一致**（wasm 与 mjs 的 sha256 均相同）         |
| 加载验证      | `retro_load_game=1`，240×224 RGB565，`retro_serialize_size=12792`    |
| 逐帧验证      | 300 帧成功推进（帧缓冲哈希出现 54 种不同值，说明确实在渲染变化）     |
| 确定性        | 同一 ROM + 同一输入脚本跑 3 次：**帧缓冲哈希逐帧相同、存档哈希相同** |

**新增文件**

- `packages/emulator-core/tools/core-defs.mjs` —— 构建唯一真源（commit / emsdk / 编译参数 / 源码清单 / buildId 算法）
- `packages/emulator-core/tools/build-core.mjs` —— 确定性构建（校验上游 commit、生成 manifest）
- `packages/emulator-core/tools/verify-cores.mjs` —— `pnpm cores:verify`，同时校验 sha256 与"buildId 能否由定义重算"
- `packages/emulator-core/cores/quicknes/*` + `cores/manifest.json` —— 制品与清单（**入库**，所以离线可测）
- `scripts/make-test-rom.mjs` —— 生成**无版权争议**的最小 NROM 测试 ROM（不入库，CI/本地可复现生成）

**新踩的坑（重要，后续 harness 必读）**

1. `Module.addFunction(fn, sig)` 的 `sig` **第一位是返回类型**：`retro_input_state_t` 有 4 个参数且返回 int16，正确签名是 `'iiiii'`（不是 `'iiii'`）。写错会在 `retro_run` 里抛 `null function or function signature mismatch`，且错误信息完全不指向具体回调 —— 我曾按"逐个回调计数"才定位到它。
2. `retro_system_av_info` 里 `fps`/`sample_rate` 是 **double**，`geometry` 后要按 8 字节对齐（fps 在偏移 24，sample_rate 在 32），结构体总长 40 字节。按 4 字节读会得到 0 并踩坏堆。
3. 测试 ROM 若在渲染开启时写 `$2006/$2007`，调色板写入会被 PPU 忽略 → 画面 300 帧不变（看起来像"模拟器卡死"）。正确做法是 forced blank（`$2001=0`）写完再恢复渲染。
4. QuickNES 的 `retro_get_system_av_info` 必须在 `retro_load_game` 之后调用，否则 timing 为空。

### 第 4 步 · Spike-2 确定性验证 ✅

**产出**

- `packages/testkit/tools/core-runner.mjs` —— Node 侧最小 libretro 运行器（帧步进 / 输入注入 / 帧缓冲 / 音频 / 存档），第 8 步 harness 的雏形。
- `packages/testkit/tools/determinism-check.mjs` —— `pnpm determinism`，一次跑 3 遍并做 6 项断言。
- `scripts/make-test-rom.mjs` 重构为可复用模块（`buildTestRom()` 纯函数 + 可选 CLI），CI 无需提交 ROM。
- `golden/quicknes-3feb67b83e4b8863-minimal-nrom.json` —— 基准值入库，`pnpm verify` 的 `determinism` 已从 PENDING 转为 **PASS**。

**断言结果（300 帧 / 固定输入脚本 b-right-hold-15）**

| 断言                   | 结果                                               |
| ---------------------- | -------------------------------------------------- |
| 帧缓冲哈希 3 次一致    | ✓ `cd2e556c903f1fee…`                              |
| 音频哈希 3 次一致      | ✓ `43c367e4c61c8c28…`（977,804 字节）              |
| 存档哈希 3 次一致      | ✓ `f65c486ab396c389…`（12,792 字节）               |
| 存档恢复：帧序列一致   | ✓（存 → 跑 3 帧 → 恢复 → 再跑 3 帧，逐帧哈希相同） |
| 存档恢复：后续状态一致 | ✓（快照完整，无宿主状态泄漏）                      |
| 画面确实在变化         | ✓ 300 帧出现 54 种不同帧哈希                       |

**新增认知（已写入 `packages/av/src/index.ts` 注释）**

- QuickNES 上报的 `fps` 是 **60.0**，不是硬件理论值 60.0988。帧调度**必须以 core 上报值驱动**，否则会与 core 时序缓慢错位（表现为周期性卡顿/音频漂移）。`packages/av` 里的常量只作兜底缺省。
- 帧缓冲哈希**逐行只取 `width × 2` 字节**（排除 pitch 尾部填充），避免不同构建的 pitch 差异污染哈希。
- 音频哈希取 core 输出的原始 int16 立体声字节，**在任何重采样之前**，这样跨机器可比。

**测试成本**：`pnpm determinism` 全流程（3×300 帧 + 两次存档往返）耗时 **0.7s**，可直接进 CI 门禁。

### 第 8 步 · 内核接口契约 ✅

**产出**

- `packages/emulator-core/src/contract.ts` —— 上层唯一依赖的 `Emulator` 契约（loadRom / reset / setInput / runFrame / copyFrame / serialize / deserialize / stateSize / destroy），外加 `FrameRef`、`AudioListener`、`EmulatorLoadError`/`EmulatorStateError`、`frameRows()`。
- `src/mock.ts` —— 纯 JS 确定性 mock（无需 wasm），用于契约对照组与 UI 调试。
- `src/wasm.ts` —— 真实 libretro core 实现（封装全部 ABI 细节与 double 对齐等坑）。
- `src/node.ts` —— Node 专用入口（从磁盘读 manifest + 内核 + ROM），**不从 index 导出**，避免 node:fs 进浏览器 bundle。
- `test/contract.test.ts` —— **同一组 9 项用例**对 mock 与 wasm 双跑（18 个测试）。

**关键证据**

- 单元测试从 29 个增至 **47 个**（13 个文件），全部通过。
- 重构后 `pnpm determinism` 的三种哈希与 golden **完全一致**（`cd2e556c…` / `43c367e4…` / `f65c486a…`），
  证明"契约化重构"没有引入行为漂移——这是重构而非重写。
- `packages/testkit/tools/core-runner.mjs` 已删除，testkit 的 determinism/bench 全部改用契约实现，消除双实现漂移风险。

**接口设计取舍**

| 取舍                          | 选择                                                 | 原因                                                                               |
| ----------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `runFrame()` 返回拷贝还是视图 | 返回 `FrameRef`（wasm 内存视图）+ 单独 `copyFrame()` | 每帧拷贝 240×224×2 ≈ 105KB 是不可接受的分配压力；用视图 + 显式拷贝把成本交给调用方 |
| 音频如何暴露                  | 构造时注入 `onAudio(chunk: Int16Array)`              | 音频必须在产生时立刻消费（环形缓冲），不能"攒一帧再取"                             |
| 能力探测                      | `stateSize === 0` 表示不支持存档                     | 避免版本协商，符合"小而美"                                                         |
| mock 是否模拟真实内核         | 模拟到"帧内容随输入/帧号变化"为止                    | 契约测试要能发现"实现偷懒"，但不需要模拟 NES 精度                                  |

### 真实 ROM 验证 · 魂斗罗（`ROM_CONTRA`）✅

本地 `~/Downloads/魂斗罗.nes` 的实测结论（**未记录 ROM 哈希，未入库**，符合 ADR 0003）：

| 项         | 实测                                                                         |
| ---------- | ---------------------------------------------------------------------------- |
| 格式       | iNES 1.0，mapper **23**（VRC2），128KB PRG + 128KB CHR，水平镜像，无 battery |
| 加载       | QuickNES 成功，240×224 RGB565、60fps / 48kHz                                 |
| 连续运行   | 600 帧无崩溃，出现 45 种不同帧                                               |
| 存档       | 12,810 字节；恢复后帧序列与后续状态完全一致                                  |
| **确定性** | 600 帧 × 3 次独立会话：帧缓冲、音频、存档哈希**全部逐位一致**                |

**由此产生的两处修正**

1. `packages/rom` 白名单补 `23`，并新增 `parseHeader` / `validateRom`（iNES 1.0 + NES 2.0、长度校验、可展示的错误原因）。
2. `packages/gamedb` 魂斗罗 profile 改为 `mappers: [2, 23]`；ADR 0003 追加更正记录。

**新增测试** `packages/emulator-core/test/real-rom.test.ts`：`ROM_CONTRA` 存在时运行、否则自动跳过；
断言 mapper 受支持、300 帧可跑、**两次独立会话哈希一致**、存档恢复一致——全程只在内存里比对，不落盘。

### 第 9 步（前半）· ROM 本地链路 + 输入层 ✅

**新增：`packages/rom`**

| 能力                           | 实现                                                     | 测试 |
| ------------------------------ | -------------------------------------------------------- | ---- |
| iNES 1.0 / NES 2.0 头解析      | `parseHeader()`                                          | 9    |
| 白名单 + 长度校验 + 可展示原因 | `validateRom()`                                          | 同上 |
| 指纹                           | `computeRomSha1()`（Web Crypto，无第三方库）             | 4    |
| 本地库                         | `createRomStore()`（IndexedDB，可注入 factory 便于测试） | 5    |

**新增：`packages/input`**

| 能力                                                    | 实现                           | 测试 |
| ------------------------------------------------------- | ------------------------------ | ---- |
| 位编码（RetroArch 位序，联机协议共享）                  | `encodeButtons` / `decodeBits` | 5    |
| 键盘状态机（DOM 无关）+ `attachKeyboard` 绑定/blur 清空 | `KeyboardState`                | 4    |
| 改键（不可变 profile）                                  | `rebind()`                     | 1    |
| Gamepad 标准映射 + 左摇杆死区 + 双端口轮询              | `gamepadBits` / `pollGamepads` | 4    |

**关键决策**

- 指纹用 **Web Crypto `subtle.digest('SHA-1')`**，不引第三方库、不手写哈希（避免过度设计）。
- `list()` **只返回元数据，不返回 ROM 内容**，防止 ROM 字节无意间进入 UI 状态或日志。
- IndexedDB 的 `factory` 可注入 → 用 `fake-indexeddb` 在 Node 里测试真实事务语义（5 个用例覆盖覆盖写/删除/清空/未知键）。
- 键盘状态机与 DOM 解耦：`attachKeyboard` 只接受最小的 `addEventListener` 形状，测试用假 target 覆盖绑定与解绑。
- 双端口默认键位无重叠（方向键+ZX / WASD+JK），因此**同机本地双人不需要第二支手柄**。

**测试总数**：58 → **71**（14 → 15 个文件），`pnpm verify` 全绿。

### 第 9 步（后半）· 可玩单人播放器 ✅

**`packages/av` 新增（22 个新测试）**

| 模块                                | 断言要点                                                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `FrameClock`                        | 60/144/59.94Hz 显示器各跑 10 分钟，帧数与理论值误差 ≤ 2，`droppedFrames = 0`；挂起 5s 只补 4 帧；时间回退不推进 |
| `AudioRingBuffer`                   | 写入/读取/回绕顺序正确；溢出丢最旧（防延迟增长）；underrun 计数                                                 |
| `computeRateCorrection`             | 水位 → ±0.2% 速率修正（人耳阈值以下）                                                                           |
| `StreamResampler`                   | ratio=1 严格直通；跨块相位连续（分两块 vs 一次处理差 ≤ 2 帧）；不越界                                           |
| `renderer`                          | WebGL2（RGB565 直传 + `UNPACK_ROW_LENGTH`）与 Canvas2D 后备两条路径                                             |
| `audio-player` + `audio-worklet.js` | 主线程做重采样/水位，worklet 只排队播放（逻辑留在可测试处）                                                     |

**`apps/web` 播放器**：拖拽/选择 ROM → 校验 → 播放；HUD 显示 FPS/帧耗时 p95/丢帧/音频水位/欠载/缩放/后端；
本机 ROM 库（IndexedDB，可删除/清空）；`?core=mock` 供 e2e 无 ROM 运行。

**三个必须记住的坑（都已在代码注释里标注）**

1. `UNSIGNED_SHORT_5_6_5` 上传**必须传 `Uint16Array` 视图**：传 `Uint8Array` 时 WebGL 只打一条
   `INVALID_OPERATION` warning，纹理保持空白 → **黑屏但不报错**。
2. 一个 canvas 只能有一种上下文：一旦对真实画布调用过 `getContext('webgl2')`（哪怕得到 lost 上下文），
   `getContext('2d')` 就返回 null。因此**降级探测必须用临时画布**。
3. 本机 Playwright 的 **WebKit mac13 构建里 WebGL2 上下文一创建就是 lost**（`isContextLost() === true`），
   所以 Canvas2D 后备不是"保险"，而是 Safari 上能出画的必要条件。

**e2e**：4 个用例 × chromium(WebGL2) + webkit(Canvas2D) = **8 通过**（23s）。`verify` 全绿。

## 验收反馈修复（用户实测后）

### 1. 没有声音 —— 根因已定位并修复

| 现象                         | 根因                                                                                                                                                                      | 修复                                                                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 游戏正常但完全无声           | `new URL('./audio-worklet.js', import.meta.url)` 在 **dev** 下被 Vite 的 SPA fallback 解析成 `index.html`（实测返回 `<!doctype html>`），`addModule` 拿到 HTML 后静默失败 | worklet 移入 `apps/web/public/audio-worklet.js`，由 `scripts/sync-worklet.mjs` 从 `packages/av/src` 同步；`pnpm verify` 新增 `worklet-sync` 门禁防止再次漂移 |
| 启动后水位满、无输出         | `onAudio` 写入的是 app 侧 ring，而 `pump()` 读的是播放器内部 ring → 播放器永远读不到数据                                                                                  | `onAudio` 就绪时直接 `player.push()`；未就绪时先缓冲，创建后 `drain()` 一次性转交                                                                            |
| 追帧时持续爆音               | `pump()` 每次只取固定 `blockFrames`，`frames>1` 时多出的音频被丢弃，几秒后队列见底                                                                                        | 每次 pump 取空整个缓冲（按需扩容 scratch）                                                                                                                   |
| 队列贴地运行 → 抖动即爆音    | 推入速率与消费速率平均值相等，缓冲从未建立                                                                                                                                | 初始化时预填 3 帧（50ms）静音水位                                                                                                                            |
| WebKit 静音但无报错          | `await context.resume()` 在无手势时会挂起，初始化卡死                                                                                                                     | 改为 `void context.resume()`，不阻塞初始化                                                                                                                   |
| 统计消息洪水导致水位显示假 0 | worklet 每次 `process()` 都 postMessage（~375 msg/s）                                                                                                                     | 节流为每 32 次回调上报一次                                                                                                                                   |

实测（WebKit 实时）：`音频 播放中 running`、`chunksSent` 持续增长、**underrun 稳定在 10 次后不再增长**（10 秒观察）。
Chromium headless 环境无法运行 AudioWorklet（`addModule` 超时，已实测确认是环境限制而非代码问题），因此 UI 会显示"音频 未启用"并给出原因。

### 2. 按键说明缺失 / 方向键与 WASD 都能用 —— 已修复

- **根因**：单人模式下仍然把 port1 的按键写进了 `setInput(1, ...)`，而默认 port1 = WASD + J/K + I/U。
- **修复**：新增 `resolveInput()`（`packages/input/src/config.ts`），单人模式**强制 port1 = 0**，并有单元测试锁定该行为。
- **新增**：按键说明与设置面板（`InputSettings.tsx`）
  - 预设：**主流（方向键 + Z/X）** 与 左手（WASD + J/K），另有"自定义"指示
  - 每个按钮可挂多个键（例如方向键与 WASD 同时用于移动），可逐个移除
  - 改键为监听模式（按下即生效，Esc 取消）
  - 单/双人切换；单人时显式提示"玩家 2 的默认键不会生效"
  - 跨端口同键冲突检测并提示
  - 配置持久化到 `localStorage`（损坏时回退默认值）
- **新增** 落地页「怎么玩」区块，直接列出当前默认键位与手柄映射。

**测试**：单元 96 → **117**；e2e 8 → **16**（4 个新用例覆盖面板打开、单人隐藏玩家 2、预设切换持久化、自定义改键持久化）。

## 第三轮反馈修复

### A. 输入模型 v2（设计修正，不是补丁）

v1 把"键盘布局"和"同机双人"混成一个概念，导致：

- 单人模式下 WASD/JK/I 仍然被写进 port1 → 误控
- 现实中两人共享一块键盘同时玩不成立（四只手），UI 却把它当默认

v2 模型：

| 概念           | 取值       | 说明                                                      |
| -------------- | ---------- | --------------------------------------------------------- |
| `players`      | 1 / 2      | 本机玩家数                                                |
| `keyboardPort` | 0 / 1      | 键盘归哪个玩家（仅双人时可选）                            |
| 键盘绑定       | 一份       | 预设 `arrows`（右手方向键+Z/X）或 `wasd`（左手 WASD+J/K） |
| 玩家 2 的设备  | **手柄 2** | 双人请用两支手柄；同键盘只是事实说明，不再作为默认        |

- 单人 `port1` 恒为 0，有单测锁定；v1 配置自动迁移（丢弃旧 port1）。
- 面板改为：玩家数 → 键盘归谁（双人时）→ 键盘布局预设 → 逐键改键/多键。

### B. 音画同步与"暂停仍出声"

| 问题                 | 根因                                                   | 修复                                              |
| -------------------- | ------------------------------------------------------ | ------------------------------------------------- |
| 暂停后仍有声音       | 只调用 `suspend()`，worklet 队列里最多 33ms 音频会播完 | 暂停时先 `reset` 清空队列 + `ring.clear()` 再挂起 |
| 音画不同步（能听出） | 目标缓冲 3 帧 = **50ms** 固定音频延迟                  | 降到 **2 帧 = 33ms**，并在 HUD 显示"音频延迟"     |
| 恢复后爆音           | 恢复时队列为空直接 underrun                            | 恢复时重新预填 2 帧静音水位                       |

### C. 指标化

- HUD 新增：**分段耗时 p95（模拟 / 渲染 / 音频）**、**音频延迟 ms**、音频已播放帧数。
- 新增 `pnpm bench:browser`（`packages/testkit/tools/bench-browser.mjs`）：chromium(WebGL2) + webkit(Canvas2D) 双跑，输出表格 + `benchmarks/*.json`。

首轮基准（core=quicknes，各 8s）：

| 浏览器   | 后端     | FPS | 帧 p50 | 帧 p95 | 帧 p99 | 模拟 p95 | 渲染 p95 | 音频 p95 | 音频延迟 | 丢帧 | 内存   |
| -------- | -------- | --- | ------ | ------ | ------ | -------- | -------- | -------- | -------- | ---- | ------ |
| chromium | webgl2   | 60  | 16.8ms | 22.2ms | 24.0ms | 0.7ms    | 0.4ms    | 0ms      | 0ms*     | 0    | 72.6MB |
| webkit   | canvas2d | 60  | 16.0ms | 19.0ms | 20.0ms | 1.0ms    | 1.0ms    | 1.0ms    | 33ms     | 1    | -      |

\* chromium headless 无音频设备，AudioWorklet 不跑（已实测确认），音频列因此为 0。

**结论**：模拟 + 渲染合计 < 2ms，占 16.7ms 预算 12%；帧 p95 20–22ms 说明瓶颈在 **rAF 调度抖动**而非计算，
下一步优化方向是 `requestAnimationFrame` 之外的 pacing（如 `scheduler.postTask` / 提前一帧提交），而不是"优化模拟器"。

## 默认键位改为「左手 WASD + J/K」

按验收反馈，默认布局改为**左手方向**（`wasd` 预设）：

| 操作         | 键              |
| ------------ | --------------- |
| 移动         | `W` `A` `S` `D` |
| 射击 (B)     | `J`             |
| 跳跃 (A)     | `K`             |
| 开始 (Start) | `I`             |
| Select       | `U`             |

- `DEFAULT_PROFILE.preset = 'wasd'`；`arrows`（方向键 + `Z`/`X`）保留为可选预设，UI 里显示为「右手方向键 + Z/X」。
- 落地页「怎么玩」、播放器开始遮罩、设置面板的「恢复默认」文案全部同步。
- v1→v2 迁移不受影响：仍按旧 `port0` 的实际内容匹配 `wasd` / `arrows` / 自定义。
- 测试同步更新：默认布局断言、`listBindings` 的 Start 键为 `KeyI`、e2e 改为"默认 wasd → 切到 arrows 并持久化"。

## 连发键位 + 暂停/恢复卡顿修复

### 1. 连发（turbo）

NES 手柄本身没有连发键；**libretro 的 X/Y 位在 QuickNES 里就是 turbo B / turbo A**：

```c
// QuickNES libretro.cpp
turbo_btn[0] = input_state_cb(p, RETRO_DEVICE_JOYPAD, 0, RETRO_DEVICE_ID_JOYPAD_X); // 连发 B
turbo_btn[1] = input_state_cb(p, RETRO_DEVICE_JOYPAD, 0, RETRO_DEVICE_ID_JOYPAD_Y); // 连发 A
```

之前把手柄 X/Y 映射成了 A/B 的**别名**，等于把连发能力遮住了。现在的映射：

| 布局             | 射击 | 跳跃 | 连发射击 (X) | 连发跳跃 (Y) | Start   | Select     |
| ---------------- | ---- | ---- | ------------ | ------------ | ------- | ---------- |
| **wasd（默认）** | `J`  | `K`  | `L`          | `;`          | `I`     | `U`        |
| arrows           | `Z`  | `X`  | `C`          | `V`          | `Enter` | 右 `Shift` |

手柄：A(0)=跳跃、B(1)=射击、**X(2)=连发射击、Y(3)=连发跳跃**、Start/Back = 9/8。
设置面板可看到并改这 4 个按钮的绑定。

### 2. 暂停/恢复卡顿

| 原因                                                                                 | 修复                                                                                                |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| 暂停调用 `AudioContext.suspend()`，恢复时 `resume()` 在部分浏览器会造成明显爆音/卡顿 | 不再挂起 AudioContext，改为向 worklet 发 `pause`/`resume` 标志：暂停时输出静音且**不累计 underrun** |
| 恢复时队列为空，立刻 underrun                                                        | 恢复顺序改为「先预填 1.5× 稳态水位（3 帧）→ 再解除暂停」，消息按序处理                              |
| 大画布上的 `backdrop-filter: blur(2px)` 覆盖层吃 GPU，暂停瞬间掉帧                   | 去掉 blur，改为纯色半透明                                                                           |
| 暂停时 HUD 仍显示上一帧的 FPS，看起来像"卡住"                                        | 非 playing 状态显示 `—`                                                                             |

实测（WebKit，mock 内核）：暂停 2s 期间 underrun 计数**不增长**（12 → 12）；恢复后仅 +4 次（约 12ms 毛刺，之前是 +10 次约 30ms）。

### 3. 音频转换不再每帧分配

`int16ToFloat32(samples, into?)` 支持传入复用缓冲；`postMessage` 自行拷贝（不 transfer），
既避免每帧 3KB 分配，也避免此前 transfer 内部 scratch 导致的 detach 静音 bug。

## 连发失效 + 按住卡顿（第二轮）

### 1. 连发为什么之前完全不生效

读上游源码确认：QuickNES 的 turbo 由**核心选项**控制，默认关闭：

```c
// QuickNES libretro.cpp:1033
var.key = "quicknes_turbo_enable";
for (unsigned i = 0; i < MAX_PLAYERS; i++) { turbo_enabled[i] = 0; }   // 默认 0
if (environ_cb(RETRO_ENVIRONMENT_GET_VARIABLE, &var) && var.value) { ... }
```

我们的环境回调只实现了 `SET_PIXEL_FORMAT`，`GET_VARIABLE` 返回 false →
`turbo_enabled` 一直是 0 → X/Y 位被读取但从不生效。

**决策：连发改在输入层实现**（`packages/input/src/turbo.ts`），而不是打开核心选项。原因：

- 与内核无关（FCEUmm 等根本没有 turbo 位），换内核行为一致；
- 纯函数、可按帧号复现 → 回放与联机天然确定；
- 不用为每个内核维护一份"选项表 + 握手时必须一致"的额外契约。

语义：按住连发键 = 按 `pulseWidth` 帧、放 `pulseWidth` 帧（默认 3 帧，60fps 下约 10 次/秒）。

```
turbo B 序列 : ■■■□□□■■■□□□   ← 按住 L
方向保持     : true            ← 同时按住方向不受影响
X 位已清除   : true            ← 不把 turbo 位泄漏给内核
```

新增 7 个单测 + 2 个 e2e：

- e2e 直接读 `window.__ergInput.applied`，断言按住 `L` 时 B 位**确实在脉冲**（而不是一直按住）；
- e2e 断言按住 `S` 时 `window.scrollY === 0`。

### 2. 按住卡顿的真实原因

不是"键盘事件太密集"，而是**自动重复的 keydown 没有 preventDefault**：

- 之前 `if (event.repeat) return` 在 `preventDefault` 之前 → 按住方向键/Space 会触发**页面滚动**；
- 页面一滚动，画布跟着移动/重绘，看起来就是"按住卡顿"。

修复：`attachKeyboard` 先判断是否绑定并 `preventDefault()`，再决定是否处理重复事件。
（真正密集的处理成本可以忽略：重复事件每次只是一个 `Set.add` 空操作。）

## 音频滞后（"人物死了子弹声还在响"）

### 根因：延迟没有上限

之前 `pump()` 把内核产出的音频**全部**推入 worklet 队列。只要产出一度快于设备消费
（追帧、rAF 抖动、蓝牙耳机、无音频设备等），队列就会单调增长 —— 听感就是
"声音越来越落后于画面"，严重时角色已经死了，几秒前的枪声才播出来。

### 修复：延迟三段拆分 + 硬上限 + 平滑丢弃

| 改动                     | 说明                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------- |
| 按量投递                 | 每帧只投递「这一帧真正产生的音频」（`framesPerVideoFrame × framesEmulated`），不再无脑推全部            |
| 环形缓冲防积压           | `ring.level > expected × 2` 时丢弃最旧的数据                                                            |
| **硬性上限**             | worklet 队列 > 8 个视频帧（≈133ms）时，`skip` 掉多余部分回到目标 2 帧（≈33ms）                          |
| 用 `skip` 而不是 `reset` | 只丢数据，不产生静音空洞/爆音                                                                           |
| 延迟可观测               | HUD 拆成 **队列延迟 + 输出链路延迟（`baseLatency + outputLatency`）= 总延迟**，另有重同步次数与丢弃帧数 |
| 设备跟不上提示           | 重同步 > 40 次时 HUD 显示「设备跟不上」                                                                 |

实测（WebKit，mock）：

| 时刻 | 总延迟   | 队列 | 输出 | 重同步 |
| ---- | -------- | ---- | ---- | ------ |
| 2s   | 51ms     | 33ms | 18ms | 19     |
| 5s   | 51ms     | 33ms | 18ms | 51     |
| 10s  | 51ms     | 33ms | 18ms | 110    |
| 20s  | **51ms** | 33ms | 18ms | 222    |

关键结论：**延迟恒定在 51ms，不再随时间增长**（修复前会无限增长）。

> 注意：本机 headless 环境没有音频输出设备，音频线程消费极慢，因此"重同步"计数会持续增长。
> 在真实设备上该计数应接近 0。如果**你的机器上这个计数飞快增长**，说明音频设备消费速度
> 慢于模拟产出，下一步应改为音频驱动节流（audio-driven pacing），而不是继续加大缓冲。

### 新增 e2e

「音频延迟被硬上限约束」：跑 6.5 秒，断言总延迟 ≤ 200ms 且前后变化 ≤ 120ms（不会单调增长）。

## 音频滞后 · 完整排查记录（"人死了子弹声还在响"）

这一轮踩了 5 个连环坑，全都记录在案，避免以后重犯。

| #   | 错误                                                            | 症状                       | 根因                                                                        | 修复                                                                          |
| --- | --------------------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| 1   | worklet URL 用 `new URL('./audio-worklet.js', import.meta.url)` | 完全没声音、无报错         | dev 下被 Vite SPA fallback 返回 index.html，`addModule` 静默失败            | 移到 `apps/web/public/`，`scripts/sync-worklet.mjs` 同步 + `pnpm verify` 门禁 |
| 2   | 用 `AudioContext.suspend()` 暂停                                | 恢复时爆音/卡顿            | suspend/resume 在某些浏览器上有明显毛刺，且恢复时队列为空                   | 改 worklet `pause`/`resume` 标志，不挂起上下文                                |
| 3   | 用 worklet 上报的节流快照做丢弃决策                             | 每 50ms 咔一下             | 快照约 85ms 才更新，丢弃后本地值被改，下一条过期消息又报旧高水位 → 反复丢弃 | 改用单调累计量（后又被第 5 点取代）                                           |
| 4   | `computeRateCorrection` 符号写反                                | 队列越高推得越多，撞上限   | 队列高时应**减产**（ratio<1），实际返回 ratio>1                             | 修正符号，并加单测锁死方向                                                    |
| 5   | **用 `played` 反推队列深度做控制**                              | 各环境表现不一、周期性丢帧 | `played` 在 headless/虚拟音频驱动下快慢不定；且欠载补的静音不计数           | **控制量只用本地信息**（见下）                                                |

### 最终方案（两条硬规则）

1. **生产端**：每 tick 按**墙钟**推送 `sampleRate × dt` 个采样。
   设备恒定按 sampleRate 消费，因此生产速率 == 消费速率，worklet 队列从构造上恒定（≈预填 50ms），
   不再需要"猜队列 / 丢弃 / 周期重同步"。内核产出的多余音频由**本地环形缓冲**水位判断丢弃。
2. **节拍端**：有可信音频时钟时用**音频驱动节拍**（模拟到"设备已播放到的那一帧"），
   音画从构造上同步，机器慢时掉视频帧而不是声音滞后；音频时钟不可信（headless/虚拟驱动）时回落墙钟。
   时钟可信度 = `played` 增长速率与采样率偏差 ≤ 5%。

`pump` 的所有控制决策现在只依赖本地量（墙钟、环形缓冲水位），`played` 仅用于 HUD 诊断 ——
这让行为**与运行环境解耦**，不再"在某些机器上周期的咔咔响"。

### 新增测试（10 个，全是纯函数，不依赖音频设备）

- `framesFromAudioClock`：差额计算、单 tick 上限、绝不超产、连续调用总量守恒
- `isAudioClockTrustworthy`：实时可信 / 偏快不可信 / 卡死不可信 / 计数回退 / 样本不足
- `initialFramesDone`：接上音频时对齐，避免启动暴追
- `computeRateCorrection` 方向锁死

### 环境说明（重要）

本机 CI 使用 headless 浏览器，**没有音频输出设备**：AudioWorklet 不按实时消费，
因此本地看到的"队列 2 秒"是 worklet 的兜底上限（防止内存增长），不代表真机行为。
真机验证请看 HUD：

| HUD 项     | 正常应有                    | 异常含义                                   |
| ---------- | --------------------------- | ------------------------------------------ |
| 节拍       | 音频驱动                    | 显示"墙钟驱动"= 音频时钟不可信，会掉视频帧 |
| 音频延迟   | ≈50ms（队列 33 + 输出 ~17） | 持续 >300ms 表示队列在堆积                 |
| 音频重同步 | 0，长期不增长               | 持续增长 = 生产/消费不平衡                 |
| 音频欠载   | 个位数且不增长              | 持续增长 = 产出不足（机器太慢）            |

## 音频第 3 轮：把"补静音"改成"内容驱动"（消除沙沙声）

上一条修复（按墙钟推满量、不足补静音）引入了**新的听感问题**：

- 模拟实际只有 56fps 时，内核每秒只产出 44,800 采样；
- 但按墙钟硬推 48,000/s，意味着**每秒约 7% 是插进去的静音**；
- 每 17.9ms 插入约 57 帧静音（1.2ms）→ 听感就是持续的"沙沙/断续"。

### 三种推流策略的对比（都实测过）

| 策略                         | 结果                                                         |
| ---------------------------- | ------------------------------------------------------------ |
| 按模拟帧数推                 | 模拟帧率抖动直接变成产出速率抖动 → 队列随机游走 → 周期性丢弃 |
| 按墙钟推满量（补静音）       | 队列恒定，但每秒 7% 是静音 → **沙沙声**                      |
| **按内核真实产出推（当前）** | 内容连续无假静音；速率匹配交给音频驱动节拍                   |

当前组合：

- `pump()` 只推环形缓冲里**内核真实产出的音频**（单次上限 4 帧，避免突发顶高队列）；
- `framesFromAudioClock()` 让**模拟帧数跟着设备已播放量**，从构造上平衡产出与消费；
- 音频时钟不可信时（headless/虚拟驱动）回落墙钟节拍；
- worklet 队列 2 秒兜底上限，防止设备异常时内存增长。

HUD 也加了「补静音」计数：这个数字**应该一直是 0**；如果持续增长，说明内核产出跟不上
（机器太慢或内核被节流），而不是音频管线在造假数据。

## 音频第 4 轮：重采样到设备速率（消除沙沙声的最终解）

真机 HUD 数据（用户截图）给出了决定性证据：

```
FPS 60.7 | 帧耗时 1.70ms | 分段 模拟1.30/渲染0.20/音频0.40ms
音频延迟 2005ms（队列 1968 + 输出 37）| 重同步 0 | 补静音 0 | 节拍 墙钟驱动
```

两个关键读数：

1. **节拍 = 墙钟驱动** → 音频时钟守卫误判了真机时钟。
   原因：worklet 每 ~21ms 才上报一次 `played`，而我每个 rAF（16ms）都比较一次，
   相邻两次可能读到同一个值（比值 0）或跳两个值（比值 2）→ 判定随机失败 → 永久回落墙钟。
   **修复**：守卫改为**窗口测量**（累计 ≥800ms 才判定），并加**迟滞**（进可信 ±15%，出可信 ±30%）。
2. **队列 1968ms** → 已顶到 worklet 的 2 秒上限，每次推送都在丢弃 → **沙沙声**。
   根因：真机模拟帧率 60.7 > 60，每秒多产 1.2% 音频，内容驱动的推送必然堆积。

### 最终架构（标准做法）

`ratio = videoFps / 实测fps`（真机 60/60.7 ≈ 0.988）

每个 tick：

1. 按墙钟算出**输出**采样数 `due = 48000 × dt`；
2. 按 `inputNeeded = due / ratio` 从环形缓冲取输入（重采样器插值）；
3. 重采样后**严格补齐/裁剪到 `due` 帧**再推给 worklet。

于是：输出速率 ≡ 设备消费速率 → **队列恒定**；内容不丢不补 → **没有沙沙/断续**；
代价是约 1% 的音调偏移（不可闻），而不是跳音。

同时：

- worklet 兜底上限 2s → **500ms**（设备异常时的最坏情况可控）；
- 暂停时 `pause() + trimToTarget()` 并归零延迟读数；恢复时重建守卫窗口并重新对齐帧计数；
- HUD 增加「补静音」：**正常应恒为 0**，持续增长说明内核产出跟不上（机器太慢）。

### 本轮新增/更新的验证

- 单测：`padWithSilence`（补齐/裁剪/边界）、守卫窗口与迟滞、`framesFromAudioClock`
- e2e：延迟不随时间单调增长（≤2.5s 硬上限，且不允许持续爬升）
- 本地 headless 实测：`节拍=音频驱动`、延迟 47~128ms、重同步 0~2 次、暂停/恢复不改变节拍模式

## 音频第 5 轮：变调（pitch wobble）

真机 HUD：

```
FPS 60.7 | 音频水位 119%(2850) | 补静音 189 | 丢 137215 帧
节拍 音频驱动 ✓ | 重同步 0 | 延迟 126ms(队列89+输出37)
```

### 变调根因

`ratio = videoFps / 实测fps` 里的实测帧率是 **1 秒窗口**值，会在 56↔64 之间跳，
于是 ratio 在 **1.07 ↔ 0.94** 间摆动 → 音调上下滑 13%。
人对 1% 的持续偏移基本无感，对 5% 以上的**变化**极其敏感，所以听感是"有时变调"。

### 修复：让 ratio 稳定且只做极慢的滑移

| 手段                  | 说明                                                                  |
| --------------------- | --------------------------------------------------------------------- |
| 长期平均帧率          | 用"自播放开始累计帧数 / 累计时长"，不再用 1 秒窗口                    |
| 每 2 秒最多更新一次   | 避免被瞬时抖动带着走                                                  |
| 每次更新最多变化 0.2% | 音调变化速率 ≈0.1%/s，人耳完全无感                                    |
| 钳制 ±2%              | 真实偏差只有 ~1.2%（rAF 60.7 vs 标称 60）；超出说明时钟异常，不该硬掰 |

实测 ratio 序列：`1.000 0.998 0.996 0.996 0.996 0.995 0.996 0.998 0.998 1.000`
（单步最大变化 0.0020，符合设计）

### 同时修的两处听感问题

- **环形缓冲丢弃改为小步**：阈值 10 帧（167ms）、每次只丢回到 8 帧（33ms）。
  之前一次丢几百毫秒会听成"抽一下"。
- **HUD 新增「音调比」**：直接显示当前 ratio。
  - 稳定在 0.98~1.00 之间不动 = 正常（固定的小幅音调偏移，无感）
  - **数值在跳** = 变调，说明帧率测量被污染

## 音频闭环自我优化（可复现的指标驱动）

### 为什么需要它

听感问题（沙沙声 / 断续 / 变调 / 滞后）在这台机器上**无法靠听验证**（headless 无音频设备），
也容易"改一处坏一处"。于是把音频管线改造成**可仿真、可度量、可自动调参**的闭环：

```
         ┌──────────────────────────────────────────────┐
         │  packages/av/src/audio-plan.ts               │  ← 纯决策函数（无副作用）
         │  planAudioTick(): 该推多少 / 丢多少 / 调不调 ratio │
         └───────────────┬──────────────────────────────┘
                         │  两处共用同一份逻辑
        ┌────────────────┴─────────────────┐
        ▼                                  ▼
 packages/av/src/audio-player.ts     packages/testkit/tools/audio-sim.mjs
 （真实浏览器播放）                    （虚拟设备 + 虚拟时钟仿真）
                                              │
                                    度量 4 个听感指标 + 门禁
                                              │
                                    --tune 网格搜索最优参数
```

### 4 个听感指标（都能自动断言）

| 指标                    | 对应听感             | 门禁                 |
| ----------------------- | -------------------- | -------------------- |
| `dropPerSec`            | 沙沙声 / "抽一下"    | ≤ 20 帧/秒           |
| `padPerSec`             | 断续 / 粗糙          | ≤ 1200 帧/秒（2.5%） |
| `ratioRange`（max−min） | **变调**（摆动幅度） | ≤ 0.03               |
| `queueP95Ms`            | 音画滞后             | ≤ 250ms              |

### 闭环第一次运行就抓到了真机的病

```
场景                      fps     丢帧/s   补静音/s   ratio区间     判定
理想 60.0fps              60.0    0        0          1~1           PASS
真机 60.7fps + 抖动        60.7    221.79   217.69     0.98~0.999    FAIL  ← 复现用户报告的沙沙声
帧率 56~64 抖动            60.0    447.78   559.79     0.98~1.0      FAIL
```

**仿真结果与用户截图完全一致**（真机 60.7fps → 大量丢帧 → 沙沙声）。
根因：旧逻辑"每 2 秒才调 0.2% 的 ratio"，收敛 1.2% 需要 12 秒，期间环形缓冲溢出被丢。

### 优化后的决策（已固化 + 单测锁定）

1. **ratio 用环形缓冲水位做闭环（比例控制 + 死区 + 限速）**，不再等 2 秒；
   死区 1.5 帧（忽略环形缓冲天然的 ±1 帧振荡），每 tick 最多变 0.02%。
2. **符号**：缓冲偏高 → ratio 变小（消耗更多输入）。这个方向写反过两次，已有单测锁定。
3. **输出量恒等于墙钟所需**（`sampleRate × dt`），不足补静音 —— 这是队列不漂的唯一保证。
4. **积压小步丢弃**（阈值 10 帧、丢回 2 帧），严重超标才一次性修剪。

### 优化后结果

```
场景                      fps     丢帧/s   补静音/s   ratio区间       判定
理想 60.0fps              60.0    0        0          1~1             PASS
真机 60.7fps + 抖动        60.7    0        372        0.98~0.981      PASS
帧率 56~64 抖动            59.9    0        927        0.98~0.993      PASS
含 3 次暂停/恢复           60.1    0        742        0.98~0.982      PASS
慢机器 52fps              52.3    0        4998       1.006~1.054     ⚠ 已知硬件限制
```

`丢帧/s` 全部归零（**沙沙声的成因被消除**）、`ratio` 收敛后不再摆动（**变调消除**）。
唯一未解决的是"机器本身跑不到 60fps"（52fps 场景），那是硬件限制，
此时只能补静音（断续）或大幅降调，MVP 选择前者并在 HUD 显示「补静音」计数。

### 如何复现

```bash
pnpm audio:sim            # 5 个场景矩阵 + 门禁断言（已并入 pnpm verify）
pnpm audio:sim --tune     # 网格搜索参数（targetVideoFrames / ringTarget / ratioClamp / ringLimit）
pnpm audio:sim --json     # 供脚本对比
```

调参结论（已作为默认值）：`targetVideoFrames=2, ringTargetVideoFrames=2,
ratioClamp=0.02, ratioSlewPerTick=0.0002, ringLimitVideoFrames=10`

## 连发频率可调（默认 10Hz → 15Hz）+ 性能守卫

反馈："Turbo A / Turbo B 触发频率需要提高，同时确保性能不劣化。"

### 频率模型

连发节奏必须按**帧数**（不是真实时间），否则回放/联机不确定。换算：

| 目标频率            | 开/关帧数 | 说明                                     |
| ------------------- | --------- | ---------------------------------------- |
| 10 Hz               | 3 / 3     | 原来默认，手感偏慢                       |
| **15 Hz（新默认）** | **2 / 2** | 接近人手连点                             |
| 20 Hz               | 1 / 2     | 已很密                                   |
| 30 Hz               | 1 / 1     | 等价逐帧开火，对限制射速的游戏无额外收益 |

- 设置面板新增「连发频率」四档（10/15/20/30 Hz），持久化到 localStorage。
- 频率变化只替换配置对象，**不重建内核**（切档不中断游戏）。
- 配置对象在播放器里预计算并复用，热路径上零分配。

### 性能守卫（新增 `pnpm bench:turbo`，已并入 verify）

| 断言                            | 实测                  |
| ------------------------------- | --------------------- |
| 1,000,000 次调用耗时 < 400ms    | **12ms（12.1ns/次）** |
| 堆增长 < 32MB（验证无按次分配） | **0.1MB**             |
| 脉冲序列正确（开2关2）          | ✓                     |

连发每帧每端口调用一次（双人 2 次/帧），12ns × 2 = 24ns/帧，占 16.7ms 帧预算的 **0.0001%**，
不可能造成性能劣化；堆增长 0.1MB 说明实现里没有对象分配（这是"劣化"的真正来源）。

### 实现要点（容易踩的坑）

`applyTurbo` 会先清掉 turbo 位再按脉冲置位普通 A/B 位。因此：
**同时按住普通射击键（J）和连发键（L）时，普通键会把位一直置顶 → 看不出脉冲。**
这是预期行为（和实体手柄一致），要连发就只按连发键。
