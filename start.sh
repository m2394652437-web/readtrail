#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
port=${PORT:-4173}
url="http://127.0.0.1:$port/"

reader_ready() {
  local page
  page=$(curl -fsS --max-time 1 "$url" 2>/dev/null) || return 1
  [[ "$page" == *'<meta name="reader-build" content="weread">'* ]] &&
    curl -fsS --max-time 1 "${url}weread.js" -o /dev/null 2>/dev/null &&
    curl -fsSI --max-time 1 "${url}api/ai/codex-models" -o /dev/null 2>/dev/null
}

open_reader() {
  printf '请在浏览器访问 %s\n' "$url"
  if command -v xdg-open >/dev/null; then
    xdg-open "$url" >/dev/null 2>&1 || true
  fi
}

if ! command -v curl >/dev/null; then
  printf '启动脚本需要 curl。\n' >&2
  exit 1
fi

if reader_ready; then
  open_reader
  exit
fi

if curl -sS --max-time 1 "$url" -o /dev/null 2>/dev/null; then
  printf '端口 %s 上已有旧版阅迹或其他服务。请先停止它，再运行 ./start.sh。\n' "$port" >&2
  exit 1
fi

if ! command -v node >/dev/null || [[ $(node -p 'Number(process.versions.node.split(".")[0])') -lt 24 ]]; then
  printf '请安装 Node.js 24 或更新版本。\n' >&2
  exit 1
fi

node serve.mjs &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null || true' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

for ((attempt = 0; attempt < 50; attempt++)); do
  if reader_ready; then
    open_reader
    wait "$server_pid"
    exit
  fi
  if ! kill -0 "$server_pid" 2>/dev/null; then
    printf '阅迹启动失败。请检查上方错误。\n' >&2
    exit 1
  fi
  sleep 0.1
done

printf '等待阅迹启动超时。\n' >&2
exit 1
