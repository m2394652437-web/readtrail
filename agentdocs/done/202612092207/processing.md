# 目的
将原生 PDF 阅读器（`desktop/pdf_reader.h` + `desktop/PdfCanvas.qml`）的 UI 布局风格、全直角视觉与缩放大小/预设模式精确复原到 Web 端（`index.html` + `style.css` + `vendor/pdfjs/6.5.438/web/readtrail-reader-v3.css`），同时保持双层零白屏 GPU 缩放与完整漫画模式体验。

## 总体计划
1. 缩放范围、步进、预设模式与页面间距/直角风格对齐 Web PDF.js 与 `readtrail-reader-v3.css`。
2. 重构顶部 UI 为双层顶栏（极简「阅迹」品牌栏 + 36px PDF.js 风格直角紧凑工具栏）+ 可折叠查找条 + 右侧二级菜单。
3. 完成层级 1/2/3 编译、静态检查与离屏真实 PDF 验证，并交由独立审核子 agent 审核。

- [x] 步骤1：缩放模式与尺寸精确对齐 Web PDF.js（`desktop/pdf_reader.h` + `desktop/PdfCanvas.qml`）
  - 做了:
    - 将缩放范围统一扩至 `0.1` – `10.0`（10% – 1000%），`+` / `−`、快捷键 `Ctrl++`/`Ctrl+-` 与 `Ctrl + 滚轮` 步进统一对齐 PDF.js 的 `1.1x`。
    - 在 `PdfBridge` 新增 `Q_PROPERTY(QString zoomMode ...)`（默认 `"auto"`），新增 `applyZoomMode(mode)`、`setCustomZoom(val)` 与 `zoomModeChanged()` / `zoomModeRequested(mode)` 信号；`loadFile` / `closeDocument` 时自动重置为 `"auto"`。
    - 在 `PdfCanvas.qml` 实现 `computePresetZoom(mode)` 与 `isAutoResponsiveMode(mode)`：
      - `page-actual`：`1.0`（96/72 CSS px per pt）；
      - `page-width`：`(viewportW - hPad) / baseW`（双页模式按当前跨页总宽）；
      - `page-fit`：`Math.min(pageWidthScale, pageHeightScale)`；
      - `auto`（默认）：普通与纵向双页模式下 `Math.min(1.25, pageWidthScale)`，「仅显示当前双页」模式下 `Math.min(1.25, pageWidthScale, pageHeightScale)`。
    - 窗口尺寸变化（`handleViewportResize`）、切换漫画模式（`onMangaChanged`）、旋转（`onRotationChanged`）以及分页漫画切换跨页（`onCurrentPageChanged`）时，若处于响应预设模式（`auto` / `page-fit` / `page-width`）自动重算缩放；手动 `Ctrl + 滚轮` 与 `+`/`−` 切为 `"custom"`。
    - 页面间距与视觉对齐 `readtrail-reader-v3.css`：纵向双页行距 `6px`、普通单页间距 `9px`、横向平铺 `padX = 0, padY = 0` 且顶对齐（`y = 0`）；页面卡片、阴影、搜索高亮、滚动条指示器全部 `radius: 0`，漫画模式下隐藏阴影与边框实现双页 0px 无缝拼接。
  - 关键决策:
    - 区分 `setZoom(value)`（供 QML 预设重算回写数值，不改变 `zoomMode`）与 `setCustomZoom(value)`（用户手动缩放或选择百分比时切换 `zoomMode = "custom"`），避免预设自动重算误触发自定义模式。
    - 在「仅显示当前双页」切换跨页时也触发响应式预设重算，以适配单页封面与双页正文的宽度差异。

- [x] 步骤2：顶部 UI 布局与视觉复原 Web（`desktop/pdf_reader.h`）
  - 做了:
    - 新增顶栏 1（`QWidget#pdfAppHeader`）：极简一行，复用 `palette.paper` 背景与 `1px solid palette.line` 底边框，左侧放置无边框衬线体 `阅迹` 按钮（`Noto Serif CJK SC`, `20px`, `DemiBold`），点击保存进度并返回书架。
    - 重构顶栏 2（`QWidget#pdfToolbar`，固定高度 `36px`，全直角 `border-radius: 0`）：
      - 左侧：`☰`（目录开关）、`🔍`（查找条开关）、`‹` / `›`（翻页按钮，在「仅显示当前双页」模式下自动按 `.mangaPagedMode` 翻转：左键下一跨页、右键上一跨页，并动态同步启用状态与 tooltip）、无箭头页码 `QSpinBox` + `/ 总页数`。
      - 中间：`−` | `QComboBox#pdfZoomCombo`（`自动缩放` / `实际大小` / `适合页面` / `适合页宽` / `50%`–`400%` + 自定义比例动态项）| `+`，通过两侧 stretch 居中对齐。
      - 右侧：`↻`（顺时针旋转）、`»`（二级菜单：含「漫画模式」「仅显示当前双页」「从右向左平铺」「从封套后的第一页配对」、分隔线、「导出 Markdown」，开启漫画模式时通过 `mangaActive="true"` 高亮）。
    - 新增可折叠查找条（`QWidget#pdfFindBar`，默认隐藏）：点击 `🔍` 或按 `Ctrl+F` 展开并聚焦输入框，按 `Esc` 或点击 `×` 收起并聚焦回画布；包含搜索框、命中计数、`上一处`、`下一处`、`×`。
    - 全套 QSS 统一直角 `border-radius: 0`，配色完全复用浅/深色 `ThemePalette`。
  - 关键决策:
    - 缩放下拉框自定义比例时动态维护第 13 项（索引 12），匹配静态百分比时自动复用静态项，切回预设模式时移除动态项，防止列表膨胀。
    - `Ctrl+0` 快捷键对齐 PDF.js 重置为 `auto` 模式；选择缩放预设或菜单操作后主动将焦点交回 `QQuickWidget` 画布，保证方向键/空格翻页连贯。

- [x] 步骤3：测试、编译与独立代码审核
  - 做了:
    - 层级 1：`node --test test/*.test.mjs` 通过（103/103）。
    - 层级 2：`moc` + `c++ -std=c++20 -fPIC -O2 -Wall -Wextra -Werror` 0 错误 0 警告编译通过；`qmllint desktop/PdfCanvas.qml` 退出码 0。
    - 层级 3：`QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark` 通过（`warm_within_100ms=20/20`）；用真实书库 PDF（`L06 - Binary Trees, Part 1.pdf` 与 `剑风传奇_01.pdf`）离屏验证默认 `auto` 上限 1.25、预设切换、窗口缩放响应、自定义缩放与 `1.1x` 步进及 `[0.1, 10.0]` clamp、`Ctrl+F`/查找条显隐与 `Esc` 收起、双页翻页方向翻转、横向平铺顶对齐，全部通过且 0 QML 错误、0 崩溃。
  - 注意:
    - 本次未新建或切换 git worktree（当前主工作区含未提交修改与未跟踪文件），直接在主工作区完成修改并提交给独立审核子 agent。
