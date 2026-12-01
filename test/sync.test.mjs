import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeRecord, mergeRecord, newerLast, encodeBook, decodeBook } from '../src/sync.ts'

const p = block => ({ block, offset: 0 })
const epoch = new Date(0).toISOString()
const rec = extra => ({ position: p(0), positionAt: epoch, sessions: [], notes: [], deleted: [], ...extra })
const note = (id, updated, text = id) => ({ id, updated, text, at: p(1) })
const s = (start, end) => ({ start, end, from: p(0), to: p(1) })

test('normalizeRecord fills old data', () => {
  const r = normalizeRecord({ position: p(3), sessions: [], notes: [{ text: 'a', at: p(1) }] })
  assert.equal(r.positionAt, epoch)
  assert.deepEqual(r.position, p(3))
  assert.deepEqual(r.deleted, [])
  assert.match(r.notes[0].id, /^[\w-]+$/)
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
  assert.equal(m.positionAt, '2026-01-02T00:00:00.000Z')
})

test('merge is commutative and idempotent', () => {
  const a = rec({ notes: [note('a', epoch)], sessions: [s('2026-01-01T00:00:00.000Z', null)], deleted: ['z'] })
  const b = rec({ notes: [note('b', epoch)], position: p(2), positionAt: '2026-01-01T00:00:00.000Z' })
  const sort = r => ({ ...r, notes: [...r.notes].sort((x, y) => x.id < y.id ? -1 : 1), deleted: [...r.deleted].sort() })
  assert.deepEqual(sort(mergeRecord(a, b)), sort(mergeRecord(b, a)))
  assert.deepEqual(sort(mergeRecord(mergeRecord(a, b), b)), sort(mergeRecord(a, b)))
})

test('newerLast picks the later one and survives null', () => {
  const x = { id: 'x', at: '2026-01-01T00:00:00.000Z' }
  const y = { id: 'y', at: '2026-01-02T00:00:00.000Z' }
  assert.equal(newerLast(x, y), y)
  assert.equal(newerLast(y, x), y)
  assert.equal(newerLast(null, x), x)
  assert.equal(newerLast(null, null), null)
})

test('encodeBook and decodeBook round trip', async () => {
  const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })
  const book = { id: 'epub-1', name: 'a.epub', blocks: [{ text: 'x', offset: 0 }],
    epub: { chapters: [], toc: [], images: [], spans: [], assets: [['img/a.png', blob, 10, 20]] } }
  const back = decodeBook(JSON.parse(JSON.stringify(await encodeBook(book))))
  const [key, data, w, h] = back.epub.assets[0]
  assert.deepEqual([key, w, h, data.type, [...await data.bytes()]], ['img/a.png', 10, 20, 'image/png', [1, 2, 3]])
  assert.deepEqual(back.blocks, book.blocks)
})

test('normalizeRecord gives old notes stable ids', () => {
  const old = { position: p(0), sessions: [], notes: [{ text: 'a', at: p(1) }, { text: 'b', at: p(1) }] }
  const ids = normalizeRecord(old).notes.map(n => n.id)
  assert.deepEqual(normalizeRecord(old).notes.map(n => n.id), ids)
  assert.notEqual(ids[0], ids[1])
})

test('position tie keeps the further one', () => {
  assert.deepEqual(mergeRecord(rec({}), rec({ position: p(40) })).position, p(40))
  assert.deepEqual(mergeRecord(rec({ position: p(40) }), rec({})).position, p(40))
})

test('PDF book sync preserves arbitrary binary bytes and MIME type', async () => {
  const bytes = Uint8Array.of(37, 80, 68, 70, 45, 0, 255)
  const pdf = new Blob([bytes], { type: 'application/pdf' })
  const book = { id: 'pdf-1', name: '文档.pdf', blocks: [], pdf }
  const encoded = await encodeBook(book)
  assert.equal(encoded.pdf, bytes.toBase64())
  const decoded = decodeBook(JSON.parse(JSON.stringify(encoded)))
  assert.equal(decoded.id, book.id)
  assert.equal(decoded.pdf.type, 'application/pdf')
  assert.deepEqual(await decoded.pdf.bytes(), bytes)
})
