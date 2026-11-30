# 2026-11 · 一次完整代码审查与跟进

审查范围：项目结构与实现、代码质量、架构、运行性能、测试覆盖、自动化验收。
约束：**保持项目极致精练**（不为了"更规范"引入新框架/新抽象层）。

下面每条都是"问题 → 根因 → 修法 → 用什么东西守住"，没有修的就写明为什么先不做。

---

## P0 · 线上会直接坏（已修）

### 1. 内置游戏从来没进过仓库

- **现象**：本地一切正常，但 `git clone` 之后首页「立即游玩」必然 404；CI 的 e2e 也会红。
- **根因**：`.gitignore` 为了"永不提交用户 ROM"写了 `*.nes`，把
  `apps/web/public/games/dabg.nes` 一起忽略了。CI 的仓库守卫用的是同一条 glob ——
  既要求"仓库里要有内置游戏"，又禁止一切 `.nes`，规则自相矛盾。
- **修法**：`.gitignore` 加否定规则 `!apps/web/public/games/*.nes`；CI 守卫改成白名单式
  （`grep -v '^apps/web/public/games/'`），并且把内置 ROM 真正 `git add` 进来。
- **守住**：`apps/web/test/games.test.ts` 校验哈希/许可证/mapper；CI 守卫自测过"只有内置目录被豁免"。

### 2. 一个 GET 请求能把整个服务打挂

- **现象**：`GET /%E0%A4%A` → `URIError: URI malformed` → 进程退出，全站下线（单进程部署）。
- **根因**：`decodeURIComponent(url.pathname)` 没有 try/catch。
- **修法**：catch 后返回 400；顺手补 `x-content-type-options: nosniff`。
- **守住**：本轮实测（400 + 进程存活）；`rom-egress` / `prod-ui` 门禁都会起真进程跑。

---

## P1 · 值得尽快做（已修）

### 3. ESLint 没有 react-hooks 规则

- **根因**：`eslint.config.mjs` 只装了 `js` + `typescript-eslint`，effect 依赖写错不会报。
- **为什么重要**：我们真的踩过 —— `usePlayer` 的 effect 依赖里带上 `profile`，改一次键位就把整局 dispose 掉，
  最后是靠 e2e 抓回来的。
- **修法**：装 `eslint-plugin-react-hooks`，`rules-of-hooks` + `exhaustive-deps` 设为 **error**
  （warn 在 CI 里不会失败，等于没开）。
- **修掉的 3 处**：
  - `usePlayer`：确实不能把 `profile/turboHz` 放进依赖 → 定点 disable + 注释说明不变量；
  - `useLobby`：邀请链接要用"最新的 ROM 信息" → 改走 `optionsRef`（回调读最新值，客户端不重建）；
  - `NetplayView`：把 `lobby` 的字段解构成局部量，依赖数组才写得准。

### 4. `rom-egress` 门禁一直是 PENDING

- **根因**：ADR 0003 说"ROM 永不离开设备"，但这句话只有文档撑着。有人给遥测加个 `payload`、
  给错误上报加个 `romPreview`，测试全绿、法律基础没了。
- **修法**：`packages/testkit/tools/check-rom-egress.mjs` —— 真浏览器跑"上传 ROM → 单人玩 → 建房"，
  抓**所有出站字节**（request body / URL / WebSocket 帧），逐 32 字节窗口比对 ROM 内容。
- **额外保护**：门禁自带"检测器自检"（塞一段 ROM 进去必须命中）+ "信令通道真的建立了" +
  "出站总量 < 64KB"，避免"什么都没测到"被误读成"很干净"。
- **允许的事**：指纹（SHA-1）可以出站，联机要靠它校验一致 —— 单独断言"发的是指纹不是内容"。

### 5. 联机链路事实上没有自动覆盖

- **根因**：`e2e/netplay.spec.ts` 默认 `skip`（要信令 + ERG_NETPLAY=1），而 `useLobby`（房间/就绪状态机）
  与 `signalingClient`（重连退避）**没有单测** —— 最复杂的两个文件，日常 verify 一行都跑不到。
