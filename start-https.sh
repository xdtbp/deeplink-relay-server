#!/usr/bin/env bash
# 中继服务器 - HTTPS 启动器（先执行 npm run cert）
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -f data/tls/cert.pem ] || [ ! -f data/tls/key.pem ]; then
  echo "未找到证书。请先执行：npm run cert"
  exit 1
fi

export RELAY_TLS_CERT="$PWD/data/tls/cert.pem"
export RELAY_TLS_KEY="$PWD/data/tls/key.pem"
export RELAY_HTTPS_REDIRECT_PORT="${RELAY_HTTPS_REDIRECT_PORT:-8080}"

echo "HTTPS 证书：$RELAY_TLS_CERT"
echo "HTTP 跳转端口：$RELAY_HTTPS_REDIRECT_PORT"
exec node src/server.mjs
