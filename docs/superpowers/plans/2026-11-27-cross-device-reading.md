# 跨设备接着读 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 电脑上的阅迹当总书库，手机在同一个 Wi-Fi 下下载选中的书，离线读，回来同步进度、阅读记录、笔记和最后读的书。

**Architecture:** `serve.mjs` 改为监听局域网，新增 `library.mjs` 把书架、书、记录、最后读的书存进 `data/`。合并规则写在 `src/sync.ts`，服务端和浏览器共用。电脑浏览器（地址是 127.0.0.1/localhost）自动同步，手机浏览器点「同步」才联网；`sw.js` 让手机离线能打开页面。

**Tech Stack:** Node 24+ 内置模块（`node:http`、`node:fs`、`node:test`），浏览器原生 IndexedDB、localStorage、Service Worker、`Uint8Array.prototype.toBase64` / `Uint8Array.fromBase64`。没有依赖。

**Spec:** `docs/superpowers/specs/2026-11-27-cross-device-reading-design.md`

## Global Constraints

- 不引入依赖。服务端只用 Node 内置模块；前端是去掉类型的 TypeScript，只能用可擦除的类型语法（不用 `enum`、参数属性、`namespace`）。
- 同步接口是普通 HTTP + JSON，以后安卓原生应用照用。
- 不用圆角，任何 `border-radius` 都不加。
- 不同步界面设置（`fontSize`、`theme`、`lineSpacing`、`readingFont`、`readingWidth`、`underlineColor`、`sidebarWidth`、`headerOrder`）。
- 手机上不导入新书；微信读书的书不同步。
- 绝不能出的事：同步丢掉任一端的阅读记录或笔记；同一个 Wi-Fi 里的人不经配对读到书库或碰到微信读书 API Key；删掉的笔记或阅读记录同步后又冒出来。
- 界面文字用中文。
- 开始前：`main` 上有一批用户未提交的改动（`serve.mjs`、`src/main.ts`、`style.css`、`index.html` 等），已随分支带过来。动手前先请用户提交或确认这些改动，否则提交会把它们混进来。

## Review Focus

1. **启动时的程序滚动把旧位置当成新位置。** 电脑打开书，`restorePosition` 触发 scroll → `checkpoint`。如果这一步刷新 `positionAt`，手机上更晚的位置同步过来会输。期望：位置没变就不改 `positionAt`。测试放在 Task 1（`mergeRecord` 只看 `positionAt`）和 Task 4 的手动检查。
2. **同步进行中本地又写了记录。** 请求发出后用户又加了笔记，服务端返回的合并结果里没有它。期望：客户端把返回结果再和当前本地记录合并一次，不直接覆盖。测试在 Task 1（`mergeRecord` 交换律、幂等）和 Task 5 Step 3。
3. **旧数据。** 旧笔记没有 `id`，旧 `lastBook` 是字符串，旧记录没有 `positionAt`、`deleted`。期望：读出来自动补齐，不报错，不丢东西。测试在 Task 1（`normalizeRecord`）和 Task 4（`readLast`）。
4. **局域网里的陌生请求。** 不带配对码、带错配对码、用域名（DNS rebinding）访问 `/api/*`，或者从局域网访问 `/api/weread/*`。期望：一律拒绝。测试在 Task 2（`authorized`、`trustedHost`）。
5. **手机上删书时连不上电脑。** 期望：不删，告诉用户原因。手动检查在 Task 6。

---

## 文件

- Create `src/sync.ts`：记录类型、`normalizeRecord`、`mergeRecord`、`newerLast`；书的编码解码；浏览器端调用同步接口的函数。服务端只用前半部分。
- Create `library.mjs`：`createLibraryHandler({ dir, code })`，处理 `/api/library`、`/api/books/*`、`/api/records/*`、`/api/last`；`authorized`、`trustedHost`、`writeAtomic`。
- Create `sw.js`：Service Worker。
- Create `test/sync.test.mjs`、`test/library.test.mjs`。运行：`node --test test/`。
- Modify `serve.mjs`：监听地址、配对码、权限、新路由。
- Modify `src/main.ts`：记录格式、自动同步、手机端界面、触屏选字、注册 Service Worker。
- Modify `index.html`、`style.css`、`.gitignore`、`README.md`。

---

### Task 1: 合并规则 `src/sync.ts`

