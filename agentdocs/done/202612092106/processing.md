# 目的
将 Linux 桌面原生书架画布从 CPU `QPainter`（`ShelfView`）升级为 GPU 硬件加速的 `Qt Quick (QML + Scene Graph)`（通过 `QQuickWidget` 嵌入主窗口），精确复刻网页版全套书架动效，并 100% 保留现有功能（单窗口 `WebReaderWidget` 与静默预热、关窗优雅保存、主题同步、排序 B、批量管理 C、拖拽整理 D、文件夹树 E、导入文件/文件夹、手机连接、删除清理封面缓存、`--benchmark`）。

## 总体计划
通过 5 个步骤完成构建脚本升级、C++ ↔ QML 桥接层、GPU 场景图 QML 画布、主窗口接入及分级验证与独立审核。

- [x] 步骤1：更新构建脚本 (`desktop/start.sh`) 与依赖说明 (`README.md`)
  - 做了:
    - 更新 `desktop/start.sh` 的 `pkg-config` 依赖为 `Qt6Widgets Qt6Network Qt6WebEngineWidgets Qt6Quick Qt6QuickWidgets`。
    - 增加 Qt 6 `moc` 自动定位逻辑（优先 `$(pkg-config --variable=libexecdir Qt6Core)/moc`，依次回退 `/usr/lib/qt6/moc`、`/usr/libexec/qt6/moc`、`moc-qt6`、`moc`），将 `desktop/shelf_bridge.h` 编译为 `$build/moc_shelf_bridge.cpp` 并与 `desktop/shelf.cpp` 一起编译。
    - 缓存失效检测覆盖 `desktop/shelf.cpp`、`desktop/reader.h`、`desktop/shelf_bridge.h`、`desktop/start.sh`。
    - 导出 `READTRAIL_QML="$PWD/desktop/ShelfCanvas.qml"` 供原生程序定位 QML 文件。
    - 更新 `README.md` 的 Linux 原生应用依赖说明，补充 Quick 与 Quick Widgets 开发包。
  - 关键决策:
    - 使用 `$build/moc_shelf_bridge.cpp` 放在构建缓存目录内，保持代码仓库干净无生成物污染。

- [x] 步骤2：实现 C++ ↔ QML 桥接层 (`desktop/shelf_bridge.h`)
  - 做了:
    - 定义 `readtrail::ThemePalette` 与 `readtrail::themePalette(bool dark)`，供 C++ 与 QML 共享同一套浅色/深色主题调色板。
    - 定义 `readtrail::ShelfBridge`（`Q_OBJECT`），暴露主题色属性、`tiles` 列表、`folderId`、`selectionMode`、`manualSort`、`emptyText`、`startDragDistance`、`benchmarking`。
    - 实现本地磁盘封面缓存（`~/.cache/readtrail/covers/<id>.jpg`）：命中时直接返回 `file://` URL 给 QML `Image { asynchronous: true }`；未命中时通过 `QNetworkAccessManager` 拉取 `/api/covers/<id>`，在 4 线程 `QThreadPool` 中缩放到 `212×290` 并用 `QSaveFile` 原子落盘后发出 `coverReady(bookId, fileUrl)` 信号；提供 `invalidateCover(id)` 在删书时清理磁盘缓存。
    - 暴露 `Q_INVOKABLE` 交互方法：`activateTile`、`openContextMenu`、`requestMoveIntoFolder`、`requestReorder`、`canDropIntoFolder`、`goBack`、`setScrollY`、`setDraggingState`、`reportTransitionActive`、`reportBenchmarkFrame`，以及 `startFolderOpen` / `startFolderClose` / `scrollToY` / `cancelDragRequested` 信号。
  - 关键决策:
    - 析构函数通过 `shuttingDown_` 原子标志 + `workers_.waitForDone()` + `QPointer<ShelfBridge>` 确保后台封面解码线程安全退出、无悬垂回调。

