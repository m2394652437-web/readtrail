import type { Block } from './document.js'
import type { Excerpt, Note, Position, Record } from './sync.js'

export type Marks = Map<number, { start: number; end: number }[]>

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

// Underlines, and notes on an excerpt that have text, are drawn in the book.
const drawn = (item: Note): item is Note & { excerpt: Excerpt } => !!item.excerpt && !!(item.underline || item.text)

// The ranges to draw in each block, by block index, in order of start.
export function underlineMarks(record: Record, blocks: readonly Block[]) {
  const underlines: Marks = new Map()
  const notes: Marks = new Map()
  for (const item of record.notes.filter(drawn)) {
    const { start, end } = item.excerpt
    const marks = item.underline ? underlines : notes
    for (let index = start.block; index <= end.block && index < blocks.length; index++) {
      const block = blocks[index]
      const from = index === start.block ? start.offset - block.offset : 0
      const to = index === end.block ? end.offset - block.offset : block.text.length
      if (from >= to) continue
      const ranges = marks.get(index) || []
      ranges.push({ start: from, end: to })
      marks.set(index, ranges)
    }
  }
  for (const ranges of [...underlines.values(), ...notes.values()]) ranges.sort((left, right) => left.start - right.start)
  return { underlines, notes }
}

// Notes are compared by object: changes keep the notes they leave alone.
export function redrawnExcerpts(before: Record, after: Record) {
  const kept = new Set(after.notes)
  const had = new Set(before.notes)
  return [...before.notes.filter(item => !kept.has(item)), ...after.notes.filter(item => !had.has(item))]
    .filter(drawn).map(item => item.excerpt)
}