**Files:**
- Create: `src/sync.ts`
- Modify: `src/main.ts:4-9`（类型改为从 `./sync.js` 导入）
- Test: `test/sync.test.mjs`

**Interfaces:**
- Produces（从 `src/main.ts:4-9` 搬过来并扩展，`main.ts` 改成 `import type { ... } from './sync.js'`）：
  ```ts
  export type Position = { block: number; offset: number; chapter?: number }
  export type Session = { start: string; end: string | null; from: Position; to: Position }
  export type Note = { id: string; updated: string; text: string; at: Position; excerpt?: Excerpt; free?: FreeNotePosition; underline?: true }
  export type Record = { position: Position; positionAt: string; sessions: Session[]; notes: Note[]; deleted: string[] }
  export type LastBook = { id: string; at: string }
  export function normalizeRecord(value: unknown): Record
  export function mergeRecord(a: Record, b: Record): Record
  export function newerLast(a: LastBook | null, b: LastBook | null): LastBook | null
  ```
  `Excerpt`、`FreeNotePosition` 一起搬。`deleted` 放笔记 `id` 和阅读记录 `start`，两者不会撞。时间都是 ISO 字符串，可以直接按字符串比较。

- [ ] **Step 1: 写失败的测试** `test/sync.test.mjs`，`import { normalizeRecord, mergeRecord, newerLast } from '../src/sync.ts'`，用 `node:test` 和 `node:assert/strict`：

  ```js
  const p = (block) => ({ block, offset: 0 })
  const epoch = new Date(0).toISOString()
  const rec = (extra) => ({ position: p(0), positionAt: epoch, sessions: [], notes: [], deleted: [], ...extra })
  const note = (id, updated, text = id) => ({ id, updated, text, at: p(1) })
  const s = (start, end) => ({ start, end, from: p(0), to: p(1) })

  test('normalizeRecord fills old data', () => {
    const r = normalizeRecord({ position: p(3), sessions: [], notes: [{ text: 'a', at: p(1) }] })
    assert.equal(r.positionAt, epoch)
    assert.deepEqual(r.deleted, [])
    assert.match(r.notes[0].id, /^[\w-]{36}$/)
    assert.equal(r.notes[0].updated, epoch)
  })
  test('normalizeRecord turns garbage into an empty record', () => {
    for (const bad of [null, 'x', { sessions: 1, notes: {} }]) {
      assert.deepEqual(normalizeRecord(bad), rec({}))
    }
  })
  test('sessions: union by start, ended and later end wins', () => {
    const m = mergeRecord(
      rec({ sessions: [s('2026-01-01T00:00:00.000Z', null), s('2026-01-02T00:00:00.000Z', '2026-01-02T00:20:00.000Z')] }),
      rec({ sessions: [s('2026-01-01T00:00:00.000Z', '2026-01-01T00:30:00.000Z'), s('2026-01-02T00:00:00.000Z', '2026-01-02T00:40:00.000Z'), s('2026-01-03T00:00:00.000Z', null)] }))
    assert.deepEqual(m.sessions.map(x => x.end), ['2026-01-01T00:30:00.000Z', '2026-01-02T00:40:00.000Z', null])
  })
  test('notes: by id, newer updated wins', () => {
    const m = mergeRecord(rec({ notes: [note('a', '2026-01-02T00:00:00.000Z', 'new'), note('b', epoch)] }),
                          rec({ notes: [note('a', '2026-01-01T00:00:00.000Z', 'old'), note('c', epoch)] }))
    assert.deepEqual(m.notes.map(x => x.text).sort(), ['b', 'c', 'new'])
  })
  test('deleted wins on either side and is unioned', () => {
    const start = '2026-01-01T00:00:00.000Z'
    const m = mergeRecord(rec({ notes: [note('a', '2027-01-01T00:00:00.000Z')], sessions: [s(start, null)] }),
                          rec({ deleted: ['a', start] }))
    assert.deepEqual([m.notes, m.sessions, m.deleted.sort()], [[], [], [start, 'a'].sort()])
  })
  test('position: later positionAt wins', () => {
    const m = mergeRecord(rec({ position: p(5), positionAt: '2026-01-02T00:00:00.000Z' }),
                          rec({ position: p(9), positionAt: '2026-01-01T00:00:00.000Z' }))
    assert.deepEqual(m.position, p(5))
  })
  test('merge is commutative and idempotent', () => {
    const a = rec({ notes: [note('a', epoch)], sessions: [s('2026-01-01T00:00:00.000Z', null)], deleted: ['z'] })
    const b = rec({ notes: [note('b', epoch)], position: p(2), positionAt: '2026-01-01T00:00:00.000Z' })
    const sort = r => ({ ...r, notes: [...r.notes].sort((x, y) => x.id < y.id ? -1 : 1), deleted: [...r.deleted].sort() })
    assert.deepEqual(sort(mergeRecord(a, b)), sort(mergeRecord(b, a)))
    assert.deepEqual(sort(mergeRecord(mergeRecord(a, b), b)), sort(mergeRecord(a, b)))
  })
  test('newerLast picks the later one and survives null', () => {
    const x = { id: 'x', at: '2026-01-01T00:00:00.000Z' }, y = { id: 'y', at: '2026-01-02T00:00:00.000Z' }
    assert.equal(newerLast(x, y), y); assert.equal(newerLast(y, x), y)
    assert.equal(newerLast(null, x), x); assert.equal(newerLast(null, null), null)
  })
  ```

