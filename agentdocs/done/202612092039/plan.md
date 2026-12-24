# 目的
阶段 2：在 Linux 原生书架（`desktop/shelf.cpp`）补齐与 Web 书架的核心交互差距：
- **B. 排序切换**（手动排序 / 按名称 / 最近阅读）
- **C. 批量管理**（多选 / 全选当前视图 / 批量移动 / 批量删除）
- **D. 拖拽整理**（手动排序下拖拽重排 + 拖拽移入文件夹）
- **E. 文件夹树导航**（点击书架标题展开文件夹树跨级跳转）
同时顺手完成阶段 1 审核报告的 3 项非阻塞小优化，并确保 `--benchmark` 性能不退化。

## Assets
- 历史工作档案文件夹: `./agentdocs/`
- 已归档的记录: `./agentdocs/done/`
- 放置正在进行的工作的记录: `./agentdocs/working/`
- 当前任务工作树: `./agentdocs/working/work_4`

## 总体计划
通过新增零破坏性的 `GET /api/recent` 接口支持最近阅读排序，在 `desktop/shelf.cpp` 的 `Library`、`ShelfView` 和 `Window` 中分层实现排序、多选批量栏、自绘拖拽重排/拖入文件夹与文件夹树弹层，全部配色复用阶段 1 的浅色/深色主题调色板，不增加额外外部依赖，保持 `--benchmark` 高帧率。

### 步骤1：服务端最近阅读时间接口（`library.mjs`）与单元测试
- 在 `library.mjs` 新增 `GET /api/recent`：扫描当前非删除书籍对应的 `records/<id>.json`，提取非空 `positionAt` 字段，返回 `{ recent: { [id]: positionAt } }`；**严禁**修改 `GET /api/library` 的响应结构（保持现有测试与兼容性）。
- 在 `test/library.test.mjs` 中补充 `GET /api/recent` 的单元测试（涵盖空库、有阅读记录的书、已删除书籍过滤）。

### 步骤2：原生书架排序切换（需求 B）
- 在 `Window::refresh()` 中并行拉取 `/api/recent`（失败时优雅降级为空映射，不阻塞书架加载）。
- 在 `Library` 中支持三种排序模式：`Manual`（默认，按 `/api/shelf` 的 `orders`）、`Name`（使用 `QCollator` 自然排序）、`Recent`（书籍按 `positionAt` ISO 时间降序，文件夹按子树内最新 `positionAt` 降序，无记录的排在后面并按名称兜底）。
- 按当前文件夹 ID 持久化排序模式到 `QSettings("readtrail", "desktop")`（与 Web 端按文件夹记住排序一致）。
- 在顶部「⋯」菜单中增加「排序」子菜单（`QActionGroup` 单选：手动排序 / 按名称 / 最近阅读），切换后立即重排并重绘；从阅读页返回书架时刷新 `/api/recent` 并在当前为「最近阅读」时实时更新顺序。

### 步骤3：原生书架批量管理（需求 C）
- 在顶部「⋯」菜单增加「选择文档」动作进入批量选择模式。
- 顶部新增批量操作栏（进入选择模式时显示，平时隐藏）：包含「全选当前视图」、已选数量标签、「移动所选」、「删除所选」、「完成」按钮；按 `Esc` 退出选择模式。
- 在 `ShelfView` 中支持选择模式：
  - 仅允许勾选文档卡片（与 Web 端一致）；点击文档卡片切换选中状态；点击文件夹仍可进入文件夹，切换文件夹时清空已选集合。
  - 在 `paintTile` 中为选中文档绘制主题适配的高亮边框与右上角勾选徽标（未选文档在选中模式下绘制空心圆圈提示可选）。
- 实现「移动所选」：弹出目标文件夹选择框，一次性通过 `/api/shelf` 提交所有选中文档的 `placements` 更新并退出选择模式。
- 实现「删除所选」：二次确认后串行调用 `DELETE /api/books/<id>` 删除所有选中文档（汇总失败数提示），完成后刷新书架并退出选择模式。

### 步骤4：原生书架拖拽整理（需求 D）
- 在 `ShelfView` 中实现鼠标拖拽（仅在非选择模式、非文件夹转场动画、且鼠标移动距离超过 `QApplication::startDragDistance()` 时触发）：
  - 拖拽过程中绘制跟随鼠标的半透明卡片缩略预览，原卡片半透明淡出。
  - 悬停在文件夹卡片内部（排除自己和自身子孙文件夹）时高亮该文件夹边框，提示「移入此文件夹」；松手后触发回调，将拖动项（书或文件夹）移入目标文件夹（校验同名冲突），并保存至 `/api/shelf`。
  - 在「手动排序」模式下，悬停在两张卡片之间（卡片左右边缘区域）时绘制清晰的垂直插入指示线；松手后调整当前文件夹内顺序并通过 `/api/shelf` 的 `orders` 字段持久化（兼容 Web 端 `orders[folderId]`，根目录 key 为 `""`）。
  - 拖拽靠近视口上下边缘时自动平滑滚动。

### 步骤5：文件夹树导航（需求 E）与阶段 1 审核小优化
- 将书架顶部标题改为可点击的扁平按钮（显示当前标题 + `▾` 指示），点击后在按钮下方弹出文件夹树菜单/弹层（`QMenu` + `QWidgetAction` 内嵌 `QTreeWidget` 或无边框 `Qt::Popup`）：
  - 根节点为「书架根目录」，递归列出所有嵌套文件夹并展开，高亮当前所在文件夹。
  - 点击任意文件夹节点后，直接导航至该文件夹（正确构建 `ShelfView` 的祖先导航栈使「‹ 返回」按钮行为一致）。
- 顺手落实阶段 1 审核报告中的 3 项非阻塞改进：
  - `src/main.ts`：在 `/?desktop=1&book=<id>` 启动路径的 `finally` 中兜底调用 `readerPlatform.desktopReady()`，防止异常时宿主永久等待。
  - `desktop/reader.h`：`createWindow` 返回一次性隐藏 `QWebEnginePage`，在其 `acceptNavigationRequest` 捕获目标 URL 后用 `QDesktopServices::openUrl` 打开并销毁自身，覆盖 `window.open()` 场景。
  - `desktop/reader.h`：规范化 `expectedOrigin`（处理默认端口 `80`/`443` 的情况）。

### 步骤6：测试与验收
- 层级 1（单元测试）：`node --test test/*.test.mjs` 全部通过（含新增 `/api/recent` 测试）。
- 层级 2（集成测试）：`c++ -std=c++20 -fPIC -O2 -Wall -Wextra` 链接 `Qt6Widgets Qt6Network Qt6WebEngineWidgets` 编译 0 错误 0 警告；验证 `/api/recent` 和 `/api/shelf` 接口正常。
- 层级 3（端到端测试）：`QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark` 通过且 `warm_within_100ms=20/20`。
