# 目的
减少 PDF 手写坐标同步和空白滚动开销。
## 总体计划
- [x] 加载时保存各页未旋转的 PDF 点尺寸。旋转、搜索、手写坐标映射复用，换书和关闭清空。每页新增两个浮点数。
- [x] 旧、新可见页均无笔迹时只更新坐标，详见 overlay.md。
- [x] 两页布局连续同步 10000 次，Qt 离屏 -O2，四轮中位数。Speex manual 65 页从 9.49 ms 到 2.56 ms，GLM manual 55 页从 12.01 ms 到 2.66 ms。测量包含构造坐标和 setInkPages，不含整窗渲染。各文档旋转四次后核对页面布局一致。

从项目根目录复测，设置 dir 指向本记录目录，PDF 路径可替换。
```bash
out=$(mktemp -d)
"$(pkg-config --variable=libexecdir Qt6Core)/moc" desktop/pdf_reader.h -o "$out/moc.cpp"
c++ -std=c++20 -O2 -fPIC -Idesktop "$dir/bench.cpp" "$out/moc.cpp" -o "$out/probe" $(pkg-config --cflags --libs Qt6Widgets Qt6Network Qt6Quick Qt6QuickWidgets Qt6Pdf)
QT_QPA_PLATFORM=offscreen XDG_CONFIG_HOME="$out" "$out/probe" /usr/share/doc/{speex/manual,glm/manual}.pdf
```