- [ ] **Step 2: 运行，确认失败**

  Run: `node --test test/`
  Expected: FAIL，`Cannot find module '.../src/sync.ts'`。

- [ ] **Step 3: 实现 `src/sync.ts` 的三个函数，改 `src/main.ts:4-9` 的类型导入**

  - `normalizeRecord`：不是对象、或 `sessions`/`notes` 不是数组时，换成空数组；`position` 缺失用 `{ block: 0, offset: 0 }`；`deleted` 只留字符串；笔记缺 `id` 用 `crypto.randomUUID()`，缺 `updated` 用 epoch。这也是服务端的输入校验，所以不信任字段类型。
  - `mergeRecord`：sessions 按 `start` 合并后按 `start` 排序；同一 `start`，有 `end` 的胜，都有取 `end` 更晚的，都没有取 `a` 的。笔记按 `id`，`updated` 更晚的胜，相同取 `a`。合并后去掉 `deleted` 里的 `id` 和 `start`。被选中的条目尽量用 `a` 里的原对象（界面用对象身份认人，见 Task 5）。
  - `src/main.ts` 里所有 `Note`、`Record` 的用法这一步先不改，类型报错由 Task 4 处理；`main.ts` 现在不做类型检查，运行时不受影响。

- [ ] **Step 4: 运行，确认通过**

  Run: `node --test test/`
  Expected: 8 个测试 PASS。

- [ ] **Step 5: 提交**

  ```bash
  git add src/sync.ts src/main.ts test/sync.test.mjs
  git commit -m "Add shared record merge rules"
  ```

---

### Task 2: 服务端书库 `library.mjs`

**Files:**
- Create: `library.mjs`
- Test: `test/library.test.mjs`

**Interfaces:**
- Consumes: `normalizeRecord`、`mergeRecord`、`newerLast`（`import ... from './src/sync.ts'`）。
- Produces:
  ```js
  export function createLibraryHandler({ dir, code }): (request, response) => Promise<void>
  export function authorized(remoteAddress, header, code): boolean   // 回环地址直接通过；否则 header 必须等于 code（timingSafeEqual）
  export function trustedHost(host): boolean  // localhost、127.0.0.1、[::1]、IPv4 字面量、带方括号的 IPv6，可带端口；域名一律 false
  export function writeAtomic(url, text, mode?): void  // 临时文件 + rename，沿用 serve.mjs saveKey 的写法
  ```
  接口（全部 JSON，`Cache-Control: no-store`，错误体 `{ error: '中文原因' }`）：

  | 方法 路径 | 请求体 | 返回 |
  |---|---|---|
  | `GET /api/library` | — | `{ books: { id, name, updated }[] }` |
  | `GET /api/books/<id>` | — | 上传时的书 JSON 原文；没有则 404 |
  | `PUT /api/books/<id>` | 编码后的书（见 Task 3），`id` 必须和路径一致，`name` 是字符串 | `{ updated }`；书架里有则更新 `name`、`updated`，没有则追加 |
  | `DELETE /api/books/<id>` | — | 204；书架和书文件删掉，记录留着 |
  | `POST /api/records/<id>` | `Record` | 合并后的 `Record`；书已删也照样合并保存 |
  | `GET /api/last` | — | `LastBook` 或 `null` |
  | `PUT /api/last` | `LastBook` | 两边较新的那个 |

  `<id>` 必须匹配 `/^[\w-]{1,80}$/`，否则 400。请求体上限：书 256 MB（413），其他 5 MB。文件：`data/library.json`、`data/books/<id>.json`、`data/records/<id>.json`、`data/last.json`，第一次写时 `mkdirSync(..., { recursive: true })`。`dir` 是 `URL`（目录，以 `/` 结尾）。`createLibraryHandler` 内部先检查 `authorized(request.socket.remoteAddress, request.headers['x-reader-code'], code)`，不通过回 401 `{ error: '配对码不对。' }`。

