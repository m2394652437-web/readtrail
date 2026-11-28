# AI 读书助手 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 电脑端选中文字后可「询问」「翻译」，本机服务先注入设置里的提示词，再转发给兼容 OpenAI 的接口，回答流式显示在「AI 对话」面板里，可追问，可把回答的一段存为笔记。

**Architecture:** 新建 `ai.mjs`，导出 `createAiHandler({ file })`，管设置读写和对话转发，由 `serve.mjs` 在只许本机访问的检查之后挂到 `/api/ai/`。网页代码全写在 `src/main.ts`：设置表单、Markdown 渲染、对话面板、选区菜单的两个按钮。

**Tech Stack:** Node 内置模块（`node:http`、`node:test`、全局 `fetch`），浏览器 TypeScript 由 `serve.mjs` 去类型后直接发。不加依赖。

**Spec:** `docs/superpowers/specs/2026-11-28-ai-reading-design.md`

## Global Constraints

- 不加任何依赖；服务端只用 Node 内置模块。
- 禁止圆角：任何新 CSS 不写 `border-radius`。CSS 要跨浏览器。
- 只在电脑端出现：网页侧用 `onComputer`（`src/main.ts:43`）判断；服务端 `/api/ai/` 放在 `authorized(request.socket.remoteAddress, undefined, code)` 之后。
- 配置文件 `.ai-config`，JSON，权限 `0o600`，用 `writeAtomic(url, text, 0o600)` 写，加进 `.gitignore`。
- 密钥绝不回给网页。
- 默认提示词（逐字）：
  - ask：`你是读书助手。用户会给出书中的一段原文和一个问题。结合原文回答，说清楚，不绕弯。`
  - translate：`把用户给出的原文翻译成简体中文；原文是中文时，翻译成英文。只输出译文。`
- 工作区里有用户没提交的 `android/`、`README.md`、`index.html`、`src/main.ts`、`.gitignore` 改动。提交时只 `git add -p` 本任务的块，不混进用户的改动。

## Review Focus

1. 上游地址连不上（`fetch` 抛错）：网页应看到一句错误，而不是服务崩溃或请求挂住。→ Task 2 测试 `chat reports unreachable upstream`。
2. 用户在回答流到一半时点「停止」或关页：服务应中止上游请求。→ Task 2 测试 `chat aborts upstream when client leaves`。
3. 地址末尾带 `/`（如 `http://localhost:11434/v1/`）：应拼成 `.../v1/chat/completions`，不出现双斜杠。→ Task 2 测试 `chat forwards prompt, excerpt and key`里用带斜杠的地址。
4. `.ai-config` 只存了部分字段（老版本或手改）：缺的提示词用默认值。→ Task 1 测试 `settings fill missing prompts`。
5. 网页收到的 SSE 一行被拆在两次读取之间：解析不能丢字。→ Task 5 的解析器按缓冲区切行，手测时用长回答确认。

---

### Task 1: AI 设置接口

**Files:**
- Create: `ai.mjs`
- Modify: `library.mjs:40-72`（给 `send`、`HttpError`、`readBody`、`parse` 加 `export`）
- Modify: `serve.mjs:134-138` 之后加路由；`serve.mjs:8` 加 import
- Modify: `.gitignore`（加 `.ai-config`）
- Test: `test/ai.test.mjs`

**Interfaces:**
- Consumes: `writeAtomic(url, text, mode)`、`send(response, status, data)`、`HttpError(status, message)`、`readBody(request, limit)`、`parse(text)`，均来自 `library.mjs`。
- Produces: `export function createAiHandler({ file }: { file: URL }): (request, response) => Promise<void>`。
  - `GET /api/ai/settings` → `{ url, model, prompts: { ask, translate }, configured, hasKey }`。`configured = !!(url && model)`。文件不存在时 url、model 为 `''`，prompts 为默认值。
  - `PUT /api/ai/settings`，body `{ url, key, model, prompts: { ask, translate } }` → 200 返回同 GET 的内容。`key` 为空字符串时保留旧密钥。

- [ ] **Step 1: 写失败的测试**

`test/ai.test.mjs`，照 `test/library.test.mjs:10-19` 的 `serve(t)` 写法，临时目录下 `file = new URL('.ai-config', dir)`，`createServer(createAiHandler({ file }))`。

