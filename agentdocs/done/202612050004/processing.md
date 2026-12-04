# 目的
笔记和阅读历史的增删改搬出 `src/main.ts`，放进纯逻辑的 `src/notes.ts`，有测试。保存失败时内存里的记录不动，不再各处手工改回。界面和行为不变。

## 总体计划
先写纯函数和测试，再让 `main.ts` 经 `commitRecord` 保存，把手里拿着笔记对象的地方改成按 id、按开始时间找，最后用测试、类型检查和两版并排的浏览器回归确认。提交：work_1 分支 `39a519f`。

- [x] 步骤1 新建 `src/notes.ts`
  - 做了:
    - `addNote(record, note)`、`removeNotes(record, ids)`、`editNote(record, id, fields, updated)`、`removeSessions(record, starts)`：收旧 `Record`，返回新 `Record`，不改传入对象。删除的 id 和开始时间记进 `deleted`。
    - 查询：`underlinesIn(record, excerpt)`（连同 `precedes` 从 main.ts 搬来）、`lastUnderline(record)`（Ctrl+Z 用）。
    - `test/notes.test.mjs`：每个函数一条；每个改动都用 `structuredClone` 比对，确认传入的记录没变。
  - 关键决策:
    - 新笔记的 id、时间，修改时间，都由调用方传入，测试不用打桩。
    - `editNote` 只收 `text`、`at`、`free` 三个字段。没改的笔记、会话保持原对象，`session` 因此还在新记录里。

- [x] 步骤2 `src/main.ts` 改用它
  - 做了:
    - `saveRecord(next = record, sync)` 多收一个参数；会话过滤、同步照旧。唯一传 `sync` 的地方（同步合并后）改成 `saveRecord(record, false)`。
    - 新加 `commitRecord(next)`：保存成功才 `record = next`。
    - 六处换成 `commitRecord(...)`，手工回滚全删：画线和写笔记（原 `addNote`，改名 `createNote`，免得和 notes.ts 重名）、删笔记（原 `removeNotes`，改名 `deleteNotes`，收 id 集合）、笔记编辑器提交、`updateFreeNote`（拖动、缩放）、删阅读历史。`deleteNotes` 的调用方（批量删、编辑器删、取消画线、Ctrl+Z）都改传 id。AI 对话“存为笔记”也走 `createNote`。
    - `editingMarginNote: Note` 改成 `editingNoteId: string`。`selectedNotes` 改存笔记 id，`selectedHistory` 改存开始时间；`paintChoices` 多一个 `key` 参数取键。
    - `savedMarginNotes` 仍存 `{ card, note }`：卡片的点击、拖动、缩放都读 `saved.note`，`updateFreeNote` 保存成功后把 `saved.note` 换成新记录里的那条。它不重画卡片（原来也不重画），所以要这样接上。
    - main.ts 3963 行 → 3939 行。
  - 关键决策:
    - 卡片不重画是原有行为（拖完卡片不闪），所以没改成拖完 `paintMarginNotes`，而是换卡片手里的笔记。
  - 注意:
    - 保留的原地修改：`checkpoint`、`startSession`、`endSession` 仍直接改 `record.position`、`record.positionAt`、`record.sessions`，`session` 仍是 `record.sessions` 里的对象、阅读中原地更新。这几处不在这次的六处里，原来保存失败也不回滚，阅读中每次滚动都走它；改成换新记录要动阅读进度和同步合并里对 `session` 的身份判断，超出本次范围。同步合并（`syncRecord`）里 `record.position = previous.position` 和 `record.sessions.push(session)` 改的是刚合并出的新对象，也留着。notes.ts 的函数不复制会话，所以 `session` 不会和新记录脱钩。
    - 一处行为变化，是计划要的：编辑笔记时如果同步合并换来这条笔记的较新远端版本，旧版提交时改的是已不在记录里的旧对象，本地修改丢失，而且被编辑的那张卡片重新露出来，和编辑框同时显示；新版按 id 找，修改存进去，卡片照旧隐藏。浏览器里实测两版结果见步骤3。

- [x] 步骤3 验证
  - 做了:
    - `node --test test/`：58 条全过（新增 6 条）。
    - 类型检查：新旧两版都是 14 行输出，去掉行号逐行相同，没有新增错误。
    - Chromium 回归（脚本在 scratchpad 的 notes-e2e.mjs，新版起在 4174，e58b668 起在 4175）：画线、Ctrl+Z 撤销画线、取消画线、写笔记、改笔记、删笔记、自由便签新建/拖动/缩放/缩放后再拖/改字、批量删笔记、删阅读历史、选中便签后拖动（选择保留）、刷新后保留；注入 `localStorage.setItem` 失败后依次试画线、Ctrl+Z、取消画线、新笔记、改笔记、删笔记、拖动、缩放、批量删、删历史。每步记录存储、正文画线、边注卡片位置和大小、编辑框、笔记列表、历史列表、按钮、状态文字、焦点。两版 48 行输出去掉当前时间后完全相同，失败的每一步界面和存储都没变，只显示“无法保存阅读数据。”。
    - 同步合并（n-merge.mjs）：编辑中远端改了同一条笔记，再提交。旧版：存储为“远端改过”，卡片未隐藏；新版：存储为“本地改过”，卡片隐藏。
  - 注意:
    - 缩放手柄右半边被 `#scroll-thumb` 盖住，两版一样，脚本改从手柄左下角拖。不是本次引入的，没修。
    - 没在 Android 上验证；这次没改 Android 代码。
    - 没有新增 `border-radius`（`src/pdf.ts` 原有一处 `border-radius: 0 !important`，是去圆角用的）。

## 审核补记

- 另一处行为变化：笔记本里选中几条笔记时，同步合并换来其中一条的远端版本。旧版那条悄悄取消选中，批量删少删一条；新版选中保留。阅读历史的选择同理（按代码推断，未实测）。
