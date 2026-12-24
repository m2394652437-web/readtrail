# 目的
完成阶段 1（`work_9`）：将 Linux 桌面端的 EPUB / Markdown / TXT 阅读器彻底原生化为纯 Qt Quick GPU 虚拟化阅读器（`desktop/text_reader.h` + `desktop/TextCanvas.qml`），彻底移除 `Qt6WebEngineWidgets` / Chromium 依赖与旧 `desktop/reader.h`，并与 Web 端保持 100% 数据结构兼容与阅读体验一致。

## 总体计划
按 `plan.md` 步骤 1–5 依次完成构建脚本与文档更新、原生数据模型/图片提供器/阅读器外壳实现、GPU 虚拟化 QML 画布实现、`desktop/shelf.cpp` 集成，以及层级 1/2/3 验证和独立审核。

- [x] 步骤1：更新构建脚本 (`desktop/start.sh`) 与依赖说明 (`README.md`)，移除旧 `desktop/reader.h`
  - 做了：
    - 从 `desktop/start.sh` 的 `pkg-config` 依赖列表中彻底移除 `Qt6WebEngineWidgets`，最终依赖为 `Qt6Widgets Qt6Network Qt6Quick Qt6QuickWidgets Qt6Pdf`。
    - 为 `desktop/shelf_bridge.h`、`desktop/pdf_reader.h`、`desktop/text_reader.h` 分别生成 `moc` 源码并一同编译链接。
    - 更新编译缓存依赖检测覆盖 `desktop/text_reader.h`，导出 `READTRAIL_TEXT_QML="$PWD/desktop/TextCanvas.qml"`。
    - 删除旧 `desktop/reader.h`；更新 `README.md` 依赖说明与原生应用功能描述。
  - 关键决策：保持单次 `desktop/start.sh` 启动脚本的零额外构建系统依赖，直接用 Qt6 `moc` + `c++ -std=c++20` 编译。

- [x] 步骤2：实现原生文本/EPUB 数据模型、图片提供器与阅读器外壳 (`desktop/text_reader.h`)
  - 做了：
    - 实现线程安全 `EpubImageStore` 与 `EpubImageProvider`（`image://epub/<docGen>/<key>`），解码并缓存 EPUB base64 书内图片。
    - 实现 `TextBlockModel`（`QAbstractListModel`）：保持与 Web 端 100% 一致的 `block` 序号与 UTF-16 `offset` 定位规则；按需懒渲染并缓存 Qt RichText HTML（支持 EPUB `spans` 粗体/斜体/上下标/颜色/字号缩放/书内链接、Markdown 标题/粗体/斜体/行内代码、下划线与笔记标注、搜索高亮以及 `line-height` 精确百分比）；仅对变更行发射 `dataChanged`。
    - 为 Markdown 块实现 `displayToLocalOffset` 映射，确保在隐藏 `## ` / `**` / `` ` `` 语法符渲染的同时，划词选区仍精确映射回原文 UTF-16 偏移。
    - 实现 `TextBridge`（`Q_OBJECT`）：暴露并持久化 `fontSize`（12–44px）、`lineHeight`、`readingFont`、`readingWidth`、`underlineColor`、`themeMode` 与完整 `ThemePalette`；提供目录（EPUB 优先 `toc` 回退 `chapters`，Markdown 自动提取标题）、章节切换、返回栈、全文搜索（支持跨段匹配）、笔记/划线 CRUD（Web 兼容 JSON 与 `deleted` 墓碑）、10 分钟会话计时 + 2 分钟空闲自动结束 + 550ms 防抖同步 + `/api/last` 更新、阅读历程月历数据与 Markdown 导出。
    - 实现 `NativeTextReader`（`QWidget`）：Web 风格直角极简顶栏 + `QQuickWidget` 画布 + 右侧可折叠 4 面板侧栏（阅读设置[含本机字体与实时主题同步]、搜索、目录、阅读记录[含筛选/编辑/删除/导出 Markdown/7 列月历热力格与当日明细]）。
  - 关键决策：采用懒渲染 `htmlCache_` + 增量 `dataChanged`，确保数千至数万段长文打开瞬间完成且划词/搜索高亮无全量重算。
  - 注意：首次 E2E 运行发现 `applyThemeStyle` QSS 字符串跳过了 `%11` 占位符导致 `QString::arg` 运行时警告，已立即修正为 `%1`–`%11` 连续匹配。

- [x] 步骤3：实现高性能虚拟化 GPU 排版画布 (`desktop/TextCanvas.qml`)
  - 做了：
    - 使用纯标准 `import QtQuick`（带 `pragma ComponentBehavior: Bound`）和 `ListView`（`cacheBuffer: 1200`）实现虚拟化段落渲染，居中复原 Web 纸张阅读栏与左右 `1px` 细边线。
    - 每段支持 `TextEdit`（`readOnly: true`, `selectByMouse: true`, `RichText`）与附带 EPUB 图片展示、书内链接点击跳转；选中文字在选区附近弹出 Web 风格直角浮窗（`做笔记` / `画线` / `删除画线` / `复制`）。
    - 用 `WheelHandler` 实现 `Ctrl + 滚轮` 按 `120` 刻度累计步进 `fontSize`（±2px），并支持 `Ctrl+0`/`Ctrl++`/`Ctrl+-` 及 `PageUp`/`PageDown`/`Space`/`Home`/`End` 键盘翻页。
  - 关键决策：使用独立 `acceptedModifiers: Qt.ControlModifier` 的 `WheelHandler` 处理缩放，不抢占 `TextEdit` 鼠标划词事件。

- [x] 步骤4：在 `desktop/shelf.cpp` 中彻底移除 `WebReaderWidget` 并接入 `NativeTextReader`
  - 做了：
    - 移除 `#include "reader.h"`、`WebReaderWidget`、`prewarmed` 及 `prewarm()`。
    - 将 `NativeTextReader` 接入 `QStackedWidget` 第 1 页，接通 `onCloseRequested`、`onTitleChanged`、`onThemeModeChanged` 双向主题同步，并在 `closeEvent` 中优雅保存当前活跃阅读器状态。

- [x] 步骤5：自测与独立审核准备
  - 做了：
    - 层级 1：`node --test test/*.test.mjs` 103/103 全部通过。
    - 层级 2：`moc` + `c++ -std=c++20 -fPIC -O2 -Wall -Wextra -Werror` 0 错误 0 警告通过；`ldd` 确认无任何 `WebEngine` 动态库链接；`qmllint desktop/TextCanvas.qml` 退出码 0。
    - 层级 3：`QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark` 通过（`warm_within_100ms=20/20`）；用真实书库 EPUB（`纳瓦尔宝典.epub`）与 Markdown 测试用例离屏端到端验证加载、图片解码、虚拟化滚动、字号缩放、目录跳转与返回栈、全文搜索、笔记/划线 CRUD、主题同步、阅读历程月历、Markdown 导出及 `leave()` 退出保存，全部通过且 0 QML 错误、0 崩溃。
