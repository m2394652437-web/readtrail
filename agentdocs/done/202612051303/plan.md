# 目的

画线索引和“哪些段要重画”集中到 `src/notes.ts`，有测试。`src/main.ts` 不再自己判断哪条笔记画在正文上、不再分三处算要重画的段。界面和行为不变。

## Assets

历史工作档案文件夹: ./agentdocs/
已归档的记录: ./agentdocs/done/
放置正在进行的工作的记录: ./agentdocs/working/
当前任务工作树: ./agentdocs/working/work_1

## 总体计划

现在“这条笔记画在正文上”（`excerpt && (underline || text)`）在 main.ts 写了 5 次；画线索引在 `createNote` 里增量加、在 `rebuildUnderlines` 里整建；要重画的段在 `createNote`、`deleteNotes`、`syncRecord` 各算一遍。

### 步骤1 `src/notes.ts` 加两个纯函数

- 由记录和书的段落（`Block` 的 `offset`、`text`）算出每段的两种画线范围：画线一种，带文字的摘录笔记一种。每段范围按起点排序，空范围不要。即现在 `indexUnderline` + `rebuildUnderlines` 的结果。
- 给前后两份记录，列出要重画的摘录：前有后无、后有前无、且画在正文上的笔记。笔记按对象比较，和现在 `syncRecord` 一样（`mergeRecord` 和 notes.ts 的函数都保留没变的笔记对象）。
- “画在正文上”的判断只在 notes.ts 写一次。

### 步骤2 `src/main.ts` 改用它

- `underlines`、`noteUnderlines` 改为由步骤1 的函数整体算出；`renderBlock` 照旧按段取。
- `createNote`、`deleteNotes`、`syncRecord` 改为：提交后重算索引，重画步骤1 列出的摘录。删掉 `indexUnderline`、`rebuildUnderlines` 里重复的部分和三处各自的比较。
- 打开书时（约 2214 行）照旧整建。
- `editNote` 的调用方原来不重画，保持不变。
- 不改 Android。

### 步骤3 验证

- `test/notes.test.mjs` 加测试：跨段摘录、段首段尾边界、空范围、同段多条排序、两种画线分开；新增/删除/同步换来的笔记被列出，没变的不列出，不画在正文上的不列出。
- `node --test test/` 全过，类型检查不新增错误。
- Chromium 新旧版对比：画线、跨段画线、写笔记、删笔记、Ctrl+Z、取消画线、同步合并带来远端笔记后正文画线出现/消失；比对正文里 `.reader-underline`、`.reader-note-underline` 的文字。

---

# 第二项：阅读时钟（阅读时段、进度、保存）

## 目的

阅读时段和进度的规则离开 `src/main.ts`，成为纯函数，有测试。“当前时段”不再靠对象同一来认，改为按开始时间认。界面和行为不变。

## 现状

- 规则：首次操作开始时段；停 2 分钟（`idleLimit`）结束，结束时间截到最后一次操作 + 2 分钟；满 10 分钟（`qualifiesForHistory`）才进历史；未满 10 分钟的当前时段留在内存，存盘时滤掉（`saveRecord`）；结束时未满就从记录删掉（`endSession`）；只有真移动才更新 `positionAt`（`checkpoint`）；当前时段的 `to` 跟着 `record.position`。
- “是不是当前时段”用 `item === session` 认，见 1211、1328、1578、1631–1635、3083 行附近。同步合并后靠 `mergeRecord` 保留本地对象，找不到时按 start 找回或重新 push。
- `checkpoint`、`startSession`、`endSession` 原地改 `record`。

## 步骤

### 步骤1 新建 `src/reading-clock.ts`

纯函数，不碰 DOM、localStorage、计时器；时间由调用方传入（ISO 字符串或毫秒，跟现有类型走）。收旧 `Record` 返回新 `Record`，不改传入对象。当前时段用开始时间（`start`）指代。需要的大致有：
- 开始时段（从当前位置开始）。
- 记下位置：更新 `position`；真移动才更新 `positionAt`（返回是否真移动，调用方据此 `saveLast` 和标 `openingRecordView.moved`）；当前时段的 `to` 跟上。
- 结束时段：写 `end`；不满 10 分钟就删掉。
- 是否满 10 分钟（带 now）。
- 存盘用的副本：滤掉未满 10 分钟的当前时段。
- 合并后接回当前时段：合并结果里有同 start 的就用它，没有就补回（保持现有行为）。
- 常量 `idleLimit`（2 分钟）、10 分钟门槛放这里。
不需要的别加。

### 步骤2 `src/main.ts` 改用它