- [ ] **Step 1: 写失败的测试** `test/library.test.mjs`：每个测试用 `mkdtemp` 建临时目录，`createServer(createLibraryHandler({ dir, code: 'secret' })).listen(0, '127.0.0.1')`，用 `fetch` 调。

  - `books round trip`：`PUT /api/books/b1` 发 `{ id: 'b1', name: '书', blocks: [] }` → 200；`GET /api/library` 的 `books` 是 `[{ id: 'b1', name: '书', updated: <ISO> }]`；`GET /api/books/b1` 的 JSON `deepEqual` 原文。再 PUT 一次，`updated` 变大，书架仍只有一条。
  - `put rejects mismatched id`：`PUT /api/books/b1` 发 `{ id: 'b2', name: 'x' }` → 400。
  - `bad id`：`GET /api/books/..%2Fx` → 400。
  - `records merge on the server`：先 POST 带笔记 `a` 的记录，再 POST 带笔记 `b` 的记录，第二次返回的 `notes` 含 `a`、`b`。
  - `delete keeps records`：PUT 书、POST 记录、DELETE 书 → 204；`GET /api/books/b1` 404；`GET /api/library` 空；再 POST 记录仍返回之前的笔记。
  - `last keeps the later one`：PUT `{ id: 'x', at: '2026-01-02T00:00:00.000Z' }`，再 PUT `{ id: 'y', at: '2026-01-01T00:00:00.000Z' }`，返回和随后 GET 都是 `x`。
  - `authorized`：`authorized('127.0.0.1', undefined, 'c')`、`('::1', ...)`、`('::ffff:127.0.0.1', ...)` 为 true；`('192.168.1.5', undefined, 'c')`、`('192.168.1.5', 'wrong', 'c')` 为 false；`('192.168.1.5', 'c', 'c')` 为 true。
  - `trustedHost`：`'127.0.0.1:4173'`、`'localhost:4173'`、`'192.168.1.20:4173'`、`'[::1]:4173'` 为 true；`'evil.example:4173'`、`undefined` 为 false。

- [ ] **Step 2: 运行，确认失败**

  Run: `node --test test/`
  Expected: library 的测试 FAIL，`Cannot find module '.../library.mjs'`。

- [ ] **Step 3: 实现 `library.mjs`**

  书的请求体先读成文本，`JSON.parse` 校验 `id`、`name` 后原样写入，不重新序列化。`library.json` 读不到（ENOENT）当空书架。

- [ ] **Step 4: 运行，确认通过**

  Run: `node --test test/`
  Expected: 全部 PASS。

- [ ] **Step 5: 提交**

  ```bash
  git add library.mjs test/library.test.mjs
  git commit -m "Add server-side library storage and sync API"
  ```

---

### Task 3: 服务改为局域网 + 配对码 + 浏览器端接口函数

**Files:**
- Modify: `serve.mjs`（`routes`、`saveKey`、请求分发、`listen`）
- Modify: `src/sync.ts`（加浏览器端函数）
- Modify: `.gitignore`
- Test: `test/sync.test.mjs`（加书的编码往返）

