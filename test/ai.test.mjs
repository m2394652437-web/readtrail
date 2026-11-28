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