- **修法**：抽纯函数 + 单测
  - `netplay/lobby-state.ts`：阶段推导、房间快照归并、RTT 平滑、离开/拒绝/对端离开；
  - `netplay/reconnect.ts`：`shouldRetry` / `retryDelayMs`（指数退避 + 4s 封顶 + 上限 5 次）。
- **守住**：`apps/web/test/lobby-state.test.ts`（15 条）+ `reconnect.test.ts`（7 条）。

### 6. 没有覆盖率数字

- **修法**：接 `@vitest/coverage-v8`，`unit` 步骤改为 `vitest run --coverage`，阈值写进 `vitest.config.ts`
  （lines/functions/branches ≈ 实测值下调 2–4 个点，作用是**防倒退**）。
- **排除项都有理由**：浏览器专属（WebGL 渲染器、AudioWorklet 播放器、WebRTC 传输、UI 组件）
  和部署入口（`apps/server/src/main.ts`，由真进程门禁覆盖）。
- **顺带的发现**：`packages/transport-webrtc/src/relay.ts`（"任何网络都能开一局"的兜底路径）
  只有 6.9% 覆盖 → 补了 `relay.test.ts`（6 条：只转发目标对端、多订阅者、关闭后抛错、幂等关闭）。

### 7. `packages/gamedb` 是死包

- **修法**：删除（无人 import，且它定义的 mapper 白名单与 `games/catalog.ts` 的校验重复）。

---

## P2 · 值得做（已修）

### 8. 单进程服务没有压缩 / 没有条件请求

- **修法**：`apps/server/src/main.ts` 加 `ETag`（内容哈希）+ 304 + `gzip`（仅文本类，wasm/nes 跳过），
  并保留 `immutable` 长缓存给带 hash 的产物。
- **实测**：338KB → 108KB（gzip），二次请求 304。

### 9. 信令服务没有资源上限

- **根因**：任何客户端可以无限建房（靠 TTL 回收，但能瞬间创建无数个），单进程会被内存打垮。
- **修法**：`maxRooms`（默认 200）+ 每连接消息限速（默认 120 条 / 2s，超出直接断开）。
- **守住**：`apps/server/test/signaling.test.ts` 新增两条（房间上限 / 限速）。

### 10. 真内核在浏览器里没有 e2e

- **根因**：其他用例都走 `?core=mock`，"真 wasm 能不能在浏览器里跑"没有任何自动覆盖。
- **修法**：`e2e/real-core.spec.ts` —— 真内核 + 内置游戏，断言非黑像素占比、帧号增长、渲染后端可用。
- **结果**：chromium + webkit 都通过（WebKit 走 Canvas2D 后备也 OK）。

### 11. `prod-ui` 门禁测的不是部署路径

- **修法**：从 `vite preview` 改为起真服务器（`apps/server/src/main.ts`，HTTPS + 同端口 /signal），
  顺带覆盖 MIME、SPA 回退、缓存头；就绪探测改用 TCP（自签证书下 fetch 会失败）。

### 12. 两个大文件职责过多

- **修法**（保持函数总数不变，只按职责分层）：
  - `player/hud-sample.ts`：HUD 采样滑窗、p95、初始快照（纯函数，带单测）；
  - `app/url-params.ts`：邀请码/指纹/文件名/内置游戏 id 的解析与归一化（纯函数，带单测）；
  - `app/useRomLibrary.ts`：IndexedDB 读写 + 降级 + 批量删除；
  - `app/display-name.ts`：昵称生成（带单测，顺手修了"隐私模式 getItem 也抛错"）。
- **效果**：`App.tsx` 447 → 405 行，且多出 4 个可单测单元。

### 13. 热路径每帧分配

- **根因**：`usePlayer` 每帧 `globalThis.__ergInput = { frame, raw: [..], applied: [..] }`
  → 60fps × 3 个对象，白给 GC 干活，也让"零分配热路径"这条自述不成立。
