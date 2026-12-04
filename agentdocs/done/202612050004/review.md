# 审核通过

审核工作树 work_1 的提交 39a519f，对比基准 e58b668。

## 结论

结构调整做到了。保存失败时内存和存储都不变。没有阻断合并的问题。和基准比，有两处行为变化，都出在同步合并换掉笔记或会话的时候。实现者记了一处，漏了一处（见“小问题”第 1 条）。两处都是计划要的“按 id 对应”带来的，算修好，不算回退。

## 逐项核对

- `src/notes.ts` 和原码对过：
  - `removeNotes`：原来 `deleted` 追加 `[...selection].map(item => item.id)`，现在追加 `...ids`，键一样，都是笔记 id。原来是对象集合，同一 id 不会进两次；现在是 id 集合，也不会重复。传进来的 id 不在记录里时，两版都照记进 `deleted`，一样。
  - `removeSessions`：原来按对象过滤，`deleted` 记 `entry.start`；现在按 `start` 过滤，记的也是 `start`。`mergeRecord` 按 `start` 合并会话，同一记录里不会有两条同 `start` 的会话，所以按 `start` 过滤等于按对象过滤。
  - `editNote` 只换 id 对上的那条，别的笔记、`sessions` 数组、会话对象都原样带过去。`addNote`、`removeNotes` 也不复制会话。`session` 因此一直是当前 `record.sessions` 里的对象。
  - `underlinesIn`、`precedes`、`lastUnderline` 与原码相同（`findLast` 对应原来的 `findLastIndex`）。
  - 只有一个 `import type`，不碰 DOM、localStorage。
- `commitRecord`（`src/main.ts:1514`）：`saveRecord(next)` 失败就返回 false，不赋值。没有书时 `saveRecord` 返回 `undefined`，也不赋值，和原来一样。`saveRecord` 的会话过滤改成作用在 `next.sessions` 上，仍用 `item !== session` 比对象；同步节流照旧 3 秒，只在保存成功后排；同步合并后那次仍不同步（`saveRecord(record, false)`）。
- 拿着旧对象的地方全换了：`editingNoteId`、`selectedNotes`（id）、`selectedHistory`（开始时间）、`paintSidebar` 和 `paintNotes` 的选择修剪、`layoutMarginNotes` 的隐藏判断、提交后找焦点卡片。grep `record.notes`、`record.sessions` 剩下的用处都是当场读，不留引用。`deleteNotes` 先按 id 取出要删的笔记再提交，重画画线用的是这份。
- `session`：删阅读历史后，没删的会话对象原样留在新记录里；删到当前会话时 `session = undefined`。同步合并仍走原来的 `kept` 换绑。`checkpoint`、`startSession`、`endSession` 仍原地改 `record`，这次没动，原来也不回滚，实现者已写明。
- 自由便签：`savedMarginNotes` 的项现在是可换的 `{ card, note }`，点击、拖动、缩放都读 `saved.note`，提交成功后换成新记录里的那条。连续拖、连续缩放都读到上一次存下的值（浏览器实测见下）。
- 提示文字一字未改。没有新增 `border-radius`（`src/pdf.ts:92` 原有的那条是去圆角用的）。`git diff --check` 通过。
- 写法：notes.ts 31 行，注释两行；main.ts 净少 24 行；`paintChoices` 只多一个取键参数。没有多余抽象。
- Android：`android/package-reader.mjs` 按目录打包 `src/*.ts`，打到 scratchpad 里有 `notes.js`，能导入，六个导出都在。`/sw.js` 的清单里有 `/notes.js`，`/notes.js` 回 200。

## 编辑中同步合并（实现者说的那处变化）

