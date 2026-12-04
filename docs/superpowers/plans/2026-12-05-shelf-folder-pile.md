# 书架文件夹画成书摞 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 书架上的文件夹不再是两块牛皮纸色板，改画成三本错开叠着的真封面；子文件夹在摞里是一捆十字布带的书；悬停扇开，拖书过来扇得更开。

**Architecture:** `src/shelf.ts` 加纯函数 `folderPile`，算出一个文件夹该画哪三层。`src/main.ts` 的 `shelfFolderButton` 照这三层放 `.shelf-cover`，封面加载复用书格那几行。`style.css` 换掉 `.shelf-folder` 的色板，写书摞和动作。

**Tech Stack:** 浏览器 TypeScript（`serve.mjs` 去类型后直接发），纯 CSS，`node:test`。不加依赖。

**Spec:** `docs/superpowers/specs/2026-12-05-shelf-folder-pile-design.md`

## Global Constraints

- 禁止圆角：任何新 CSS 不写 `border-radius`。CSS 要跨浏览器（Firefox、Chromium、Safari）。
- 不加依赖，不改安卓 App，不显示书的数量，不生成或缓存合成缩略图。
- 一捆只捆一层：上一层摞里只画一捆，不画捆中捆。
- 用户没让在 `main` 上提交。开工前先问用户：开分支，还是直接在 `main` 上提交。下面的 Commit 步骤按用户的答复做。

## Review Focus

1. 文件夹数据成环（`a.parentId = b`，`b.parentId = a`）：找捆的封面时不能死循环。→ Task 1 测试 `folderPile stops at a folder loop`。
2. 子文件夹是空的，或只装着空文件夹：这一层仍画成捆，封面空白。→ Task 1 测试 `folderPile bundles an empty subfolder with a blank cover`。
3. 文件夹只装一本书：补成三层，不被看成一本书。→ Task 1 测试 `folderPile pads to three layers`。
4. 摞里的封面不该吃到书格的悬停、选中、拖起样式（会和书摞自己的动作叠在一起，抖动）。→ Task 3 Step 1 把这些选择器收窄到 `button > .shelf-cover`，Step 4 手测悬停。
5. 触屏上拖动手柄 `.shelf-drag-handle` 被 `addShelfDragHandle(icon)` 塞进 `.shelf-folder`：书摞的子元素选择器不能把它当成一层书。→ Task 2 让手柄排在三层之后，Task 3 用 `.shelf-cover:nth-of-type(1–3)`；Step 4 用触屏模拟看一眼。

---

### Task 1: `folderPile` 算出三层

**Files:**
- Modify: `src/shelf.ts`（文件末尾加类型和函数）
- Test: `test/shelf.test.mjs`（第 3 行 import 加 `folderPile`，文件末尾加测试）

**Interfaces:**
- Consumes: `orderTiles(keys: string[], order: string[])`，`ShelfBook`，`ShelfGroup`（都在 `src/shelf.ts`）
- Produces:
  - `export type PileLayer = { bookId?: string; bundle: boolean }` — `bookId` 缺省表示空白封面。
  - `export function folderPile(groups: ShelfGroup[], books: ShelfBook[], orders: Record<string, string[]>, group: ShelfGroup): PileLayer[]` — 文件夹里没有任何格子时返回 `[]`，否则恰好 3 层，第 0 层画在最上面。

规则（照网格的顺序）：一个文件夹的格子 = 子文件夹 `groups.filter(g => g.parentId === id)` 的键 `group:<id>`，后面接书 `books.filter(b => b.groupId === id)` 的键 `book:<id>`，再过 `orderTiles(keys, orders[id] ?? [])`。这和 `src/main.ts:1078-1081` 拼网格的顺序一致。取前三格：书 → `{ bookId, bundle: false }`；子文件夹 → `{ bookId: 它里面按同样顺序深度优先找到的第一本书, bundle: true }`，找不到就不带 `bookId`。不足三层用 `{ bundle: false }` 补。

- [ ] **Step 1: 写失败的测试**

