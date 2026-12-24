# 目的
将 Linux 桌面原生书架的画布从 CPU 绘制的 `QPainter`（`ShelfView`）升级为 **GPU 硬件加速的 `Qt Quick (QML + Scene Graph)`**（通过 `QQuickWidget` 嵌入主窗口），在保持 100% 现有功能不回退的前提下，获得更流畅的 GPU 合成帧率并精确复刻网页版全套书架动效：
1. 打开文件夹：错峰 `30ms`、`450ms` `cubic-bezier(.2, .8, .2, 1)` 从书堆依次摊开（顶部卡片在最上层，书名淡入）；
2. 返回上级：逆序错峰 `24ms`、`300ms` `cubic-bezier(.4, 0, .6, 1)` 收拢飞回目标文件夹书堆；
3. 悬停文件夹：书堆封面错峰 `20ms` 扇形微微散开；
4. 拖拽排序 / 切换排序：卡片 `220ms` FLIP 平滑滑动到位；
5. 封面加载：结合本地磁盘缓存异步解码并 `120ms` 平滑淡入。

## Assets
- 历史工作档案文件夹: `./agentdocs/`
- 已归档的记录: `./agentdocs/done/`
- 放置正在进行的工作的记录: `./agentdocs/working/`
- 当前任务工作树: `./agentdocs/working/work_5`

## 总体计划
新增 `desktop/shelf_bridge.h`（`QObject` 桥接模型与封面磁盘缓存通知）和 `desktop/ShelfCanvas.qml`（GPU 场景图书架画布与完整动效），在 `desktop/start.sh` 中集成 `Qt6Quick` / `Qt6QuickWidgets` 与 `moc` 编译步骤，在 `desktop/shelf.cpp` 中用 `QQuickWidget` 替换原有 CPU `ShelfView` 画布，并保留所有现有功能（单窗口 `WebReaderWidget`、主题同步、排序 B、批量管理 C、拖拽整理 D、文件夹树 E、手机连接、`--benchmark`）。

### 步骤1：更新构建脚本 (`desktop/start.sh`) 支持 Qt Quick 与 moc
- 在 `desktop/start.sh` 中：
  - `pkg-config` 依赖更新为 `Qt6Widgets Qt6Network Qt6WebEngineWidgets Qt6Quick Qt6QuickWidgets`。
  - 通过 `pkg-config --variable=libexecdir Qt6Core` 定位 Qt 6 的 `moc`（回退 `/usr/lib/qt6/moc`、`moc-qt6`、`moc`），对 `desktop/shelf_bridge.h` 生成 `$build/moc_shelf_bridge.cpp` 并与 `desktop/shelf.cpp` 一同编译。
  - 编译缓存检查覆盖 `desktop/shelf.cpp`、`desktop/reader.h`、`desktop/shelf_bridge.h`、`desktop/start.sh`。
  - 导出 `READTRAIL_QML="$PWD/desktop/ShelfCanvas.qml"` 供原生二进制可靠定位 QML 文件。

### 步骤2：实现 C++ ↔ QML 桥接层 (`desktop/shelf_bridge.h`)
- 定义 `readtrail::ShelfBridge`（继承 `QObject`，含 `Q_OBJECT`）：
  - 暴露完整主题属性（`bg`, `paper`, `surface`, `surface2`, `line`, `lineStrong`, `ink`, `ink2`, `ink3`, `accent`, `accentInk`, `onAccent`, `isDark`）与 `themeChanged()` 信号。
  - 暴露书架视图状态属性：`tiles`（`QVariantList`，每项含 `key`, `id`, `title`, `folder`, `selected`, `coverUrl`, `pileCovers`, `lean`, `index`）、`folderId`、`selectionMode`、`manualSort`、`emptyText`。
  - 封面按需加载：命中 `~/.cache/readtrail/covers/<id>.jpg` 时直接提供 `file://` URL 给 QML `Image { asynchronous: true }` 进行异步 GPU 纹理上传；未命中时请求 `/api/covers/<id>` 缩放落盘后发出 `coverReady(id, fileUrl)` 信号，触发 QML 对应封面 `120ms` 淡入。
  - 暴露 `Q_INVOKABLE` 交互方法：`activateTile(key, x, y, w, h)`、`openContextMenu(key, globalX, globalY)`、`requestMoveIntoFolder(dragKey, targetFolderId)`、`requestReorder(fromIndex, toIndex)`、`canDropIntoFolder(dragKey, targetFolderId)`、`goBack()`、`reportBenchmarkFrame(...)`（供 `--benchmark` 记录帧指标）。
  - 暴露转场指令信号：`startFolderOpen(sourceX, sourceY, sourceW, sourceH, pileCount)`、`startFolderClose(targetKey, leavingItems)`，用于驱动 QML GPU 错峰飞出/收拢动画。

