# 目的

画线索引和“哪些摘录要重画”搬进 `src/notes.ts`，有测试。`src/main.ts` 不再自己判断哪条笔记画在正文上，不再分三处比较要重画的段。界面和行为不变。

## 总体计划

notes.ts 加两个纯函数，main.ts 改用，测试和新旧版浏览器对比验证。提交 9c8799f（分支 work_1）。

- [x] 步骤1 `src/notes.ts` 加两个纯函数
  - 做了：`export type Marks = Map<number, { start: number; end: number }[]>`；`underlineMarks(record, blocks)` 返回 `{ underlines, notes }`，逐条把摘录切成各段范围，空范围和书外的段不要，最后每段按起点排序；`redrawnExcerpts(before, after)` 返回前有后无、后有前无且画在正文上的笔记的摘录，先列删掉的再列新增的。私有的 `drawn` 是“画在正文上”（`excerpt && (underline || text)`）的唯一一处。
  - 关键决策：每段只在最后排一次序。`Array.prototype.sort` 是稳定的，起点相同时按笔记顺序，和原来每加一条排一次结果一样。笔记按对象比较，和原来 `syncRecord` 一致；`addNote`、`removeNotes`、`mergeRecord` 都保留没变的笔记对象。

- [x] 步骤2 `src/main.ts` 改用
  - 做了：`underlines`、`noteUnderlines` 由 `const` 改 `let`，`rebuildUnderlines` 只调 `underlineMarks(record, book?.blocks ?? [])` 再赋值；删掉 `indexUnderline`。`createNote`、`deleteNotes` 提交前记下 `previous`，提交后 `rebuildUnderlines()`，再重画 `redrawnExcerpts(previous, record)`。`syncRecord` 的两个循环换成一行同样的重画。打开书照旧整建；`editNote` 调用方没动；Android 没动。main.ts 4023 → 3994 行。
  - 关键决策：`syncRecord` 保留原顺序（重算 → 有自由便签就 `readingBlocks.finish()` → 重画），不并进公用函数。`createNote`、`deleteNotes` 只两行，不另立函数。`deleteNotes` 原来只在删到画线时才重算，现在每次重算；没画线时算出的索引和原来一样，只多一次遍历。
  - 注意：没有书时 `book?.blocks ?? []` 得到空索引，和原来 `indexUnderline` 遇到没书就返回一致。

- [x] 步骤3 验证
  - 做了：`test/notes.test.mjs` 加两条测试：跨段、段首段尾、空范围、书外的段、同段多条乱序、两种画线分开、无文字笔记不画；新增、删除、同步换掉的笔记列出，没变的、普通笔记、自由便签、无文字摘录不列出。`node --test test/` 65 项全过。类型检查和 aaccaf4 去行号比较，都是 14 行，完全相同。
  - Chromium 新旧对比（aaccaf4 起在 4175，work_1 在 4174，脚本在 scratchpad 的 `w1-marks.mjs`、`w1-run.sh`）：画线、重叠画线、跨段画线、写笔记、同段第二条笔记、空笔记、删笔记、Ctrl+Z、取消画线、远端同步加画线加笔记删画线改笔记、远端再删、重新加载；每步记下正文里 `.reader-underline`、`.reader-note-underline` 的段号和文字。两版输出相同。原有 `notes-e2e.mjs` 两版输出也相同。没有页面报错。
  - 注意：同步要滚动两次、各等 4.5 秒，远端改动才进到本地；只滚一次时两版一样落后一轮。

---

# 目的

阅读时段和进度的规则搬进 `src/reading-clock.ts`，成为纯函数，有测试。`src/main.ts` 不再靠 `item === session` 认当前时段，改为只记开始时间 `liveStart`，按 `start` 认。界面和行为不变。

## 总体计划

新建 reading-clock.ts，main.ts 改用，单元测试加新旧版浏览器对比验证。基准 9c8799f，分支 work_1。

- [x] 步骤1 新建 `src/reading-clock.ts`
  - 做了：`idleLimit`；`qualifiesForHistory(item, now)`；`openSession(record, start)`；`placePosition(record, position, live, movedAt?)` 返回 `{ record, moved }`；`closeSession(record, start, end)`；`storedRecord(record, live, now)`；`keepLiveSession(merged, previous, live)`。都收旧 Record 返回新 Record，时间由调用方给。10 分钟门槛只在 `qualifiesForHistory` 里出现。
  - 关键决策：函数名避开 main.ts 里的 `startSession`、`endSession`，那两个还管计时器和重画，调用处多，不改名。`placePosition` 不给 `movedAt` 就是不算移动，代替原来的 `trackMove`；只比 block 和 offset，和原来一样不看 chapter。`keepLiveSession` 要合并前的记录：时段对象不再由 main.ts 拿着，被合并丢掉时要从合并前的记录里找回来，补在末尾，和原来 `push` 一样。
  - 注意：两分钟停顿的计时器调 `endSession(lastScroll)`，结束时间是最后一次滚动本身；只有刷新、离开、换书这些调用才用默认的“现在和最后操作 + 2 分钟取小”。这是原有行为，没动。Android 的停顿计时器用的是 `lastInput + IDLE`，两边本来就不一样，这次也没动。

