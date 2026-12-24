# 目的
为 Linux 桌面原生应用实现 **纯原生 GPU + PDFium 瓦片 PDF 阅读器**（`Qt6Pdf` + `Qt6Quick`），让书库中的 PDF 文档（197/209 本）实现秒开、120Hz 实时缩放绝不白屏、高倍率清晰渲染，并与 Web/Android 端阅读记录与主题完全兼容；EPUB / Markdown / TXT 继续走现有的 `WebReaderWidget`。

## Assets
- 历史工作档案文件夹: `./agentdocs/`
- 已归档的记录: `./agentdocs/done/`
- 放置正在进行的工作的记录: `./agentdocs/working/`
- 当前任务工作树: `./agentdocs/working/work_6`

## 总体计划
在 `desktop/start.sh` 中重新加入 `Qt6Pdf`（无需 `Qt6PdfWidgets`）并对 `desktop/pdf_reader.h` 运行 `moc`；新增 `desktop/pdf_reader.h`（`PdfBridge` + `PdfImageProvider` + `NativePdfReader`）与 `desktop/PdfCanvas.qml`（双层纹理零白屏 GPU 缩放画布），在 `desktop/shelf.cpp` 的 `QStackedWidget` 中作为第 3 页接入，按文档 ID 前缀 `pdf-` 自动路由至原生 PDF 阅读器。

### 步骤1：更新构建脚本 (`desktop/start.sh`) 与文档 (`README.md`)
- 在 `desktop/start.sh` 中：
  - `pkg-config` 依赖更新为 `Qt6Widgets Qt6Network Qt6WebEngineWidgets Qt6Quick Qt6QuickWidgets Qt6Pdf`。
  - 对 `desktop/shelf_bridge.h` 和 `desktop/pdf_reader.h` 分别运行 Qt6 `moc` 生成 `$build/moc_shelf_bridge.cpp` 和 `$build/moc_pdf_reader.cpp`，与 `desktop/shelf.cpp` 一同编译。
  - 编译缓存检测覆盖 `desktop/shelf.cpp`、`desktop/reader.h`、`desktop/shelf_bridge.h`、`desktop/pdf_reader.h`、`desktop/start.sh`。
  - 导出 `READTRAIL_PDF_QML="$PWD/desktop/PdfCanvas.qml"`。
- 更新 `README.md` 的 Linux 原生应用依赖与 PDF 原生阅读说明。

### 步骤2：实现 PDFium 异步渲染与双层纹理提供器 (`desktop/pdf_reader.h`)
- 定义 `readtrail::PdfImageProvider`（继承 `QQuickImageProvider(QQuickImageProvider::Image)`）：
  - 线程安全（`QMutex`）持有两类 LRU 缓存：基础页纹理缓存（`baseCache`）与当前清晰度/高倍率纹理缓存（`hiResCache`），按 `image://pdf/base/<page>/<rot>/<rev>` 和 `image://pdf/hi/<page>/<rot>/<rev>` 提供 `QImage`。
- 定义 `readtrail::PdfBridge`（`Q_OBJECT`）：
  - 使用 `QPdfDocument` + `QPdfPageRenderer`（异步后台线程渲染，不阻塞 UI）加载通过 `GET /api/books/<id>?format=pdf` 流式下载的临时文件，支持加密 PDF 密码弹窗解锁（`QPdfDocument::Error::IncorrectPassword`）。
  - 暴露属性：主题色（对齐 `ThemePalette`）、`pageCount`、`currentPage`、`zoom`（`0.4`–`5.0`）、`rotation`（`0/90/180/270`）、`pages`（每页逻辑宽高 `w`, `h` 列表）、`searchHighlights`（当前搜索命中矩形列表）、`loading`、`statusText`。
  - 零白屏双层渲染调度：
    - 视口内可见页（及上下预加载 1 页）优先以合理基础分辨率渲染入 `baseCache` 并常驻，**缩放期间绝不清空 `baseCache` 也不清空旧 `hiResCache`**；
    - 缩放或停滚 `100ms` 后按 `dpr * zoom` 请求异步高清晰度渲染（单边像素上限合理封顶如 3200px 防高倍率爆内存），完成后发射 `hiResReady(page, rev)` 通知 QML 无缝替换高清纹理。
  - 暴露交互方法：`requestPageRender(page, targetWidthPx, targetHeightPx, isBase)`、`setCurrentPage(page)`、`setZoom(zoom)`、`stepZoom(factor)`、`fitWidth()`、`rotateClockwise()`、`jumpToPage(page)`。
