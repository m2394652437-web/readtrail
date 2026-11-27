export type Position = { block: number; offset: number; chapter?: number }
export type Session = { start: string; end: string | null; from: Position; to: Position }
export type Excerpt = { text: string; start: Position; end: Position }
export type FreeNotePosition = { x: number; y: number }
export type Note = { id: string; updated: string; text: string; at: Position; excerpt?: Excerpt; free?: FreeNotePosition; underline?: true }
// `deleted` holds note ids and session starts; neither can collide with the other.
export type Record = { position: Position; positionAt: string; sessions: Session[]; notes: Note[]; deleted: string[] }
export type LastBook = { id: string; at: string }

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
    notes: list(input.notes).map(item => typeof item.id === 'string' && typeof item.updated === 'string'
      ? item as Note
      : { ...item, id: typeof item.id === 'string' ? item.id : crypto.randomUUID(), updated: typeof item.updated === 'string' ? item.updated : epoch } as Note),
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
  const newer = b.positionAt > a.positionAt ? b : a
  return { position: newer.position, positionAt: newer.positionAt, sessions, notes, deleted }
}

export function newerLast(a: LastBook | null, b: LastBook | null) {
  return !a || b && b.at > a.at ? b : a
}