- 实现者的 `n-merge.mjs` 重跑结果和他记的一样：旧版存储是“远端改过”，卡片没隐藏，本地修改丢了；新版存储是“本地改过”，卡片隐藏。
- 判断：合理。原来的写法改的是已被换掉的旧对象，等于把用户刚提交的修改扔掉，还让卡片和编辑框同时露出来。新版按 id 写进当前那条，`updated` 用提交时间，按现有“更新时间晚者胜”的规则，下次同步本地这条会胜出，远端也收到（实测服务端最后是“乙本地改”）。
- 副作用：
  - 编辑框里仍是打开时的旧文字，看不到远端改过的内容；提交就盖掉远端的文字。自由便签还会盖掉远端改过的位置，因为提交带的是打开时的 `at`、`free`。这是先写后胜的常规结果，不新。
  - 远端设备时钟比本机快、远端 `updated` 比本机提交时间晚时，下次同步本地修改照样被盖掉。原来也是这条规则。
  - `deleted` 不受影响：`editNote` 不碰它。编辑中远端删了这条（墓碑合并进来），再提交：两版都不把笔记复活，编辑框关掉，存储和服务端都只剩其余两条，`deleted` 都是 1。两版输出相同。

## 验证

- 层级 1：工作树 `node --test test/`：58 个全过，0 失败（新增 notes 6 个）。
- 层级 2：
  - 类型检查（指定的 tsc 5.9.3 命令）：工作树、e58b668 各 14 行，去掉行号后逐行相同，没有一行出自 `notes.ts`。
  - 服务：工作树起在 4176，`git archive e58b668` 解到 scratchpad 起在 4177；每次跑脚本前删掉两边的 `data/` 重起，免得上一轮同步进服务端的笔记混进来。
- 层级 3（Chromium，两版同一脚本，输出 `diff`）：
  - 实现者的 `notes-e2e.mjs`：两版各 48 行，去掉日期后完全相同，没有页面异常；10 步注入保存失败，状态都只显示“无法保存阅读数据。”。
  - 自写 `rv1-notes.mjs`，两版各 30 行，完全相同：
    - 同一便签连续拖两次（x 0.4→0.483→0.517），连续缩放两次（335×90→275×130），再拖一次；注入失败后连拖两次，存储不变；恢复后再拖，从上次存下的位置算起；改字后位置、大小保留；刷新后保留。
    - 选中三条笔记和一条画线，在编辑框里删掉其中一条，选中数 4→3；Ctrl+Z 撤掉选中的那条画线，3→2；再批量删，确认框“删除所选的 2 条记录？”，`deleted` 2→4。
    - 编辑笔记 D 时在笔记本里把 D 批量删掉：编辑框关掉，D 没了，`deleted` +1。
    - 编辑笔记 E 时拖动另一张便签（记录换新），再提交：E 改好，便签新位置保留。
  - 自写 `rv1-hist.mjs`（用 Playwright 时钟快进），两版各 13 行，完全相同：读 11 分钟，删两条旧记录，再读 4 分钟，刷新：当前会话还在，结束时间记为第 15 分钟。再读 11 分钟，删掉当前会话（提示“本次阅读也会结束。”），再读 12 分钟，刷新：新会话正常记下（第 26 到第 38 分钟），删掉的那条留在 `deleted` 里，没被写回。
  - 自写 `rv1-merge.mjs`（同步合并），见上一节和“小问题”第 1 条。
- 测完停掉 4176、4177，删了测试写进工作树的 `data/`。工作树无改动。

## 小问题（不阻断）

1. 有一处行为变化 `processing.md` 没记：笔记本里选中几条笔记时，同步合并带来其中一条的远端新版本。旧版那条悄悄取消选中（实测“删除所选（2）”变“删除所选（1）”，批量删只删掉一条）；新版选中保留，两条都删。阅读历史的选择同理（会话被远端版本换掉时）。新版对，但应记进 `processing.md`。
2. `src/main.ts:2746` 的 `record.notes.find(...)!`：这条笔记不在记录里时，`saved.note` 会变成 `undefined`。只有拖动途中同步合并删掉这条笔记才会走到，而合并后 `paintMarginNotes` 已经换了一批卡片，旧的 `saved` 不再被用到，所以不会出错。眼下不用改。

## 没测的

- 没在 Android 真机或模拟器上跑；只确认了打包产物里有 `notes.js`。
- 阅读历史的选择在同步合并后保留，只按代码推断，没有单独实测。