- [x] 步骤3：实现 GPU 场景图书架画布 (`desktop/ShelfCanvas.qml`)
  - 做了:
    - 仅使用标准 `import QtQuick`（零额外 QML 模块依赖），实现自适应多列网格布局（封面比例 `106:145`）、平滑滚轮滚动与自绘主题适配垂直滚动条。
    - 实现文件夹最多 6 层堆叠卡片（FNV-1a 确定性倾角 `lean`），悬停时按 `Math.min(layerIdx, 4) * 20ms` 错峰扇形散开（`spread * 18%` 位移 + `lean + spread * 13deg`）；作为拖拽目标时散开到 `spread * 30%` / `19deg` 并显示高亮边框与「移入此文件夹」徽标。
    - 实现打开文件夹错峰摊开动画：`Math.min(index, 12) * 30ms` 延迟、`450ms`、`Easing.BezierSpline` `[0.2, 0.8, 0.2, 1.0, 1.0, 1.0]`，顶部卡片 `z` 更高，书名同步淡入。
    - 实现返回上级逆序错峰收拢动画：`captureVisibleItems()` 捕获可见项并在覆盖层上按 `Math.min(count - 1 - index, 12) * 24ms` 延迟、`300ms`、`Easing.BezierSpline` `[0.4, 0.0, 0.6, 1.0, 1.0, 1.0]` 飞回目标书堆并渐隐。
    - 通过同文件夹 `ListModel` 就地 diff 更新 `gridIndex` 保留既有 delegate，使 FLIP 重排/切换排序的 `220ms Easing.OutCubic` 位移过渡真实生效，并在文件夹切换/窗口缩放时自动关闭避免冲突。
    - 实现封面 `Image { asynchronous: true; mipmap: true; fillMode: Image.PreserveAspectCrop }` 加载完成 `120ms` 淡入、批量选择高亮与勾选圆徽标、拖拽半透明预览/边缘自动滚动/手动排序垂直插入线、右键原生菜单与鼠标后退键返回。
  - 关键决策:
    - 使用统一视口 `MouseArea` 处理点击、长按拖拽、悬停、右键、后退键与滚轮，避免多 delegate 指针抢占冲突。

- [x] 步骤4：在 `desktop/shelf.cpp` 中接入 `QQuickWidget` 并保留全部现有功能
  - 做了:
    - 用 `ShelfCanvas`（内嵌 `QQuickWidget` + `readtrail::ShelfBridge`）替换原 CPU `QPainter` `ShelfView`，加载 QML 后检查 `QQuickWidget::Error` 并输出错误到 `stderr`。
    - 完整保留 `Window` 的全部既有功能：单窗口 `QStackedWidget` + `WebReaderWidget` 后台预热与关窗优雅保存、浅色/深色/跟随系统主题同步（含 `QQuickWidget::setClearColor`）、排序切换与持久化、批量管理、拖拽移入与手动重排、文件夹树弹层、导入文件/文件夹、手机连接二维码、`--benchmark`。
    - 在单个删除（`deleteTile`）与批量删除（`deleteNextSelected`）书籍成功时调用 `view.invalidateCover(id)` 同步清理本地封面磁盘缓存。
  - 关键决策:
    - 保留原 `Library` 数据模型与排序/书堆计算逻辑，确保与网页版及服务端 `/api/shelf` 布局协议完全一致。

- [x] 步骤5：测试、编译与独立代码审核
  - 做了:
    - 层级 1：`node --test test/*.test.mjs` 全部通过（103/103）。
    - 层级 2：`moc` + `c++ -std=c++20 -fPIC -O2 -Wall -Wextra` 0 错误 0 警告编译通过；`qmllint` 0 语法错误。
    - 层级 3：`QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark` 运行通过（`cards=41`，22 次冷/热进出无任何 QML 运行时警告或错误，`warm_within_100ms=20/20`）。
    - 启动独立 `self` 审核子 agent 按 `./agentprompts/REVIEW.md` 进行审核并将结论写入 `./agentdocs/working/work_5/review.md`。
  - 关键决策:
    - 在真实离屏环境完整运行 `--benchmark` 验证 QML 加载、动画调度与退出码。