**Interfaces:**
- Consumes: Task 2 的 `createLibraryHandler`、`authorized`、`trustedHost`、`writeAtomic`。
- Produces（`src/sync.ts`，浏览器用；`Book`、`BookInfo` 类型也搬到这里，`import type { Block } from './document.js'`、`import type { Epub } from './epub.js'`）：
  ```ts
  export type BookInfo = { id: string; name: string; updated?: string }  // updated 只在手机下载的副本上有
  export type RemoteBook = { id: string; name: string; updated: string }
  export class SyncError extends Error {}
  export function encodeBook(book: Book): Promise<object>   // epub.assets 的 Blob 换成 [key, base64, width, height, type]
  export function decodeBook(data: any): Book
  export function listRemote(): Promise<RemoteBook[]>
  export function downloadBook(id: string): Promise<Book>
  export function uploadBook(book: Book): Promise<string>  // 返回 updated
  export function deleteRemoteBook(id: string): Promise<void>
  export function exchangeRecord(id: string, record: Record): Promise<Record>
  export function exchangeLast(last: LastBook | null): Promise<LastBook | null>  // null 时只 GET
  ```
  所有请求带 `X-Reader-Code`，值取 `localStorage['readtrail.v1.syncCode']`（JSON 字符串，和 `saveLocal` 同格式）。`fetch` 抛错时抛 `SyncError('连不上电脑。请确认手机和电脑连着同一个 Wi-Fi，电脑上的阅迹开着。')`；401 抛 `SyncError('配对码不对。')`；其他非 2xx 抛服务端返回的 `error`。

- [ ] **Step 1: 写失败的测试**，在 `test/sync.test.mjs` 加：

  ```js
  test('encodeBook and decodeBook round trip', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })
    const book = { id: 'epub-1', name: 'a.epub', blocks: [{ text: 'x', offset: 0 }],
      epub: { chapters: [], toc: [], images: [], spans: [], assets: [['img/a.png', blob, 10, 20]] } }
    const back = decodeBook(JSON.parse(JSON.stringify(await encodeBook(book))))
    const [key, data, w, h] = back.epub.assets[0]
    assert.deepEqual([key, w, h, data.type, [...await data.bytes()]], ['img/a.png', 10, 20, 'image/png', [1, 2, 3]])
    assert.deepEqual(back.blocks, book.blocks)
  })
  ```

- [ ] **Step 2: 运行，确认失败**

  Run: `node --test test/`
  Expected: FAIL，`encodeBook` 未导出。

- [ ] **Step 3: 实现**

  - `src/sync.ts`：上面的浏览器端函数。base64 用 `await blob.bytes()` 后 `.toBase64()`，解码用 `Uint8Array.fromBase64`。
  - `serve.mjs`：
    - `routes` 加 `'/sync.js': ['src/sync.ts', 'text/javascript']`。
    - `saveKey` 改用 `writeAtomic(keyFile, value + '\n', 0o600)`。
    - 配对码：读 `.sync-code`；没有就生成 8 位，字符取 `abcdefghjkmnpqrstuvwxyz23456789`，用 `crypto.randomInt`，`writeAtomic` 存 `0o600`。
    - 分发：所有 `/api/` 请求先查 `trustedHost(request.headers.host)`，不通过 403。`/api/fonts`、`/api/weread/*` 要求回环地址，否则 403 `{ error: '只能在电脑上使用。' }`。`/api/library`、`/api/books/`、`/api/records/`、`/api/last` 交给 `createLibraryHandler({ dir: new URL('data/', import.meta.url), code })`。
    - `listen(port, process.env.HOST || '0.0.0.0')`。启动时打印 `http://127.0.0.1:端口`，再用 `os.networkInterfaces()` 列出所有非内部 IPv4 地址，最后一行打印 `手机配对码：xxxxxxxx`。
  - `.gitignore` 加 `/data/`、`/.sync-code`、`/.sync-code-*`。

- [ ] **Step 4: 运行测试，再手动验证服务**

  Run: `node --test test/`
  Expected: 全部 PASS。

  Run: `PORT=4199 node serve.mjs`（另开终端），然后：
  - `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4199/api/library` → `200`
  - `curl -s -o /dev/null -w '%{http_code}\n' http://<本机局域网IP>:4199/api/library` → `401`
  - 同上加 `-H "X-Reader-Code: <终端里的码>"` → `200`
  - `curl -s -o /dev/null -w '%{http_code}\n' http://<本机局域网IP>:4199/api/weread/shelf` → `403`
  - `curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: evil.example' http://127.0.0.1:4199/api/library` → `403`
  - `./start.sh` 仍能打开页面。

- [ ] **Step 5: 提交**

  ```bash
  git add serve.mjs src/sync.ts test/sync.test.mjs .gitignore
  git commit -m "Serve on the LAN with a pairing code"
  ```

---

### Task 4: 记录格式改到新结构

