# 目的
在书架处于「按名称」或「最近阅读」排序模式时，同样允许用户拖拽（及 Web 端键盘 `Alt+ArrowLeft/Right`）调整书籍与文件夹的顺序；当顺序实际发生变化时，以当前显示的顺序为基准保存新的手动顺序，并自动将该文件夹的排序模式切换为「手动排序」（覆盖 Web、Desktop Qt/QML、Android 三端）。

## Assets
- 历史工作档案文件夹: `./agentdocs/`
- 已归档的记录: `./agentdocs/done/`
- 放置正在进行的工作的记录: `./agentdocs/working/`
- 当前任务工作树: `./agentdocs/working/work_3`

## 总体计划
分别在 Web、Desktop、Android 三端放开非手动排序模式下的重排交互限制，并在确认顺序实际发生变化、保存布局后将当前文件夹的排序模式切换并持久化为手动排序；保持拖入文件夹、取消拖拽或放回原位时不改变排序模式。

### 步骤1：Web 端（`src/bookshelf.ts`）
- 在 `paintLibrary()` 中取消 `sortable` 对 `sortMode === 'manual'` 的限制，使「按名称」和「最近阅读」下均支持拖拽重排与 `Alt+ArrowLeft/Right` 快捷键重排。
- 在 `dropAt()` 中移除 `if (sortMode !== 'manual')` 分支，使所有排序模式下都走 `shelfDrop(...)` 计算 `before`/`after`/`into`。
- 在 `moveShelfTile()` 中移除 `if (sortMode !== 'manual') return`。
- 在 `enableShelfDrag()` 中记录拖拽开始时的可见顺序（`beforeOrder`），在 `saveShelfTileOrder(beforeOrder)` 中：
  - 若当前可见顺序与 `beforeOrder` 完全一致，直接返回（不保存也不切换排序模式）。
  - 若顺序已变化且当前 `sortMode !== 'manual'`，先将当前文件夹排序模式保存为 `'manual'` 并更新 `sortMode` 和 `shelfSort.value`，同时将当前可见顺序写入布局 `orders`；若保存失败则回滚并刷新。

### 步骤2：Desktop 端（`desktop/shelf.cpp`）
- 在 `ShelfView::syncToBridge()` 中，将传给 `bridge.setViewState(...)` 的可重排标志由 `!filtered() && currentSortMode() == SortMode::Manual` 改为 `!filtered()`（保持搜索和顶部「最近阅读」筛选视图不可重排）。
- 在 `MainWindow::handleReorder(folderId, newOrder)` 中：
  - 若该文件夹当前排序模式不是 `SortMode::Manual`，在调用 `saveLayout` 前将 `QSettings` 中该文件夹的排序模式设为 `SortMode::Manual`（以便 `saveLayout` 成功后 `view.load(...)` 直接以手动顺序加载且无闪烁，并通过 `navigationChanged` 自动勾选菜单中的「手动排序」）；若 `saveLayout` 失败，在回调中恢复原先的排序模式。

### 步骤3：Android 端（`android/src/app/readtrail/MainActivity.java`、`Shelf.java`）
- 在 `MainActivity.paintLocal()` 中将 `shelf.allowReordering(shelfSort == SORT_MANUAL)` 改为 `shelf.allowReordering(true)`。
- 在 `Shelf.java` 的拖拽结束分支中增加 `order.indexOf(book) != originalIndex` 判断，仅在位置实际改变时回调 `books.moved(ids)`，避免拖回原位误触发切换。
- 在 `MainActivity.saveOrder(List<String> keys)` 中，保存布局成功后若原排序模式不是 `SORT_MANUAL`，将 `store.prefs` 中该文件夹的排序模式更新为 `SORT_MANUAL`。

### 步骤4：测试与验证
- 运行 Web 端测试（`node --test test/*.test.mjs`）及 TypeScript 类型/构建检查。
- 编译 Desktop 客户端并运行 `desktop/test.sh`（含 `tst_shelf.qml`）。
- 运行 `android/test.sh` 及 Java 编译检查（如有 Android SDK）。
- 完成 `processing.md` 与 `review.md` 并归档至 `agentdocs/done/`。
