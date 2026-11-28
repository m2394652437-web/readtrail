import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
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
  })
  return { call, file }
}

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
  assert.equal(statSync(file).mode & 0o777, 0o600)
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

const ask = { action: 'ask', book: '书', chapter: '', excerpt: '原文', messages: [{ role: 'user', content: '问' }] }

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
