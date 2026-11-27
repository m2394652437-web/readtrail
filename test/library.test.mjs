import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createLibraryHandler, authorized, trustedHost } from '../library.mjs'

async function serve(t) {
  const dir = pathToFileURL(await mkdtemp(join(tmpdir(), 'reader-')) + '/')
  const server = createServer(createLibraryHandler({ dir, code: 'secret' }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  return (path, method = 'GET', body) => fetch(base + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
  })
}
const note = id => ({ id, updated: '2026-01-01T00:00:00.000Z', text: id, at: { block: 0, offset: 0 } })
const record = notes => ({ position: { block: 0, offset: 0 }, positionAt: '2026-01-01T00:00:00.000Z', sessions: [], notes, deleted: [] })

test('books round trip', async t => {
  const call = await serve(t)
  const book = { id: 'b1', name: '书', blocks: [] }
  assert.equal((await call('/api/books/b1', 'PUT', book)).status, 200)
  const { books } = await (await call('/api/library')).json()
  assert.equal(books.length, 1)
  assert.deepEqual([books[0].id, books[0].name], ['b1', '书'])
  assert.ok(!Number.isNaN(Date.parse(books[0].updated)))
  assert.deepEqual(await (await call('/api/books/b1')).json(), book)
  await new Promise(resolve => setTimeout(resolve, 5))
  const { updated } = await (await call('/api/books/b1', 'PUT', book)).json()
  assert.ok(updated > books[0].updated)
  assert.equal((await (await call('/api/library')).json()).books.length, 1)
})

test('put rejects mismatched id', async t => {
  const call = await serve(t)
  assert.equal((await call('/api/books/b1', 'PUT', { id: 'b2', name: 'x' })).status, 400)
})

test('bad id', async t => {
  const call = await serve(t)
  assert.equal((await call('/api/books/..%2Fx')).status, 400)
})

test('records merge on the server', async t => {
  const call = await serve(t)
  await call('/api/records/b1', 'POST', record([note('a')]))
  const merged = await (await call('/api/records/b1', 'POST', record([note('b')]))).json()
  assert.deepEqual(merged.notes.map(n => n.id).sort(), ['a', 'b'])
})

test('delete keeps records', async t => {
  const call = await serve(t)
  await call('/api/books/b1', 'PUT', { id: 'b1', name: '书', blocks: [] })
  await call('/api/records/b1', 'POST', record([note('a')]))
  assert.equal((await call('/api/books/b1', 'DELETE')).status, 204)
  assert.equal((await call('/api/books/b1')).status, 404)
  assert.deepEqual((await (await call('/api/library')).json()).books, [])
  const merged = await (await call('/api/records/b1', 'POST', record([]))).json()
  assert.deepEqual(merged.notes.map(n => n.id), ['a'])
})

test('last keeps the later one', async t => {
  const call = await serve(t)
  assert.equal(await (await call('/api/last')).json(), null)
  await call('/api/last', 'PUT', { id: 'x', at: '2026-01-02T00:00:00.000Z' })
  assert.equal((await (await call('/api/last', 'PUT', { id: 'y', at: '2026-01-01T00:00:00.000Z' })).json()).id, 'x')
  assert.equal((await (await call('/api/last')).json()).id, 'x')
})

test('authorized', () => {
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(authorized(address, undefined, 'c'), true)
  assert.equal(authorized('192.168.1.5', undefined, 'c'), false)
  assert.equal(authorized('192.168.1.5', 'wrong', 'c'), false)
  assert.equal(authorized('192.168.1.5', 'c', 'c'), true)
})

test('trustedHost', () => {
  for (const host of ['127.0.0.1:4173', 'localhost:4173', '192.168.1.20:4173', '[::1]:4173']) assert.equal(trustedHost(host), true)
  for (const host of ['evil.example:4173', undefined]) assert.equal(trustedHost(host), false)
})
