# 部署到 NAS（局域网内网服务）

目标：NAS 作为**唯一服务进程**（页面 + 信令），内网用户用浏览器打开
`https://nas.lan/`，扫码/链接即可联机。ROM 仍在用户浏览器里，NAS 不存 ROM。

> 前置结论：这是**单进程、无数据库、无账号**的服务。重启只丢“房间”和进行中的对局，
> 不丢任何 ROM 或存档（它们全在用户浏览器 IndexedDB 里）。
> 因此适合内网/家庭使用，**不要直接暴露到公网**（没有登录、没有房间权限校验）。

## 0. 两种 HTTPS 形态，先选一种

| 形态                        | 适用                           | 优点                                     | 注意                                            |
| --------------------------- | ------------------------------ | ---------------------------------------- | ----------------------------------------------- |
| **A. NAS 反向代理（推荐）** | Synology / QNAP / 已有 nginx   | NAS 管证书；用户无自签警告；443 标准端口 | 反向代理必须支持 WebSocket                      |
| B. 程序直接 HTTPS           | 没有反向代理，或只想跑一个进程 | 零外部依赖                               | 自签证书每个设备点一次“继续访问”；IP 变了要重签 |

两种形态页面都是 HTTPS，Web Crypto（ROM 指纹）和 AudioWorklet 都能用。
**不要**用 `http://192.168.x.x:4173` 直接访问——那不是安全上下文，会表现为
“ROM 校验失败 / 没有声音”。

---

## 1. NAS 准备 Node 24

程序用 Node 直接运行 `.ts`（Node 的类型剥离），因此需要 **Node 24**（或 ≥22.18）。
先确认架构和版本：

```bash
ssh admin@nas
uname -m          # x86_64 或 aarch64/arm64
node -v           # 没有就按下面装；有但 <22.18 也按下面装
```

以官方二进制为例（把 `x64` 换成 `arm64` 如果是 ARM NAS；版本号按 nodejs.org 当前 LTS）：

```bash
sudo mkdir -p /opt/node
curl -fsSLO https://nodejs.org/dist/v24.18.0/node-v24.18.0-linux-x64.tar.xz
sudo tar -xJf node-v24.18.0-linux-x64.tar.xz -C /opt/node --strip-components=1
sudo ln -sf /opt/node/bin/node /usr/local/bin/node
sudo ln -sf /opt/node/bin/corepack /usr/local/bin/corepack
corepack enable pnpm
node -v && pnpm -v
```

> Synology 需要先启用 SSH（控制面板 → 终端机与 SNMP → 启用 SSH）。
> 如果 NAS 的 `/usr/local` 被系统重置，systemd 单元里的 `ExecStart` 请写绝对路径
> `/opt/node/bin/node`，不要依赖 PATH。

## 2. 把代码放到 NAS

推荐路径 `/opt/easyretro`（Synology 也可用 `/volume1/web/easyretro` 或用户目录，
下文的 `WorkingDirectory` / 服务文件同步修改）。

### 2.0 推荐：一条命令（NAS 不需要 pnpm / git / 构建工具）

开发机上：

```bash
NAS=nas NAS_DIR=/volume1/homes/joker/easyretro pnpm deploy:nas
```

它会：

1. 本地构建前端；
2. 生成自包含 `release/`（只含 dist、server、protocol、ws）；
3. `tar | ssh` 传到 NAS；
4. 通过 `NAS_RESTART_CMD` 重启（默认 `sudo systemctl restart easyretro`）。

首次仍需先按第 5 节装好 systemd 单元。之后升级只需重新执行这一条。
NAS 上只需要 Node 22.18+（因为 release 里的 protocol 通过 symlink 指到
`node_modules` 之外，Node 才能剥离 TypeScript 类型）。

### 2.1 备选：NAS 上有 git 和 pnpm

```bash
sudo mkdir -p /opt/easyretro
sudo chown -R "$USER" /opt/easyretro
git clone https://github.com/EasyIndie/EasyRetroGame.git /opt/easyretro
cd /opt/easyretro
pnpm install --frozen-lockfile
pnpm --filter @erg/web build
```

### 2.2 没有 git 的 NAS（从开发机同步）

在开发机：

```bash
pnpm --filter @erg/web build
rsync -az --delete \
  --exclude node_modules --exclude .git --exclude coverage --exclude test-results \
  --exclude .erg --exclude fixtures/private --exclude benchmarks --exclude playwright-report \
  ./ admin@nas:/opt/easyretro/
```

然后在 NAS 上安装依赖（只需要生产依赖，因为 `dist/` 已经构建好）：

```bash
cd /opt/easyretro
corepack enable pnpm
pnpm install --prod --frozen-lockfile --ignore-scripts
```

> `.erg/` 是 NAS 本机的 TLS 证书缓存，不能从开发机覆盖；`--delete` 时务必保留它。
> 需要改前端时再重复一次 `pnpm --filter @erg/web build` + `rsync apps/web/dist/`。
> 只改服务端时同步仓库源码/RESTART 即可，不需要重装依赖。

