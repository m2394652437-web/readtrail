# 代码审核报告 — work_5（Linux 桌面原生书架画布升级为 Qt Quick GPU 场景图）

- **审核结论**：**通过（Approved）**
- **审核范围**：
  - `desktop/start.sh`
  - `desktop/shelf_bridge.h`
  - `desktop/ShelfCanvas.qml`
  - `desktop/shelf.cpp`
  - `README.md`

---

## 1. 逐项核对结果

### 1.1 构建脚本与依赖说明（`desktop/start.sh`、`README.md`）
- **`pkg-config` 依赖**：已更新为 `Qt6Widgets Qt6Network Qt6WebEngineWidgets Qt6Quick Qt6QuickWidgets`，完整覆盖 Qt Quick 与 `QQuickWidget`。
- **`moc` 查找回退链**：优先取 `$(pkg-config --variable=libexecdir Qt6Core)/moc`，依次回退 `/usr/lib/qt6/moc`、`/usr/libexec/qt6/moc`、`moc-qt6`、`moc`；未找到时向 `stderr` 输出中文提示并退出码 `1`。生成的 `moc_shelf_bridge.cpp` 落在缓存目录 `$build` 内，不污染仓库工作树。
- **缓存失效检测**：完整覆盖 `desktop/shelf.cpp`、`desktop/reader.h`、`desktop/shelf_bridge.h`、`desktop/start.sh`。
- **QML 路径导出**：导出 `READTRAIL_QML="$PWD/desktop/ShelfCanvas.qml"`，并在 C++ `resolveQmlPath()` 中提供环境变量、程序目录、工作目录三级回退。
- **文档同步**：`README.md` 已同步补充 Quick 与 Quick Widgets 开发包依赖说明。

### 1.2 C++ ↔ QML 桥接层（`desktop/shelf_bridge.h`）
- **元对象与属性暴露**：`readtrail::ShelfBridge` 含 `Q_OBJECT`，完整暴露 18 项主题色与明暗属性（统一 `NOTIFY themeChanged`）及 `tiles`、`folderId`、`selectionMode`、`manualSort`、`emptyText`、`startDragDistance`、`benchmarking` 等状态属性。
- **封面本地磁盘缓存与异步落盘**：
  - `diskPath()` 使用正则 `^[\w-]{1,80}$` 严格校验书籍 ID，防止路径穿越。
  - 命中 `~/.cache/readtrail/covers/<id>.jpg` 时直接提供 `file://` URL 给 QML 异步加载；未命中时经 `QNetworkAccessManager` 拉取 `/api/covers/<id>`，在 4 线程 `QThreadPool` 中按 `212×290` 保持纵横比缩放解码并以 `QSaveFile` 原子落盘，回主线程发出 `coverReady(bookId, fileUrl)`。
  - HTTP 404 及解码失败记入 `missing_`，避免重复无效请求。
  - `invalidateCover(id)` 在删书时清理本地磁盘缓存并移除 `missing_` 记录。
- **交互与转场接口**：`requestCover`、`activateTile`、`openContextMenu`、`requestMoveIntoFolder`、`requestReorder`、`canDropIntoFolder`、`goBack`、`setScrollY`、`setDraggingState`、`reportTransitionActive`、`reportBenchmarkFrame` 均为 `Q_INVOKABLE`；转场信号 `startFolderOpen`、`startFolderClose`、`scrollToY`、`cancelDragRequested` 定义完整。
- **线程与生命周期安全**：析构函数置位 `std::atomic<bool> shuttingDown_` 并调用 `workers_.waitForDone()` 等待后台解码任务结束，跨线程回调配合 `QPointer<ShelfBridge>` 防护，无悬垂指针与竞态风险。

### 1.3 GPU 场景图书架画布（`desktop/ShelfCanvas.qml`）
- **模块纯净度**：仅 `import QtQuick`，零 `QtQuick.Controls` / `Qt5Compat` 依赖。
- **响应式网格与比例**：自适应列数、间距与内边距，封面严格保持 `106:145` 比例（`coverHeight: cardWidth * 145.0 / 106.0`），配套平滑滚轮与自绘主题适配滚动条。
- **文件夹 6 层堆叠与扇形展开**：
  - 最多 6 层按确定性 `lean` 倾角堆叠；空文件夹通过 `Canvas` 绘制虚线圆角框。
  - 悬停时 `Math.min(pileCard.layerIdx, 4) * 20ms` 错峰、`220ms OutCubic` 展开至 `spread * 0.18 * cardWidth` 与 `lean + spread * 13deg`。
  - 拖拽目标展开至 `spread * 0.30 * cardWidth` 与 `lean + spread * 19deg`，并叠加 accent 边框、半透明高亮与「移入此文件夹」徽标。