- **修法**：运行时创建一个稳定对象，每帧原地改写，`__ergInput` 只指向它一次。

---

## P3 · 顺手（已修）

| 项                            | 修法                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------- |
| localStorage 键散落           | 新增 `ui/storage-keys.ts`，theme / devmode / player-tag 统一引用                         |
| p95 算法重复                  | `usePlayer` 改用 `hud-sample.p95` → 内部走 `@erg/telemetry.percentile`（HUD 与门禁同源） |
| protocol 只有 1 条测试        | 补 21 条：往返编解码、拒收畸形消息、房间码字符集                                         |
| `docs/m1-progress.md` 1421 行 | 移到 `docs/log/2026-11-m1.md`，新增 `docs/log/README.md` 说明"结论进 ADR，过程进日志"    |

---

## 收尾：缺的两个门禁补齐

- `rom-egress`（第 22 步）→ 见 P1-4；
- `perf-budget`（第 23 步）→ `packages/testkit/tools/check-perf-budget.mjs`：
  真内核跑 12s，判据在文件顶部 `BUDGET` 里（FPS ≥ 52 / 帧间隔 p95 ≤ 24ms / 模拟 p95 ≤ 4ms /
  渲染 p95 ≤ 8ms / 补静音 < 2% / JS 堆 < 512MB / 无页面异常 / 丢帧 < 10）。
  实测：60fps、帧 p95 20.9ms、模拟 0.6ms、渲染 0.6ms、堆 37MB。

**`pnpm verify` 现在 13 步全绿、0 个 pending。**

---

## 明确没做的（避免过度设计）

- **不引入状态库 / 路由库 / UI 组件库**：当前状态下，多一个依赖就多一处"为什么这么写"的解释成本。
- **不加 Redis / 数据库**：MVP 的房间是内存里的、进程重启即清空，这是 ADR 0002 的选择。
- **不拆 Worker 跑内核**：`runFrame` p95 0.14ms，占帧预算 1%，迁 Worker 的复杂度换不来收益
  （调度逻辑已隔离在 `FrameClock`，将来是机械改动）。
- **不给 `usePlayer` 硬拆到底**：剩下的主体是那个 tick 循环（模拟→渲染→音频→HUD），
  拆开只会把状态传得更远；可独立验证的部分已经抽走了。

---

## 追加：内置游戏的第一印象（同月末）

反馈：_"内置游戏是用户对这个产品的第一印象，现在体验不太好，需要再找一个能吸引用户的 ROM。"_

### 先把可选项摸清（而不是凭印象挑）

把所有"**明确允许再分发**"的 NES 双人作品过了一遍（GitHub topic/许可证搜索 + itch 榜单 + 逐个看图）：

| 候选                                               | 结论                                       |
| -------------------------------------------------- | ------------------------------------------ |
| Super Tilt Bro（itch 4.57 分 / 125 人评分，WTFPL） | **最好的那款，技术装不进来**（见下）       |
| Böbl / Spacegulls / Micro Mages（Morphcat）        | 免费下载但**没有任何再分发许可**，不能内置 |
| Witch n' Wiz / Project Blue / Alwa's Awakening     | 商业作品                                   |
| Twin Dragons（Zlib）                               | 单人                                       |
| Nova the Squirrel（GPL-3.0）                       | 单人 + GPL                                 |
| 其余 MIT/Zlib 的 NES 仓库                          | 基本都是单人小游戏，或根本没有成品 ROM     |

**Super Tilt Bro 为什么装不进来**：公开分发的只有 RAINBOW 板（mapper 170）的 1MB ROM，
QuickNES 不支持该 mapper（FCEUmm 里的 170 是另一个完全不同的海盗板）；
可跑的 UNROM 版必须用 6502-gcc 编译，而它只有 Linux 预编译二进制 + 数小时的交叉编译链
（本机禁止容器/虚拟机，ADR 0005）；`tilt_no_network_unrom` 也没有任何公开镜像。
真要收它，得先给内核加一个自定义 mapper —— 那是另一件事。

