#!/usr/bin/env bash
# 大飞鱼中继 - macOS 启动器
# 可运行版只自带 Windows 的 node.exe；macOS 请使用系统 Node 22.13+。
set -euo pipefail
cd "$(dirname "$0")"

if [ -x ./node/bin/node ]; then
  NODE=./node/bin/node
elif command -v node >/dev/null 2>&1; then
  NODE=node
else
  echo "未找到 Node.js。请安装 Node 22.13+：https://nodejs.org/"
  echo "（可运行版自带的是 Windows node.exe，macOS 上请用系统 Node）"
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

if [ -f .env ]; then
  exec "$NODE" --env-file=.env src/server.mjs
fi
exec "$NODE" src/server.mjs
