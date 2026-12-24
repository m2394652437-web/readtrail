import { readFileSync, writeFileSync, renameSync, unlinkSync, mkdirSync, rmSync } from 'node:fs'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { normalizeRecord, mergeRecord, newerLast } from './src/sync.ts'
import { parseDesktopImport } from './desktop-import.mjs'
import { emptyShelfLayout, mergeShelfLayout, normalizeShelfLayout, parseShelfLayout } from './src/shelf-sync.ts'
import { emptyVocabPayload, mergeVocab, normalizeVocab } from './src/vocab-sync.ts'

export function authorized(remoteAddress, header, code) {
  if (/^(::ffff:)?127\.|^::1$/.test(remoteAddress ?? '')) return true
  if (typeof header !== 'string') return false
  const given = Buffer.from(header)
  const expected = Buffer.from(code)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

// Rejects DNS names so a page on another site cannot reach this server through DNS rebinding.
export function trustedHost(host) {
  return /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\])(:\d+)?$/i.test(host ?? '')
}

export function writeAtomic(url, text, mode) {
  mkdirSync(new URL('.', url), { recursive: true })
  const temporary = new URL(url.href + '-' + randomUUID())
  try {
    writeFileSync(temporary, text, { mode, flag: 'wx' })
    renameSync(temporary, url)
  } finally {
    try { unlinkSync(temporary) } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
}

export function readJson(url, fallback) {
  try {
    return JSON.parse(readFileSync(url, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return fallback
    throw error
  }
}

export function send(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    .end(typeof data === 'string' ? data : JSON.stringify(data))
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export async function readBodyBytes(request, limit) {
  const chunks = []
  let bytes = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > limit) {
      request.resume()
      throw new HttpError(413, '内容太大。')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export async function readBody(request, limit) {
  return (await readBodyBytes(request, limit)).toString('utf8')
}

export function parse(text) {
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError(400, '内容格式不对。')
  }
}

// Keep the shelf searchable without opening document files on every refresh.
function searchMetadata(book) {
  const result = {}
  for (const key of ['title', 'author']) {
    const value = book.epub?.[key] ?? book[key]
    if (typeof value === 'string' && value.trim()) result[key] = value.trim().slice(0, 1024)
  }
  return result
}

// Desktop imports end with a base64 field. Decode it as single-byte text so
// a non-ASCII title doesn't force the whole document into a UTF-16 string.
function compactPdf(bytes, id) {
  const marker = ',"pdf":"'
  const index = bytes.subarray(0, 65536).indexOf(marker)
  if (index < 0 || bytes.toString('latin1', bytes.length - 2) !== '"}') return
  const start = index + marker.length
  const length = bytes.length - start - 2
  if (length < 0 || length % 4) return
  try {
    const metadata = JSON.parse(bytes.toString('utf8', 0, index) + '}')
    if (metadata?.id !== id) return
  } catch {
    return
  }
  const encoded = bytes.toString('latin1', start, start + length)
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
  const pdf = Buffer.from(encoded, 'base64')
  // Buffer ignores invalid characters. Each skipped byte in a padded quartet
  // shortens the decoded output, so escapes and extra fields take the JSON path.
  if (pdf.length === length / 4 * 3 - padding) return pdf
}

function pdfBytes(bytes, id) {
  const compact = id.startsWith('pdf-') && compactPdf(bytes, id)
  if (compact) return compact
  const book = parse(bytes.toString('utf8'))
  if (!id.startsWith('pdf-') || book?.id !== id || typeof book.pdf !== 'string') {
    throw new HttpError(404, '电脑上没有这本 PDF。')
  }
  return Buffer.from(book.pdf, 'base64')
}

function calendarSessions(record) {
  if (!Array.isArray(record?.sessions) || !record.sessions.length) return []
  // Keep the same duplicate and deletion rules as sync without merging any notes.
  const history = normalizeRecord({ sessions: record.sessions, deleted: record.deleted })
  return mergeRecord(history, normalizeRecord(null)).sessions
    .filter(({ start, end }) => typeof end === 'string' && Date.parse(end) > Date.parse(start))
    .map(({ start, end }) => ({ start, end }))
}

export function createLibraryHandler({ dir, code }) {
  const libraryFile = new URL('library.json', dir)
  const lastFile = new URL('last.json', dir)
  const shelfFile = new URL('shelf.json', dir)
  const vocabFile = new URL('vocab.json', dir)
  const bookFile = id => new URL('books/' + id + '.json', dir)
  const recordFile = id => new URL('records/' + id + '.json', dir)

  async function route(request, response) {
    const path = request.url.split('?')[0]
    const method = request.method
    if (path === '/api/library' && method === 'GET') {
      const library = readJson(libraryFile, [])
      send(response, 200, {
        books: library.filter(item => !item.deleted),
        deleted: library.filter(item => item.deleted).map(item => item.id),
      })
      return
    }
    if (path === '/api/recent' || path === '/api/calendar') {
      if (method !== 'GET') {
        response.setHeader('Allow', 'GET')
        send(response, 405, { error: '请求方式无效。' })
        return
      }
      const library = readJson(libraryFile, [])
      const recent = {}
      const books = []
      const calendar = path === '/api/calendar'
      for (const item of library) {
        if (item?.deleted || typeof item?.id !== 'string' || !/^[\w-]{1,80}$/.test(item.id)) continue
        let rec = null
        try { rec = readJson(recordFile(item.id), null) } catch {}
        if (calendar) {
          books.push({ id: item.id, name: typeof item.name === 'string' ? item.name : item.id, sessions: calendarSessions(rec) })
        } else if (typeof rec?.positionAt === 'string' && rec.positionAt) recent[item.id] = rec.positionAt
      }
      send(response, 200, calendar ? { books } : { recent })
      return
    }
    if (path === '/api/import') {
      if (!authorized(request.socket.remoteAddress, undefined, code)) {
        throw new HttpError(403, '只能在电脑上使用。')
      }
      if (method === 'OPTIONS') {
        response.writeHead(204, { Allow: 'POST, OPTIONS' }).end()
        return
      }
      if (method !== 'POST') {
        response.setHeader('Allow', 'POST, OPTIONS')
        throw new HttpError(405, '请求方式无效。')
      }
      let name
      try { name = decodeURIComponent(request.headers['x-reader-filename'] ?? '') } catch {}
      if (!name || /[\\/\x00-\x1f\x7f]/.test(name) || !/\.(epub|pdf|md|markdown|txt)$/i.test(name)) {
        throw new HttpError(400, '文件名或格式无效。')
      }
      const bytes = await readBodyBytes(request, 190 << 20)
      let book
      try {
        book = await parseDesktopImport(name, bytes)
      } catch (error) {
        if (error.code === 'ERR_MODULE_NOT_FOUND') {
          throw new HttpError(503, '缺少 EPUB 导入依赖。请在阅迹目录运行 npm ci。')
        }
        throw new HttpError(400, error.message || '无法解析文档。')
      }
      const books = readJson(libraryFile, [])
      const metadata = searchMetadata(book)
      const existing = books.find(item => item.id === book.id && !item.deleted)
      if (existing) {
        // An explicit reimport can fill gaps in an older index without replacing the book.
        const missing = Object.entries(metadata).filter(([key]) => !existing[key])
        if (missing.length) {
          Object.assign(existing, Object.fromEntries(missing))
          writeAtomic(libraryFile, JSON.stringify(books))
        }
        send(response, 200, { id: book.id, added: false })
        return
      }
      const json = JSON.stringify(book)
      if (Buffer.byteLength(json) > 256 << 20) throw new HttpError(413, '文档解析后超过容量限制。')
      writeAtomic(bookFile(book.id), json)
      writeAtomic(libraryFile, JSON.stringify([...books.filter(item => item.id !== book.id),
        { id: book.id, name, ...metadata, updated: new Date().toISOString() }]))
      send(response, 201, { id: book.id, added: true })
      return
    }
    if (path === '/api/last') {
      if (method === 'GET') {
        send(response, 200, readJson(lastFile, null))
        return
      }
      if (method === 'PUT') {
        const input = parse(await readBody(request, 5 << 20))
        if (typeof input?.id !== 'string' || typeof input.at !== 'string') throw new HttpError(400, '内容格式不对。')
        const last = newerLast(readJson(lastFile, null), { id: input.id, at: input.at })
        writeAtomic(lastFile, JSON.stringify(last))
        send(response, 200, last)
        return
      }
    }
    if (path === '/api/shelf') {
      if (method === 'GET') {
        send(response, 200, normalizeShelfLayout(readJson(shelfFile, emptyShelfLayout())))
        return
      }
      if (method !== 'POST') {
        response.setHeader('Allow', 'GET, POST')
        send(response, 405, { error: '请求方式无效。' })
        return
      }
      const incoming = parseShelfLayout(parse(await readBody(request, 5 << 20)))
      if (!incoming) throw new HttpError(400, '书架布局格式不对。')
      const saved = normalizeShelfLayout(readJson(shelfFile, emptyShelfLayout()))
      const merged = mergeShelfLayout(saved, incoming)
      const json = JSON.stringify(merged)
      if (json !== JSON.stringify(saved)) writeAtomic(shelfFile, json)
      send(response, 200, json)
      return
    }
    if (path === '/api/vocab') {
      if (method === 'GET') {
        send(response, 200, normalizeVocab(readJson(vocabFile, emptyVocabPayload())))
        return
      }
      if (method !== 'POST') {
        response.setHeader('Allow', 'GET, POST')
        send(response, 405, { error: '请求方式无效。' })
        return
      }
      const incoming = normalizeVocab(parse(await readBody(request, 5 << 20)))
      const saved = normalizeVocab(readJson(vocabFile, emptyVocabPayload()))
      const merged = mergeVocab(saved, incoming)
      const json = JSON.stringify(merged)
      if (json !== JSON.stringify(saved)) writeAtomic(vocabFile, json)
      send(response, 200, json)
      return
    }
    const match = /^\/api\/(books|records)\/([^/]*)$/.exec(path)
    if (!match) {
      send(response, 404, { error: '没有这个接口。' })
      return
    }
    const [, kind, id] = match
    if (!/^[\w-]{1,80}$/.test(id)) throw new HttpError(400, '书的编号不对。')
    if (kind === 'records' && method === 'POST') {
      const merged = mergeRecord(normalizeRecord(readJson(recordFile(id), null)), normalizeRecord(parse(await readBody(request, 5 << 20))))
      writeAtomic(recordFile(id), JSON.stringify(merged))
      send(response, 200, merged)
      return
    }
    if (kind === 'books' && method === 'GET') {
      const asPdf = new URLSearchParams(request.url.split('?')[1]).get('format') === 'pdf'
      let data
      try {
        data = readFileSync(bookFile(id), asPdf ? null : 'utf8')
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
        send(response, 404, { error: '电脑上没有这本书。' })
        return
      }
      if (asPdf) {
        const pdf = pdfBytes(data, id)
        response.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length }).end(pdf)
      } else {
        send(response, 200, data)
      }
      return
    }
    if (kind === 'books' && method === 'PUT') {
      // Stored as sent, so large books are not parsed and re-serialised twice.
      const text = await readBody(request, 256 << 20)
      const book = parse(text)
      if (book?.id !== id || typeof book.name !== 'string') throw new HttpError(400, '书的内容不对。')
      writeAtomic(bookFile(id), text)
      const updated = new Date().toISOString()
      const books = readJson(libraryFile, []).filter(item => item.id !== id)
      writeAtomic(libraryFile, JSON.stringify([...books, { id, name: book.name, ...searchMetadata(book), updated }]))
      send(response, 200, { updated })
      return
    }
    if (kind === 'books' && method === 'DELETE') {
      const library = readJson(libraryFile, []).filter(item => item.id !== id)
      writeAtomic(libraryFile, JSON.stringify([...library, { id, deleted: true }]))
      rmSync(bookFile(id), { force: true })
      for (const ext of ['.jpg', '.png', '.webp', '.gif', '.bmp', '.none']) {
        rmSync(new URL('covers/' + id + ext, dir), { force: true })
      }
      response.writeHead(204).end()
      return
    }
    send(response, 405, { error: '请求方式无效。' })
  }

  return async function handle(request, response) {
    if (!authorized(request.socket.remoteAddress, request.headers['x-reader-code'], code)) {
      send(response, 401, { error: '配对码不对。' })
      return
    }
    try {
      await route(request, response)
    } catch (error) {
      if (response.headersSent) return
      if (error instanceof HttpError) send(response, error.status, { error: error.message })
      else send(response, 500, { error: '电脑上保存失败。' })
    }
  }
}
