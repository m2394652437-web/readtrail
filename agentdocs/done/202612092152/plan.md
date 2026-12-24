# 目的
在原生 GPU + PDFium PDF 阅读器（`desktop/pdf_reader.h`、`desktop/PdfCanvas.qml`）中完整同步 Web 端（`src/pdf.ts` `installMangaMode`）的**漫画模式**全部能力：
1. **漫画模式开关**（按书持久化，默认纵向 RTL 双页跨页：每对跨页右页在前、左页在后，无间隙紧贴拼接）；
2. **仅显示当前双页**（`mangaPaged`：单屏只显示当前跨页，`←` 向下一组、`→` 向上一组、滚轮到边界自动翻跨页）；
3. **从右向左平铺**（`mangaTiled`：所有页面从右向左横向平铺，第 1 页在最右端，纵向滚轮映射为横向从右向左滚动）；
4. **从封套后的第一页配对**（`mangaCoverPairing`：自动检测第 1 页是否横向单页封套 `w > h`，支持 `keepsPairs` 与 `pairAfterCover` 两种配对规则，兼容 Web 端对卷一 `pdf-caa799cde7f8409f705638bd2258dd1bcd4b840095de747487f46db03746ce6a` 的默认配对特例）。

## Assets
- 历史工作档案文件夹: `./agentdocs/`
- 已归档的记录: `./agentdocs/done/`
- 放置正在进行的工作的记录: `./agentdocs/working/`
- 当前任务工作树: `./agentdocs/working/work_7`

## 总体计划
在 `PdfBridge` 中新增漫画模式状态属性与按书 `QSettings` 持久化、跨页分组计算（精确对齐 `src/pdf.ts` 的 `spreadIndex`/`firstPageOfSpread`/`singleCover`/`keepsPairs` 规则）；在 `NativePdfReader` 工具栏新增「漫画模式」下拉菜单（4 个可勾选选项，随状态动态显隐）；在 `PdfCanvas.qml` 中基于同一套双层零白屏纹理管线实现纵向双页、单跨页翻页、从右向左横向平铺三种布局及键盘/滚轮交互。

### 步骤1：扩展 `PdfBridge` 与 `NativePdfReader` 工具栏（`desktop/pdf_reader.h`）
- 在 `PdfBridge` 新增 `Q_PROPERTY`：
  - `mangaMode`（bool）、`mangaPaged`（bool）、`mangaTiled`（bool）、`mangaCoverPairing`（bool）、`singleCover`（bool）及 `mangaChanged()` 信号。
- 打开 PDF 后检测 `singleCover = (page0.width > page0.height)`，并从 `QSettings("readtrail", "desktop")` 按 `bookId` 读取该书的 `mangaMode` / `mangaPaged` / `mangaTiled` / `mangaCoverPairing`（当 `bookId == "pdf-caa799cde7f8409f705638bd2258dd1bcd4b840095de747487f46db03746ce6a"` 且未保存过时，`mangaCoverPairing` 默认 `true`）。
- 实现与 `src/pdf.ts` 完全一致的跨页计算方法（`Q_INVOKABLE`）：
  - `keepsPairs()`: `singleCover && !mangaCoverPairing`
  - `spreadIndexForPage(page0Based)` / `firstPageOfSpread(spreadIdx)` / `spreadCount()`
  - 每次切换选项时同步持久化到 `QSettings` 并保持当前阅读页码不漂移。
- 在 `NativePdfReader` 工具栏新增「漫画模式」按钮（带 `QMenu`）：
  - `漫画模式`（checkable）
  - `仅显示当前双页`（checkable，开启漫画模式时显示；开启时自动关闭平铺）
  - `从右向左平铺`（checkable，开启漫画模式时显示）
  - `从封套后的第一页配对`（checkable，开启漫画模式且 `singleCover && !mangaTiled` 时显示）
  - 工具栏按钮在开启漫画模式时高亮显示状态。

### 步骤2：在 `desktop/PdfCanvas.qml` 实现三种漫画布局与交互
- 保持原有双层零白屏 GPU 纹理（`baseImage` + `hiResImage`）与 `Ctrl + 滚轮` 实时光标锚点缩放完全生效：
  1. **纵向双页（`mangaMode && !mangaPaged && !mangaTiled`）**：
     - 将页面按配对规则分组为跨页行，每行内双页紧贴拼接（**RTL：先页在右、后页在左**，单页居中）；
     - 纵向连续滚动，视口裁剪与高清重绘对跨页内每页独立生效。
  2. **仅显示当前双页（`mangaMode && mangaPaged && !mangaTiled`）**：
     - 仅渲染当前 `currentSpread` 的 1 或 2 页（RTL 紧贴拼接，居中适配视口）；
     - 键盘 `Left` 翻向下一跨页（日漫向左翻）、`Right` 翻向上一跨页；
     - 纵向滚轮滚到容器顶/底边界时累积滚动量翻至上一/下一跨页（对齐 Web 逻辑）。
  3. **从右向左平铺（`mangaMode && mangaTiled`）**：
     - 所有页面水平排成一行，第 1 页在最右侧，页码越大越靠左；
     - 纵向鼠标滚轮（无 `Ctrl` 时）直接映射为向右/向左平移（向下滚向左看后续页），视口裁剪按水平 `contentX` 生效。
- 跳页（`jumpToPage`）、旋转、搜索高亮、自适应宽度（`fitWidth` 在双页模式下按跨页总宽度适应视口）在所有模式下均正确工作。

### 步骤3：测试、编译与独立代码审核
- 层级 1：`node --test test/*.test.mjs` 全部通过（103/103）。
- 层级 2：`moc` + `c++ -std=c++20 -fPIC -O2 -Wall -Wextra -Werror` 0 错误 0 警告编译通过；`qmllint desktop/PdfCanvas.qml` 退出码 0。
- 层级 3：`QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark` 通过（`warm_within_100ms=20/20`）；用真实书库 PDF 离屏实测开启漫画模式、切换「仅显示当前双页」「从右向左平铺」「从封套后的第一页配对」、翻页、缩放与退出保存，全程 0 QML 错误、0 崩溃。