## 3. 先手工跑一次（不要急着做自启动）

```bash
cd /opt/easyretro

# 形态 A：反向代理模式（推荐）
ERG_HTTP=1 ERG_HOST=127.0.0.1 ERG_PORT=4173 pnpm serve:only
# 如果已经用 2.0 的 release，则：
# ERG_HTTP=1 ERG_HOST=127.0.0.1 ERG_PORT=4173 node apps/server/src/main.ts

# 形态 B：直接 HTTPS
ERG_HOST=0.0.0.0 ERG_PORT=4173 pnpm serve:only
```

浏览器打开：

- A：先按第 4 节配好反向代理，再打开 `https://nas.lan/`
- B：打开 `https://<NAS局域网IP>:4173/`

健康检查（两种模式都有）：

```bash
curl -s http://127.0.0.1:4173/healthz
# {"ok":true,"mode":"http","uptimeSeconds":1}
```

### 形态 B 的自签证书说明

第一次启动会在仓库根生成 `.erg/cert.pem` / `.erg/key.pem`，SAN 自动包含：

- `localhost` / `127.0.0.1` / NAS 主机名；
- NAS 上所有非回环 IPv4；
- `ERG_TLS_SAN` 里额外写的域名/IP（逗号分隔）。

换网段/IP 后，旧证书 SAN 不匹配，删掉 `.erg/` 重启即可重新生成：

```bash
rm -rf .erg && sudo systemctl restart easyretro
```

有正式证书就直接指定，不再生成自签：

```bash
ERG_TLS_CERT=/etc/ssl/easyretro/fullchain.pem \
ERG_TLS_KEY=/etc/ssl/easyretro/privkey.pem \
pnpm serve:only
```

### 局域网 STUN（P2P 直连兜底）

服务进程还会监听 **UDP 3478**，提供一个最小 STUN 地址反射服务。它不转发游戏数据，
只让浏览器拿到自己的局域网地址，绕过 Chrome 的 mDNS 候选在部分网络里解析失败的问题。

- NAS/路由器防火墙需允许 **UDP 3478** 入站（只在内网即可）；
- 端口可用 `ERG_STUN_PORT` 修改；改端口后前端需通过 `?ice=stun:<host>:<port>` 覆盖；
- 不想开放时设 `ERG_STUN=0`；联机会继续使用公共 STUN/mDNS/中继；
- 不要把这个 UDP 端口直接暴露到不可信公网。

## 4. 形态 A：NAS 反向代理（推荐）

### Synology DSM 7（控制面板 → 登录门户 → 高级 → 反向代理）

1. 新建反向代理：
   - 来源：`HTTPS`，主机名 `nas.lan`（或你的 DDNS 域名），端口 `443`
   - 目标：`HTTP`，主机名 `127.0.0.1`，端口 `4173`
2. 启用 WebSocket（界面有该选项时勾选；DSM 默认会转发 Upgrade）。
3. 在「控制面板 → 安全性 → 证书」把证书分配给 `nas.lan`。
4. 让内网能解析 `nas.lan`：路由器 DNS、`/etc/hosts`，或 NAS 的 DDNS。

### QNAP（控制面板 → 应用程序 → 反向代理）

来源 HTTPS `nas.lan:443` → 目标 HTTP `127.0.0.1:4173`，启用 WebSocket。

> Synology 上修改 nginx 配置后，`systemctl reload nginx` 可能走 `synow3tool` 而不生效；
> 实测用 `sudo nginx -s reload` 才会加载新配置。改完先 `sudo nginx -t`。

如果 nginx 的上游仍然是 HTTPS（例如直接用程序自带的自签 4173），把 `proxy_pass`
改成 `https://127.0.0.1:4173` 并加 `proxy_ssl_verify off;`；WebSocket 的 Upgrade
头配置不变。

### 通用 nginx（放在 NAS 或旁路由）

```nginx
server {
  listen 443 ssl;
  server_name nas.lan;

  ssl_certificate     /etc/ssl/easyretro/fullchain.pem;
  ssl_certificate_key /etc/ssl/easyretro/privkey.pem;

  location / {
    proxy_pass http://127.0.0.1:4173;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
  }

  # 信令是长连接 WebSocket，必须显式转发 Upgrade
  location /signal {
    proxy_pass http://127.0.0.1:4173;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 3600s;
    proxy_buffering off;
  }
}
```

验证反向代理：浏览器打开 `https://nas.lan/`，开发者模式（`Ctrl/⌘+Alt+Shift+D`）看
“传输 P2P/中继”、帧号是否增长；或 `wss` 连接失败时检查 `/signal` 的 Upgrade 头。

## 5. 自启动

### 5.1 有 systemd（多数 Linux NAS / TrueNAS SCALE / 通用发行版）

```bash
sudo useradd --system --home /opt/easyretro --shell /usr/sbin/nologin easyretro || true
sudo chown -R easyretro:easyretro /opt/easyretro
sudo cp deploy/easyretro.service /etc/systemd/system/easyretro.service
sudo cp deploy/easyretro.env.example /etc/easyretro.env
sudo editor /etc/easyretro.env        # 按第 0/4 节选 ERG_HTTP / ERG_HOST
sudo systemctl daemon-reload
sudo systemctl enable --now easyretro
sudo systemctl status --no-pager easyretro
journalctl -u easyretro -f
```

