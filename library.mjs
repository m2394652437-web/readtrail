import { readFileSync, writeFileSync, renameSync, unlinkSync, mkdirSync, rmSync } from 'node:fs'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { normalizeRecord, mergeRecord, newerLast } from './src/sync.ts'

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

export async function readBody(request, limit) {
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
  return Buffer.concat(chunks).toString('utf8')
}

export function parse(text) {
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError(400, '内容格式不对。')
  }
}

export function createLibraryHandler({ dir, code }) {
  const libraryFile = new URL('library.json', dir)
  const lastFile = new URL('last.json', dir)
  const bookFile = id => new URL('books/' + id + '.json', dir)
  const recordFile = id => new URL('records/' + id + '.json', dir)

  async function route(request, response) {
    const path = request.url.split('?')[0]
    const method = request.method
    if (path === '/api/library' && method === 'GET') {
      send(response, 200, { books: readJson(libraryFile, []) })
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
      let text
      try {
        text = readFileSync(bookFile(id), 'utf8')
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
        send(response, 404, { error: '电脑上没有这本书。' })
        return
      }
      send(response, 200, text)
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
      writeAtomic(libraryFile, JSON.stringify([...books, { id, name: book.name, updated }]))
      send(response, 200, { updated })
      return
    }
    if (kind === 'books' && method === 'DELETE') {
      writeAtomic(libraryFile, JSON.stringify(readJson(libraryFile, []).filter(item => item.id !== id)))
      rmSync(bookFile(id), { force: true })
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
