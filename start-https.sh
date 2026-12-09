#!/usr/bin/env bash
# 大飞鱼中继 - HTTPS 启动器（先执行 node scripts/gen-cert.mjs 生成自签证书）
# Node 查找顺序：包内 node（仅 Windows 可运行版带 .exe）-> PATH 里的 node。
set -euo pipefail
cd "$(dirname "$0")"

if [ -x ./node/bin/node ]; then
  NODE=./node/bin/node
elif command -v node >/dev/null 2>&1; then
  NODE=node
else
  echo "未找到 Node.js。请安装 Node 22.13+：https://nodejs.org/"
  exit 1
fi

NODE_VERSION=$("$NODE" -p "process.versions.node")
NODE_MAJOR=${NODE_VERSION%%.*}
NODE_REST=${NODE_VERSION#*.}
NODE_MINOR=${NODE_REST%%.*}
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 13 ]; }; then
  echo "当前 Node $NODE_VERSION，需要 22.13+。"
  exit 1
fi

if [ ! -f data/tls/cert.pem ] || [ ! -f data/tls/key.pem ]; then
  echo "未找到证书（data/tls/cert.pem、data/tls/key.pem）。请先执行："
  echo "  $NODE scripts/gen-cert.mjs"
  echo "或把自备证书放进 data/tls/。"
  exit 1
fi

export RELAY_TLS_CERT="$PWD/data/tls/cert.pem"
export RELAY_TLS_KEY="$PWD/data/tls/key.pem"
export RELAY_HTTPS_REDIRECT_PORT="${RELAY_HTTPS_REDIRECT_PORT:-8080}"

echo "Node：$("$NODE" -v)"
echo "HTTPS 证书：$RELAY_TLS_CERT"
echo "HTTP 跳转端口：$RELAY_HTTPS_REDIRECT_PORT"

if [ -f .env ]; then
  exec "$NODE" --env-file=.env src/server.mjs
fi
exec "$NODE" src/server.mjs