**Files:**
- Modify: `src/main.ts`：`openBook` 958-960、`removeNotes` 1221-1226、历史删除 446-450、`checkpoint` 606-612、`addNote` 1262-1265、笔记拖动 1485、笔记编辑 1597、启动 2011-2012

**Interfaces:**
- Consumes: `normalizeRecord`、`Record`、`Note`、`LastBook`。
- Produces（`src/main.ts`，后续任务用）：
  ```ts
  function readLast(): LastBook | null  // 旧格式字符串 → { id, at: epoch }
  function saveLast(id: string | null): void  // 写 { id, at: now }；null 原样写 null
  ```

- [ ] **Step 1: 改读取和每处写入**

  - `openBook`：`record = normalizeRecord(readLocal('record.' + id, null))`。`saveLocal('lastBook', id)` 改为 `if (readLast()?.id !== id) saveLast(id)`，这样启动时恢复同一本书不刷新时间。
  - `checkpoint`：新位置的 `block`、`offset` 和 `record.position` 不同时才写 `positionAt = now` 并 `saveLast(book.id)`。程序滚动回原位不算阅读（Review Focus 1）。
  - `addNote(item: Omit<Note, 'id' | 'updated'>)`：内部补 `id: crypto.randomUUID()`、`updated: now`。
  - 笔记拖动（1485）、编辑文字（1597）：改值时同时写 `note.updated = now`，失败回滚时一起还原。
  - `removeNotes`：把被删笔记的 `id` 推进 `record.deleted`；保存失败时连 `deleted` 一起回滚。
  - 历史删除（446）：同样把 `start` 推进 `record.deleted`。
  - `removeBook` 里的 `readLocal('lastBook')` 和启动处 2011 改用 `readLast()`。

- [ ] **Step 2: 手动验证旧数据**

  在改动前的浏览器里（127.0.0.1）已有书和笔记。改完后 `./start.sh` 打开：
  - 上次的书和位置自动打开。
  - 旧笔记都在；DevTools 里 `localStorage['readtrail.v1.record.<id>']` 保存一次后，每条笔记都有 `id`、`updated`，记录有 `positionAt`、`deleted`。
  - 加一条笔记、删一条笔记、删一条阅读记录，刷新后状态对，`deleted` 里有被删的 `id` 和 `start`。
  - 只打开书不滚动，刷新前后 `positionAt` 不变。
  - `node --test test/` 仍全部 PASS。

- [ ] **Step 3: 提交**

  ```bash
  git add src/main.ts
  git commit -m "Track ids, edit times and deletions in reading records"
  ```

---

### Task 5: 电脑端自动同步

**Files:**
- Modify: `src/main.ts`：`saveRecord` 573-579、`openBook` 944-982、`removeBook` 992、导入 1077-1080 与 1113-1129、启动 2011-2012

**Interfaces:**
- Consumes: Task 3 的浏览器端函数，Task 4 的 `readLast`、`saveLast`。
- Produces（`src/main.ts`，Task 6 用）：
  ```ts
  const onComputer = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
  async function syncRecord(id: string): Promise<void>  // 交换一本书的记录并写回本地
  async function syncAll(): Promise<void>  // 所有本地书的记录 + lastBook；电脑端还上传服务端缺的书
  ```

- [ ] **Step 1: 实现 `syncRecord`**

  读本地记录 → `exchangeRecord` → 把返回值和**此刻**的本地记录再 `mergeRecord` 一次再写回（Review Focus 2）。如果这本书正打开：`record = merged`；`session` 指向 `merged.sessions` 里同 `start` 的那条，没有就把 `session` 推回去；然后 `rebuildUnderlines()`、`paintNotes()`、`paintMarginNotes()`、`paintSidebar()`。不跳位置。

- [ ] **Step 2: 接上自动同步的时机（只在 `onComputer` 时）**

  - `saveRecord` 成功后，3 秒防抖调一次 `syncRecord(book.id)`。失败把 `SyncError` 的消息写进 `status`，下一次保存就是重试。
  - `openBook`：渲染前 `await syncRecord(id)`，失败忽略。这样 `restorePosition` 用的是合并后的位置。
  - 导入：`importBook` 返回 `added` 或 `upgraded` 时，`uploadBook(await loadBook(id))`。
  - `removeBook`：本地删除成功后 `deleteRemoteBook(info.id)`。
  - 启动：先 `await syncAll()`（失败只写 `status`），再 `newerLast(readLast(), 服务端的)` 选书；书不在本地书架就不开。`syncAll` 在电脑端先 `listRemote()`，把本地有、服务端没有的书逐本上传——这就是第一次迁移。