```js
test('settings hide the key', async t => {
  const { call } = await serve(t)
  const empty = await (await call('/api/ai/settings')).json()
  assert.deepEqual(empty, { url: '', model: '', prompts: DEFAULTS, configured: false, hasKey: false })
  const put = await call('/api/ai/settings', 'PUT', { url: 'http://x/v1', key: 'sk-1', model: 'm', prompts: { ask: 'A', translate: 'T' } })
  assert.equal(put.status, 200)
  const got = await (await call('/api/ai/settings')).json()
  assert.deepEqual(got, { url: 'http://x/v1', model: 'm', prompts: { ask: 'A', translate: 'T' }, configured: true, hasKey: true })
  assert.ok(!JSON.stringify(got).includes('sk-1'))
})

test('blank key keeps the old key', async t => {
  const { call, file } = await serve(t)
  await call('/api/ai/settings', 'PUT', { url: 'http://x', key: 'sk-1', model: 'm', prompts: DEFAULTS })
  await call('/api/ai/settings', 'PUT', { url: 'http://y', key: '', model: 'm', prompts: DEFAULTS })
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).key, 'sk-1')
  assert.equal((statSync(file).mode & 0o777), 0o600)
})

test('settings reject bad input', async t => {
  const { call } = await serve(t)
  assert.equal((await call('/api/ai/settings', 'PUT', { url: 'file:///etc', key: '', model: 'm', prompts: DEFAULTS })).status, 400)
  assert.equal((await call('/api/ai/settings', 'PUT', { url: 'http://x', key: '', model: 'm', prompts: { ask: 1 } })).status, 400)
})

test('settings fill missing prompts', async t => {
  const { call, file } = await serve(t)
  writeFileSync(file, JSON.stringify({ url: 'http://x', model: 'm', prompts: { ask: 'A' } }))
  assert.deepEqual((await (await call('/api/ai/settings')).json()).prompts, { ask: 'A', translate: DEFAULTS.translate })
})
```

`DEFAULTS` 在测试里按 Global Constraints 的两条默认提示词逐字写出。`serve(t)` 返回 `{ call, file }`。

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --test test/ai.test.mjs`
Expected: FAIL，`Cannot find module '../ai.mjs'` 或 `createAiHandler` 未导出。

- [ ] **Step 3: 实现 `createAiHandler({ file })` 的设置部分**

- 每次请求现读 `file`（`ENOENT` 当空配置），跟默认值合并；不缓存，改完立即生效。
- PUT 校验：`url` 是能被 `new URL` 解析的 `http:`/`https:` 地址；`model`、`key` 是字符串且不超过 500 字；`prompts.ask`、`prompts.translate` 是字符串且不超过 20000 字。不合格抛 `new HttpError(400, 'AI 设置不对。')`。body 上限 `1 << 20`。
- 其他方法回 405，其他路径回 404。错误统一照 `library.mjs` 的写法用 `send(response, error.status ?? 500, { error: error.message })`。

`serve.mjs` 在 `authorized` 检查之后、`/api/fonts` 之前加：

```js
if (path.startsWith('/api/ai/')) {
  void handleAi(request, response)
  return
}
```

`const handleAi = createAiHandler({ file: new URL('.ai-config', import.meta.url) })` 放在 `handleLibrary` 旁边。

- [ ] **Step 4: 跑测试，确认通过**

Run: `node --test test/`
Expected: 全部 PASS（含原有 library、sync 测试）。

- [ ] **Step 5: 提交**

```bash
git add ai.mjs library.mjs test/ai.test.mjs
git add -p serve.mjs .gitignore
git commit -m "Add AI settings endpoint"
```

---

### Task 2: AI 对话转发

**Files:**
- Modify: `ai.mjs`
- Test: `test/ai.test.mjs`

**Interfaces:**
- Consumes: Task 1 的 `createAiHandler` 和配置读取。
- Produces: `POST /api/ai/chat`，body `{ action: 'ask'|'translate', book: string, chapter: string, excerpt: string, messages: { role: 'user'|'assistant', content: string }[] }`。成功时原样转发上游的 SSE（`Content-Type: text/event-stream`）；失败时回 JSON `{ error }`：未配置 400，参数不对 400，上游非 200 时 502 且 `error` 带上游状态码，上游连不上 502。

- [ ] **Step 1: 写失败的测试**

测试里起一个假上游 `createServer`，记下收到的 `request.headers` 和 body，回 `text/event-stream`，写两段 `data: {"choices":[{"delta":{"content":"你"}}]}\n\n`、`data: {"choices":[{"delta":{"content":"好"}}]}\n\n`，再写 `data: [DONE]\n\n`。

```js
test('chat forwards prompt, excerpt and key', async t => {
  const upstream = await fakeUpstream(t)  // 返回 { base, seen: [] }
  const { call } = await serve(t)
  await call('/api/ai/settings', 'PUT', { url: upstream.base + '/v1/', key: 'sk-1', model: 'm', prompts: { ask: 'A', translate: 'T' } })
  const res = await call('/api/ai/chat', 'POST', { action: 'ask', book: '书', chapter: '第一章', excerpt: '原文', messages: [{ role: 'user', content: '为什么' }, { role: 'assistant', content: '因为' }, { role: 'user', content: '再说' }] })
  assert.equal(res.status, 200)
  assert.match(await res.text(), /"你"[\s\S]*"好"[\s\S]*\[DONE\]/)
  const { path, headers, body } = upstream.seen[0]
  assert.equal(path, '/v1/chat/completions')
  assert.equal(headers.authorization, 'Bearer sk-1')
  assert.equal(body.model, 'm')
  assert.equal(body.stream, true)
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'A' },
    { role: 'user', content: '书名：书\n章节：第一章\n\n原文：\n原文\n\n问题：为什么' },
    { role: 'assistant', content: '因为' },
    { role: 'user', content: '再说' },
  ])
})

