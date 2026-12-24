# `work_9` 独立代码审核报告

## 审核结论

**通过**（所有必需的层级 1 / 层级 2 / 层级 3 验证均已独立复测通过；未发现阻塞性缺陷、内存/线程安全问题或数据兼容性问题；文末附若干非阻塞的细节优化建议）。

---

## 1. 变更核对与计划符合度（对照 `plan.md` 步骤 1–5）

| 计划步骤 | 涉及文件 | 审核核对结果 |
| --- | --- | --- |
| 步骤 1：更新构建脚本与依赖说明 | `desktop/start.sh`、`README.md` | **符合**。`pkg-config` 已彻底移除 `Qt6WebEngineWidgets`，仅保留 `Qt6Widgets Qt6Network Qt6Quick Qt6QuickWidgets Qt6Pdf`；对 `shelf_bridge.h`、`pdf_reader.h`、`text_reader.h` 分别执行 `moc` 并编译链接；缓存时间戳检查覆盖 5 个源文件；导出 `READTRAIL_TEXT_QML`；`README.md` 已同步更新。 |
| 步骤 2：原生数据模型、图片提供器与阅读器外壳 | `desktop/text_reader.h` | **符合**。完整实现了 `EpubImageStore`、`EpubImageProvider`、`TextBlockModel`、`TextBridge`、`NativeTextReader`；支持设置持久化、主题联动、EPUB/MD 目录、返回栈、全文搜索（含跨段）、笔记/划线 CRUD 与 `deleted` 墓碑、10 分钟会话计时 + 2 分钟空闲结束 + 550ms 防抖同步、阅读历程月历、Markdown 导出及 4 面板可折叠侧栏。 |
| 步骤 3：GPU 虚拟化排版画布 | `desktop/TextCanvas.qml` | **符合**。纯标准 `import QtQuick`（带 `pragma ComponentBehavior: Bound`）+ `ListView`（`cacheBuffer: 1200`）实现虚拟化渲染；居中纸张栏 + 左右 1px 边线；`TextEdit` 富文本展示与划词直角浮窗；独立 `WheelHandler` 实现 `Ctrl + 滚轮` 按 120 刻度累计步进 `fontSize`（±2px）及键盘翻页/缩放快捷键。 |
| 步骤 4：`desktop/shelf.cpp` 集成与清理 | `desktop/shelf.cpp`、删除 `desktop/reader.h` | **符合**。旧 `desktop/reader.h` 已删除；`#include "reader.h"`、`WebReaderWidget`、`prewarm()` 已彻底移除；`QStackedWidget` 三页结构清晰；`onThemeModeChanged` 双向主题同步与 `closeEvent` 优雅退出保存逻辑正确。 |
| 步骤 5：层级 1/2/3 验证 | 见下方第 3 节 | **全部独立复测通过**。 |

---

## 2. 代码审查（安全、并发、边界与兼容性）

### 2.1 内存与线程安全
- `EpubImageStore` 使用 `QMutex` 保护 `generation_`、`images_`、`sizes_`，`get()` 在锁内返回隐式共享的 `QImage` 副本，`EpubImageProvider::requestImage()` 在 Qt Quick 异步图片加载线程中仅缩放本地副本，无数据竞争。
- `imageStore_` 通过 `std::shared_ptr<EpubImageStore>` 在 `NativeTextReader`、`TextBridge` 与 `QQmlEngine` 拥有的 `EpubImageProvider` 之间共享，析构顺序安全。
- 网络请求回调均通过 `openToken_` 校验代际，且 `activeDownload_` 使用 `QPointer<QNetworkReply>` 管理，避免快速切换书籍导致的悬垂指针或旧响应覆盖新文档。

### 2.2 与 Web `/api/records/<id>` 及 `/api/last` 数据结构兼容性
对照 `src/sync.ts` 与 `library.mjs` 核验：
- `record` 字段：`position` (`{block, offset, chapter?}`)、`positionAt` (UTC ISO8601 ms)、`sessions` (`[{start, end: string|null, from, to}]`)、`notes` (`[{id, updated, text, at, excerpt?, underline?}]`)、`deleted` (`string[]`)，与 Web 端 `normalizeRecord` / `mergeRecord` 100% 兼容。
- 首次打开拉取记录时向 `POST /api/records/<id>` 提交 `emptyRecord()`（`positionAt` 为 `1970-01-01T00:00:00.000Z`），与 `mergeRecord` 及 `pdf_reader.h` 约定一致，不会覆盖服务端已有记录。
- `PUT /api/last` 提交 `{id, at}` 与 `library.mjs` 完全一致。
- EPUB `spans` 渲染与 `src/epub.ts`（`color`/`scale` 仅挂在 `tag: "span"`，语义标签为独立 span）一致。

### 2.3 非阻塞优化建议（可在后续迭代中处理）
1. **EPUB 脚注弹窗的段落定位**（`desktop/text_reader.h:1074`、`desktop/TextCanvas.qml:200`）：
   - `TextBridge::activateLink(href)` 仅在 `currentBlock_`（视口顶部段落）的 `spans` 中查找 `sp.note`。若用户点击视口中下部段落的脚注链接，将错过脚注弹窗并直接跳转。建议传入 `blockDelegate.blockIndex` 在被点击段落中匹配 `sp.note`。
