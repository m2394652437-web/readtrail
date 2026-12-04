import type { Position, Record, Session } from './sync.js'

// The session being read is named by its start. Each change returns a new record and leaves the one passed in untouched.

// Two still minutes were not reading.
export const idleLimit = 2 * 60 * 1000

// A running session is measured up to `now`.
export function qualifiesForHistory(item: Session, now: number) {
  return (item.end ? Date.parse(item.end) : now) - Date.parse(item.start) >= 10 * 60 * 1000
}

export function openSession(record: Record, start: string): Record {
  return { ...record, sessions: [...record.sessions, { start, end: null, from: record.position, to: record.position }] }
}

// Only a real move sets `positionAt`, so restoring a book on open does not make it the latest read.
export function placePosition(record: Record, position: Position, live: string | undefined, movedAt?: string) {
  const moved = movedAt !== undefined &&
    (position.block !== record.position.block || position.offset !== record.position.offset)
  const sessions = record.sessions.map(item => item.start === live ? { ...item, to: position } : item)
  return { record: { ...record, position, positionAt: moved ? movedAt : record.positionAt, sessions }, moved }
}

// A session too short for the history leaves the record when it ends.
export function closeSession(record: Record, start: string, end: string): Record {
  const sessions = record.sessions.map(item => item.start === start ? { ...item, end } : item)
  return { ...record, sessions: sessions.filter(item => item.start !== start || qualifiesForHistory(item, 0)) }
}

// Storage leaves out a running session not yet long enough for the history; memory keeps it.
export function storedRecord(record: Record, live: string | undefined, now: number): Record {
  return { ...record, sessions: record.sessions.filter(item => item.start !== live || qualifiesForHistory(item, now)) }
}

// A merge can drop the running session, as when another device deleted it; reading goes on, so it comes back.
export function keepLiveSession(merged: Record, previous: Record, live: string | undefined): Record {
  const session = previous.sessions.find(item => item.start === live)
  return !session || merged.sessions.some(item => item.start === live)
    ? merged : { ...merged, sessions: [...merged.sessions, session] }
}
