# 目的
为 Linux 桌面原生应用实现纯原生 GPU + PDFium 瓦片 PDF 阅读器（`Qt6Pdf` + `Qt6Quick`），实现大 PDF 秒开、120Hz 实时缩放绝不白屏、高倍率异步高清渲染，与 Web/Android 端阅读记录和主题完全兼容；EPUB / Markdown / TXT 继续走 `WebReaderWidget`。

## 总体计划
更新 `desktop/start.sh` 以链接 `Qt6Pdf` 并对 `desktop/pdf_reader.h` 运行 `moc`；新增 `desktop/pdf_reader.h`（`PdfTextureStore` + `PdfImageProvider` + `PdfBridge` + `NativePdfReader`）与 `desktop/PdfCanvas.qml`（双层纹理零白屏 GPU 缩放画布）；在 `desktop/shelf.cpp` 的 `QStackedWidget` 中作为第 3 页接入并按 `pdf-` 前缀自动路由；完成多层级验证与独立代码审核。

- [x] 步骤1：更新构建脚本 (`desktop/start.sh`) 与文档 (`README.md`)
  - 做了:
    - 在 `desktop/start.sh` 中将 `pkg-config` 依赖扩展为 `Qt6Widgets Qt6Network Qt6WebEngineWidgets Qt6Quick Qt6QuickWidgets Qt6Pdf`。
    - 分别对 `desktop/shelf_bridge.h` 和 `desktop/pdf_reader.h` 运行 `moc` 生成 `$build/moc_shelf_bridge.cpp` 与 `$build/moc_pdf_reader.cpp`，与 `desktop/shelf.cpp` 一同以 `-std=c++20 -fPIC -O2 -Wall -Wextra` 编译。
    - 编译缓存检查新增 `desktop/pdf_reader.h`，并导出 `READTRAIL_PDF_QML="$PWD/desktop/PdfCanvas.qml"`。
    - 更新 `README.md` 中的 Linux 原生应用依赖（补充 `Qt 6 Pdf`）以及原生 PDF 阅读器能力说明。
  - 关键决策:
    - 仅链接 `Qt6Pdf`（无需 `Qt6PdfWidgets`），彻底绕开 Widget 路径，直接与 `Qt6Quick` 渲染管线结合。

- [x] 步骤2：实现 PDFium 异步渲染与双层纹理提供器 (`desktop/pdf_reader.h`)
  - 做了:
    - 实现线程安全 `readtrail::PdfTextureStore`（`QMutex` + 双独立 LRU 缓存：`base_` 64MB/64 页、`hiRes_` 192MB/48 页），以及 `readtrail::PdfImageProvider`（按 `image://pdf/base/<page>/<rot>/<rev>` 和 `image://pdf/hi/<page>/<rot>/<rev>` 零拷贝提供内存 `QImage`，未命中时返回 1×1 透明图避免 QML 报错）。
    - 实现 `readtrail::PdfBridge`：基于 `QPdfDocument` + `QPdfPageRenderer(MultiThreaded)` 异步渲染，单边像素上限（base 1200px / hiRes 3200px）防爆内存，缩放期间绝不清空 `base_` 与 `hiRes_` 缓存；集成 `QPdfBookmarkModel` 与 `QPdfSearchModel`（支持旋转坐标变换的归一化高亮矩形）。
    - 实现 `readtrail::NativePdfReader`：顶部原生工具栏（`‹ 书架`、`目录` 切换、页码 `QSpinBox`、`−`/缩放百分比点击适应宽度/`+`、`旋转`、搜索框 + `上一处`/`下一处`、`导出 Markdown`）、左侧可折叠目录 `QTreeWidget`、内嵌 `QQuickWidget` 加载 `desktop/PdfCanvas.qml`；流式下载 `GET /api/books/<id>?format=pdf` 到临时文件并支持加密 PDF 密码弹窗解锁；完整同步 `POST /api/records/<id>` 与 `PUT /api/last`（恢复 0-based `position.block`、翻页 550ms 防抖、满 10 分钟且 2 分钟无滚动记录会话、`leave()` 优雅保存）。
  - 关键决策:
    - 使用 `std::shared_ptr<PdfTextureStore>` 在 `PdfBridge` 与 `QQmlEngine` 拥有的 `PdfImageProvider` 之间共享纹理缓存，避免析构顺序隐患。
    - 使用 `QDateTime::fromMSecsSinceEpoch(ms, QTimeZone::utc())` 替代已弃用的 `Qt::UTC` 重载，实现 `-Wall -Wextra -Werror` 零警告编译。