test('chat leaves out empty chapter, question for translate, and empty key', async t => {
  // translate，chapter ''，key ''，messages [{ role: 'user', content: '' }]
  // 断言 body.messages[1].content === '书名：书\n\n原文：\n原文'，headers.authorization === undefined
})

test('chat reports upstream error', async t => {
  // 假上游回 401 + 任意 body；断言 status 502，(await res.json()).error 含 '401'
})

test('chat reports unreachable upstream', async t => {
  // url 设为 'http://127.0.0.1:9'（无人监听）；断言 status 502，有 error 字段
})

test('chat requires settings', async t => {
  // 不 PUT 设置直接 POST；断言 status 400
})

test('chat aborts upstream when client leaves', async t => {
  // 假上游写一段后不结束；网页侧用 AbortController 读到第一段后 abort；
  // 断言假上游的 request 在 1 秒内收到 'close'
})
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `node --test test/ai.test.mjs`
Expected: 新增的 6 个 FAIL（404），Task 1 的仍 PASS。

- [ ] **Step 3: 实现 `/api/ai/chat`**

- 校验：`action` 是 `ask` 或 `translate`；`book`、`chapter`、`excerpt` 是字符串；`messages` 非空数组，元素 `role` 只能是 `user`/`assistant`，`content` 是字符串，第一条是 `user`。body 上限 `1 << 20`。
- 第一条用户消息按下面拼，章节为空省掉那一行，translate 省掉问题段：

```js
const head = '书名：' + book + (chapter ? '\n章节：' + chapter : '') + '\n\n原文：\n' + excerpt
const first = action === 'ask' ? head + '\n\n问题：' + messages[0].content : head
```

- 上游地址：`config.url.replace(/\/+$/, '') + '/chat/completions'`。有密钥才加 `Authorization: Bearer <key>`。
- `const controller = new AbortController()`；`response.on('close', () => controller.abort())`。
- 上游 `ok` 时 `response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' })`，`for await` 读 `upstream.body` 逐块 `response.write`，最后 `end()`。中途 abort 的错误吞掉。
- 上游非 ok：`send(response, 502, { error: 'AI 接口返回 ' + upstream.status + '：' + (await upstream.text()).slice(0, 300) })`。
- `fetch` 抛错（连不上）：`send(response, 502, { error: '连不上 AI 接口。' })`。

- [ ] **Step 4: 跑测试，确认通过**

Run: `node --test test/`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add ai.mjs test/ai.test.mjs
git commit -m "Forward AI chat to an OpenAI-compatible endpoint"
```

---

### Task 3: 设置面板里的「AI 设置」

**Files:**
- Modify: `index.html:18-71`（`#settings` 面板末尾加表单）
- Modify: `src/main.ts`（表单逻辑）
- Modify: `style.css`（如需，仅布局，不写圆角）

**Interfaces:**
- Consumes: Task 1 的 `GET/PUT /api/ai/settings`。
- Produces: `function openAiSettings(message: string): void`——展开「阅读设置」面板和其中的「AI 设置」，状态行显示 `message`，聚焦第一个空着的必填框。Task 5 在未配置时调用它。

