# 目的
在书架处于「按名称」或「最近阅读」排序模式时允许用户调整书籍/文件夹顺序，并在顺序实际变化后自动切换为「手动排序」。

## 总体计划
- [x] 步骤1：Web 端（`src/bookshelf.ts`）
  - 做了：取消 `paintLibrary()`、`dropAt()`、`moveShelfTile()` 对 `sortMode === 'manual'` 的限制；在拖拽与快捷键移动前记录 `beforeOrder`，在 `saveShelfTileOrder(beforeOrder)` 中仅当可见顺序实际变化时保存新顺序，并在原排序非手动时自动切换并持久化为 `'manual'`（同步更新 `shelfSort.value`，保存失败时回滚）。
  - 关键决策：以当前显示顺序作为手动排序基准；拖入文件夹、取消拖拽或放回原位时不改变排序模式。
- [x] 步骤2：Desktop 端（`desktop/shelf.cpp`）
  - 做了：`ShelfView::syncToBridge()` 将可重排标志改为 `!filtered()`；`MainWindow::handleReorder()` 在非手动排序模式下先将 `QSettings` 切换为 `SortMode::Manual`，使 `saveLayout` 成功后 `view.load()` 无闪烁直接应用新顺序并同步菜单勾选状态，失败时恢复原设置。
- [x] 步骤3：Android 端（`android/src/app/readtrail/MainActivity.java`、`Shelf.java`）
  - 做了：`paintLocal()` 改为 `shelf.allowReordering(true)`；`Shelf.java` 拖拽结束时检查 `order.indexOf(book) != originalIndex` 再触发 `books.moved(ids)`；`MainActivity.saveOrder()` 在布局保存成功后将非手动排序切换为 `SORT_MANUAL`。
- [x] 步骤4：验证与构建
  - 做了：运行 `node --test test/*.test.mjs`、`src/bookshelf.ts` TS 剥离检查、`./desktop/test.sh`、以及完整编译 `desktop/shelf.cpp`。
  - 注意：当前环境未安装 `javac`，Android Java 改动已完成人工逐行核对。
