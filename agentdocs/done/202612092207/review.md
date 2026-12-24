# work_8 独立代码审核报告

## 审核结论
**通过（PASS）**

本次修改（`desktop/pdf_reader.h`、`desktop/PdfCanvas.qml`、`agentdocs/working/work_8/processing.md`）完整、准确地落实了 `agentdocs/working/work_8/plan.md` 步骤 1–3 的全部目标，代码结构清晰，无阻断性缺陷、无信号循环、无内存/生命周期问题、无 QML 运行时报错，层级 1/2/3 全部独立验证通过。

---

## 逐项对照 `plan.md` 审查结果

### 步骤 1：缩放模式与尺寸精确对齐 Web PDF.js
- **缩放范围与步进**：
  - `PdfBridge::setZoom` 与 `PdfCanvas.qml`（`minZoom: 0.1`、`maxZoom: 10.0`）统一将缩放限制在 `[0.1, 10.0]`（10%–1000%）。
  - 工具栏 `−`/`+`、快捷键 `ZoomOut`/`ZoomIn`、`Ctrl + 滚轮`（`Math.pow(1.1, steps)`）统一为 `1.1x` 步进。
- **`zoomMode` 属性与方法**：
  - `PdfBridge` 新增 `Q_PROPERTY(QString zoomMode READ zoomMode NOTIFY zoomModeChanged)`，默认 `"auto"`，并在 `loadFile` / `closeDocument` 时正确复位。
  - `applyZoomMode(mode)` 对 `"auto"` / `"page-actual"` / `"page-fit"` / `"page-width"` / `"custom"` 做合法性归一并发出 `zoomModeChanged()` 与 `zoomModeRequested(mode)`；`setCustomZoom(val)` 切为 `"custom"` 并更新缩放值；`setZoom(val)` 仅供 QML 预设回写数值而不覆盖 `zoomMode`，避免了信号回环。
- **预设计算与响应式重算**：
  - `PdfCanvas.qml` 中 `computePresetZoom(mode)` 严格实现 `page-actual`（`1.0`）、`page-width`（双页模式按跨页总宽）、`page-fit`（`Math.min(pageWidthScale, pageHeightScale)`）、`auto`（常规与纵向双页 `Math.min(1.25, pageWidthScale)`，「仅显示当前双页」`Math.min(1.25, pageWidthScale, pageHeightScale)`）。
  - 窗口尺寸变化（`handleViewportResize`）、漫画模式切换（`onMangaChanged`）、旋转（`onRotationChanged`）及分页双页跨页切换（`onCurrentPageChanged`）均在响应式预设下自动重算；手动 `Ctrl + 滚轮` 与 `+`/`−` 正确切为 `"custom"`。
- **间距与全直角对齐 `readtrail-reader-v3.css`**：
  - 纵向双页 `mangaSpreadGap: 6`，普通单页 `singlePageGap: 9`，横向平铺 `padX = 0, padY = 0` 且 `y: 0` 顶对齐、页间 `0px`。
  - 页面卡片、阴影、搜索高亮、滚动条指示器全部 `radius: 0`；漫画模式下隐藏阴影与边框，双页 `layouts[p0].x = leftX + sizes[p1].w` 实现 `0px` 无缝拼接。

### 步骤 2：顶部 UI 布局与视觉复原 Web
- **顶栏 1（`#pdfAppHeader`）**：复用 `palette.paper` 背景与 `1px solid palette.line` 底边框，左侧无边框衬线体 `阅迹` 按钮（`Noto Serif CJK SC`, `20px`, `DemiBold`），点击经 `leave()` 保存进度并返回书架。
- **顶栏 2（`#pdfToolbar`，固定高度 `36px`）**：
  - 左侧：`☰`（目录开关）、`🔍`（查找条开关）、`‹`/`›`（在「仅显示当前双页」模式下按 `.mangaPagedMode` 自动翻转方向并同步启用状态与 tooltip）、无箭头页码 `QSpinBox` + `/ 总页数`。
  - 中间：`−` | `QComboBox#pdfZoomCombo`（12 项静态预设 + 自定义比例动态第 13 项，匹配静态百分比或切回预设时自动清理动态项）| `+`，通过两侧 stretch 居中。
  - 右侧：`↻`（顺时针旋转）、`»`（二级菜单含 4 项漫画开关 + 分隔线 + `导出 Markdown`，漫画模式开启时通过 `mangaActive="true"` 样式刷新高亮）。