- [x] 步骤2 `src/main.ts` 改用
  - 做了：`let session: Session | undefined` 改为 `let liveStart: string | undefined`。`checkpoint`、`startSession`、`endSession`、`saveRecord`、`syncRecord` 接回时段那段改调新函数；删阅读历史时删到当前时段只清 `liveStart`。时段标签“阅读中”、日历统计、导出的“进行中”和过滤，都改为 `item.start === liveStart`。删掉 main.ts 里的 `qualifiesForHistory` 和 `idleLimit`。计时器、`lastScroll`、重画留在 main.ts。main.ts 3994 → 3976 行。
  - 关键决策：这几处原来就是原地改 `record` 再 `saveRecord()`，保存失败不回滚；现在写成 `record = ...; saveRecord()`，仍不回滚，没改成 `commitRecord`。日历原来在 `qualifiesForHistory` 里另取 `Date.now()`，现在传函数开头的 `now`，差几毫秒，不影响分钟数。
  - 注意：`mergeRecord` 保留本地对象的约定，现在对时段已经不要紧：认当前时段只看 `start`，合并后不管拿到的是本地对象还是远端同 start 的对象，标签、日历、导出都按 start 认。日历遍历别的书的记录时也比 `start`，别的书里有同一毫秒开始、又没有结束时间的时段才会误认，实际不会出现。
  - 注意：Android 的 `android/src/app/readtrail/ReaderActivity.java` 有一份同样规则的副本（`IDLE`、`QUALIFY`、`session`、`qualifies`、`endSession`），这次没动。

- [x] 步骤3 验证
  - 做了：新建 `test/reading-clock.test.mjs`，10 项：两分钟常量；满不满 10 分钟（运行中按 now）；开始时段；位置和当前时段 `to` 跟随；恢复位置、不跟踪、只换 chapter 不算移动；调用方给的结束时间满 10 分钟留下、不满删掉；存盘副本滤掉短的当前时段而内存保留；合并结果有同 start 用它、没有就从合并前补回；每个函数不改传入对象。`node --test test/` 75 项全过。类型检查和 9c8799f 去行号比较，都是 12 行，完全相同。
  - Chromium 新旧对比（9c8799f 解到 scratchpad 的 `w2-old` 起在 4175，work_1 在 4174；脚本 `w2-clock.mjs`、`w2-run.sh`）：`page.clock` 装好后停在固定时刻，之后只用 `runFor` 走时间，所以两版时间戳一致，直接逐行比。场景：读 11 分钟（存储里有、标“阅读中”）、停 2 分钟（结束在最后一次滚动）；读 5 分钟（历史里“阅读中”、存储里没有）、停后消失；读 12 分钟停 1.5 分钟后刷新（结束时间是刷新那一刻）；刷新后接着读；读中删掉当前时段（确认框带“本次阅读也会结束。”），再读开新时段；远端加两条时段后同步，当前时段仍“阅读中”、`to` 继续跟；远端删掉当前时段后同步，当前时段补回、继续记；三次导出的时段行。每步记下存储里 `record.<id>` 的 position、positionAt、sessions、deleted，历史面板文字，日历里有阅读的日子。两版 1030 行完全相同，没有页面报错。第一项的 `w1-marks.mjs`、`notes-e2e.mjs` 在两版上输出也相同。
  - 注意：`page.clock.install` 后时间照常走，要 `pauseAt` 固定下来；滚动要一直往前，否则位置不变，`positionAt` 和 `to` 测不到。

---

# 目的

`syncRecord` 里“远端记录怎么并进打开着的书”的规则搬进 `src/reading-clock.ts`，成为纯函数，每种竞态有测试。`syncRecord` 只剩取本地、交换、换书分支、取界面状态、调纯函数、按结果做界面动作。界面和行为不变。

## 总体计划

reading-clock.ts 加纯函数，main.ts 改用，单元测试加新旧版浏览器对比验证。基准 85ba05f，分支 work_1。