- [ ] **Step 3: 手动验证**

  - 第一次打开后，`data/library.json` 列出所有本地书，`data/books/` 每本一个文件，`data/records/` 每本有记录的书一个文件。
  - 翻几页，3 秒后 `data/records/<id>.json` 的 `position` 跟着变。
  - 用另一个浏览器（或无痕窗口）打开 `http://127.0.0.1:4173`，它的书架为空（电脑端不下载）；在原浏览器加笔记后，用 `curl -X POST` 往 `/api/records/<id>` 发一条带新笔记的记录，原浏览器重新打开这本书，两条笔记都在。
  - 导入一本新书，`data/books/` 多一个文件；从书架删掉它，文件消失，`data/records/` 里的记录还在。

- [ ] **Step 4: 提交**

  ```bash
  git add src/main.ts
  git commit -m "Sync the computer browser library automatically"
  ```

---

### Task 6: 手机端书库、同步按钮、配对

**Files:**
- Modify: `index.html:128-142`（书架区）
- Modify: `src/main.ts`：`paintLibrary` 265-305、`removeBook` 992
- Modify: `style.css`

**Interfaces:**
- Consumes: Task 5 的 `onComputer`、`syncRecord`、`syncAll`；Task 3 的 `listRemote`、`downloadBook`、`SyncError`。

- [ ] **Step 1: 加界面**

  `index.html` 书架里，`.library-imports` 后面加：
  ```html
  <div id="sync-bar" hidden>
    <button id="sync" type="button">同步</button>
    <span id="sync-status" role="status"></span>
  </div>
  <section id="remote-library" hidden aria-labelledby="remote-library-title">
    <h3 id="remote-library-title">电脑书库</h3>
    <div id="remote-books"></div>
    <button id="download-books" type="button" disabled>下载所选</button>
  </section>
  ```
  `!onComputer` 时：显示 `#sync-bar`、`#remote-library`；隐藏 `导入文档`、`添加文件夹`。

- [ ] **Step 2: 实现手机端行为（`!onComputer`）**

  - 「同步」：`syncAll()` 后 `listRemote()`，把服务端有、本地没有的书画进 `#remote-books`，每本一个带复选框的 `<label>`。成功后 `saveLocal('lastSync', now)`，`#sync-status` 显示 `上次同步：` + 本地时间；失败显示 `SyncError` 的消息。遇到 `配对码不对。` 时 `window.prompt('输入电脑终端里显示的配对码')`，存进 `syncCode` 后重试一次。启动时只显示上次同步时间，不联网。
  - 「下载所选」：逐本 `downloadBook` → `storeBook` → 书架追加 `{ id, name, updated }` → `syncRecord(id)`。一本失败不影响已下载的。
  - 「电脑上有新版本」：`paintLibrary` 里，本地 `updated` 早于最近一次 `listRemote` 结果里同 id 的 `updated` 时，书名下加一行这几个字的按钮，点了重新下载并 `openBook(id, true)`。
  - 删书：手机上先 `await syncRecord(info.id)`；失败时 `status` 显示 `没同步成功，先不删：` + 原因，不删。成功后只删本地，不调 `deleteRemoteBook`。确认文字改成 `从手机删除「…」？阅读记录和笔记已同步到电脑。`。

- [ ] **Step 3: 手动验证**（电脑 `./start.sh`；手机 Chrome 按 README 的 flag 设置，打开 `http://电脑IP:4173`）

  - 第一次点「同步」弹出配对码输入；输错显示 `配对码不对。`，输对后出现「电脑书库」列表。
  - 勾两本下载，书架出现这两本，打开能读，位置是电脑上最后读的位置。
  - 手机上加笔记、读几页，点「同步」；电脑刷新后打开这本书，笔记在，位置是手机上的位置。
  - 电脑上删一条笔记，手机同步后那条笔记消失，再同步也不回来。
  - 电脑重新导入同一本 EPUB 的新版本，手机同步后书上出现「电脑上有新版本」。
  - 关掉电脑上的阅迹，手机上删书：提示没同步成功，书还在。

- [ ] **Step 4: 提交**

  ```bash
  git add index.html src/main.ts style.css
  git commit -m "Add phone library download and manual sync"
  ```