### 于是这次改的是"第一分钟"

内置位从 1 款变 2 款，**各解决一个场景**：

- **8-Bit Table Tennis**（MIT，40KB）：按一次 Start 直接开打，没有菜单迷宫 —— 对应"点进来第一眼"；
- **Double Action Blaster Guys**（Zlib，32KB）：52 关，一个人也能玩 —— 对应"一个人先玩起来"。

只留 DABG 的问题是它**进游戏要过四层菜单**（标题 → 主菜单 → 选人数 → 选难度），
新用户第一分钟在找"怎么开始"；而只留乒乓球的问题是"一个人点进来没人陪"。
两款各补一半，都不违反"每款必须双人"和"目录 ≤ 2"的门禁。

---

## 追加：为什么"进游戏后不会玩"——内核把画面切掉了 16px

反馈：_"8-Bit Table Tennis 我进入游戏后不会玩，就按了一个 K 键，其它键都没作用。"_

按键其实是**正常的**（实测 `__ergInput.applied`：W=UP、S=DOWN、K=A、U=SELECT 全部到位）。
真正的问题在画面：**QuickNES 默认把左右各 8px、上下各 8px 当 overscan 裁掉**，输出 240×224。

- 8-Bit Table Tennis 的两支球拍画在 x≈4 与 x≈248 —— **正好在被裁掉的那 16px 里**；
- 标题栏也被切成 `LAYER 1 … PLAYER`（"P" 和 "2" 被削掉）。

于是玩家看到的是一个**没有球拍的空球场**：球自己在飞，你怎么按键都"没反应"（因为看不见自己的拍子动没动）。

### 根因

libretro 内核的 overscan 是**核心选项**（`quicknes_use_overscan_h/v`），
通过 `RETRO_ENVIRONMENT_GET_VARIABLE` 查询。我们的 wasm 包装层只实现了
`SET_PIXEL_FORMAT`，其余一律返回 0 —— 于是内核永远用默认值（裁掉）。

### 修法

在 `packages/emulator-core/src/wasm.ts` 实现 `GET_VARIABLE`：

```
quicknes_use_overscan_h = enabled   → 输出 256 宽（左右各 8px 保留）
quicknes_use_overscan_v = disabled  → 纵向仍然裁掉那 8+8 行（NES 上下边缘常是垃圾数据）
```

### 影响面

这不是"某一款游戏"的问题：**任何把血条、分数、球拍画在边缘的游戏**（BYO ROM 也一样）都会被切。
修完之后：乒乓球的两支拍子、"PLAYER 1 / PLAYER 2"完整显示，画面比例 256:224。

### 守住

- 新增单测「真内核输出 256×224」——只验证"有没有画面"的用例抓不到这种缺陷，
  必须断言输出几何；
- `golden/` 因帧尺寸变化重新生成（这是**预期变更**，属于"golden 变更需 review"那条红线，
  变化点只有 av 宽与 frameBuffer 哈希）；
- `mock` 内核同步改为 256×224，避免"假内核"和"真内核"在契约测试里各说各话。

---

## 追加：给内核加 mapper 170（Rainbow）——可行性验证结果

目标：让 **Super Tilt Bro**（WTFPL，双人乱斗，itch 4.57 分）能在我们的内核栈里跑起来。
先做半天可行性验证，结论：**能跑**。

### 做出来的东西

- `packages/emulator-core/patches/quicknes-mapper170.patch`：给 QuickNES 增加 mapper 170 的最小实现
  （PRG bank 切换 / CHR-RAM / 镜像 / FPGA RAM 镜像 / 寄存器读写），
  上游源码保持干净 —— 补丁在**临时副本**里打，`~/.erg/cores` 不动；
- `coreBuildId` 现在把**补丁内容哈希**算进去（此前改了内核源码而 buildId 不变，
  联机会误判"内核一致"，这是最危险的一种静默漂移）。

