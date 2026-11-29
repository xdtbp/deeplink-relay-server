#!/usr/bin/env bash
# 中继服务器 - macOS 启动器
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "未找到 Node.js。请安装 Node 22.13+：https://nodejs.org/"
  exit 1
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
NODE_MINOR=$(node -p "process.versions.node.split('.')[1]")
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 5 ]; }; then
  echo "当前 Node $(node -v)，需要 22.13+。"
  exit 1
fi

if [ -f .env ]; then
  exec node --env-file=.env src/server.mjs
fi
exec node src/server.mjs
