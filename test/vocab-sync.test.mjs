import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Readable } from 'node:stream'
import { emptyVocabPayload, mergeVocab, normalizeVocab } from '../src/vocab-sync.ts'
import { createLibraryHandler } from '../library.mjs'

const entry = (id, term, updated, overrides = {}) => ({
  id,
  bookId: 'book-1',
  bookTitle: 'Book One',
  blockIndex: 0,
  startOffset: 0,
  endOffset: term.length,
  docStart: 0,
  docEnd: term.length,
  chapter: -1,
  term,
  definition: '',
  context: '',
  mastered: false,
  created: '2026-12-01T00:00:00.000Z',
  updated,
  ...overrides,
})

test('vocab merge keeps newer edits and propagates tombstones', () => {
  const local = normalizeVocab({
    entries: [
      entry('v1', 'ephemeral', '2026-12-02T00:00:00.000Z', { definition: 'old' }),
      entry('v2', 'serendipity', '2026-12-01T00:00:00.000Z'),
    ],
    deleted: ['v3'],
  })
  const remote = normalizeVocab({
    entries: [
      entry('v1', 'ephemeral', '2026-12-03T00:00:00.000Z', { definition: 'new', mastered: true }),
      entry('v3', 'deleted-word', '2026-12-10T00:00:00.000Z'),
      entry('v4', 'lucid', '2026-12-04T00:00:00.000Z'),
    ],
    deleted: ['v2'],
  })
  const merged = mergeVocab(local, remote)
  assert.deepEqual(merged.deleted, ['v2', 'v3'])
  assert.deepEqual(merged.entries.map(e => e.id), ['v4', 'v1'])
  assert.equal(merged.entries[1].definition, 'new')
  assert.equal(merged.entries[1].mastered, true)
  assert.deepEqual(mergeVocab(remote, local), merged)
  assert.deepEqual(mergeVocab(merged, merged), merged)
})

function mockRequest({ method, url, body, code = 'secret', remoteAddress = '192.168.1.20' }) {
  const chunks = body ? [Buffer.from(JSON.stringify(body))] : []
  const stream = Readable.from(chunks)
  stream.method = method
  stream.url = url
  stream.headers = { 'x-reader-code': code }
  stream.socket = { remoteAddress }
  return stream
}

function mockResponse() {
  let status = 0
  let headers = {}
  let data = ''
  return {
    headersSent: false,
    setHeader(k, v) { headers[k] = v },
    writeHead(code, h = {}) {
      status = code
      headers = { ...headers, ...h }
      this.headersSent = true
      return this
    },
    end(chunk = '') {
      data += chunk.toString()
      return this
    },
    get status() { return status },
    get headers() { return headers },
    json() { return JSON.parse(data) },
  }
}

test('/api/vocab authenticates, persists, merges, and returns sorted entries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reader-vocab-'))
  try {
    const handler = createLibraryHandler({ dir: pathToFileURL(dir + '/'), code: 'abc12345' })

    // Unauthorized request
    const unauth = mockResponse()
    await handler(mockRequest({ method: 'GET', url: '/api/vocab', code: 'wrong' }), unauth)
    assert.equal(unauth.status, 401)

    // Initially empty
    const init = mockResponse()
    await handler(mockRequest({ method: 'GET', url: '/api/vocab', code: 'abc12345' }), init)
    assert.equal(init.status, 200)
    assert.deepEqual(init.json(), emptyVocabPayload())

    // Desktop posts v1 + v2
    const p1 = mockResponse()
    await handler(mockRequest({
      method: 'POST',
      url: '/api/vocab',
      code: 'abc12345',
      body: {
        version: 1,
        entries: [
          entry('v1', 'ubiquitous', '2026-12-01T10:00:00.000Z', { definition: '无处不在的' }),
          entry('v2', 'pragmatic', '2026-12-01T11:00:00.000Z'),
        ],
        deleted: [],
      },
    }), p1)
    assert.equal(p1.status, 200)
    assert.deepEqual(p1.json().entries.map(e => e.id), ['v2', 'v1'])

    // Phone updates v1, deletes v2, adds v3
    const p2 = mockResponse()
    await handler(mockRequest({
      method: 'POST',
      url: '/api/vocab',
      code: 'abc12345',
      body: {
        version: 1,
        entries: [
          entry('v1', 'ubiquitous', '2026-12-02T10:00:00.000Z', { definition: '无处不在的', mastered: true }),
          entry('v3', 'concise', '2026-12-02T11:00:00.000Z', { definition: '简洁的' }),
        ],
        deleted: ['v2'],
      },
    }), p2)
    assert.equal(p2.status, 200)
    assert.deepEqual(p2.json().deleted, ['v2'])
    assert.deepEqual(p2.json().entries.map(e => e.id), ['v3', 'v1'])
    assert.equal(p2.json().entries[1].mastered, true)

    // Subsequent GET preserves merged state
    const after = mockResponse()
    await handler(mockRequest({ method: 'GET', url: '/api/vocab', code: 'abc12345' }), after)
    assert.equal(after.status, 200)
    assert.deepEqual(after.json(), p2.json())
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