### 踩到的三个坑（都已在补丁里注释）

1. **上电不是 16K+16K 模式**：Rainbow 上电是 PRG **32K 模式、bank 0**（FCEUX 的 682 实现同样如此）。
   按 UNROM 习惯默认"最后一个 16K"会跳到垃圾代码 —— 表现为黑屏、连寄存器都不写。
2. **固定 bank 是 35，不是 63**：这个 ROM 的固定 bank 在文件里位于第 35 个 16K，
   ROM 自己会在 `mapper_init` 里写 $410C/$411C = 35（我们的日志确认了这一点）。
3. **mapper 号是 NES 2.0 的 682**，不是 iNES 看到的 170；`iNES 头字节 6/7` 里只能看到低 8 位。

### 当前状态（实测）

- `retro_load_game` 通过，`mapper_init` 全部寄存器写入正确；
- 帧缓冲持续有内容（约 109,000 个非零字节/帧），画面是 Super Tilt Bro 的主菜单
  （GAME MODE / LOCAL / STORIES / INSTRUCTIONS / CREDITS / PRESS START）；
- 二次构建 wasm 字节一致（可复现），`cores:verify` 通过；
- 同一 ROM 的帧哈希与上一版内核完全一致 —— 加 mapper **没有**影响既有游戏。

### 还没做（要继续就得做完这些）

1. ROM 白名单：`@erg/rom` 的 `SUPPORTED_MAPPERS` 要认 682（解析 NES 2.0 头）；
2. 把 ROM 放进 `apps/web/public/games/`（WTFPL，可再分发），更新 catalog / 许可证 / 文档；
3. golden 覆盖这款 ROM（证明 mapper 确定性），并进 `determinism` 门禁；
4. 联机验证：两端同内核、锁步推进、desync=0（架构不变，但要实测）；
5. 性能：`perf-budget` 跑这款 1MB ROM（帧成本、内存）；
6. 已知局限：ESP/WiFi 寄存器按"没有模块"处理（本地对战不需要）；扫描线 IRQ 只做了"不触发"，
   若画面出现分屏撕裂，需要补 IRQ。

### 集成结果（继续做的 1~5 步）

1. **ROM 白名单**：`@erg/rom` 本来就解析 NES 2.0 头，只是 `SUPPORTED_MAPPERS` 里没有 682 —— 加上。
2. **入库**：`apps/web/public/games/super-tilt-bro.nes`（1MB，WTFPL，许可证文本随文件分发），
   catalog 里排第一（主推），单测校验 sha1/字节数/许可证/mapper。
3. **golden**：`determinism` 现在跑**两款** ROM（最小测试 ROM + Super Tilt Bro），
   各 3 次逐位一致 + 存档恢复一致；golden 文件名带 ROM slug。
4. **联机实测**：两个标签页、同一份内置 ROM、broadcast 传输 → 双方 `同步正常`、desync 0，
   画面是同一场对局（截图确认）。架构没变：只换内核补丁，握手校验自动拦住版本不一致。
5. **性能**：`perf-budget` 跑的正是主推游戏 —— 60fps、帧间隔 p95 22ms、模拟 0.6ms、堆 39MB。

顺手修掉一个自己引入的回归：`@erg/server dev` 在上一次"统一单进程"改造后误绑 4173 并且去服务静态文件，
导致开发时 `/signal` 代理连不上（信令 EADDRINUSE）。现在 `ERG_SIGNAL_ONLY=1` 只起信令（8787），
`pnpm serve` 才是单进程形态。

### 复审：Super Tilt Bro 下架，mapper 支持一并撤回

实测：主菜单里选 ONLINE → **直接弹回标题画面**（没有 ESP/WiFi 模块）。
玩家没有上下文，只会认为"这网站的联机是坏的"。这比"游戏好玩"更重要，所以：