单元模板在 `deploy/easyretro.service`，默认按「反向代理 + 回环 HTTP」写。
直接 HTTPS 时把 `ERG_HTTP=0` 并确认服务用户能写 `/opt/easyretro/.erg`。

### 5.2 Synology DSM（systemd 单元可能随 DSM 升级失效）

用「控制面板 → 任务计划 → 新增 → 触发的任务 → 开机」执行：

```bash
cd /volume1/web/easyretro
ERG_HTTP=1 ERG_HOST=127.0.0.1 ERG_PORT=4173 \
  nohup /opt/node/bin/node apps/server/src/main.ts \
  >> /volume1/web/easyretro/easyretro.log 2>&1 &
```

停止：`pkill -f 'apps/server/src/main.ts'`（先确认没有别的同名进程）。
若 DSM 版本支持 systemd，优先用 5.1；两者不要同时启用，否则端口冲突。

## 6. 防火墙与访问范围

- 反向代理形态：只暴露 NAS 的 **443**（或你选的 HTTPS 端口）；`4173` 只监听回环。
- 直接 HTTPS 形态：暴露 **4173/tcp**；建议只允许局域网网段。
- **不要把 4173/443 端口转发到公网**。本项目没有账号/权限系统，公网暴露等于把
  “任何人都能建房/猜房间码”开放给互联网。
- 需要远程访问时用 WireGuard/Tailscale 等 VPN 回到内网。

## 7. 升级 / 回滚

```bash
cd /opt/easyretro
git pull --ff-only
pnpm install --frozen-lockfile
pnpm --filter @erg/web build
sudo systemctl restart easyretro

# 回滚：git checkout <上一个 commit>，重新 build + restart
```

从开发机一条命令（NAS 上需有 git）：

```bash
NAS=admin@nas.local NAS_DIR=/volume1/web/easyretro pnpm deploy:nas
# 自定义重启方式：
NAS=admin@nas.local NAS_RESTART_CMD='sudo systemctl restart easyretro' pnpm deploy:nas
```

## 8. 验收清单（内网）

1. `curl -s http://127.0.0.1:4173/healthz` 返回 `ok: true`。
2. 两台设备分别打开 `https://nas.lan/`（不是 `localhost` / `127.0.0.1`）。
3. 各自拖入**同一份** ROM → 单人能玩；或房主建房，另一台扫码进大厅。
4. 开发者模式看：帧号增长、`不同步 0`、传输为 P2P（同网段通常 P2P）。
5. 手机扫码进房：二维码必须使用 `https://nas.lan/...` 生成；在 `localhost` 打开页面时
   二维码会提示“手机打不开”，这是预期。
6. 关掉 NAS 服务再启动：浏览器里已下载的 ROM/存档仍在；房间清空是预期行为。

## 9. 故障排查

| 现象                                          | 原因 / 处理                                                                               |
| --------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 页面能开，但“ROM 校验失败 / 没有声音”         | 页面不是安全上下文（用了 `http://IP`），改用 HTTPS 反向代理或自签 HTTPS                   |
| `WebSocket connection to .../signal failed`   | 反向代理没转发 `/signal` 的 Upgrade；按第 4 节 nginx/DSM 配置                             |
| `ERR_UNKNOWN_FILE_EXTENSION ".ts"` 或语法报错 | NAS 的 Node 太旧；装 Node 24（≥22.18）                                                    |
| `Cannot find module '@erg/protocol'`          | 没在仓库根执行 `pnpm install --frozen-lockfile`，或启动目录不对                           |
| `EADDRINUSE`                                  | 4173 被占用；改 `ERG_PORT`，或停掉重复进程                                                |
| 自签证书警告/接口 401                         | IP/主机名不在证书 SAN；删 `.erg` 重启，或设 `ERG_TLS_SAN` / 正式证书                      |
| `permission denied .erg`                      | 服务用户对仓库根没有写权限；`chown -R easyretro:easyretro /opt/easyretro`                 |
| 手机扫码进不去                                | 二维码里是 `localhost`；用局域网主机名/IP 打开页面再生成；手机需能解析 `nas.lan`          |
| 跨 VLAN/访客 Wi-Fi 联机失败                   | P2P 打洞失败会自动降级中继；中继模式下 **ROM 直传禁用**，受邀方需先在本机准备好同一份 ROM |
| 重启后房间/对局消失                           | 设计如此：房间在内存，进程重启即清空；ROM 和电池存档在各自浏览器                          |

## 10. 不做什么

- 不在仓库里提供 Dockerfile / compose（ADR 0005 的硬约束）；如果 NAS 只有 Container Manager，
  可以用官方 `node:24` 镜像挂载仓库运行，但升级/构建流程需自行维护。
- 不做账号、数据库、云端存档：当前服务端只做房间与信令，重启即空。
