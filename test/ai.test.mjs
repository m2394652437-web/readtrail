import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createAiHandler } from '../ai.mjs'

const DEFAULTS = {
  ask: '你是读书助手。用户会给出书中的一段原文和一个问题。结合原文回答，说清楚，不绕弯。',
  translate: '把用户给出的原文翻译成简体中文；原文是中文时，翻译成英文。只输出译文。',
}

async function listen(t, handler) {
  const server = createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return 'http://127.0.0.1:' + server.address().port
}

async function serve(t) {
  const file = new URL('.ai-config', pathToFileURL(await mkdtemp(join(tmpdir(), 'reader-')) + '/'))
  const base = await listen(t, createAiHandler({ file }))
  const call = (path, method = 'GET', body, signal) => fetch(base + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body), signal,
    headers: { Origin: base, 'Content-Type': 'application/json' },
  })
  return { call, file }
}

test('settings hide the key', async t => {
  const { call } = await serve(t)
  const empty = await (await call('/api/ai/settings')).json()
  const { templates, polishVersion } = empty
  assert.match(polishVersion, /^[a-f0-9]{64}$/)
  assert.match(templates.ask, /\{\{question\}\}/)
  assert.deepEqual(empty, { polishVersion, url: '', model: '', codexModel: '', codexEffort: '', prompts: DEFAULTS, templates, configured: false, hasKey: false })
  const put = await call('/api/ai/settings', 'PUT', { url: 'http://x/v1', key: 'sk-1', model: 'm', prompts: { ask: 'A', translate: 'T' } })
  assert.equal(put.status, 200)
  const got = await (await call('/api/ai/settings')).json()
  assert.deepEqual(got, { polishVersion, url: 'http://x/v1', model: 'm', codexModel: '', codexEffort: '', prompts: { ask: 'A', translate: 'T' }, templates, configured: true, hasKey: true })
  assert.ok(!JSON.stringify(got).includes('sk-1'))
})

test('Codex model and effort persist independently of the API model and can be cleared', async t => {
  const { call, file } = await serve(t)
  const config = { provider: 'codex', url: '', key: '', model: 'api-model', prompts: DEFAULTS }
  writeFileSync(file, JSON.stringify(config))
  assert.equal((await (await call('/api/ai/settings')).json()).codexModel, '')

  assert.equal((await call('/api/ai/settings', 'PUT', { ...config, codexModel: ' codex-model ', codexEffort: 'high' })).status, 200)
  assert.equal((await call('/api/ai/settings', 'PUT', { ...config, provider: 'api', url: 'http://x' })).status, 200)
  const saved = await (await call('/api/ai/settings')).json()
  assert.equal(saved.model, 'api-model')
  assert.equal(saved.codexModel, 'codex-model')
  assert.equal(saved.codexEffort, 'high')

  const cleared = await call('/api/ai/settings', 'PUT', { ...config, codexModel: '' })
  assert.equal(cleared.status, 200)
  const auto = await cleared.json()
  assert.equal(auto.codexModel, '')
  assert.equal(auto.codexEffort, '')
})

test('blank key keeps the old key', async t => {
  const { call, file } = await serve(t)
  await call('/api/ai/settings', 'PUT', { url: 'http://x', key: 'sk-1', model: 'm', prompts: DEFAULTS })
  await call('/api/ai/settings', 'PUT', { url: 'http://y', key: '', model: 'm', prompts: DEFAULTS })
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).key, 'sk-1')
  assert.equal(statSync(file).mode & 0o777, 0o600)
})