- 从内置目录移除，ROM 与许可证文件移出仓库，恢复 8-Bit Table Tennis + DABG；
- **连内核补丁一起撤回**：mapper 682 只服务这一款游戏，留着就是我们自己维护一份内核分叉 ——
  `coreBuildId` 回到 `3feb67b83e4b8863`（wasm 与撤回前逐字节一致，可复现），
  `SUPPORTED_MAPPERS` 回到 0/1/2/3/4/7/23，构建脚本里的"打补丁"机制也删除；
- 结论留在这一节：那条路（自建内核分叉）技术上可行、但只有配上"无网络版本 ROM"才值得做，
  而后者需要 6502-gcc 交叉编译环境，本机做不到。

---

## 追加：按"产品体验优先"做的四件事

内置游戏不再折腾之后，力气花在体验上。

### 1. 联机手感

- **掉线宽限 10 秒**（`PEER_GRACE_MS`）：以前另一端一断就报错结束，现在先暂停并倒计时
  「对方断线了 · 等待重连 9s」，超时才判定结束。协议层把"主动离开"（`bye reason: left`）和
  "意外断开"（`disconnected`）区分开——只有后者需要宽限，否则点「离开房间」也会被当成故障。
- **状态文案可行动**：`describeSession` 从"网络不稳（频繁等待对端）"改成
  "网络不稳：经常在等对方 · 试着靠近路由器或换中继"；不同步时直接建议重开一局。
- **暂停/恢复跟着掉线走**：一方掉线必须停（锁步两端同帧才安全），回来后自动恢复。
- 已知边界：**中途状态不能续**（需要快照同步 + 传输重协商），当前是"等回来 / 结束"，留给 v0.2。

### 2. 首次使用再压一步

- 准备页支持键盘：**Enter = 单人开始**，**Esc = 换一个 ROM**（拖文件 → 回车 → 开玩，不用找鼠标）。
- 准备页把 mapper 显示成可读名称（`VRC2/VRC4（mapper 23）`），而不是一个数字。

### 3. 移动端触屏控制器

之前手机上能打开页面却完全没法操作。现在 `pointer: coarse` 设备出现 D-pad + A/B + SELECT/START：

- 纯逻辑层 `packages/input/src/touch.ts`（含"极短轻点粘一帧"），6 条单测；
- 合流进 `resolveInput`，双人时跟随键盘归属端口（另一个人用手柄）；
- e2e「触屏控制器：方向与按键真的送到内核」——真的按下并断言内核收到的位掩码；
- 顺带修一个真 bug：`setPointerCapture` 在合成事件下会抛 `NotFoundError`，
  异常把 `touch.set()` 吞掉 → 按钮完全没反应。现在 try/catch 兜住。

### 4. ROM 兼容性提示

- `validateRom` 的错误文案从"mapper 24 暂不支持"改成
  "这份 ROM 用的是 VRC6（mapper 24），当前内核还跑不了。目前支持 NROM（mapper 0）…"
  （`describeMapper` 维护一张常见板卡名表）；
- 文件长度不符时也说人话："文件不完整……多半是下载被截断，换一份完整文件再试"；
- e2e 断言错误里同时出现板卡名、mapper 号和支持范围。

### 5. 邀请二维码

- 大厅的邀请链接旁加了二维码（`ui/QrCode.tsx`）：`qrcode-generator`（MIT、无依赖、同步）
  算模块矩阵，自己渲染成 SVG（整块黑格合成一条 path），不引 canvas、不请求任何外部服务；
- 宽屏才显示：手机扫自己的屏幕没意义，触屏/窄屏只留「复制邀请链接」；
- **本机地址会明确提示**：`localhost`/`127.0.0.1` 生成的码手机打不开，
  提示改成"用局域网地址打开本页再生成二维码"（`isLocalOnlyUrl`，含单测）；
- 验证方式：用独立解码器（jsQR）扫截图，确认解出来的就是那条邀请链接（房间码 + 指纹 + 游戏 id 全对）。
  这一步抓到一个真问题：固定 150px 时 29 个模块 → 5.17px/模块，浏览器亚像素插值让模块边缘发灰，
  **手机扫不出来**。现在按整数倍取尺寸（每模块 ≥3px，实测 1x/2x DPR 都能扫）。