### 步骤3：实现 GPU 场景图书架画布 (`desktop/ShelfCanvas.qml`)
- 仅使用标准 `QtQuick`（2.15/6.x 内置元素，避免依赖额外不稳定的外部 QML 模块，保证跨桌面环境稳定）：
  - 响应式多列网格布局（与原书架一致的自适应列数、封面比例 `106:145`、间距与内边距），支持平滑滚轮滚动与滚动条。
  - **文件夹堆叠卡片**：最多 6 层封面，按 `lean` 确定性倾斜；鼠标悬停时每层封面按 `spread * 18%` 位移与 `lean + spread * 13deg` 倾斜、错峰 `20ms` 扇形散开；作为拖拽移入目标时进一步散开到 `spread * 30%` / `19deg` 并高亮边框与「移入此文件夹」徽标。
  - **打开文件夹动效**：新视图卡片从文件夹源位置（`sourceX, sourceY, sourceW, sourceH`）以初始堆叠倾角按 `Math.min(index, 12) * 30ms` 错峰、`450ms` `Easing.BezierSpline`（控制点 `(0.2, 0.8, 0.2, 1.0)`）飞到网格目标位，书名同步淡入，顶部卡片 `z` 更高。
  - **返回上级动效**：离开的可见卡片浮在覆盖层上，按逆序 `Math.min(count - 1 - index, 12) * 24ms` 错峰、`300ms` `Easing.BezierSpline`（`(0.4, 0.0, 0.6, 1.0)`）飞回目标文件夹书堆并渐隐。
  - **FLIP 重排滑动**：普通状态下（非打开文件夹动画中）卡片位置 `x`/`y` 启用 `220ms` `Easing.OutCubic` 过渡，排序切换或拖拽重排时丝滑滑动到位。
  - **封面淡入**：封面 `Image { asynchronous: true; mipmap: true; fillMode: Image.PreserveAspectCrop }` 状态变为 `Image.Ready` 时 `120ms` `opacity: 0 → 1` 平滑淡入。
  - **批量选择模式**：文档卡片显示主题适配的选中边框与右上角勾选圆徽标；点击文档切换勾选，点击文件夹正常进入。
  - **拖拽整理**：长按拖动超过系统阈值启动拖拽，半透明跟随预览卡片、边缘自动滚动、文件夹中心悬停移入、手动排序下边缘垂直插入线重排。
  - **右键与后退键**：右键卡片触发原生上下文菜单；鼠标后退键触发 `goBack()`。

### 步骤4：在 `desktop/shelf.cpp` 中接入 `QQuickWidget` 并完整保留所有既有功能
- 用 `QQuickWidget`（承载 `ShelfCanvas.qml` 与 `ShelfBridge`）替换原有的 `ShelfView` CPU 画布。
- 完整保留并接通：
  - 单窗口 `QStackedWidget`（书架页 / 后台预热 `WebReaderWidget` 阅读页）及关闭前优雅保存；
  - 浅色 / 深色 / 跟随系统主题实时同步（同步更新 QSS、`ShelfBridge` 主题属性、`QQuickWidget::setClearColor`、`WebReaderWidget` 背景色）；
  - 排序切换（手动 / 按名称 / 最近阅读，按文件夹持久化）、批量管理（全选 / 计数 / 批量移动 / 批量删除 / `Esc` 退出）、拖拽移入与手动重排（持久化 `/api/shelf`）、文件夹树弹层导航、手机连接二维码、导入文件/文件夹、删除书籍时同步清理封面缓存；
  - `--benchmark` 模式：在离屏/真实环境下对 QML 书架执行文件夹进出基准测量并输出 `warm_within_100ms=N/20`。

### 步骤5：测试、编译与独立代码审核
- 层级 1：`node --test test/*.test.mjs` 全部通过（103/103）。
- 层级 2：`./desktop/start.sh` 的 `moc` + `c++ -std=c++20 -fPIC -O2 -Wall -Wextra` 0 错误 0 警告编译通过；QML 语法检查无错误无警告。
- 层级 3：`QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark` 运行通过且无 QML 运行时错误；验证开书与封面加载链路正常。
