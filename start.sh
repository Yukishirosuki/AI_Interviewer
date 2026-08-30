#!/bin/bash
# AI 面试官 · 表达版 — 一键启动
cd "$(dirname "$0")"

# load .env if present
if [ -f .env ]; then
  set -a
  source .env
  set +a
fi

# install deps if missing
if [ ! -d node_modules ]; then
  echo "installing dependencies..."
  npm install
fi

echo "AI interviewer starting at http://localhost:3000"
node server/index.js