```js
const book = (id, groupId) => ({ id, name: id, groupId })

test('folderPile follows the grid order, folders first, saved order wins', () => {
  const shelf = [g('top'), g('sub', 'top')]
  const books = [book('1', 'top'), book('2', 'top'), book('3', 'top'), book('s1', 'sub')]
  assert.deepEqual(folderPile(shelf, books, {}, shelf[0]),
    [{ bookId: 's1', bundle: true }, { bookId: '1', bundle: false }, { bookId: '2', bundle: false }])
  assert.deepEqual(folderPile(shelf, books, { top: ['book:3', 'group:sub'] }, shelf[0]),
    [{ bookId: '3', bundle: false }, { bookId: 's1', bundle: true }, { bookId: '1', bundle: false }])
})

test('folderPile pads to three layers, and is empty for an empty folder', () => {
  const shelf = [g('top')]
  assert.deepEqual(folderPile(shelf, [book('1', 'top')], {}, shelf[0]),
    [{ bookId: '1', bundle: false }, { bundle: false }, { bundle: false }])
  assert.deepEqual(folderPile(shelf, [], {}, shelf[0]), [])
})

test('folderPile finds a bundle cover deeper down, in that folder\'s order', () => {
  const shelf = [g('top'), g('sub', 'top'), g('deep', 'sub')]
  const books = [book('d1', 'deep'), book('d2', 'deep')]
  assert.deepEqual(folderPile(shelf, books, { deep: ['book:d2'] }, shelf[0])[0], { bookId: 'd2', bundle: true })
})

test('folderPile bundles an empty subfolder with a blank cover', () => {
  const shelf = [g('top'), g('sub', 'top'), g('deep', 'sub')]
  assert.deepEqual(folderPile(shelf, [], {}, shelf[0]),
    [{ bundle: true }, { bundle: false }, { bundle: false }])
})

test('folderPile stops at a folder loop', () => {
  // damaged data: top and y are each other's parent
  const shelf = [g('top', 'y'), g('y', 'top')]
  assert.deepEqual(folderPile(shelf, [], {}, shelf[0]), [{ bundle: true }, { bundle: false }, { bundle: false }])
})
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --test test/shelf.test.mjs`
Expected: FAIL，`folderPile` 不是导出的函数。

- [ ] **Step 3: 在 `src/shelf.ts` 实现 `PileLayer` 和 `folderPile`**

找第一本书用递归，带一个 `seen: Set<string>`，遇到见过的文件夹 id 就跳过，防成环。一行注释说明「顺序和网格一样」。

- [ ] **Step 4: 跑全部测试，确认通过**

Run: `node --test test/`
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add src/shelf.ts test/shelf.test.mjs
git commit -m "Work out which three covers a shelf folder pile shows"
```

---

### Task 2: 文件夹格子放进三张封面

**Files:**
- Modify: `src/main.ts:1000-1008`（书格建封面的几行，抽成函数）
- Modify: `src/main.ts:945-971`（`shelfFolderButton`）
- Modify: `src/main.ts` 顶部从 `./shelf.js` 的 import 里加 `folderPile`

**Interfaces:**
- Consumes: `folderPile`、`PileLayer`（Task 1）；现有的 `shelfGroups`、`library`、`shelfFolderOrders`（`src/main.ts:184`）、`pdfCoverObserver`（`src/main.ts:223`）、`loadShelfCover(id, cover)`（`src/main.ts:264`）
- Produces（Task 3 的 CSS 认这些）：
  - `function shelfCover(id?: string): HTMLSpanElement` — 建 `span.shelf-cover`（`aria-hidden="true"`），`id` 以 `pdf-` 开头就设 `dataset.pdfId` 并交给 `pdfCoverObserver`，以 `epub-` 开头就 `void loadShelfCover(id, cover).catch(() => {})`；`id` 缺省返回空白封面。
  - DOM：`span.shelf-folder` 里依次是三层 `span.shelf-cover`，**第一个子元素是最底下那层**（层数组倒过来放，CSS 靠文档顺序叠）；捆那层多一个 class `shelf-bundle`，里面再放一个 `span.shelf-tape`。没有格子时 `span.shelf-folder` 加 class `shelf-empty`，里面不放封面。

- [ ] **Step 1: 抽出 `shelfCover`，书格改用它**

`src/main.ts:1000-1008` 换成 `const cover = shelfCover(info.id)`，其余（选中标记、`addShelfDragHandle(cover)`）不动。

- [ ] **Step 2: `shelfFolderButton` 照 `folderPile(shelfGroups, library, shelfFolderOrders, group)` 放封面**

层数组 `reverse()` 后依次 `icon.append(...)`。捆那层 `cover.classList.add('shelf-bundle')` 并 `append` 一个 `span.shelf-tape`。空数组时 `icon.classList.add('shelf-empty')`。`addShelfDragHandle(icon)` 保持在最后调用。

- [ ] **Step 3: 跑测试和服务，确认没坏**

Run: `node --test test/`
Expected: 全部 PASS。

Run: `node serve.mjs`，打开 `http://127.0.0.1:4173`，书架上建一个文件夹放两本书（一本 EPUB、一本 PDF），一个子文件夹。
Expected: 开发者工具里文件夹格子的 `.shelf-folder` 下有三个 `.shelf-cover`，EPUB 和 PDF 那两层里有 `img`；控制台无报错。样子还没改，是乱的，正常。

