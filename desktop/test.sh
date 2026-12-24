#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

build=$(mktemp -d)
trap 'rm -f -- "$build/test" "$build/moc_model.cpp"; rmdir -- "$build"' EXIT

run_test() {
  local name=$1 flags
  shift
  local -a qt_flags
  flags=$(pkg-config --cflags --libs "$@")
  read -ra qt_flags <<< "$flags"
  local -a sources=("test/desktop-$name.cpp")
  if [[ $name == model || $name == vocab ]]; then
    "$(pkg-config --variable=libexecdir Qt6Core)/moc" desktop/text_block_model.h -o "$build/moc_model.cpp"
    sources+=("$build/moc_model.cpp")
  fi
  "${CXX:-c++}" -std=c++20 -O2 -Wall -Wextra -fPIC -pthread \
    "${sources[@]}" "${qt_flags[@]}" -o "$build/test"
  "$build/test"
  printf 'PASS desktop-%s\n' "$name"
}

run_test text Qt6Core
run_test dictionary Qt6Core
run_test translation-position Qt6Widgets Qt6QuickWidgets Qt6Network Qt6Pdf
run_test calendar Qt6Core
QT_QPA_PLATFORM=offscreen run_test history Qt6Widgets Qt6Network
QT_QPA_PLATFORM=offscreen run_test toc Qt6Widgets
QT_QPA_PLATFORM=offscreen run_test sidebar Qt6Widgets Qt6Network Qt6Test
run_test cache Qt6Gui
run_test ink Qt6Gui
if command -v qpdf >/dev/null; then QT_QPA_PLATFORM=offscreen run_test export Qt6Pdf Qt6Gui; fi
QT_QPA_PLATFORM=offscreen run_test overlay Qt6Widgets Qt6Test
run_test images Qt6Gui
run_test model Qt6Widgets Qt6Network
run_test vocab Qt6Widgets Qt6Network
runner="${QMLTESTRUNNER:-$(pkg-config --variable=bindir Qt6Core)/qmltestrunner}"
if [[ ! -x $runner ]]; then runner=qmltestrunner; fi
QT_QPA_PLATFORM=offscreen "$runner" -input test/tst_pdfscroll.qml
QT_QPA_PLATFORM=offscreen "$runner" -input test/tst_shelf.qml
QT_QPA_PLATFORM=offscreen "$runner" -input test/tst_polish.qml
bash test/desktop-polish.sh
