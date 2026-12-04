# 目的

阅读记录的改动集中到一处。笔记和阅读历史的增删改离开 `src/main.ts`，成为纯函数，有测试。保存失败时内存状态一律不变，不再靠各处手工改回。界面和行为都不变。

## Assets

历史工作档案文件夹: ./agentdocs/
已归档的记录: ./agentdocs/done/
放置正在进行的工作的记录: ./agentdocs/working/
当前任务工作树: ./agentdocs/working/work_1

## 总体计划

现在有 6 处写法相同：先改全局 `record`，再 `saveRecord()`，失败就手工改回。改成：纯函数算出新记录，`main.ts` 用一个 `commitRecord(next)` 保存，成功才换掉 `record`。笔记改用 id 找，不靠对象本身。

### 步骤1 新建 `src/notes.ts`

- 只放纯函数，不碰 DOM、localStorage、提示文字以外的界面。类型从 `src/sync.ts` 引。
- 收旧的 `Record`，返回新的 `Record`，不改传入的对象：
  - 新建笔记（id、时间由调用方传入，方便测试）。
  - 按 id 删除笔记，id 记进 `deleted`。
  - 按 id 改笔记（文字、`at`、`free`），更新 `updated`。
  - 按开始时间删除阅读历史，记进 `deleted`。
- 查询：某段摘录上的画线（原 `underlinesIn`、`precedes`），最后一条画线（Ctrl+Z 撤销用）。

### 步骤2 `src/main.ts` 改用它

- 加 `commitRecord(next: Record): boolean`：用 next 保存，成功才赋给 `record`；失败返回 false，`record` 不变。`saveRecord` 的同步、会话过滤照旧。
- 6 处改为调用 notes.ts + `commitRecord`，删掉手工回滚：`addNote`、`removeNotes`、笔记编辑器提交、`updateFreeNote`（拖动和缩放）、删除阅读历史。
- 持有笔记对象的地方（`editingMarginNote`、`savedMarginNotes`、选择集合、`selectedHistory` 等）改为按 id 或开始时间对应，避免记录换新后拿着旧对象。注意同步合并（约 1553 行）替换 `record` 时，编辑中的笔记仍要能找到。
- 重画逻辑（`rebuildUnderlines`、`renderExcerptBlocks`、`paintMarginNotes`、`paintSidebar`、`paintNotes`）照旧调用。
- 提示文字一字不改。

### 步骤3 验证

- 新增 `test/notes.test.mjs`，照 `test/sync.test.mjs` 的写法，覆盖每个函数和“不改传入对象”。
- `node --test test/` 全过。类型检查不新增错误。
- Chromium 新旧版对比回归：画线、撤销画线（Ctrl+Z）、取消画线、写笔记、改笔记、删笔记、自由便签新建/拖动/缩放、批量删笔记、删阅读历史、刷新后保留；注入保存失败时界面和存储都不变。
