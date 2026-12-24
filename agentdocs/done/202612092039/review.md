# 代码审核报告（work_4）

## 审核结论
**通过（Approved）**

本次改动完整实现了 `plan.md` 中规划的全部功能（B. 排序切换、C. 批量管理、D. 拖拽整理、E. 文件夹树导航）以及阶段 1 审核报告的 3 项非阻塞优化。代码结构清晰，与 Web 端协议及持久化格式完全兼容，未发现阻塞性缺陷、内存安全问题或性能退化，层级 1/2/3 独立验证全部通过。

---

## 审查范围
- `library.mjs`
- `test/library.test.mjs`
- `desktop/shelf.cpp`
- `desktop/reader.h`
- `src/main.ts`
- 对照参考：`src/shelf.ts`、`src/shelf-sync.ts`

---

## 重点项审核结果

### 1. 服务端 `/api/recent` 接口与兼容性（`library.mjs`、`test/library.test.mjs`）
- **通过**：`GET /api/library` 响应结构完全未改动，保持向后兼容。
- **通过**：`GET /api/recent` 正确校验 HTTP 方法（非 GET 返回 `405` 与 `Allow: GET`）、过滤已删除及非法 ID 书籍、捕获单份损坏记录文件异常，返回 `{ recent: { [id]: positionAt } }`。
- **通过**：`test/library.test.mjs` 补充了空库、405 方法检查、有/无阅读记录过滤及已删除书籍排除的单元测试。

### 2. 排序切换与 `orders` 持久化兼容性（`desktop/shelf.cpp`）
- **通过**：`Window::refresh()` 并行拉取 `/api/library`、`/api/shelf`、`/api/recent`，其中 `/api/recent` 标记为非必需，失败时降级为空映射，不阻塞书架加载；`returnToShelf()` 返回时自动刷新以同步最新阅读时间。
- **通过**：`Library` 支持 `Manual` / `Name`（`QCollator` 中文自然排序）/ `Recent`（书籍按 `positionAt` 降序，文件夹按子树最新时间降序，带 `visiting` 防环与缓存，无记录按名称兜底），排序模式按文件夹 ID 持久化至 `QSettings("readtrail", "desktop")`。
- **通过**：`orders` 持久化格式与 `src/shelf.ts` / `src/shelf-sync.ts` 完全兼容：根目录 key 为 `""`，子文件夹 key 为 `folderId`，值为 `{"at": <timestamp>, "value": ["group:..." | "book:..."]}`，且 `saveLayout` 始终提交完整的 `{groups, placements, orders}` 三字段结构。

### 3. 批量管理状态机与异常恢复（`desktop/shelf.cpp`）
- **通过**：顶部「⋯」菜单「选择文档」进入多选模式，批量栏含「全选当前视图/取消全选」、已选计数、「移动所选」、「删除所选」、「完成」，按 `Esc` 按优先级依次退出拖拽 → 退出选择模式 → 返回上一级。
- **通过**：仅文档卡片可选，文件夹仍可点击进入并自动清空已选集合；选中态绘制主题适配的高亮边框、半透明着色与勾选徽标。
- **通过**：批量移动通过 `/api/shelf` 一次性提交 `placements`，失败时保留选择模式与已选项并恢复按钮状态；批量删除经二次确认后串行请求 `DELETE /api/books/<id>`，期间通过 `editing` 锁防止并发编辑，结束后汇总成功/失败数、刷新书架并退出选择模式。

### 4. 拖拽整理与防错保护（`desktop/shelf.cpp`）
- **通过**：仅在非选择模式、非文件夹转场且超过 `QApplication::startDragDistance()` 时触发拖拽；绘制半透明跟随卡片、原卡片淡出，并支持靠近视口上下 48px 边缘的 16ms 自动平滑滚动。
- **通过**：非手动排序模式下，`updateDropTarget` 中 `canReorder` 为 `false`，仅允许拖入文件夹，不会误触发卡片重排。
- **通过**：拖入文件夹同时在悬停阶段与落盘阶段校验自身及子孙防循环（`isDescendant` 带 `seen` 防环），并在落盘阶段校验同名冲突（`siblingExists`）。
- **通过**：插入索引计算（含拖向前方/后方及原地不动跳过）逻辑准确。