- [x] 步骤1 `src/reading-clock.ts` 加纯函数
  - 做了：`samePosition(a, b)`（从 `syncRecord` 搬来，比 block、offset、chapter）；`type Opening`（原 main.ts 里 `openingRecordView` 的内联类型）；`openingFor(view, id, fromOpen)`：本书且（`fromOpen` 或打开那次还在等）才算打开中；`movedSinceOpen(opening, visible)`：打开中、阅读页可见、显示位置和打开时不同；`syncedRecord(previous, merged, live, opening, visible, searching)` 返回 `{ record, restore }`：保留本地位置的条件 `opening && (opening.moved || movedSinceOpen(...) || searching)`，保留时 position、positionAt 用 `previous` 的，再 `keepLiveSession`；`restore` 是 `undefined`（不动）、`'now'`（可见且位置不同）、`'later'`（阅读页隐藏）。
  - 关键决策：合并和决定并成一个 `syncedRecord`：恢复动作要看合并后的位置，合并又要看是否保留，拆开反而要来回传。`movedSinceOpen` 单独导出，因为 main.ts 要在合并前用它决定先 `checkpoint`，`checkpoint` 改了 `record`，合并必须用改后的。`mergeRecord` 仍由 main.ts 调，`syncedRecord` 收合并结果：reading-clock.ts 一旦从 `./sync.js` 引入值，`node --test` 直接跑 .ts 时找不到 `sync.js`（`ERR_MODULE_NOT_FOUND`），现有被测模块之间都只引类型。没新建文件，放得下。
  - 注意：原来是在 `mergeRecord` 的结果上原地改 position、positionAt；`mergeRecord` 每次返回新对象，改成展开写法结果一样。

- [x] 步骤2 `src/main.ts` 改用
  - 做了：`syncRecord` 换书分支不动；之后 `openingFor` → 取 `visible` → `movedSinceOpen` 为真先 `checkpoint()` → `syncedRecord(previous, mergeRecord(previous, remote), liveStart, opening, visible, Boolean(renderedHit))` → 存盘不触发同步、重算画线、重画摘录 → 按 `restore` 标 `needsRestore` 或立刻 `restorePosition` 并更新 `opening.position`。`openingRecordView` 的类型改用 `Opening`。不再引 `keepLiveSession`。main.ts 3976 → 3958 行。
  - 关键决策：`catchUp`、`syncPhone` 的“positionAt 变了就恢复”各是一句 `record.positionAt !== before`，前提又不同（`catchUp` 要本书且没换书，`syncPhone` 先看要不要打开别的书），共用省不了什么，没动。
  - 注意：Android `ReaderActivity.java` 的 `catchUp` 只要远端 positionAt 更新就 `setSelection`，没有“打开后移动过 / 有搜索结果就保留本地位置”这一层，两边本来就不一样。这次没改。

- [x] 步骤3 验证
  - 做了：`test/reading-clock.test.mjs` 加 7 项：`samePosition` 看 chapter；`openingFor` 别的书、旧返回（不是 fromOpen 且打开那次已结束）不算打开中，fromOpen 或还在等算；`movedSinceOpen`；不在打开中用合并后位置、不恢复；打开中不动则用远端位置并立刻恢复，隐藏时推迟，已在那里不恢复；打开后真移动过、刚动过、有搜索结果、隐藏但移动过都保留本地 position 和 positionAt；合并丢掉的当前时段接回，三个传入对象不变。换书分支只调 `mergeRecord`，由浏览器对比覆盖。`node --test test/` 82 项全过。类型检查和 85ba05f 去行号比，都是 12 行，完全相同。
  - Chromium 新旧对比（85ba05f 解到 scratchpad 的 `w3-old` 起在 4175，work_1 在 4174；脚本 `w3-sync.mjs`、`w3-run.sh`）：`page.clock` 固定时间，`page.route` 拖住 `/api/records/` 的交换请求制造“请求期间”。远端改记录用 node 直接 POST，不经页面，免得也被拖住。场景：打开书远端位置更新、不动（显示跟到远端）；打开后滚动且已 checkpoint；打开后刚滚动未 checkpoint（先 checkpoint，保留本地）；搜索结果显示中（点当前段的命中，不移动）；阅读页隐藏时到达，再进入才恢复；存盘同步请求在途时换到另一本书，旧返回只并进存储；打开已结束后存盘同步带来远端位置（不算打开中，显示不动）；`visibilitychange` 触发 `catchUp` 带来远端新位置。每步记下两本书存储里的 position、positionAt，标题，显示的段号，状态文字。两版 63 行完全相同，没有页面报错。第二项的 `w2-clock.mjs`（含远端加、删时段后合并）两版 1030 行也完全相同。提交 2e9c507。
  - 注意：存盘同步要等滚动事件那一帧之后再过 3 秒，暂停的时钟也拖着那一帧，所以脚本逐次 `runFor(500)` 直到看到被拖住的请求，不靠固定时长。段号是 block 下标，txt 的空行也占 block，和第几段不是一回事。

---

## 收尾复核

- 日历汇总多本书时，同时按书 ID 和时段开始时间识别当前时段。同步或导入的另一本书可能包含相同开始时间的未结束记录，按时间比较也需要限定当前书。
- 修正后 82 项测试通过。与主分支对照，TypeScript 诊断没有变化。Android 阅读器网页资源打包成功。