- [x] 步骤3：实现零白屏实时 GPU 缩放画布 (`desktop/PdfCanvas.qml`)
  - 做了:
    - 仅使用标准 `import QtQuick` 实现连续多页纵向排版与视口裁剪（`visibleModel` 动态差量维护可见页及上下预加载页，不销毁存活页面 delegate，支持数百页大 PDF 秒开）。
    - 每页采用双层 `Image`（底层 `baseImage` 常驻兜底 + 顶层 `hiResImage` 高清覆盖，`cache: false` + `asynchronous: false` 从 RAM 同步替换），缩放过程中旧高清与基础纹理均保持可见，停滚 100ms 后异步高清渲染无缝覆盖，彻底杜绝白屏。
    - 实现 `Ctrl + 滚轮` 光标锚点实时 GPU 缩放、工具栏与 `Ctrl+0` 视口中心锚点缩放、滚轮平滑滚动、放大超宽时鼠标拖拽平移、搜索高亮绘制、键盘翻页（`PageUp`/`PageDown`/`Space`/`Home`/`End`/方向键）。
  - 关键决策:
    - 差量维护 `visibleModel` 并用 `findAnchorPage` 二分定位锚点页与页内比例，确保大倍率缩放时无漂移、无重建闪烁。

- [x] 步骤4：在 `desktop/shelf.cpp` 中接入原生 PDF 阅读器
  - 做了:
    - 在 `Window` 的 `QStackedWidget` 中新增第 3 页 `NativePdfReader`（非 `--benchmark` 模式）。
    - `Window::openBook` 按 `tile.id.startsWith("pdf-")` 自动分流至 `pdfReader`，其他格式继续走 `WebReaderWidget`。
    - 同步 `applyTheme()` 到 `pdfReader->setTheme(palette)`；`closeEvent()` 中对活跃的 `pdfReader` 调用 `leave()` 保存进度和会话；`pdfReader->onCloseRequested` 切回原生书架并刷新。
  - 关键决策:
    - 复用与 `WebReaderWidget` 一致的窗口标题更新、关闭前保存与返回书架刷新链路，保持体验统一。

- [x] 步骤5：测试、编译与独立代码审核
  - 做了:
    - 层级 1：`node --test test/*.test.mjs` 103/103 全部通过。
    - 层级 2：`moc` + `c++ -std=c++20 -fPIC -O2 -Wall -Wextra -Werror` 编译 0 错误 0 警告；`/usr/lib/qt6/bin/qmllint desktop/PdfCanvas.qml` 退出码 0（0 语法错误）。
    - 层级 3：`QT_QPA_PLATFORM=offscreen PORT=4179 ./desktop/start.sh --benchmark` 通过（`warm_within_100ms=20/20`）；用真实库中 PDF（`Problem-Set-6.pdf`）在离屏模式验证 `NativePdfReader` 加载、异步 base/hiRes 渲染、缩放（1.17x → 2.25x）、旋转 90°、搜索与 `leave()` 全程无 QML 报错、无 Qt 警告、无崩溃。
    - 启动独立 `self` 审核子 agent 按 `./agentprompts/REVIEW.md` 审核代码并将结论写入 `./agentdocs/working/work_6/review.md`。
  - 注意:
    - 离屏实测中发现了 3 处隐藏问题（`QString::arg` 多余参数、`PdfCanvas.qml` 中 `root.visibleModel.clear()` 应为 `visibleModel.clear()`、`~PdfBridge()` 中 `searchModel_.setDocument(nullptr)` 触发 Qt 警告），均已当场修复并复测通过。
    - 根据独立审核意见完成了 4 项修复与加固：新增 `PdfBridge::hasBaseTexture(page)` 解决大 PDF（>64 页）LRU 淘汰后 base 纹理不回填问题；`PdfBridge::setSearchQuery` 相同查询直接返回解决连续按 `Enter` 卡在第 1 处命中问题；`~NativePdfReader()` 析构前先 `quick_->setSource(QUrl())`；`fetchRecordOnOpen()` 回调中保留 `userMoved_` 本地位置与活动会话避免竞态覆盖。