### 5. 文件夹树导航与祖先栈一致性（`desktop/shelf.cpp`）
- **通过**：顶部标题改为可点击扁平按钮（`<标题> ▾`），点击弹出含「书架根目录」及递归嵌套文件夹的 `QTreeWidget` 弹层并高亮当前位置。
- **通过**：`ShelfView::navigateToFolder()` 跨级跳转时从目标节点向上回溯（带 `seen` 防环）重建完整的 `navigation` 祖先栈与各层 `parentScroll`/`source`，之后连续点击「‹ 返回」或 `Esc` 可逐级动画返回直至根目录，行为与逐层进入完全一致。

### 6. 阶段 1 审核的 3 项小优化（`src/main.ts`、`desktop/reader.h`）
- **通过**：`src/main.ts` 中 `desktopLaunch` 使用 `try { ... } finally { readerPlatform.desktopReady() }`，异常时仍能通知宿主并交由外层 `.catch` 展示错误。
- **通过**：`desktop/reader.h` 新增 `ExternalLinkPopupPage`，在 `createWindow` 中返回一次性页面并设置 10 秒超时自毁，挂在 `DesktopWebPage` 下保证析构顺序安全，外部 `window.open()` 链接由 `QDesktopServices::openUrl` 打开。
- **通过**：`desktop/reader.h` 新增 `effectivePort()` 与 `normalizedOrigin()`，规范化 `http:80`/`https:443` 默认端口与 IPv6 地址，与浏览器 `location.origin` 保持一致。

### 7. 内存安全与 Qt 生命周期
- **通过**：所有异步网络回调与 `QTimer::singleShot` 均绑定 `this` 或 `dialog` 上下文对象，避免窗口关闭后的悬空指针；`ExternalLinkPopupPage` 随 `DesktopWebPage` 在 `profile` 释放前销毁；未发现资源泄漏或未初始化访问。

---

## 发现的问题列表

### 阻塞问题
无。

### 非阻塞建议
1. **拖拽期间滚轮滚动同步更新落点**（`desktop/shelf.cpp` `ShelfView` 构造函数 `verticalScrollBar()->valueChanged` 回调）：
   - 当前拖拽自动滚动会调用 `updateDropTarget(dragPos)`，但若用户在拖拽同时转动鼠标滚轮，`valueChanged` 仅触发 `viewport()->update()`，导致 `dropTargetRect`/`dropLine` 在下一次鼠标移动前短暂停留在滚动前的位置。建议在 `valueChanged` 回调中补充 `if (dragging) updateDropTarget(dragPos);`（或在拖拽期间在 `wheelEvent` 中吸收滚轮事件）。
2. **文件夹树点击回调延后至 `menu.exec()` 返回后执行**（`desktop/shelf.cpp` `Window::showFolderTree`）：
   - 当前在 `QTreeWidget::itemClicked` 槽中直接调用 `menu.close()` 和 `view.navigateToFolder(targetId)`。虽然当前实现安全，但将选中的 `targetId` 记录到局部变量、待 `menu.exec(...)` 退出嵌套事件循环后再执行 `view.navigateToFolder`，可进一步降低嵌套事件循环重入风险。

---

## 独立验证结果

| 验证层级 | 命令 | 结果 |
| --- | --- | --- |
| 层级 1（单元测试） | `node --test test/*.test.mjs` | **通过**：102/102 通过（含 `/api/recent` 新增测试） |
| 层级 2（集成编译） | `c++ -std=c++20 -fPIC -O2 -Wall -Wextra desktop/shelf.cpp -o /tmp/readtrail-shelf-review $(pkg-config --cflags --libs Qt6Widgets Qt6Network Qt6WebEngineWidgets) && rm -f /tmp/readtrail-shelf-review` | **通过**：0 错误 0 警告 |
| 层级 3（端到端基准） | `QT_QPA_PLATFORM=offscreen ./desktop/start.sh --benchmark` | **通过**：`folder_id=4071663287-678181971-4113525500-947119289 cards=41`，`warm_within_100ms=20/20` |