test('changing the Codex selection persists across handler restarts without replacing other settings', async t => {
  const { call, file } = await serve(t)
  const config = { provider: 'codex', url: 'http://x', key: 'sk-1', model: 'api-model', prompts: { ask: 'A', translate: 'T' } }
  assert.equal((await call('/api/ai/settings', 'PUT', config)).status, 200)
  const selection = { codexModel: 'chosen-model', codexEffort: 'high' }
  const saved = await call('/api/ai/settings', 'PATCH', selection)
  assert.equal(saved.status, 200)
  assert.deepEqual(await saved.json(), selection)

  const base = await listen(t, createAiHandler({ file }))
  const restored = await (await fetch(base + '/api/ai/settings')).json()
  assert.equal(restored.codexModel, selection.codexModel)
  assert.equal(restored.codexEffort, selection.codexEffort)
  assert.equal(restored.provider, 'codex')
  assert.equal(restored.model, config.model)
  assert.deepEqual(restored.prompts, config.prompts)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).key, config.key)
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

async function fakeUpstream(t, reply) {
  const seen = []
  const base = await listen(t, async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    seen.push({ path: request.url, headers: request.headers, body: JSON.parse(body), request })
    if (reply) return reply(request, response)
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.write('data: {"choices":[{"delta":{"content":"你"}}]}\n\n')
    response.write('data: {"choices":[{"delta":{"content":"好"}}]}\n\n')
    response.end('data: [DONE]\n\n')
  })
  return { base, seen }
}

const configure = (call, url, key = 'sk-1') =>
  call('/api/ai/settings', 'PUT', { url, key, model: 'm', prompts: { ask: 'A', translate: 'T' } })

test('chat forwards prompt, excerpt and key', async t => {
  const upstream = await fakeUpstream(t)
  const { call } = await serve(t)
  await configure(call, upstream.base + '/v1/')
  const res = await call('/api/ai/chat', 'POST', { action: 'ask', book: '书', chapter: '第一章', excerpt: '原文', messages: [{ role: 'user', content: '为什么' }, { role: 'assistant', content: '因为' }, { role: 'user', content: '再说' }] })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /text\/event-stream/)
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
  const upstream = await fakeUpstream(t)
  const { call } = await serve(t)
  await configure(call, upstream.base, '')
  const res = await call('/api/ai/chat', 'POST', { action: 'translate', book: '书', chapter: '', excerpt: '原文', messages: [{ role: 'user', content: '' }] })
  assert.equal(res.status, 200)
  await res.text()
  const { headers, body } = upstream.seen[0]
  assert.equal(headers.authorization, undefined)
  assert.deepEqual(body.messages, [{ role: 'system', content: 'T' }, { role: 'user', content: '书名：书\n\n原文：\n原文' }])
})

test('polish uses fixed Chinese editing instructions with existing settings', async t => {
  const upstream = await fakeUpstream(t)
  const { call } = await serve(t)
  await configure(call, upstream.base, '')
  const res = await call('/api/ai/chat', 'POST', { action: 'polish', book: '书', chapter: '第一章', excerpt: '“原文”[15]', messages: [{ role: 'user', content: '' }] })
  assert.equal(res.status, 200)
  await res.text()
  const [system, user] = upstream.seen[0].body.messages
  assert.equal(system.role, 'system')
  assert.match(system.content, /直接引语逐字保留/)
  assert.match(system.content, /只输出润色后的正文/)
  assert.deepEqual(user, { role: 'user', content: '书名：书\n章节：第一章\n\n【正文】\n“原文”[15]' })
})

test('gloss uses fixed dictionary instructions with selected text and context', async t => {
  const upstream = await fakeUpstream(t)
  const { call } = await serve(t)
  await configure(call, upstream.base, '')
  const res = await call('/api/ai/chat', 'POST', {
    action: 'gloss',
    book: 'The Great Gatsby',
    chapter: 'Chapter 1',
    excerpt: 'ephemeral',
    messages: [{ role: 'user', content: 'It was an ephemeral moment.' }],
  })
  assert.equal(res.status, 200)
  await res.text()
  const [system, user] = upstream.seen[0].body.messages
  assert.equal(system.role, 'system')
  assert.match(system.content, /词典/)
  assert.match(system.content, /只输出释义正文/)
  assert.deepEqual(user, {
    role: 'user',
    content: '书名：The Great Gatsby\n章节：Chapter 1\n\n选中文本：ephemeral\n\n上下文：It was an ephemeral moment.',
  })
})