---

### Task 7: Service Worker 离线打开

**Files:**
- Create: `sw.js`
- Modify: `serve.mjs`（`routes`）、`src/main.ts`（启动处注册）

- [ ] **Step 1: 实现 `sw.js`**

  缓存名 `readtrail-v1`。`install` 时缓存 `/`、`/style.css`、`/main.js`、`/weread.js`、`/epub.js`、`/document.js`、`/sync.js`，并 `skipWaiting()`。`fetch` 只管这几个路径的 GET：先走网络，成功就更新缓存；网络失败用缓存。`/api/*` 不管。这样电脑上改了代码刷新就生效，手机离线也能开。

  `serve.mjs` 的 `routes` 加 `'/sw.js': ['sw.js', 'text/javascript']`。`src/main.ts` 启动处：`navigator.serviceWorker?.register('/sw.js')`，失败忽略。

- [ ] **Step 2: 手动验证**

  - 电脑 Chrome DevTools → Application → Service Workers 看到 `sw.js` 已激活；Network 勾 Offline 后刷新，页面打开，已有的书能读。
  - 手机：下载两本书后关 Wi-Fi，杀掉 Chrome 再打开 `http://电脑IP:4173`，页面打开，两本书能读、能做笔记；连回 Wi-Fi 点「同步」，笔记到了电脑。

- [ ] **Step 3: 提交**

  ```bash
  git add sw.js serve.mjs src/main.ts
  git commit -m "Open the reader offline with a service worker"
  ```

---

### Task 8: 手机屏幕布局和触屏选字

**Files:**
- Modify: `style.css:313-318`（`@media (max-width: 600px)`）
- Modify: `src/main.ts:1337-1360`（`content` 的 `contextmenu`）

**Interfaces:**
- Produces: `function openSelectionMenu(x: number, y: number, button: number): boolean`，从 `contextmenu` 处理函数里抽出，返回是否弹了菜单（`contextmenu` 据此 `preventDefault`）。

- [ ] **Step 1: 触屏选字**

  `matchMedia('(pointer: coarse)').matches` 时，监听 `document` 的 `selectionchange`，停 500 ms 后若选区不空且在 `content` 里，用选区最后一个 rect 的右下角调 `openSelectionMenu(x, y, 2)`，弹出画线/写笔记菜单。选区收起时关菜单。鼠标设备行为不变。

- [ ] **Step 2: 窄屏布局**

  在 `@media (max-width: 600px)` 里改，直到下面的检查都过。不加圆角。

- [ ] **Step 3: 手动验证**（Chrome DevTools 设备模式 360×740，再上真机）

  - 页面没有横向滚动条；顶栏按钮能全部点到。
  - 书架、阅读设置、笔记、阅读历史面板都能打开、关上，内容不超出屏幕。
  - 正文字号、宽度适合单手读；页边笔记不挡正文。
  - 真机长按选字，松手后出现阅迹的菜单，能画线、能写笔记；写笔记时键盘不挡输入框。
  - 电脑上右键菜单照旧。

- [ ] **Step 4: 提交**

  ```bash
  git add style.css src/main.ts
  git commit -m "Make the reader usable on phone screens"
  ```

---

### Task 9: README

**Files:**
- Modify: `README.md`

- [ ] **Step 1: 写清楚手机怎么用**

  加一节「在手机上读」：
  1. 路由器给电脑绑固定 IP（手机按网址存数据，IP 变了已下载的书就看不见）。
  2. 电脑运行 `./start.sh`，终端里有局域网地址和配对码。
  3. 手机 Chrome 打开 `chrome://flags`，搜 “Insecure origins treated as secure”，填 `http://电脑IP:4173`，启用后重启 Chrome。顶部会一直有一条警告，这是这个开关的代价。
  4. 打开 `http://电脑IP:4173`，书架里点「同步」，输入配对码，勾选要下载的书。
  5. 读完回家连同一个 Wi-Fi，点「同步」。
  6. 书和记录在项目的 `data/` 里，备份这个目录即可；配对码在 `.sync-code`，删掉它重启会换一个新码，手机要重新输入。
  7. 不想让局域网访问时，用 `HOST=127.0.0.1 ./start.sh`。

- [ ] **Step 2: 提交**

  ```bash
  git add README.md
  git commit -m "Document reading on a phone"
  ```
