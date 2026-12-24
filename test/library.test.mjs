import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createLibraryHandler, authorized, trustedHost } from '../library.mjs'

async function serve(t, directory) {
  const dir = directory ?? pathToFileURL(await mkdtemp(join(tmpdir(), 'reader-')) + '/')
  const server = createServer(createLibraryHandler({ dir, code: 'secret' }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  return (path, method = 'GET', body, headers) => fetch(base + path, {
    method, headers, body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body),
  })
}
const note = id => ({ id, updated: '2026-01-01T00:00:00.000Z', text: id, at: { block: 0, offset: 0 } })
const record = notes => ({ position: { block: 0, offset: 0 }, positionAt: '2026-01-01T00:00:00.000Z', sessions: [], notes, deleted: [] })

test('native import uses the shared book format and preserves an existing copy', async t => {
  const call = await serve(t)
  const text = Buffer.from('# 标题\n正文')
  const upload = name => call('/api/import', 'POST', text, { 'x-reader-filename': encodeURIComponent(name) })
  const first = await upload('笔记.md')
  assert.equal(first.status, 201)
  const { id, added } = await first.json()
  assert.equal(added, true)
  assert.deepEqual(await (await upload('另一个名字.txt')).json(), { id, added: false })
  const book = await (await call('/api/books/' + id)).json()
  assert.equal(book.name, '笔记.md')
  assert.deepEqual(book.blocks, [{ text: '# 标题', offset: 0 }, { text: '正文', offset: 5 }])
  assert.equal((await upload('../笔记.md')).status, 400)
})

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

test('shelf exposes EPUB metadata independently of the filename', async t => {
  const call = await serve(t)
  const book = { id: 'epub-1', name: 'folder/archive.epub', epub: { title: ' 测试书 ', author: '甲、乙' } }
  assert.equal((await call('/api/books/epub-1', 'PUT', book)).status, 200)
  const { books: [item] } = await (await call('/api/library')).json()
  assert.deepEqual([item.name, item.title, item.author], [book.name, '测试书', '甲、乙'])
  assert.deepEqual(await (await call('/api/books/epub-1')).json(), book)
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
  assert.deepEqual(await (await call('/api/library')).json(), { books: [], deleted: ['b1'] })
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

test('shelf exchanges persist concurrent edits and keep their tombstones', async t => {
  const call = await serve(t)
  const empty = { groups: {}, placements: {}, orders: {} }
  assert.deepEqual(await (await call('/api/shelf')).json(), empty)
  assert.equal((await call('/api/shelf', 'POST', { groups: {} })).status, 400)
  const folder = { at: 1, value: { name: '文件夹', parentId: null } }
  const desktop = { ...empty, groups: { a: folder }, orders: { '': { at: 1, value: ['group:a'] } } }
  const phone = { ...empty, placements: { b: { at: 2, value: 'a' } } }
  const responses = await Promise.all([call('/api/shelf', 'POST', desktop), call('/api/shelf', 'POST', phone)])
  assert.deepEqual(responses.map(response => response.status), [200, 200])
  assert.deepEqual(await (await call('/api/shelf')).json(), { ...desktop, placements: phone.placements })
  assert.deepEqual(await (await call('/api/shelf', 'POST', empty)).json(), { ...desktop, placements: phone.placements })
  const deleted = { ...empty, groups: { a: { at: 3, value: null } } }
  await call('/api/shelf', 'POST', deleted)
  const stale = { ...desktop, groups: { a: { ...folder, at: 4 } } }
  assert.deepEqual(await (await call('/api/shelf', 'POST', stale)).json(), { ...deleted, placements: phone.placements, orders: desktop.orders })
})

test('PDF download returns raw bytes while JSON clients retain the book payload', async t => {
  const call = await serve(t)
  const id = 'pdf-fixture'
  const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from([0, 128, 255])])
  const book = { id, name: 'PDF', blocks: [], pdf: pdf.toString('base64') }
  const path = '/api/books/' + id
  assert.equal((await call(path, 'PUT', book)).status, 200)
  const response = await call(path + '?format=pdf')
  assert.equal(response.headers.get('content-type'), 'application/pdf')
  assert.equal(Number(response.headers.get('content-length')), pdf.length)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), pdf)
  assert.deepEqual(await (await call(path)).json(), book)
})