2. **富文本连续空白字符的偏移保真**（`desktop/text_reader.h:724`）：
   - `renderBlockHtml()` 生成的 `<p style="line-height:%1%;margin:0;">` 未声明 `white-space:pre-wrap;`。若 TXT/EPUB 原文含前导空格或连续多空格，Qt RichText 会折叠空白，可能导致 `selectionStart`/`selectionEnd` 与原文 UTF-16 偏移产生偏差。建议增加 `white-space:pre-wrap;`。
3. **划词后键盘翻页键冒泡**（`desktop/TextCanvas.qml:174, 420`）：
   - 用户点击或划选某段 `TextEdit` 后，键盘焦点会落在该 `TextEdit` 上；`PageUp`/`PageDown`/`Home`/`End` 可能被 `TextEdit` 自身光标导航消费而无法触发 `root.Keys.onPressed`。建议在 `editor` 内将翻页键转发给 `root.scrollByPage(...)`。
4. **会话列表时区、在途同步覆盖与防重入**（`desktop/text_reader.h:1376, 2020, 2948`）：
   - `refreshCalendarUi()` 中 `sessionsList_` 直接截取 UTC 字符串 `start.mid(11, 5)`，与上方按本地时区统计的月历存在时区展示差异，建议转为本地时间；
   - `flushRecordSync()` 收到响应后若此时 `dirtyRecord_ == true`（请求在途期间又有新操作），直接赋值 `record_ = merged` 有极小概率覆盖新本地改动；
   - `leave()` 可增加 `if (leaveCallback_) return;` 防止快速双击顶栏「阅迹」按钮重复触发关闭回调。
5. **编辑笔记空文本校验**（`desktop/text_reader.h:3000`）：
   - `openEditNoteDialog()` 未像 `openNoteEditorDialog()` 一样忽略空内容，若用户清空文本并保存，笔记条目会保留在侧栏但正文不再高亮。

---

## 3. 独立验证结果（层级 1 / 2 / 3）

### 层级 1：单元测试
- 命令：`node --test test/*.test.mjs`
- 结果：**PASS**（`tests 103, pass 103, fail 0`，耗时 ~1.29s）。

### 层级 2：集成编译、依赖与 QML 静态检查
- `moc` + 严格编译：
  ```sh
  /usr/lib/qt6/moc desktop/shelf_bridge.h -o /tmp/review_work9_build/moc_shelf_bridge.cpp
  /usr/lib/qt6/moc desktop/pdf_reader.h -o /tmp/review_work9_build/moc_pdf_reader.cpp
  /usr/lib/qt6/moc desktop/text_reader.h -o /tmp/review_work9_build/moc_text_reader.cpp
  c++ -std=c++20 -fPIC -O2 -Wall -Wextra -Werror desktop/shelf.cpp ... $(pkg-config --cflags --libs Qt6Widgets Qt6Network Qt6Quick Qt6QuickWidgets Qt6Pdf)
  ```
  - 结果：**PASS**（0 错误、0 警告）。
- 动态库检查：`ldd /tmp/review_work9_build/readtrail-shelf | grep -i webengine`
  - 结果：**PASS**（无任何 `WebEngine` 动态库依赖）。
- QML 检查：`/usr/lib/qt6/bin/qmllint desktop/TextCanvas.qml`
  - 结果：**PASS**（退出码 0；仅有上下文属性 `textBridge` 及 1 处 `modelData.url` 的常规 `[unqualified]` 提示，无错误）。

### 层级 3：端到端验证（离屏）
1. **桌面书架离屏基准测试**：
   - 命令：`QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark`
   - 结果：**PASS**（退出码 0，`folder_id=4071663287-678181971-4113525500-947119289 cards=41 viewport=1054x543`，`warm_within_100ms=20/20`）。
2. **真实 EPUB（`纳瓦尔宝典.epub`）+ Markdown 原生阅读器端到端测试**：
   - 使用独立测试程序实例化 `readtrail::NativeTextReader`（`QT_QPA_PLATFORM=offscreen`），加载真实书库文件 `data/books/epub-2b949cea6290bfb17493f6e2025e3f5f6f613eb57e2d6b1a347a08d9b82d0191.json`（1607 段、63 条目录、16 张内嵌图片）及 Markdown 测试文档。
   - 验证项：
     - `TextCanvas.qml` 加载 `Ready` 且 0 QML 错误；
     - 书内图片解码（`docGeneration > 0`）、虚拟化滚动与进度更新（`reportVisibleBlock(42)`）；
     - 字号缩放与重置（`20 -> 24 -> 20`）；
     - 目录章节跳转、上/下一章状态与返回栈（`jumpToChapter(10)` -> `goBack()`）；
     - 全文搜索（`"财富"`）与命中高亮（`HasHighlightRole == true`）；
     - 划线与笔记完整 CRUD（`addUnderline`、`hasUnderlineInSelection`、`addNote`、`editNote`、`deleteNote`、`removeUnderlineInSelection` 及 `deleted` 墓碑写入）；
     - 主题切换与 `onThemeModeChanged` 双向同步；
     - 阅读历程月历统计（注入 25 分钟会话，`level >= 2`）；
     - 导出 Markdown 内容结构；
     - Markdown 标题目录提取与 `displayToLocalOffset` 语法符偏移映射；
     - `leave()` 退出回调正常完成且全程 0 崩溃、0 QML 错误。
   - 结果：**PASS**（退出码 0，`E2E_ALL_PASSED`）。
