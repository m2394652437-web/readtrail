# work_7 独立代码审核报告

- **审核日期**: 2026-12-09
- **审核范围**: `desktop/pdf_reader.h`、`desktop/PdfCanvas.qml`（对照基准：`src/pdf.ts` 第 68–300 行、`./agentdocs/working/work_7/plan.md`、`./agentdocs/working/work_7/processing.md`）
- **审核结论**: **通过（PASS）**

---

## 一、代码审查明细

### 1. `PdfBridge` 状态属性、持久化与卷一特例（`desktop/pdf_reader.h`）
- **属性与信号**（第 224–228、287–291、600 行）：完整定义了 `mangaMode`、`mangaPaged`、`mangaTiled`、`mangaCoverPairing`、`singleCover` 5 个 `Q_PROPERTY` 及统一信号 `mangaChanged()`。
- **按书持久化**（第 231–232、745–769 行）：使用 `QSettings("readtrail", "desktop")` 按 `bookId_` 存取 `pdfMangaMode/<id>`、`pdfMangaPagedMode/<id>`、`pdfMangaTiledMode/<id>`、`pdfMangaCoverPairing/<id>`。卷一 `pdf-caa799cde7f8409f705638bd2258dd1bcd4b840095de747487f46db03746ce6a`（与 `src/pdf.ts:82` 完全一致）在未保存过时默认 `mangaCoverPairing = true`。
- **生命周期与封套检测**（第 313–392、1137–1138、1187–1189 行）：
  - `openBook()` 在 `closeDocument()` 前设置 `bookId_`，`closeDocument()` 保留 `bookId_` 使异步下载后的 `loadFile()` 正确加载该书偏好；`openLocalFile()` 显式清空 `bookId_`。
  - `loadFile()` 在文档就绪后检测 `singleCover_ = (pagePointSize(0).width() > pagePointSize(0).height())`，并在 `documentChanged()` 之前发出 `mangaChanged()`，保证首屏 `fitWidth` 与定位直接按漫画模式生效。
- **互斥状态机**（第 527–555、1523–1543 行）：`setMangaPaged(true)` 自动将 `mangaTiled_` 置 `false`；取消平铺时恢复原有 `mangaPaged_` 状态，与 `src/pdf.ts:210–226` 完全等价。

### 2. 跨页数学公式等价性核对（`desktop/pdf_reader.h:557–589` vs `src/pdf.ts:113–121`）
逐情况核对 0-based C++ 实现与 1-based Web 实现（分子均非负，整数除法与 `Math.floor` 完全等价）：
- `keepsPairs()`: `singleCover_ && !mangaCoverPairing_` ↔ `singleCover && !pairAfterCover`。
- `singleCover = false`：配对 `[0,1], [2,3], [4,5], ...`（1-based `[1,2], [3,4], ...`），完全一致。
- `singleCover = true, mangaCoverPairing = true`（`keepsPairs = false`）：配对 `[0], [1,2], [3,4], ...`，完全一致。
- `singleCover = true, mangaCoverPairing = false`（`keepsPairs = true`）：配对 `[0], [1], [2,3], [4,5], ...`，完全一致。
- 边界条件：`pageCount() == 0` 返回 `0`；`page0Based` 与 `spreadIdx` 越界均安全 clamp；`spreadCount() == spreadIndexForPage(count - 1) + 1`。

### 3. `NativePdfReader` 工具栏与菜单（`desktop/pdf_reader.h`）
- 工具栏新增 `pdfMangaButton`（初始禁用，文档就绪后启用）与 4 个可勾选 `QAction`：`漫画模式`、`仅显示当前双页`、`从右向左平铺`、`从封套后的第一页配对`（第 852–867 行）。
- 动态显隐（第 1523–1543 行）：`仅显示当前双页`与`从右向左平铺`在 `mangaMode == true` 时显示；`从封套后的第一页配对`在 `mangaMode && singleCover && !mangaTiled` 时显示，与 `src/pdf.ts:150–156` 完全一致。
- 高亮与焦点：通过动态属性 `mangaActive` + `style()->unpolish()/polish()` + stylesheet 高亮按钮；4 个菜单项触发后均调用 `quick_->setFocus()` 将焦点交回画布以立即响应键盘翻页。

### 4. `desktop/PdfCanvas.qml` 布局与交互
- **纵向 RTL 双页**（第 177–230、505–547、651–659 行）：每组跨页先页在右、后页在左、0px 间隙紧贴，单页居中；基于 `spreadLayouts` 二分视口裁剪；`syncCurrentPageFromScroll()` 在当前页已属于命中跨页时不回跳。
- **仅显示当前双页**（第 126–175、412–421、449–471、868–912、1171–1199 行）：仅布局并渲染当前跨页，同时预加载前后相邻跨页 base 纹理实现零白屏翻页；无水平滚动条时 `Left` 向下一跨页、`Right` 向上一跨页；滚轮到达顶/底边界后按 ≥40px 阈值与 200ms 超时累积翻跨页（对齐 `src/pdf.ts:281–299`）。
- **从右向左横向平铺**（第 106–124、290–308、395–398、473–503、1161–1169 行）：第 1 页（索引 0）在最右侧，后续页向左紧贴排列；纵向滚轮直接映射为横向从右向左平滑滚动；二分查找与水平视口裁剪正确，底部新增细水平滚动条指示器。
- **缩放、跳页、旋转、搜索高亮与零白屏纹理**：`computeFitWidthZoom()` 在双页模式下按跨页总宽适配；`applyZoomAtAnchor()` 覆盖全部 4 种布局的锚点定位；旋转与搜索高亮在所有模式下位置正确；双层纹理（`baseImage` + `hiResImage`）完整保留。

### 5. 非阻塞观察（无需返工）
- `PdfBridge::loadFile()` 在 `documentChanged()` 之前依次发出 `pagesChanged()` 与 `mangaChanged()`，会提前触发一次布局计算随后被 `onDocumentChanged()` 覆盖。因操作幂等且不引入闪烁或错误，属轻微冗余，不影响功能与性能。

---

## 二、三级验证独立执行记录

| 验证层级 | 命令 / 内容 | 结果 |
| --- | --- | --- |
| **层级 1（单元测试）** | `node --test test/*.test.mjs` | **通过**（103/103 全部通过，0 失败） |
| **层级 2（编译与静态检查）** | `moc` + `c++ -std=c++20 -fPIC -O2 -Wall -Wextra -Werror desktop/shelf.cpp ...` | **通过**（退出码 0，0 错误 0 警告） |
| **层级 2（QML 静态检查）** | `/usr/lib/qt6/bin/qmllint desktop/PdfCanvas.qml` | **通过**（退出码 0，无非 `[unqualified]` 警告或错误） |
| **层级 3（基准测试）** | `QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark` | **通过**（`warm_within_100ms=20/20`） |
| **层级 3（真实 PDF 离屏端到端）** | 使用独立临时 `XDG_CONFIG_HOME` 加载真实 221 页卷一 PDF，实测宽封套检测、卷一默认 `mangaCoverPairing=true`、两种配对数学、工具栏菜单显隐/高亮/互斥、纵向 RTL 双页（0px 间隙）、双页 `fitWidth`、单跨页 `Left`/`Right` 翻页与缩放、RTL 平铺（0px 间隙）、旋转 90°、`QSettings` 重载持久化 | **通过**（全部断言通过，0 QML 警告、0 错误、0 崩溃） |

---

## 三、最终结论

**通过**。`work_7` 的实现完整、准确地同步了 Web 端漫画模式的全部能力与边界逻辑，三级验证全部通过，未发现阻塞性缺陷或功能偏差。