- `let session: Session | undefined` 改成只记开始时间（如 `liveStart`），要对象时从 `record.sessions` 按 start 找。所有 `=== session` 的地方改为比 start。
- `checkpoint`、`startSession`、`endSession`、`saveRecord`、`syncRecord` 接回时段那段、删阅读历史结束当前时段那段，改调步骤1。
- 这几处原来保存失败也不回滚：保持（直接 `record = next; saveRecord()`），不要改成 `commitRecord`。在 processing.md 说明。
- `readingActivity` 的计时器、`lastScroll`、界面重画照旧留在 main.ts。
- 提示文字不改。不改 Android（ReaderActivity.java 有一份同样规则的副本，这次不动，在 processing.md 记一笔）。

### 步骤3 验证

- 新建 `test/reading-clock.test.mjs`：停 2 分钟截断由调用方传 end，覆盖结束时满/不满 10 分钟、存盘副本滤掉短的当前时段但内存保留、恢复位置不算移动、`to` 跟随、合并后接回（有同 start / 无同 start）、不改传入对象。
- 全部测试、类型检查不新增。
- Chromium 新旧版对比（用 page.clock 快进时间）：读 11 分钟后停 2 分钟，历史出现一条且结束时间截到最后操作 + 2 分钟；读 5 分钟后停，历史不出现、存储里没有；读中刷新；读中删掉当前时段后继续读；同步合并带来远端时段后当前时段仍在记；导出文本里的时段行。存储和历史列表输出逐行相同。

---

# 第三项：同步结果并入打开着的书

## 目的

`syncRecord` 里“远端记录怎么并进打开着的书”的规则成为纯函数，每种竞态都有测试。界面和行为不变。

## 现状（`src/main.ts` `syncRecord`、`catchUp`、`syncPhone`、打开书处 `openingRecordView`）

- 请求期间本书已换掉：把远端并进存储里的记录，不碰界面。
- 旧的返回：只有 `openingRecordView` 是本书且（这次是打开时发的 `fromOpen`，或打开那次还在等）才算“打开中”。
- 打开中且阅读页可见：当前显示位置和打开时位置不同算“动过”，先 `checkpoint`。
- 保留本地位置：打开中且（打开后真移动过 `opening.moved`、刚动过、或正显示搜索结果 `renderedHit`）。保留时 position、positionAt 用合并前的。
- 合并后接回当前时段（`keepLiveSession`），存盘不触发再同步，重算画线、重画摘录。
- 不保留位置时：阅读页隐藏 → 标 `needsRestore`，等 `reader:enter-local` 再恢复；可见且位置不同 → 恢复并更新 `opening.position`。
- `catchUp`、`syncPhone`：同步前后 `positionAt` 变了就恢复位置；`catchUp` 期间换了书（`openRevision` 变）就不动。

## 步骤

### 步骤1 纯函数

放进 `src/reading-clock.ts`（它已管 position/positionAt 和当前时段），不要新建文件，除非放不下显得别扭（那样就新建 `src/record-merge.ts`，在 processing.md 说明理由）。不碰 DOM、存储、网络。大致：
- 合并：给合并前记录、远端记录、当前时段 start、是否保留本地位置 → 合并后的记录（调 `mergeRecord`、保留位置、`keepLiveSession`）。
- 决定：给“打开中”的信息（打开时位置、是否 moved、是否 pending/fromOpen）、可见位置（或无）、是否有搜索结果、合并后位置 → 是否保留本地位置、是否先 checkpoint、恢复动作（无 / 立刻恢复 / 等进入阅读页再恢复）。`samePosition` 一并搬过去。
只做需要的，能一个函数就一个。`checkpoint`、`restorePosition`、`currentPosition`、重画都留在 main.ts。

### 步骤2 `src/main.ts` 改用它

`syncRecord` 只剩：取本地、交换、换书分支、取界面状态、调纯函数、按结果做界面动作。`catchUp`、`syncPhone` 的“positionAt 变了就恢复”若能共用一个小判断就共用，否则不动。不改 Android（`ReaderActivity.java` 的 catchUp 没有“保留本地位置”，两边本来就不一样，在 processing.md 记一笔，不修）。

### 步骤3 验证

- 测试覆盖：换书、旧返回不算打开中、打开后真移动过保留位置、刚动过保留并先 checkpoint、有搜索结果保留、都没有则用远端位置、阅读页隐藏推迟恢复、可见且同位置不恢复、合并后当前时段接回、不改传入对象。
- 全部测试、类型检查不新增。
- Chromium 新旧版对比：打开书后远端位置更新（不动/打开后滚动/搜索结果显示中/阅读页隐藏时到达再进入）、换书时旧返回到达、`catchUp`（visibilitychange）带来远端新位置。比对存储 record 的 position/positionAt、显示位置（段号）、页面报错。
