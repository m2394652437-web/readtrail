# 目的
让原生 PDF 阅读器（`desktop/pdf_reader.h` + `desktop/PdfCanvas.qml`）的 **UI 布局风格** 与 **缩放大小/预设模式** 最大程度复原 Web 端（`index.html` + `style.css` + `vendor/pdfjs/6.5.438/web/readtrail-reader-v3.css`），同时保持双层零白屏 GPU 缩放与全部漫画模式能力。

## Assets
- 历史工作档案文件夹: `./agentdocs/`
- 已归档的记录: `./agentdocs/done/`
- 放置正在进行的工作的记录: `./agentdocs/working/`
- 当前任务工作树: `./agentdocs/working/work_8`

## 总体计划
对齐 Web 端双层顶栏结构（极简「阅迹」品牌栏 + PDF.js 风格直角紧凑工具栏 + 折叠式搜索条）、对齐 PDF.js 的 `auto` / `page-actual` / `page-fit` / `page-width` / 百分比预设下拉框及 `0.1`–`10.0` 缩放范围与 `1.1x` 步进、对齐漫画模式间距（`row-gap: 6px`、平铺 0 边距、全站直角 `border-radius: 0`）。

### 步骤1：缩放模式与尺寸精确对齐 Web PDF.js（`desktop/pdf_reader.h` + `desktop/PdfCanvas.qml`）
- 缩放范围扩至 `0.1` – `10.0`（10% – 1000%），`+` / `−` 和 `Ctrl + 滚轮` 步进对齐 PDF.js 的 `1.1x`。
- 在 `PdfBridge` 新增 `zoomMode` 属性（`"auto"` / `"page-actual"` / `"page-fit"` / `"page-width"` / `"custom"`），默认 `"auto"`，并新增 `applyZoomMode(mode)` / `setCustomZoom(val)` 与 `zoomModeChanged()` 信号。
- 在 `PdfCanvas.qml` 实现与 PDF.js 一致的预设计算：
  - `page-width`：`(viewportW - pad) / baseW`（双页模式用跨页总宽）；
  - `page-fit`：`Math.min(pageWidthScale, pageHeightScale)`；
  - `page-actual`：`1.0`（对应 96/72 CSS px per pt）；
  - `auto`（默认）：普通与纵向双页模式下 `Math.min(1.25, pageWidthScale)`（宽屏下最大 125% 居中，不拉成巨无霸；窄屏自动贴合页宽）；「仅显示当前双页」模式下 `Math.min(1.25, pageWidthScale, pageHeightScale)` 使整组双页默认完整呈现于一屏内。
- 窗口尺寸变化或切换漫画模式时，若当前 `zoomMode` 为预设模式（`auto` / `page-fit` / `page-width`），自动按当前模式重算缩放；手动 `Ctrl + 滚轮` 或 `+`/`−` 切为 `"custom"`。
- 间距与视觉对齐 `readtrail-reader-v3.css`：
  - 纵向双页行距 `6px`，普通单页间距 `9px`，横向平铺模式 `padX = 0, padY = 0` 且顶对齐；
  - 页面卡片与阴影全直角 `radius: 0`，双页内部 0px 无缝拼接无边框。

### 步骤2：顶部 UI 布局与视觉复原 Web（`desktop/pdf_reader.h`）
- **顶栏 1（阅迹全局栏，对齐 `index.html` `header.top` 和 `desktop/shelf.cpp` 品牌栏）**：
  - 背景 `palette.paper`，底边框 `1px solid palette.line`；
  - 左侧放置无边框衬线体 `阅迹` 按钮（`Noto Serif CJK SC`, 20px, DemiBold），点击保存并返回书架。
- **顶栏 2（PDF.js 紧凑工具栏，高度约 36px，全直角 `border-radius: 0`）**：
  - 左侧：`☰`（目录侧栏开关）、`🔍`（查找条开关）、`‹` / `›`（上一页/下一页；在「仅显示当前双页」下自动按 Web `.mangaPagedMode` 翻转：左键下一跨页、右键上一跨页，并动态同步禁用状态）、页码 `QSpinBox` + `/ 总页数`；
  - 中间：`−` | `QComboBox` 缩放预设下拉框（`自动缩放` / `实际大小` / `适合页面` / `适合页宽` / `50%` / `75%` / `100%` / `125%` / `150%` / `200%` / `300%` / `400%`，自定义比例时动态显示百分比）| `+`；
  - 右侧：`↻`（顺时针旋转）、`»`（二级菜单：含「漫画模式」「仅显示当前双页」「从右向左平铺」「从封套后的第一页配对」、分隔线、「导出 Markdown」，开启漫画模式时按钮高亮提示）。
- **可折叠查找条**（默认隐藏，点击 `🔍` 或按 `Ctrl+F` 展开，按 `Esc` 收起）：搜索输入框 + 命中计数 + `上一处` / `下一处` + `×` 关闭。
- 全套 QSS 统一直角 `border-radius: 0`，配色精确复用浅/深色 `ThemePalette`。

### 步骤3：测试、编译与独立代码审核
- 层级 1：`node --test test/*.test.mjs` 全部通过（103/103）。
- 层级 2：`moc` + `c++ -std=c++20 -fPIC -O2 -Wall -Wextra -Werror` 0 错误 0 警告编译通过；`qmllint desktop/PdfCanvas.qml` 退出码 0。
- 层级 3：`QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark` 通过（`warm_within_100ms=20/20`）；用真实书库 PDF 离屏验证默认 `auto` 缩放上限 1.25、预设切换（`page-actual` / `page-fit` / `page-width` / 百分比）、`Ctrl+F` 搜索条显隐、双页翻页按钮方向翻转与漫画模式，全程 0 QML 错误、0 崩溃。