test('PDF download handles padding, Unicode metadata, legacy layouts and malformed files', async t => {
  const dir = pathToFileURL(await mkdtemp(join(tmpdir(), 'reader-pdf-')) + '/')
  const call = await serve(t, dir)
  const id = 'pdf-x'
  const path = '/api/books/' + id
  const file = new URL('books/' + id + '.json', dir)
  for (const value of ['a', 'ab', 'abc']) {
    const book = { id, name: '中文📖', pdf: Buffer.from(value).toString('base64') }
    await call(path, 'PUT', book)
    assert.equal(await (await call(path + '?format=pdf')).text(), value)
  }
  for (const json of [
    '{"id":"pdf-x","pdf":"YWJj","name":"legacy"}',
    '{"id":"pdf-x","pdf":"\\u0059WJj"}',
    '{"id":"pdf-x","meta":{"pdf":"YQ=="},"pdf":"YWJj"}',
    '{"id":"pdf-x","pdf":"YQ==","pdf":"YWJj"}',
  ]) {
    await writeFile(file, json)
    assert.equal(await (await call(path + '?format=pdf')).text(), 'abc')
  }
  await writeFile(file, '{"id":"pdf-x","pdf":"YW\nj"}')
  assert.equal((await call(path + '?format=pdf')).status, 400)
  await writeFile(file, '{"id":"other","pdf":"YWJj"}')
  assert.equal((await call(path + '?format=pdf')).status, 404)
})

test('calendar reads completed sessions without exposing notes or modifying records', async t => {
  const dir = pathToFileURL(await mkdtemp(join(tmpdir(), 'reader-calendar-')) + '/')
  const call = await serve(t, dir)
  assert.deepEqual(await (await call('/api/calendar')).json(), { books: [] })
  assert.equal((await call('/api/calendar', 'POST', {})).status, 405)
  for (const id of ['first', 'empty', 'removed']) {
    await call('/api/books/' + id, 'PUT', { id, name: id + '.md', blocks: [] })
  }
  await call('/api/books/removed', 'DELETE')
  await call('/api/records/first', 'POST', record([]))
  const file = new URL('records/first.json', dir)
  const start = '2026-01-31T23:55:00Z'
  const end = '2026-02-01T00:15:00Z'
  const deleted = '2026-01-30T10:00:00Z'
  const raw = JSON.stringify({
    ...record([note('private')]),
    sessions: [
      { start, end: null },
      { start, end, from: { block: 1 } },
      { start, end: '2026-02-01T00:05:00Z' },
      { start: deleted, end },
      { start: end, end: null },
      { start: 'invalid', end },
    ],
    deleted: [deleted],
  })
  await writeFile(file, raw)
  assert.deepEqual(await (await call('/api/calendar')).json(), { books: [
    { id: 'first', name: 'first.md', sessions: [{ start, end }] },
    { id: 'empty', name: 'empty.md', sessions: [] },
  ] })
  assert.equal(await readFile(file, 'utf8'), raw)
  await assert.rejects(readFile(new URL('records/empty.json', dir)), { code: 'ENOENT' })
})

test('recent returns positionAt for active books and excludes deleted books', async t => {
  const call = await serve(t)
  assert.deepEqual(await (await call('/api/recent')).json(), { recent: {} })
  assert.equal((await call('/api/recent', 'POST', {})).status, 405)

  await call('/api/books/b1', 'PUT', { id: 'b1', name: '书一', blocks: [] })
  await call('/api/books/b2', 'PUT', { id: 'b2', name: '书二', blocks: [] })
  await call('/api/books/b3', 'PUT', { id: 'b3', name: '书三', blocks: [] })
  await call('/api/records/b1', 'POST', {
    position: { block: 1, offset: 0 },
    positionAt: '2026-05-01T10:00:00.000Z',
    sessions: [],
    notes: [],
    deleted: [],
  })
  await call('/api/records/b2', 'POST', {
    position: { block: 2, offset: 0 },
    positionAt: '2026-05-02T12:30:00.000Z',
    sessions: [],
    notes: [],
    deleted: [],
  })
  assert.deepEqual(await (await call('/api/recent')).json(), {
    recent: {
      b1: '2026-05-01T10:00:00.000Z',
      b2: '2026-05-02T12:30:00.000Z',
    },
  })

  assert.equal((await call('/api/books/b1', 'DELETE')).status, 204)
  assert.deepEqual(await (await call('/api/recent')).json(), {
    recent: {
      b2: '2026-05-02T12:30:00.000Z',
    },
  })
})
