# 目的
阶段 1（`work_9`）：将 Linux 桌面端的 EPUB / Markdown / TXT 阅读器从 `QWebEngineView` 升级为 **纯原生 Qt Quick GPU 虚拟化阅读器**（`desktop/text_reader.h` + `desktop/TextCanvas.qml`），彻底移除 `Qt6WebEngineWidgets` / Chromium 依赖，解决 Wayland 下跨进程合成与缩放卡顿，同时 100% 复原 Web 端阅读体验与数据结构兼容（阅读设置、主题同步、目录与返回栈、全文搜索、划词笔记/划线/删除、阅读历程日历、导出 Markdown、会话计时与 `/api/records/<id>` 同步）。

## Assets
- 历史工作档案文件夹: `./agentdocs/`
- 已归档的记录: `./agentdocs/done/`
- 放置正在进行的工作的记录: `./agentdocs/working/`
- 当前任务工作树: `./agentdocs/working/work_9`

## 总体计划
用 `QAbstractListModel` + Qt Quick `ListView` 虚拟化渲染长文段落（仅实例化视口可见的 ~15–20 段），搭配 `QQuickImageProvider` 加载 EPUB 书内图片，彻底移除 `Qt6WebEngineWidgets` 与 `desktop/reader.h`；在右侧以 Web 风格可折叠侧栏提供「阅读设置」「搜索」「目录」「阅读记录（含阅读历程日历）」四个面板，并通过 `desktop/shelf.cpp` 接通全应用主题同步与优雅退出保存。

### 步骤1：更新构建脚本 (`desktop/start.sh`) 与依赖说明 (`README.md`)
- 从 `desktop/start.sh` 的 `pkg-config` 中**彻底移除 `Qt6WebEngineWidgets`**，最终依赖为：`Qt6Widgets Qt6Network Qt6Quick Qt6QuickWidgets Qt6Pdf`。
- 对 `desktop/shelf_bridge.h`、`desktop/pdf_reader.h`、`desktop/text_reader.h` 分别运行 Qt6 `moc` 生成对应 `.cpp` 并与 `desktop/shelf.cpp` 编译链接。
- 编译缓存检测覆盖 `desktop/shelf.cpp`、`desktop/shelf_bridge.h`、`desktop/pdf_reader.h`、`desktop/text_reader.h`、`desktop/start.sh`。
- 导出 `READTRAIL_TEXT_QML="$PWD/desktop/TextCanvas.qml"`。
- 更新 `README.md` 移除 Qt WebEngine 依赖描述，说明桌面应用已全原生化。

### 步骤2：实现原生文本/EPUB 数据模型、图片提供器与阅读器外壳 (`desktop/text_reader.h`)
- `readtrail::EpubImageStore` + `readtrail::EpubImageProvider`（线程安全 `QQuickImageProvider`）：解码并缓存当前 EPUB 的 base64 书内图片，按 `image://epub/<docGen>/<key>` 提供给 QML。
- `readtrail::TextBlockModel`（`QAbstractListModel`）：
  - 存储解析后的 `blocks`（保持与 Web 端 `block` 序号及 UTF-16 `offset` 100% 一致），并保存每个 block 附带的 EPUB 图片列表、章序号、EPUB `spans`（粗体/斜体/上下标/标题/颜色/书内链接）及 Markdown 行内样式；
  - 动态生成带下划线标记（笔记虚线/划线实线）与搜索命中高亮的 Qt RichText HTML，仅对变更行发射 `dataChanged`。
- `readtrail::TextBridge`（`Q_OBJECT`）：
  - 暴露并持久化阅读设置（`QSettings("readtrail", "desktop")`）：`fontSize`（12–44px，默认 20）、`lineHeight`（1.5/1.85/2.2/2.5，默认 1.85）、`readingFont`（宋体/黑体/楷体/本机字体）、`readingWidth`（640/800/960/1180，默认 960）、`underlineColor`（默认 `#2563eb`）、`themeMode`（`""`/`"light"`/`"dark"`）及完整 `ThemePalette` 色值。
  - 暴露 `blockModel`、`currentBlock`、`progressText`、`canGoBack`、`canPrevChapter`、`canNextChapter`、`loading`、`statusText`。
  - 实现 EPUB 目录（优先 `epub.toc`，回退 `epub.chapters`）与 Markdown 标题目录提取、全文搜索（支持跨段落匹配并生成命中列表与高亮）、跳转返回栈（`pushReturn` / `goBack`）、书内链接跳转。
  - 实现笔记与划线 CRUD（按 Web 兼容 JSON 格式：`id`, `updated`, `text`, `at`, `excerpt`, `underline`，删除记录写入 `deleted` 数组），同步至 `POST /api/records/<id>`。
  - 实现 10 分钟阅读会话计时（2 分钟空闲结束）、550ms 位置防抖同步、`/api/last` 更新、以及按年月汇总的阅读历程日历数据。
