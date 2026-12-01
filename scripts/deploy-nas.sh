#!/usr/bin/env bash
# 把自包含 release 通过 SSH 推到 NAS，并重启服务。
#
# 用法：
#   NAS=nas NAS_DIR=/volume1/homes/joker/easyretro pnpm deploy:nas
#   NAS=nas NAS_DIR=/opt/easyretro NAS_RESTART_CMD='sudo systemctl restart easyretro' pnpm deploy:nas
#
# 要求：
#   - 开发机：pnpm install 过（需要 node_modules/ws 与构建产物）；
#   - NAS：Node 22.18+ 即可，不需要 pnpm / git / 构建工具；
#   - 首次部署前先按 docs/deploy-nas.md 安装 systemd 单元；
#   - 不会删除 NAS 上的 .erg/（证书）。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
: "${NAS:?请设置 NAS=user@host（例如 NAS=nas）}"
NAS_DIR=${NAS_DIR:-/opt/easyretro}
NAS_RESTART_CMD=${NAS_RESTART_CMD:-sudo systemctl restart easyretro}

cd "$ROOT"
pnpm release:nas

echo "▶ upload release/ -> ${NAS}:${NAS_DIR}"
tar -C release -czf - . | ssh "$NAS" "mkdir -p '$NAS_DIR' && tar xzf - -C '$NAS_DIR'"
echo "▶ restart: ${NAS_RESTART_CMD}"
# shellcheck disable=SC2029
ssh "$NAS" "cd '$NAS_DIR' && $NAS_RESTART_CMD"
echo '✓ deployed'
