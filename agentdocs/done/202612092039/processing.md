# 目的
阶段 2：在 Linux 原生书架（`desktop/shelf.cpp`）补齐与 Web 书架的核心交互差距（排序切换 B、批量管理 C、拖拽整理 D、文件夹树导航 E），并落实阶段 1 审核报告中的 3 项非阻塞小优化，同时保证 `--benchmark` 性能不退化。

## 总体计划
通过新增零破坏性的 `GET /api/recent` 接口提供最近阅读时间，在 `desktop/shelf.cpp` 的 `Library`、`ShelfView` 和 `Window` 中分层实现排序、多选批量栏、自绘拖拽重排/拖入文件夹与文件夹树弹层，全部配色复用阶段 1 的浅色/深色主题调色板，不增加外部依赖。

- [x] 步骤1：服务端最近阅读时间接口（`library.mjs`）与单元测试
  - 做了:
    - 在 `library.mjs` 新增 `GET /api/recent`，遍历未删除书籍对应的 `records/<id>.json`，提取非空 `positionAt` 字段，返回 `{ recent: { [id]: positionAt } }`；非 GET 请求返回 405。未修改 `GET /api/library` 响应结构。
    - 在 `test/library.test.mjs` 新增 `recent returns positionAt for active books and excludes deleted books` 测试，覆盖空库、405 方法检查、有阅读记录的书及删除书籍过滤。
  - 关键决策:
    - 读取单本 `records/<id>.json` 时捕获异常，避免单份损坏记录阻塞整个 `/api/recent` 响应。

- [x] 步骤2：原生书架排序切换（需求 B）
  - 做了:
    - 在 `Window::refresh()` 中并行拉取 `/api/library`、`/api/shelf` 与 `/api/recent`（`/api/recent` 标记为非必需，失败时降级为空映射）。
    - 在 `Library` 中新增 `SortMode`（`Manual` / `Name` / `Recent`），支持 `QCollator(zh-CN, numeric)` 自然排序与按子树最新 `positionAt` 降序（无记录按名称兜底）；排序模式按文件夹 ID 持久化到 `QSettings("readtrail", "desktop")`。
    - 在「⋯」菜单新增「排序」子菜单（`QActionGroup` 单选：手动排序 / 按名称 / 最近阅读），切换文件夹时自动同步勾选状态；从阅读页返回书架时 `returnToShelf()` 调用 `refresh()` 同步刷新 `/api/recent` 并重排。
  - 关键决策:
    - `Library::load` 中复用单个 `QSettings` 实例批量读取各文件夹排序模式，并缓存到 `Library::sortModes`，避免在鼠标事件或高频绘制中产生磁盘 IO。

- [x] 步骤3：原生书架批量管理（需求 C）
  - 做了:
    - 在「⋯」菜单新增「选择文档」动作，顶部工具栏新增批量操作栏 `selectionBar`（全选当前视图/取消全选、已选数量、移动所选、删除所选、完成），按 `Esc` 优先退出拖拽/选择模式再返回上一级。
    - 在 `ShelfView` 中支持选择模式：仅允许勾选文档卡片，点击文件夹照常进入并清空已选集合；在 `paintTile` 中为选中文档绘制主题适配的高亮边框、半透明着色与右上角勾选徽标，未选文档绘制空心圆圈提示。
    - 实现「移动所选」（通过 `/api/shelf` 一次性提交所有选中文档的 `placements` 更新）与「删除所选」（二次确认后串行调用 `DELETE /api/books/<id>`，汇总成功/失败数量后刷新并退出选择模式）。

- [x] 步骤4：原生书架拖拽整理（需求 D）
  - 做了:
    - 在 `ShelfView` 中实现 `mousePressEvent` / `mouseMoveEvent` / `mouseReleaseEvent` 拖拽流程，超过 `QApplication::startDragDistance()` 时进入拖拽状态（选择模式与文件夹转场期间禁用）。
    - 绘制跟随鼠标的半透明卡片预览与淡出原卡片；悬停文件夹中心区域（20%–80%）时高亮边框并显示「移入此文件夹」提示（带自身及子孙防循环校验与同名冲突校验）；手动排序模式下悬停卡片边缘或卡片间隙时绘制垂直插入线，松手后通过 `/api/shelf` 的 `orders[folderId]`（根目录 key 为 `""`）持久化，格式与 Web 端 `src/shelf.ts` / `src/shelf-sync.ts` 完全一致。
    - 新增 `dragScrollTimer`（16ms）实现靠近视口上下边缘 48px 区域时平滑自动滚动。

- [x] 步骤5：文件夹树导航（需求 E）与阶段 1 审核小优化
  - 做了:
    - 将顶部书架标题改为扁平可点击按钮 `titleButton`（显示当前标题 + `▾`），点击后弹出 `QMenu` + `QWidgetAction` + `QTreeWidget` 文件夹树，根节点为「书架根目录」，递归展开所有嵌套文件夹并高亮当前文件夹，点击任意节点调用 `ShelfView::navigateToFolder()` 跨级跳转并重建完整祖先导航栈。
    - 落实阶段 1 审核报告的 3 项小优化：
      1. `src/main.ts`：在 `desktopLaunch` 启动路径中使用 `try { ... } finally { readerPlatform.desktopReady() }` 兜底。
      2. `desktop/reader.h`：新增 `ExternalLinkPopupPage` 在 `acceptNavigationRequest` 中拦截 `window.open()` 外链并用 `QDesktopServices::openUrl` 打开后销毁自身。
      3. `desktop/reader.h`：新增 `effectivePort()` 与 `normalizedOrigin()` 规范化 `expectedOrigin`（处理默认端口 `80`/`443` 及 IPv6）。

- [x] 步骤6：测试与验收
  - 做了:
    - `node --test test/*.test.mjs`：102/102 通过（含新增 `/api/recent` 测试）。
    - `c++ -std=c++20 -fPIC -O2 -Wall -Wextra desktop/shelf.cpp ...`：0 错误 0 警告编译通过。
    - `QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark`：通过，`folder_id=4071663287-678181971-4113525500-947119289 cards=41`，`warm_within_100ms=20/20`。