- 定义 `readtrail::NativePdfReader`（继承 `QWidget`）：
  - 顶部原生工具栏（复用 `ThemePalette` 配色）：`‹ 书架`、`目录` 切换、页码跳转 `QSpinBox`、`−` / 缩放百分比（点击适应宽度）/ `+`、`旋转 90°`、搜索框 + `上一处`/`下一处`、`导出 Markdown`。
  - 左侧可折叠目录侧栏（`QTreeWidget`，从 `QPdfBookmarkModel` 加载大纲，点击跳转对应页）。
  - 嵌入 `QQuickWidget` 加载 `PdfCanvas.qml` 并注册 `PdfImageProvider`（`engine()->addImageProvider("pdf", ...)`）。
  - 完整阅读记录同步：打开时 `POST /api/records/<id>` 恢复 `position.block` 页码；翻页 `550ms` 防抖保存 `position` + `positionAt` + `/api/last`；阅读满 10 分钟且 2 分钟无滚动自动记录会话；返回书架或关窗时优雅保存。

### 步骤3：实现零白屏实时 GPU 缩放画布 (`desktop/PdfCanvas.qml`)
- 仅使用标准 `import QtQuick`：
  - 纵向连续多页排版（`Flickable` + 每页按真实宽高比自适应缩放，支持横向/纵向滚动与居中对齐，按视口裁剪 `visible` 仅渲染可见页及上下预加载页）。
  - **实时零白屏缩放**：
    - `Ctrl + 滚轮` 时立即以鼠标光标为锚点实时更新 GPU 缩放（旧清晰度纹理始终可见，绝不闪白），停滚 `100ms` 后请求新分辨率清晰渲染并无缝覆盖！
    - 同样支持工具栏 `+` / `−` / 适应宽度 / `Ctrl+0` 缩放，保持当前阅读焦点不漂移。
  - 每页采用双层 `Image`：
    - 底层 `baseImage`（`cache: false`，直接读内存 `PdfImageProvider`，始终保持可见作为兜底）；
    - 顶层 `hiResImage`（`cache: false`，高清纹理就绪后无缝覆盖在底层之上，缩放过程中保持上一帧高清纹理不变直到新高清纹理就绪再替换，彻底杜绝白屏！）。
  - 渲染 `QPdfSearchModel` 的搜索高亮矩形（当前命中项用强调色高亮）。
  - 支持平滑滚轮滚动、拖拽平移（缩放超宽时）、键盘翻页（`PageUp`/`PageDown`/`Space`/`Home`/`End`）。

### 步骤4：在 `desktop/shelf.cpp` 中接入原生 PDF 阅读器
- 在 `Window` 的 `QStackedWidget` 中新增第 3 页 `NativePdfReader`（非 `--benchmark` 模式下创建）。
- `Window::openBook(tile)` 按 `tile.id.startsWith("pdf-")` 分流：
  - `pdf-*` → 切换至 `pdfReader` 并调用 `pdfReader->openBook(tile.id, tile.title)`；
  - 其他格式（EPUB / MD / TXT）→ 继续走 `WebReaderWidget`。
- 同步 `applyTheme()` 到 `pdfReader->setTheme(palette)`；在 `closeEvent()` 中同样在退出前保存 `pdfReader` 的进度和会话；`pdfReader->onCloseRequested` 切回原生书架并刷新。

### 步骤5：测试、编译与独立代码审核
- 层级 1：`node --test test/*.test.mjs` 全部通过（103/103）。
- 层级 2：`moc` + `c++ -std=c++20 -fPIC -O2 -Wall -Wextra` 编译 0 错误 0 警告；`qmllint desktop/PdfCanvas.qml` 0 语法错误。
- 层级 3：`QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark` 通过（`warm_within_100ms=20/20`）；用真实库中 PDF 文件测试 `NativePdfReader` 加载、页面渲染、缩放与进度保存无崩溃无 QML 错误。