- **可折叠查找条（`#pdfFindBar`）**：默认隐藏，点击 `🔍` 或 `Ctrl+F` 展开并聚焦全选输入框，`Esc` 或 `×` 收起并将焦点交回画布。
- **QSS 与主题**：全部规则 `border-radius: 0`，11 项色彩占位符精确映射浅/深色 `ThemePalette`。

---

## 独立验证实测结果

### 层级 1：单元测试
- 命令：`node --test test/*.test.mjs`
- 结果：**103/103 通过**，0 失败。

### 层级 2：集成与静态检查
- 严格编译：`moc` 生成 `moc_shelf_bridge.cpp` / `moc_pdf_reader.cpp`，执行 `c++ -std=c++20 -fPIC -O2 -Wall -Wextra -Werror desktop/shelf.cpp ...`
  - 结果：**0 错误 0 警告，编译通过**。
- QML 检查：`/usr/lib/qt6/bin/qmllint desktop/PdfCanvas.qml`
  - 结果：**退出码 0**，除上下文属性 `pdf` 与 delegate `modelData` 的常规 `[unqualified]` 提示外，无其他警告或错误。

### 层级 3：端到端与离屏真实 PDF 验证
- 性能基准：`QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark`
  - 结果：**通过**（`folder_id=4071663287-678181971-4113525500-947119289 cards=41 viewport=1054x543`，`warm_within_100ms=20/20`）。
- 真实书库 PDF 离屏全量功能校验（独立测试程序 `verify_pdf_reader`）：
  - 测试样本：
    1. 标准 PDF：`data/readable/pdf-b296cb999a106c0de56f2fda725162c8adf12bce06ae849d97842f87c272ad2d/L06 - Binary Trees, Part 1.pdf`
    2. 漫画 PDF：`data/readable/pdf-caa799cde7f8409f705638bd2258dd1bcd4b840095de747487f46db03746ce6a/剑风传奇_01.pdf`
  - 实测关键项（全部 36 项断言通过，`failures=0`，`qmlWarnings=0`，0 崩溃）：
    - `QQuickWidget` 状态 `Ready`，0 QML 错误；顶栏 1/2 可见且高度 `36px`，查找条默认隐藏，下拉框 12 项且默认 `自动缩放`。
    - 标准 PDF 宽屏（`1600×960`）默认 `auto` 缩放上限 `1.25`；窄屏（`520×960`）自动重算至 `0.598039`；复原宽屏回到 `1.25`；单页间距 `9px`。
    - 预设切换：`page-actual` = `1.0`、`page-width` = `1.92157`、`page-fit` = `0.806818`；`stepZoom(1.1)` 切为 `custom` `110%` 并生成第 13 项，匹配 `100%` 或切回 `auto` 自动恢复 12 项；上下限 clamp 至 `[0.1, 10.0]`。
    - 查找条开关与 `Esc` 收起、浅/深色主题切换均正常。
    - 漫画 PDF：开启漫画模式后 `»` 按钮 `mangaActive=true`；纵向双页行距 `6px`、跨页接缝 `0px`；分页双页 `auto` 兼顾高度（实测 `0.6`），首页左键 `‹` 启用（`下一跨页`）且右键 `›` 禁用（`上一跨页`），点击左键前进跨页并启用右键，点击右键返回；横向平铺 `y=0` 顶对齐且 `0px` 间距。

---

## 非阻断性优化建议（可选，供后续迭代参考）
1. **冗余旧信号清理**：`desktop/pdf_reader.h` 第 643 行的 `fitWidthRequested()` 信号与 `desktop/PdfCanvas.qml` 第 892–896 行的 `onFitWidthRequested` 在 `fitWidth()` 改走 `applyZoomMode("page-width")` 后已不再触发，后续可顺手移除。
2. **工具栏按钮点击后焦点回交**：当前 `zoomCombo_` 和漫画二级菜单项操作后会调用 `quick_->setFocus()`，但 `prevPageButton_`、`nextPageButton_`、`zoomOutButton_`、`zoomInButton_`、`rotateButton_` 点击后未主动回交焦点给画布（Linux 下 `QPushButton` 默认会持有键盘焦点），后续可统一设置 `setFocusPolicy(Qt::NoFocus)` 或点击后回交焦点以保持空格/方向键翻页连贯。