- [ ] **Step 1: 加 HTML**

在 `#settings` 面板末尾加 `<details id="ai-settings" hidden>`，`<summary>AI 设置</summary>`，内含 `<form id="ai-settings-form">`：
- `地址` `<input id="ai-url" type="url" placeholder="https://api.openai.com/v1">`
- `密钥` `<input id="ai-key" type="password" autocomplete="off">`，旁注「留空则不改」
- `模型名` `<input id="ai-model">`
- `询问提示词` `<textarea id="ai-prompt-ask">`
- `翻译提示词` `<textarea id="ai-prompt-translate">`
- `<button type="submit">保存</button>` 和 `<p id="ai-settings-status" role="status">`

- [ ] **Step 2: 写表单逻辑**

- `if (onComputer)`：取消 `#ai-settings` 的 `hidden`；首次展开（`toggle` 事件）时 `GET /api/ai/settings` 填表，`hasKey` 为真时密钥框 placeholder 写「已保存」。
- 提交照 `src/weread.ts:242-251`：禁用按钮、状态「正在保存…」、`PUT` JSON、成功「已保存。」并清空密钥框、失败显示服务端 `error`。
- 网页侧保存一份最近的 `configured`，供 Task 5 判断；保存成功后更新它。

- [ ] **Step 3: 浏览器手测**

Run: `node serve.mjs`，打开 `http://127.0.0.1:4173`。
Expected: 「阅读设置」底部有「AI 设置」；填写保存后刷新页面，地址、模型、提示词还在，密钥框为空、提示「已保存」；`.ai-config` 权限为 `-rw-------`。用局域网 IP 打开时看不到「AI 设置」。

- [ ] **Step 4: 提交**

```bash
git add -p index.html src/main.ts style.css
git commit -m "Add AI settings form"
```

---

### Task 4: Markdown 渲染

**Files:**
- Modify: `src/main.ts`

**Interfaces:**
- Produces: `function renderMarkdown(text: string): DocumentFragment`。

- [ ] **Step 1: 实现 `renderMarkdown`**

只用 `document.createElement`、`textContent`、`append`，不用 `innerHTML`。先按行分块，再对块内文字做行内解析：
- 块：`#`~`######` 标题；空行分段；段内换行变 `<br>`；`-`/`*`/`1.` 列表，缩进 2 格以上算一层嵌套，再深当同一层；`>` 引用；```` ``` ```` 围起的代码块（`<pre><code>`，内容原样）；`|` 开头且第二行是 `|---|` 形式的表格。
- 行内：`` `code` ``、`**粗**`、`*斜*`/`_斜_`、`[字](url)`。链接只在 `new URL(url).protocol` 是 `http:` 或 `https:` 时建 `<a target="_blank" rel="noopener noreferrer">`，否则当普通文字。
- 其余一律当文字，HTML 标签原样显示。
- 文件末尾加一行 `// shortcut: 自写的小渲染器，不支持数学、图片和多层嵌套；回答格式更复杂时再换库。`

- [ ] **Step 2: 浏览器控制台手测**

在页面控制台临时暴露或在 Task 5 面板里贴一段固定文本，覆盖：两级标题、带嵌套的列表、引用、代码块里有 `**`、行内代码、粗斜体、一个 `https` 链接、一个 `javascript:alert(1)` 链接、一张表格、一段 `<img src=x onerror=alert(1)>`。
Expected: 各元素正确；`javascript:` 链接显示为文字；`<img ...>` 显示为文字，不弹窗。

- [ ] **Step 3: 提交**

```bash
git add -p src/main.ts
git commit -m "Render Markdown in AI replies"
```

---

### Task 5: 「AI 对话」面板和选区菜单

**Files:**
- Modify: `index.html:95-108` 之后（新面板）、`index.html:174-179`（两个按钮）
- Modify: `src/main.ts`
- Modify: `style.css`（如需，不写圆角）

**Interfaces:**
- Consumes: Task 2 的 `POST /api/ai/chat`；Task 3 的 `openAiSettings(message)` 和 `configured`；Task 4 的 `renderMarkdown(text)`；现有 `noteGroup(position)`（`src/main.ts:532`）、`addNote(fields)`（`src/main.ts:1466`）、`menuExcerpt`、`selectionActions`、`onComputer`。

- [ ] **Step 1: 加 HTML**

