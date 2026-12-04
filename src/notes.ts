import type { Excerpt, Note, Position, Record } from './sync.js'

// Each change returns a new record and leaves the one passed in untouched.
export function addNote(record: Record, note: Note): Record {
  return { ...record, notes: [...record.notes, note] }
}

export function removeNotes(record: Record, ids: ReadonlySet<string>): Record {
  return { ...record, notes: record.notes.filter(item => !ids.has(item.id)), deleted: [...record.deleted, ...ids] }
}

export function editNote(record: Record, id: string, fields: Partial<Pick<Note, 'text' | 'at' | 'free'>>, updated: string): Record {
  return { ...record, notes: record.notes.map(item => item.id === id ? { ...item, ...fields, updated } : item) }
}

export function removeSessions(record: Record, starts: ReadonlySet<string>): Record {
  return { ...record, sessions: record.sessions.filter(item => !starts.has(item.start)), deleted: [...record.deleted, ...starts] }
}

const precedes = (left: Position, right: Position) =>
  left.block < right.block || left.block === right.block && left.offset < right.offset

export function underlinesIn(record: Record, { start, end }: Excerpt) {
  return record.notes.filter(item => item.underline && item.excerpt &&
    precedes(item.excerpt.start, end) && precedes(start, item.excerpt.end))
}

// The one Ctrl+Z takes back.
export function lastUnderline(record: Record) {
  return record.notes.findLast(item => item.excerpt && item.underline)
}
