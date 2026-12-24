#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
build=$(mktemp -d)
trap 'rm -rf -- "$build"' EXIT
for name in text_reader text_block_model shelf_bridge; do
    "$(pkg-config --variable=libexecdir Qt6Core)/moc" "desktop/$name.h" -o "$build/moc_$name.cpp"
done
"${CXX:-c++}" -std=c++20 -fPIC test/desktop-polish.cpp "$build"/moc_*.cpp \
    $(pkg-config --cflags --libs Qt6Widgets Qt6QuickWidgets Qt6Network Qt6Quick Qt6Test) -o "$build/check"
QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software "$build/check"