- `#selection-actions` 里加 `<button id="selection-ask" type="button" hidden>询问</button>` 和 `<button id="selection-translate" type="button" hidden>翻译</button>`。
- `#notebook` 之后照它的结构加 `<details name="reader-panels" id="ai-chat" class="panel" hidden>`，`<summary class="button">AI 对话</summary>`，`<aside class="panel-body reading-sidebar" aria-label="AI 对话">`，`reading-sidebar-scroll` 内依次放：`<p id="ai-chat-head">`（动作名）、`<blockquote id="ai-chat-excerpt">`、`<div id="ai-chat-messages">`、`<form id="ai-chat-form">`（`<textarea id="ai-chat-input">`、`<button id="ai-chat-send" type="submit">发送</button>`）、`<div class="toolbar">`（`<button id="ai-chat-save" type="button" disabled>存为笔记</button>`、`<button id="ai-chat-end" type="button">结束对话</button>`）。两个宽、高调整把手照 `#notebook` 写，`aria-label` 写「调整 AI 对话宽度/高度」；`src/main.ts:2120` 的循环会自动给 `readerHeader` 里所有 `.reading-sidebar` 接上调整，不用另写。

- [ ] **Step 2: 选区菜单**

- `openSelectionMenu` 里：`selection-ask`、`selection-translate` 的 `hidden = !onComputer || !onSelection`。
- 点击时：`selectionActions.hidePopover()`；未 `configured` 调 `openAiSettings('先填好 AI 地址和模型名。')` 后返回；已有对话时 `confirm('结束当前对话？')`，否则返回；然后开始新对话。
- 新对话状态：`{ action, excerpt: menuExcerpt, book: book.name.replace(/\.[^.]+$/, ''), chapter: noteGroup(menuExcerpt.start), messages: [] }`。展开 `#ai-chat`（取消 `hidden`，`open = true`）。询问：聚焦输入框，等用户发送。翻译：立即发送一条 `content: ''` 的用户消息。
- 切换书（打开另一本书的代码路径）时结束对话。

- [ ] **Step 3: 发送与流式显示**

- 发送：把用户消息推入 `messages`，页面上显示为纯文字（翻译的空消息不显示）；新建一个空的 AI 回答元素；按钮变「停止」，点它 `abort()`。
- `fetch('/api/ai/chat', { method: 'POST', body, signal })`。非 200：读 JSON 的 `error` 显示在回答位置，移除这条用户消息以便重发。
- 200：用 `response.body.pipeThrough(new TextDecoderStream())` 读，按缓冲区切行，保留最后一段不完整的行；只处理 `data: ` 开头的行，`[DONE]` 结束，其余 `JSON.parse` 后取 `choices[0].delta.content` 累加；每次累加后 `reply.replaceChildren(renderMarkdown(text))`。
- 结束（正常、停止或出错）：已有文字的回答推入 `messages` 作为 `assistant`；按钮回到「发送」。

- [ ] **Step 4: 存为笔记、结束、折叠**

- 监听 `selectionchange`：选区完全在某条 AI 回答元素内且非空时启用「存为笔记」，否则禁用。
- 「存为笔记」：`addNote({ text: getSelection()!.toString(), at: excerpt.start, excerpt })`，状态行提示「已存为笔记。」。
- 「结束对话」：中止进行中的请求，清空状态和 DOM，`#ai-chat` 收起并 `hidden = true`。
- 折叠面板（`open = false`）不清对话。

- [ ] **Step 5: 浏览器手测**

Run: `node serve.mjs`，配好一个真实或本地（如 Ollama）接口。
Expected:
- 未配置时点「询问」：打开「AI 设置」并提示。
- 「询问」→ 输入问题 → 回答逐段出现并渲染 Markdown；追问能接上前文。
- 「翻译」→ 立即出译文。
- 回答中途点「停止」：停下，已有文字保留，可继续追问。
- 选中回答里一段 → 「存为笔记」→「笔记与画线」里出现，分在原文所在章节，带原文摘录。
- 已有对话时再点「询问」：弹「结束当前对话？」。
- 换一本书：对话消失。
- 手机或局域网 IP 打开：菜单里没有「询问」「翻译」。
- 一个长回答（几百字以上）不丢字、不乱码。

- [ ] **Step 6: 提交**

```bash
git add -p index.html src/main.ts style.css
git commit -m "Ask and translate selected text with AI"
```
