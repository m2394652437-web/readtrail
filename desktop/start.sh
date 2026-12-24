#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
port=${PORT:-4173}
if [[ ! $port =~ ^[0-9]{1,5}$ ]] || (( 10#$port < 1 || 10#$port > 65535 )); then
  printf 'PORT 必须是 1–65535 的数字。\n' >&2
  exit 1
fi
port=$((10#$port))
export PORT=$port
url=http://127.0.0.1:$port
cache=${XDG_CACHE_HOME:-$HOME/.cache}/readtrail/native
mkdir -p -- "$cache"

# Keep different checkouts independent, including when switching branches.
key=$(printf '%s\0' "$PWD" | sha256sum)
build=$cache/${key%% *}
mkdir -p -- "$build"
binary=$build/readtrail-shelf
rebuild=false
for source in desktop/shelf.cpp desktop/*.h desktop/start.sh; do
  if [[ ! -x $binary || $source -nt $binary ]]; then
    rebuild=true
    break
  fi
done
if [[ $rebuild == true ]]; then
  temp=$(mktemp "$build/readtrail-shelf.XXXXXXXX")
  trap 'rm -f -- "$temp"' EXIT
  moc_bin=""
  libexec=$(pkg-config --variable=libexecdir Qt6Core 2>/dev/null || true)
  for candidate in "${libexec:+$libexec/moc}" /usr/lib/qt6/moc /usr/libexec/qt6/moc "$(command -v moc-qt6 2>/dev/null || true)" "$(command -v moc 2>/dev/null || true)"; do
    if [[ -n $candidate && -x $candidate ]]; then
      moc_bin=$candidate
      break
    fi
  done
  if [[ -z $moc_bin ]]; then
    printf '未找到 Qt 6 moc 工具，请安装 Qt 6 Core 开发包。\n' >&2
    exit 1
  fi
  moc_sources=()
  for name in shelf_bridge file_picker pdf_reader text_block_model text_reader; do
    output="$build/moc_$name.cpp"
    "$moc_bin" "desktop/$name.h" -o "$output"
    moc_sources+=("$output")
  done
  flags=$(pkg-config --cflags --libs Qt6Widgets Qt6Network Qt6Quick Qt6QuickWidgets Qt6Pdf)
  read -ra qt_flags <<< "$flags"
  "${CXX:-c++}" -std=c++20 -fPIC -O2 -Wall -Wextra desktop/shelf.cpp "${moc_sources[@]}" -o "$temp" "${qt_flags[@]}"
  mv -f -- "$temp" "$binary"
  trap - EXIT
fi

reader_ready() {
  curl -fsS --max-time 1 "$url/api/shelf" -o /dev/null 2>/dev/null &&
    curl -fsS --max-time 1 "$url/api/library" -o /dev/null 2>/dev/null &&
    curl -fsS -X OPTIONS --max-time 1 "$url/api/import" -o /dev/null 2>/dev/null
}

# Serialize simultaneous launches from this checkout. The service stays
# available for books already opened in the browser when the shelf closes.
exec 9>"$build/service-$port.lock"
flock 9
if ! reader_ready; then
  if curl -sS --max-time 1 "$url/" -o /dev/null 2>/dev/null; then
    printf '端口 %s 上的服务不支持原生书架。请重启 Reader 服务，或在 PORT 指定其他端口。\n' "$port" >&2
    exit 1
  fi
  nohup node serve.mjs </dev/null >>"$build/service-$port.log" 2>&1 9>&- &
  server_pid=$!
  for ((attempt = 0; attempt < 60; attempt++)); do
    if reader_ready; then break; fi
    if ! kill -0 "$server_pid" 2>/dev/null; then break; fi
    sleep 0.1
  done
  if ! reader_ready; then
    printf 'Reader 服务未就绪，日志位于 %s。\n' "$build/service-$port.log" >&2
    exit 1
  fi
fi
exec 9>&-
# Without a GPU, composing Quick textures through software OpenGL can
# repaint the entire window for each small pen update.
if [[ $OSTYPE == linux* && ! -d /dev/dri && ! -e /dev/nvidiactl &&
      -z ${QT_QUICK_BACKEND:-} && -z ${QSG_RHI_BACKEND:-} && -z ${QMLSCENE_DEVICE:-} ]]; then
  export QT_QUICK_BACKEND=software
fi
export READTRAIL_QML="$PWD/desktop/ShelfCanvas.qml"
export READTRAIL_PDF_QML="$PWD/desktop/PdfCanvas.qml"
export READTRAIL_TEXT_QML="$PWD/desktop/TextCanvas.qml"
exec "$binary" "$url" "$@"
