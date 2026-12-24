# 目的
在原生 GPU + PDFium PDF 阅读器（`desktop/pdf_reader.h`、`desktop/PdfCanvas.qml`）中完整同步 Web 端（`src/pdf.ts` `installMangaMode`）的漫画模式全部功能，包括纵向 RTL 双页跨页、仅显示当前双页、从右向左横向平铺、封套配对检测与按书 `QSettings` 持久化。

## 总体计划
1. 扩展 `PdfBridge` 状态属性、按书持久化与跨页分组计算，并在 `NativePdfReader` 工具栏新增「漫画模式」下拉菜单；
2. 在 `PdfCanvas.qml` 基于原有双层零白屏纹理管线实现纵向双页、单跨页翻页、从右向左平铺三种布局及键盘/滚轮/缩放交互；
3. 完成层级 1/2/3 验证，并启动独立 `self` 审核子 agent 按 `./agentprompts/REVIEW.md` 审核代码。

- [x] 步骤1：扩展 `PdfBridge` 与 `NativePdfReader` 工具栏（`desktop/pdf_reader.h`）
  - 做了:
    - 在 `PdfBridge` 新增 `Q_PROPERTY`：`mangaMode`、`mangaPaged`、`mangaTiled`、`mangaCoverPairing`、`singleCover` 及 `mangaChanged()` 信号。
    - 新增 `setBookId()` 及 `loadMangaPreferences()` / `saveMangaPreferences()`，使用 `QSettings("readtrail", "desktop")` 按 `bookId` 持久化 `pdfMangaMode/<id>`、`pdfMangaPagedMode/<id>`、`pdfMangaTiledMode/<id>`、`pdfMangaCoverPairing/<id>`；保留卷一 `pdf-caa799cde7f8409f705638bd2258dd1bcd4b840095de747487f46db03746ce6a` 默认 `mangaCoverPairing = true`。
    - 打开 PDF 后自动检测第 1 页是否横向单页封套 `singleCover = (pagePointSize(0).width() > pagePointSize(0).height())`，并在发出 `documentChanged()` 之前发出 `mangaChanged()`，保证首屏布局与 `fitWidth` 直接按漫画模式生效。
    - 实现与 `src/pdf.ts` 精确对齐的 `Q_INVOKABLE` 跨页计算：`keepsPairs()`、`spreadIndexForPage(page0Based)`、`firstPageOfSpread(spreadIdx)`、`spreadCount()`，以及 `setMangaMode` / `setMangaPaged`（开启时自动关闭 `mangaTiled`）/ `setMangaTiled` / `setMangaCoverPairing`。
    - 在 `NativePdfReader` 工具栏新增「漫画模式」按钮与 `QMenu`（4 个可勾选选项：`漫画模式`、`仅显示当前双页`、`从右向左平铺`、`从封套后的第一页配对`），按状态动态显隐，开启漫画模式时通过 `mangaActive` 动态属性高亮工具栏按钮，并在切换后将焦点交回 QML 画布以立即响应键盘翻页。
  - 关键决策:
    - 使用动态属性 `mangaActive` + `style()->unpolish()/polish()` 控制工具栏菜单按钮高亮，避免 `QPushButton::setCheckable(true)` 与 `setMenu()` 组合时可能出现的点击状态冲突。
    - `openBook()` 在 `closeDocument()` 前设置 `bridge_.setBookId(id)`，而 `closeDocument()` 不清空 `bookId_`，确保后续异步下载完成后 `loadFile()` 能读取到正确的按书偏好；`openLocalFile()` 显式清空 `bookId_`。

- [x] 步骤2：在 `desktop/PdfCanvas.qml` 实现三种漫画布局与交互
  - 做了:
    - 保留双层零白屏 GPU 纹理（`baseImage` + `hiResImage`）与 `Ctrl + 滚轮` 实时光标锚点缩放，并扩展 `applyZoomAtAnchor()` 支持纵向单页、纵向双页、单跨页、横向平铺 4 种模式的精确锚点定位。
    - **纵向 RTL 双页（`mangaMode && !mangaPaged && !mangaTiled`）**：按 `spreadIndexForPage`/`firstPageOfSpread` 分组为 `spreadLayouts`，每组双页紧贴拼接（先页在右、后页在左，0px 间隙），单页居中；视口裁剪与滚动同步基于 `spreadLayouts` 二分查找，跳转至跨页第二页时不会回跳。
    - **仅显示当前双页（`mangaMode && mangaPaged && !mangaTiled`）**：仅渲染当前跨页（RTL 紧贴拼接，居中显示），同时预加载前后相邻跨页的 base 纹理以实现零白屏翻页；无水平滚动条时 `Left` 翻向下一跨页、`Right` 翻向上一跨页；纵向滚轮在上下边界累积滚动量（≥40px、200ms 超时重置）自动翻跨页，完全对齐 `src/pdf.ts`。
    - **从右向左平铺（`mangaMode && mangaTiled`）**：所有页面水平排成一行，第 1 页在最右端，页码递增向左紧贴排列；纵向滚轮（无修饰键且 `|dy| > |dx|`）直接映射为从右向左平滑平移（向下滚减小 `contentX` 看后续页）；`onContentXChanged` 触发水平视口裁剪、`currentPage` 同步与高清重绘，并新增底部细水平滚动条指示器。
    - `computeFitWidthZoom()` 在双页模式下按当前跨页总宽度适应视口；`scrollToPage`、旋转、搜索高亮在所有模式下均准确工作。
  - 关键决策:
    - 统一在 `onDocumentChanged`、`onMangaChanged`、`onRotationChanged` 使用 `scrollToPageInternal(keepPage)` 定位，避免横向平铺模式初次打开或切换模式时落到最左端（末页）或导致当前页码漂移。

- [x] 步骤3：自测与独立审核
  - 做了:
    - 层级 1：`node --test test/*.test.mjs` 全部通过（103/103）。
    - 层级 2：`moc` + `c++ -std=c++20 -fPIC -O2 -Wall -Wextra -Werror` 0 错误 0 警告编译通过；`/usr/lib/qt6/bin/qmllint desktop/PdfCanvas.qml` 退出码 0。
    - 层级 3：`QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark` 通过（`warm_within_100ms=20/20`）；使用真实 221 页宽封套漫画 PDF（卷一）离屏实测 `singleCover=true`、卷一默认 `mangaCoverPairing=true`、两种配对规则、纵向 RTL 双页、仅显示当前双页及翻跨页、从右向左平铺、双页 `fitWidth`、缩放、旋转、`QSettings` 持久化恢复，全程 0 QML 警告、0 崩溃。
    - 启动独立 `self` 审核子 agent 按 `./agentprompts/REVIEW.md` 审核并写入 `./agentdocs/working/work_7/review.md`。