const ask = { action: 'ask', book: '书', chapter: '', excerpt: '原文', messages: [{ role: 'user', content: '问' }] }

test('polish model overrides are scoped to the request and current provider and prompt', async t => {
  const upstream = await fakeUpstream(t)
  const { call } = await serve(t)
  const { polishVersion: version } = await (await configure(call, upstream.base)).json()
  const options = { provider: 'api', version, model: 'other/model' }
  const send = polishOptions => call('/api/ai/chat', 'POST', { ...ask, action: 'polish', polishOptions })
  assert.equal((await send({ ...options, version: 'old' })).status, 409)
  assert.equal((await send({ ...options, provider: 'codex' })).status, 409)
  assert.equal((await send({ ...options, model: 'bad\nmodel' })).status, 400)
  assert.equal((await send({ ...options, effort: 'high' })).status, 400)
  assert.equal((await send(options)).status, 200)
  assert.equal(upstream.seen.length, 1)
  assert.equal(upstream.seen[0].body.model, 'other/model')
  assert.equal((await (await call('/api/ai/settings')).json()).model, 'm')
})

test('saved custom template controls the message sent to the model', async t => {
  const { base, seen } = await fakeUpstream(t)
  const { call } = await serve(t)
  const templates = { ask: '位置 {{chapter}}\n{{excerpt}}\n{{question}}', translate: '{{excerpt}}' }
  const saved = await call('/api/ai/settings', 'PUT', { url: base, key: '', model: 'm', prompts: DEFAULTS, templates })
  assert.equal(saved.status, 200)
  assert.deepEqual((await (await call('/api/ai/settings')).json()).templates, templates)
  const res = await call('/api/ai/chat', 'POST', { ...ask, chapter: '第一章', excerpt: '原文含 {{book}}' })
  assert.equal(res.status, 200)
  await res.text()
  assert.equal(seen[0].body.messages[1].content, '位置 第一章\n原文含 {{book}}\n问')
})