- [ ] **Step 4: Commit**

```bash
git add src/main.ts
git commit -m "Put the folder's first three covers inside its shelf tile"
```

---

### Task 3: 书摞的样式和动作

**Files:**
- Modify: `style.css:420-438`（`.shelf-folder` 那一段整段替换）
- Modify: `style.css:462-468`（书格封面的选中、悬停、拖起、聚焦选择器收窄）
- Modify: `style.css:503`（`prefers-reduced-motion` 里加书摞）

**Interfaces:**
- Consumes: Task 2 的 DOM（`.shelf-folder > .shelf-cover`、`.shelf-bundle`、`.shelf-tape`、`.shelf-empty`），按钮上现有的 `:hover`、`.drop-target`、`.lifted`、`:focus-visible`。

数值照试画页（`containers.html` 第 3 种、`nesting.html` 第 1 种）：

| 状态 | 最底层 | 中间层 | 最上层 |
|---|---|---|---|
| 平时 | `rotate(-7deg)` | `rotate(5deg)` | `rotate(-1deg)` |
| 悬停 | `translateX(-6%) rotate(-15deg)` | `translateX(6%) rotate(12deg)` | `translateY(-6%) rotate(-1deg)` |
| `.drop-target` | `translateX(-12%) rotate(-22deg)` | `translateX(12%) rotate(19deg)` | `translateY(-10%) rotate(-1deg)` |

- 每层 `position: absolute; left: 15%; bottom: 9%; width: 70%; margin: 0`，`transform-origin: 50% 90%`，`transition: transform .4s cubic-bezier(.2, .8, .2, 1)`，中间层延迟 `.04s`、最上层 `.08s`。三层用 `.shelf-folder > .shelf-cover:nth-of-type(1|2|3)` 区分。手柄 `.shelf-drag-handle` 也是 `span`，但 Task 2 让它排在三层之后，`nth-of-type(1–3)` 只数到封面。
- 捆：`.shelf-bundle` 去掉 `overflow: hidden`，`box-shadow: 0 2px 0 -1px #f4efe3, 0 3px 0 -1px #0003, 0 5px 0 -1px #ece5d4, 0 6px 0 -1px #0003, 0 8px 12px -3px #0006`（两道书边）。`.shelf-tape` 绝对定位铺满封面，`z-index: 1`，两道渐变画十字布带，布色 `#e9dcbc`：竖带在 `61%–71%`，横带在 `63%–70%`，带边各 1% 的 `#0002`；结用 `::before`，`left: 60%; top: 60%; width: 13%; height: 13%`。
- 空：`.shelf-empty::before` 画 `left: 15%; bottom: 9%; width: 70%; aspect-ratio: 2 / 3; border: 1.5px dashed var(--line-strong)`。
- `.lifted`：整个 `.shelf-folder` `translateY(-6px) scale(1.06)`，和书格一样。
- `:focus-visible`、`.drop-target`：保留 `.shelf-folder` 的 `outline: 2px solid var(--accent); outline-offset: 3px`。
- 删掉旧的 `::before`/`::after` 色板和它们的悬停变色规则。

- [ ] **Step 1: 收窄书格封面的选择器**

`style.css:462-468` 里 `.shelf-grid > button… .shelf-cover` 一律改成 `.shelf-grid > button… > .shelf-cover`，摞里的封面就不吃这些规则。

- [ ] **Step 2: 替换 `.shelf-folder` 段，写书摞**

按上表和上面几条写。

- [ ] **Step 3: 减少动态效果**

`style.css:503` 的 `@media (prefers-reduced-motion: reduce)` 里加 `.shelf-folder, .shelf-folder > .shelf-cover { transition: none; }`。

- [ ] **Step 4: 手测**

Run: `node serve.mjs`，打开 `http://127.0.0.1:4173`。
Expected，逐条看：
- 三本书、一本书、空文件夹、含子文件夹的文件夹，四种样子都对；捆的布带压在封面图上面。
- 悬停扇开，移开收回；拖一本书到文件夹上扇得更开；拖起文件夹整摞放大。
- 浅色、深色都看一遍（深色下布带和书边不刺眼）。
- 开发者工具模拟 `prefers-reduced-motion: reduce`：没有过渡。
- 开发者工具切到触屏模拟：拖动手柄在右上角，不被当成一层书。
- 普通书格的悬停、选中描边、拖起和改之前一样。
- `grep -n "border-radius" style.css` 没有新增。
- 用 Firefox 和 Chromium 各看一次。

- [ ] **Step 5: Commit**

```bash
git add style.css
git commit -m "Draw shelf folders as a fanned pile of covers"
```