- **打开文件夹动效**：`Math.min(itemGridIndex, 12) * 30ms` 错峰、`450ms`、`Easing.BezierSpline` `[0.2, 0.8, 0.2, 1.0, 1.0, 1.0]`，顶部卡片 `z: 1000 - itemGridIndex` 居上，书名 `titleFade` 同步淡入。
- **返回上级动效**：`captureVisibleItems()` 捕获可见卡片后在 `closeOverlay` 上按逆序 `Math.min(count - 1 - j, 12) * 24ms` 错峰、`300ms`、`Easing.BezierSpline` `[0.4, 0.0, 0.6, 1.0, 1.0, 1.0]` 收拢飞回目标书堆并在末尾 45ms 渐隐。
- **FLIP 重排滑动**：同文件夹下 `syncTilesFromBridge()` 就地 diff 更新 `tileModel` 的 `gridIndex` 以保留 delegate，`Behavior on x/y` 启用 `220ms Easing.OutCubic`；切换文件夹及窗口缩放时自动禁用以避免错位滑动。
- **封面淡入**：`Image { asynchronous: true; mipmap: true; fillMode: Image.PreserveAspectCrop }` 在 `Image.Ready` 时 `120ms OutQuad` 淡入。
- **批量选择、拖拽整理、右键与后退键**：批量选择高亮与勾选徽标、拖拽半透明预览/边缘自动滚动/文件夹移入/手动排序垂直插入线、右键原生菜单及鼠标后退键均实现完整且逻辑自洽。

### 1.4 主窗口接入与既有功能保留（`desktop/shelf.cpp`）
- **`QQuickWidget` 接入**：正确设置 `SizeRootObjectToView`、`setClearColor`、`bridge` 上下文属性，并在 `QQuickWidget::Error` 时向 `stderr` 打印详细 `QQmlError`。
- **100% 既有功能核对**：
  - 单窗口 `QStackedWidget` + `WebReaderWidget` 阅读页切换与 300ms 后台预热：保留完整。
  - `closeEvent` 关窗前调用 `reader->leave(...)` 优雅保存：保留完整。
  - 浅色 / 深色 / 跟随系统主题实时同步（QSS + `ShelfBridge` + `QQuickWidget::setClearColor` + `WebReaderWidget`）：保留完整。
  - 排序 B（手动/按名称/最近阅读，按文件夹持久化）、批量管理 C（全选/计数/移动/删除/`Esc`）、拖拽 D（移入校验与手动排序持久化 `/api/shelf`）、文件夹树 E（`QTreeWidget` 弹层导航）：保留完整。
  - 导入文档/导入文件夹、手机连接二维码、单个与批量删书时调用 `view.invalidateCover(id)` 清理本地封面缓存、`--benchmark` 基准模式：保留完整。

---

## 2. 三级验证实测结果

| 验证层级 | 命令 | 结果 |
| --- | --- | --- |
| 层级 1（单元测试） | `node --test test/*.test.mjs` | **通过**：103/103 全部通过，0 失败 |
| 层级 2（集成编译 + QML 静态检查） | `moc` + `c++ -std=c++20 -fPIC -O2 -Wall -Wextra`；`qmllint desktop/ShelfCanvas.qml` | **通过**：C++ 0 错误 0 警告；`qmllint` 退出码 0（0 语法错误） |
| 层级 3（端到端离屏基准） | `QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark` | **通过**：退出码 0，`folder_id=4071663287-678181971-4113525500-947119289`，`cards=41`，`viewport=1054x543`，`warm_within_100ms=20/20`，无任何 QML 运行时警告或错误 |

---

## 3. 非阻塞优化建议（可选后续改进）

1. **拖拽空文件夹时的悬浮预览**：`desktop/ShelfCanvas.qml` 第 1130–1156 行的拖拽预览中，非空文件夹会渲染堆叠封面，而空文件夹（`pile.length === 0`）目前仅显示标题文字。后续可补充一个虚线边框占位，与书架上的空文件夹样式保持一致。
2. **`qmllint` 风格清理**：当前 `qmllint` 退出码为 0（无语法/运行错误），但输出了若干 `block-scope-var-declaration` 与 `unqualified` 风格提示；后续可将函数内 `var` 逐步替换为 `let`/`const`，并考虑为 `ShelfCanvas.qml` 声明 `pragma ComponentBehavior: Bound` 与显式 `required property` 以获得零风格告警。