test('Reader authorizes and runs Codex in its own credential directory', async t => {
  const bin = await mkdtemp(join(tmpdir(), 'reader-codex-test-'))
  const { call, file } = await serve(t)
  const terminalAuth = join(bin, 'auth.json')
  const trace = join(bin, 'trace')
  const authWithClaims = claims => JSON.stringify({ tokens: {
    id_token: 'header.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.signature',
    access_token: 'fixture-access-token',
    refresh_token: 'fixture-refresh-token',
  } })
  writeFileSync(terminalAuth, 'terminal credentials')
  writeFileSync(join(bin, 'codex'), `#!/bin/sh
printf '%s\\n' "$CODEX_HOME" >> "$READER_TEST_TRACE"
case "$*" in
  *--device-auth*) printf '%s\\n' '${authWithClaims({ email: 'reader@example.test' })}' > "$CODEX_HOME/auth.json" ;;
  *"login status"*) test -f "$CODEX_HOME/auth.json" && printf 'Logged in using ChatGPT' ;;
  *" exec "*) cat >/dev/null
    echo "$*" > "$READER_TEST_TRACE.args"
    printf '%s\\n' '{"type":"item.completed","item":{"type":"agent_message","text":"Reader reply"}}' ;;
esac
`, { mode: 0o700 })
  const previous = { PATH: process.env.PATH, CODEX_HOME: process.env.CODEX_HOME, READER_TEST_TRACE: process.env.READER_TEST_TRACE }
  Object.assign(process.env, { PATH: bin + ':' + previous.PATH, CODEX_HOME: bin, READER_TEST_TRACE: trace })
  t.after(async () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(bin, { recursive: true, force: true })
  })

  assert.equal((await call('/api/ai/settings', 'PUT', { provider: 'codex', url: '', key: '', model: '', prompts: DEFAULTS })).status, 200)
  assert.deepEqual(await (await call('/api/ai/codex-status')).json(), { signedIn: false })
  assert.equal((await call('/api/ai/codex-login', 'POST')).status, 200)
  let status
  for (let attempt = 0; attempt < 50; attempt++) {
    status = (await (await call('/api/ai/codex-login')).json()).status
    if (status !== 'pending') break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(status, 'complete')
  assert.deepEqual(await (await call('/api/ai/codex-status')).json(), { signedIn: true, email: 'reader@example.test' })
  const reply = await call('/api/ai/chat', 'POST', ask)
  assert.equal(reply.status, 200)
  assert.match(await reply.text(), /Reader reply/)
  const readerHome = fileURLToPath(file) + '-codex'
  assert.deepEqual(readFileSync(trace, 'utf8').trim().split('\n'), Array(4).fill(readerHome))
  const { polishVersion: version } = await (await call('/api/ai/settings')).json()
  const polishOptions = { version, provider: 'codex', model: 'my-model', effort: 'high' }
  const polished = await call('/api/ai/chat', 'POST', { ...ask, action: 'polish', polishOptions })
  assert.equal(polished.status, 200)
  const args = readFileSync(trace + '.args', 'utf8')
  assert.match(args, /--model=my-model/)
  assert.match(args, /model_reasoning_effort="high"/)
  assert.equal(statSync(readerHome).mode & 0o777, 0o700)
  assert.equal(readFileSync(terminalAuth, 'utf8'), 'terminal credentials')

  writeFileSync(join(readerHome, 'auth.json'), authWithClaims({
    'https://api.openai.com/profile': { email: 'switched@example.test' },
  }))
  assert.deepEqual(await (await call('/api/ai/codex-status')).json(), { signedIn: true, email: 'switched@example.test' })
  writeFileSync(join(readerHome, 'auth.json'), 'invalid credentials')
  assert.deepEqual(await (await call('/api/ai/codex-status')).json(), { signedIn: true })
})

test('chat reports upstream error', async t => {
  const upstream = await fakeUpstream(t, (request, response) => response.writeHead(401).end('bad key'))
  const { call } = await serve(t)
  await configure(call, upstream.base)
  const res = await call('/api/ai/chat', 'POST', ask)
  assert.equal(res.status, 502)
  assert.match((await res.json()).error, /401/)
})

test('chat reports unreachable upstream', async t => {
  const { call } = await serve(t)
  await configure(call, 'http://127.0.0.1:9')
  const res = await call('/api/ai/chat', 'POST', ask)
  assert.equal(res.status, 502)
  assert.ok((await res.json()).error)
})

test('chat requires settings and valid input', async t => {
  const { call } = await serve(t)
  assert.equal((await call('/api/ai/chat', 'POST', ask)).status, 400)
  await configure(call, 'http://127.0.0.1:9')
  assert.equal((await call('/api/ai/chat', 'POST', { ...ask, action: 'other' })).status, 400)
  assert.equal((await call('/api/ai/chat', 'POST', { ...ask, messages: [{ role: 'system', content: 'x' }] })).status, 400)
})

test('chat aborts upstream when client leaves', async t => {
  let closed
  const gone = new Promise(resolve => { closed = resolve })
  const upstream = await fakeUpstream(t, (request, response) => {
    response.on('close', closed)
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.write('data: {"choices":[{"delta":{"content":"你"}}]}\n\n')
  })
  const { call } = await serve(t)
  await configure(call, upstream.base)
  const controller = new AbortController()
  const res = await call('/api/ai/chat', 'POST', ask, controller.signal)
  await res.body.getReader().read()
  controller.abort()
  await Promise.race([gone, new Promise((_, reject) => setTimeout(() => reject(new Error('upstream still open')), 1000))])
})