- `readtrail::NativeTextReader`（`QWidget`）：
  - **Web 风格极简顶栏（全直角 `border-radius: 0`）**：左 `阅迹`（衬线体返回书架）、`返回`（跳转栈返回，有栈时显示）；右 `阅读设置`、`搜索`、`目录`、`阅读记录`（互斥展开右侧可调宽侧栏）。
  - 中间：`QQuickWidget` 加载 `TextCanvas.qml`（注册 `image://epub`）。
  - 右侧可折叠侧栏（4 个面板）：
    1. 阅读设置：书名、进度、`A−`/`A+`、外观（实时触发 `onThemeModeChanged` 同步主窗口与书架）、行间距、字体（支持选择本机已安装字体）、下划线颜色、阅读区宽度；
    2. 搜索：搜索框 + 结果列表（点击跳转高亮）；
    3. 目录：`上一章`/`下一章` + `QTreeWidget` 目录树；
    4. 阅读记录：`导出 Markdown`、筛选（全部/仅笔记/仅划线）、笔记列表（点击跳转、编辑、删除）、以及切换「阅读历程」（年月选择 + 7 列月历热力格 + 当日明细）。

### 步骤3：实现高性能虚拟化 GPU 排版画布 (`desktop/TextCanvas.qml`)
- 使用纯标准 `import QtQuick` 的 `ListView` 虚拟化渲染 `textBridge.blockModel`（`cacheBuffer: 1200`），纸张阅读栏居中带左右 `1px` 细边线（复原 `style.css` `#content`）。
- 每段支持 `TextEdit`（`readOnly: true`, `selectByMouse: true`, `textFormat: TextEdit.RichText`）与附带 EPUB 书内图片展示；点击书内链接触发跳转；选中文字后在选区附近弹出 Web 风格直角浮窗（`做笔记` / `画线` / `删除画线` / `复制`）。
- **`Ctrl + 滚轮`** 按标准 `120` 刻度累计步进 `fontSize`（±2px），依托 `ListView` 虚拟化实现毫秒级丝滑缩放，无卡顿无白屏无裁切；同步支持 `Ctrl+0` 重置字号、平滑滚轮与键盘翻页（`PageUp`/`PageDown`/`Space`/`Home`/`End`）。

### 步骤4：在 `desktop/shelf.cpp` 中彻底移除 `WebReaderWidget` 并接入 `NativeTextReader`
- 移除 `#include "reader.h"`、`prewarm()` 及 `WebReaderWidget` 相关代码，并删除旧 `desktop/reader.h`。
- `QStackedWidget` 3 页：第 0 页 GPU 书架、第 1 页 `NativeTextReader`（EPUB/MD/TXT）、第 2 页 `NativePdfReader`（PDF）。
- 接通 `NativeTextReader::onThemeModeChanged` 实时同步并持久化主题到主窗口、书架和 PDF 阅读器；在 `closeEvent` 中优雅保存当前活跃阅读器（`textReader` 或 `pdfReader`）的进度和会话。

### 步骤5：测试、编译与独立代码审核
- 层级 1：`node --test test/*.test.mjs` 全部通过（103/103）。
- 层级 2：`moc` + `c++ -std=c++20 -fPIC -O2 -Wall -Wextra -Werror` 0 错误 0 警告编译通过；验证生成二进制不链接 `Qt6WebEngine`；`qmllint desktop/TextCanvas.qml` 退出码 0。
- 层级 3：`QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark` 通过（`warm_within_100ms=20/20`）；用真实书库 EPUB（`纳瓦尔宝典.epub`）离屏端到端验证加载、虚拟化滚动、`fontSize` 缩放、目录跳转与返回栈、全文搜索、添加/删除笔记与划线、主题同步、导出 Markdown 逻辑与 `leave()` 退出保存，0 QML 错误、0 崩溃。
