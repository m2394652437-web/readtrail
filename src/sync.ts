import type { ShelfLayout } from './shelf-sync.js'
import type { Block } from './document.js'
import type { Epub } from './epub.js'

export type Position = { block: number; offset: number; chapter?: number }
export type Session = { start: string; end: string | null; from: Position; to: Position }
export type Excerpt = { text: string; start: Position; end: Position }
export type FreeNotePosition = { x: number; y: number; width?: number; height?: number }
export type Note = { id: string; updated: string; text: string; at: Position; excerpt?: Excerpt; free?: FreeNotePosition; underline?: true }
// `deleted` holds note ids and session starts; neither can collide with the other.
export type Record = { position: Position; positionAt: string; sessions: Session[]; notes: Note[]; deleted: string[] }
export type LastBook = { id: string; at: string }
// `updated` is only set on copies downloaded from the computer.
export type BookInfo = { id: string; name: string; updated?: string }
export type Book = BookInfo & { blocks: Block[]; epub?: Epub; pdf?: Blob; pdfUrl?: string; source?: Blob }
export type RemoteBook = { id: string; name: string; updated: string }

const epoch = new Date(0).toISOString()
const isObject = (value: unknown): value is { [key: string]: any } => typeof value === 'object' && value !== null

// Also validates records arriving at the server, so no field is trusted.
export function normalizeRecord(value: unknown): Record {
  const input = isObject(value) ? value : {}
  const position = isObject(input.position) && typeof input.position.block === 'number' &&
    typeof input.position.offset === 'number' ? input.position as Position : { block: 0, offset: 0 }
  const list = (items: unknown) => Array.isArray(items) ? items.filter(isObject) : []
  return {
    position,
    positionAt: typeof input.positionAt === 'string' ? input.positionAt : epoch,
    sessions: list(input.sessions).filter(item => typeof item.start === 'string') as Session[],
    // Old notes get ids from their place in the list, so reading the same old record twice gives the same ids.
    notes: list(input.notes).map((item, index) => typeof item.id === 'string' && typeof item.updated === 'string'
      ? item as Note
      : { ...item, id: typeof item.id === 'string' ? item.id : 'old-' + index, updated: typeof item.updated === 'string' ? item.updated : epoch } as Note),
    deleted: Array.isArray(input.deleted) ? input.deleted.filter((item: unknown) => typeof item === 'string') : [],
  }
}

// Merges two lists by key; `wins(next, kept)` decides ties, and `a`'s objects survive otherwise so the UI keeps its references.
function mergeBy<T>(a: T[], b: T[], key: (item: T) => string, wins: (next: T, kept: T) => boolean) {
  const merged = new Map<string, T>()
  for (const item of [...a, ...b]) {
    const kept = merged.get(key(item))
    if (!kept || wins(item, kept)) merged.set(key(item), item)
  }
  return [...merged.values()]
}

export function mergeRecord(a: Record, b: Record): Record {
  const deleted = [...new Set([...a.deleted, ...b.deleted])]
  const gone = new Set(deleted)
  const sessions = mergeBy(a.sessions, b.sessions, item => item.start,
    (next, kept) => next.end !== null && (kept.end === null || next.end > kept.end))
    .filter(item => !gone.has(item.start))
    .sort((x, y) => x.start < y.start ? -1 : x.start > y.start ? 1 : 0)
  const notes = mergeBy(a.notes, b.notes, item => item.id, (next, kept) => next.updated > kept.updated)
    .filter(item => !gone.has(item.id))
  // On a tie, as with two old records, the further position wins so an empty record never erases one.
  const newer = b.positionAt > a.positionAt || b.positionAt === a.positionAt &&
    (b.position.block > a.position.block || b.position.block === a.position.block && b.position.offset > a.position.offset) ? b : a
  return { position: newer.position, positionAt: newer.positionAt, sessions, notes, deleted }
}

export function newerLast(a: LastBook | null, b: LastBook | null) {
  return !a || b && b.at > a.at ? b : a
}

export class SyncError extends Error {}

export async function encodeBook({ source, ...book }: Book) {
  if (book.pdf) return { ...book, pdf: (await book.pdf.bytes()).toBase64() }
  if (!book.epub) return book
  const assets = await Promise.all(book.epub.assets.map(async ([key, blob, width, height]) =>
    [key, (await blob.bytes()).toBase64(), width, height, blob.type]))
  return { ...book, epub: { ...book.epub, assets } }
}

export function decodeBook(data: any): Book {
  if (typeof data.pdf === 'string') {
    return { ...data, pdf: new Blob([Uint8Array.fromBase64(data.pdf)], { type: 'application/pdf' }) }
  }
  if (!data.epub) return data
  const assets = data.epub.assets.map(([key, base64, width, height, type]: [string, string, number, number, string]) =>
    [key, new Blob([Uint8Array.fromBase64(base64)], { type }), width, height])
  return { ...data, epub: { ...data.epub, assets } }
}

async function call(path: string, method = 'GET', body?: unknown) {
  let code = ''
  try {
    code = JSON.parse(localStorage.getItem('readtrail.v1.syncCode') ?? '""')
  } catch {
    // An unreadable code is the same as no code: the server answers 401.
  }
  let response: Response
  try {
    response = await fetch(path, {
      method,
      headers: { 'X-Reader-Code': code },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new SyncError('连不上电脑。请确认手机和电脑连着同一个 Wi-Fi，电脑上的阅迹开着。')
  }
  if (response.status === 401) throw new SyncError('配对码不对。')
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new SyncError(data?.error ?? '电脑上出错了。')
  }
  return response.status === 204 ? null : response.json()
}

const bookPath = (id: string) => '/api/books/' + encodeURIComponent(id)

export async function exchangeShelfLayout(layout: ShelfLayout): Promise<ShelfLayout> {
  return call('/api/shelf', 'POST', layout)
}

export async function listRemoteCatalog(): Promise<{ books: RemoteBook[]; deleted?: string[] }> {
  return call('/api/library')
}

export async function listRemote(): Promise<RemoteBook[]> {
  return (await listRemoteCatalog()).books
}

export async function downloadBook(id: string) {
  return decodeBook(await call(bookPath(id)))
}

export async function uploadBook(book: Book): Promise<string> {
  return (await call(bookPath(book.id), 'PUT', await encodeBook(book))).updated
}

export async function deleteRemoteBook(id: string) {
  await call(bookPath(id), 'DELETE')
}

export async function exchangeRecord(id: string, record: Record): Promise<Record> {
  return normalizeRecord(await call('/api/records/' + encodeURIComponent(id), 'POST', record))
}

export async function exchangeLast(last: LastBook | null): Promise<LastBook | null> {
  return last ? call('/api/last', 'PUT', last) : call('/api/last')
}