### 6. 大厅里直接换游戏

以前换游戏 = 退出 → 房间码和二维码作废 → 重新邀请一遍。现在房主在大厅点「换游戏」即可：

- 协议加 `pick` 消息 + `room.target`；房主发 = 换房间目标（并把所有人置为未准备），
  受邀方发 = 只更新自己的 ROM 身份（他换上房主要求的那份之后必须上报，否则握手会判"ROM 不一致"）；
- 受邀方本机有同一份就自动换（内置游戏零点击），没有则给"选择 ROM 文件"入口；
- 邀请链接/二维码跟着换 —— 否则后来扫码的人拿到的是旧指纹。

踩的坑：`signalingClient` 里 hello 有**两条发送路径**（`join()` 直接发 + socket 连上后补发 pendingHello），
补发那条手写了一遍消息体，于是 `role`/`target` 只在其中一条路上存在。真机表现为"观众被当成玩家拒绝"。
现在两条路径共用同一个 `buildHello()`。

### 7. 电池存档（SRAM）

- 内核侧新增 `RETRO_MEMORY_SAVE_RAM` 支持（`sramSize` / `readSram` / `writeSram`），
  为此重建 wasm 并**重新生成 golden**：`coreBuildId 3feb67b83e4b8863 → 7873c16f745e7916`。
  新 golden 的 `frameBufferHash` / `audioHash` / `stateHash` 与旧的**逐字节相同**，
  说明只是二进制身份变了、行为没变（这条对比是判断"重建是否安全"的关键证据）。
- 测试用 ROM 加了 `battery: true` 变体：**MMC1 + flags6 bit1**，程序每帧 `INC $6000`。
  为什么不用 NROM：QuickNES 只在对 SRAM 有分页需求的 mapper 里 `enable_sram()`，
  NROM 的 $6000 根本不映射，写进去是静默丢弃 —— 那样测出来的只是"能读写一块死缓冲区"。
- 存档库放在 `@erg/rom`（`createSaveStore`，IndexedDB `erg-saves`，键是 ROM 指纹），
  纯逻辑 + fake-indexeddb 单测；浏览器侧 `player/sram.ts` 负责"变了才写 + 暂停/退出/隐藏强制落盘"。
- **联机不读不写存档**：一侧恢复到别人的进度，第一帧摘要就不同 → 判定 desync。

### 8. 观战模式

- 协议：`hello.role`（player/spectator）、`room.roles`；观战者不占槽位、不参与开局判定；
- 服务端：观众席上限（默认 2），有玩家位时也能进观众；
- 引擎：`LockstepEngine({ spectator: true })` 两个槽位都收、都等齐才推进，
  **不产生也不发送自己的输入**（观战不占带宽）；
- 拓扑：星形 —— 观众只连房主，房主把受邀方的输入原样转发（`session.mirrorInput`）；
- 观众不接管键盘、不显示键位提示，状态条固定前缀「观战中」；
- **中途进场不支持**：观战是锁步副本，必须从第 0 帧跑同一串输入；
  中途加入需要"当前状态快照 + 帧号对齐"，服务端会拒绝并说明（比放进来放一张静止画面诚实）。

---

## 收尾期抓到的一个真 bug：离开对局退不出来

从邀请链接（`?game=`）进来的玩家打完点「离开对局」，落到的不是首页而是"自己玩 / 和朋友玩"选择页。

原因：`App` 里"自动打开 `?game=`"的 effect 依赖 `loaded`，退出时 `loaded` 变回 null，
effect 再次触发 → 又打开一次内置游戏 → 选择页。表现就是"点了离开，退不出来"。

修法：给"每个链接只自动开一次"加 ref 守卫；并补 e2e「从邀请链接进房打完一局后，离开对局回到首页」。
这类 bug 只有真的走完一条用户路径才会暴露 —— 也是 v0.1 要求"人工 5 分钟验收"的原因。
