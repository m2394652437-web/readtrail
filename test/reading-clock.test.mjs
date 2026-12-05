import test from 'node:test'
import assert from 'node:assert/strict'
import { idleLimit, qualifiesForHistory, openSession, placePosition, closeSession, storedRecord, keepLiveSession, samePosition, openingFor, movedSinceOpen, readingCalendar, syncedRecord } from '../src/reading-clock.ts'

const p = (block, offset = 0) => ({ block, offset })
const epoch = new Date(0).toISOString()
const at = minutes => new Date(Date.UTC(2026, 0, 1) + minutes * 60 * 1000).toISOString()
const ms = minutes => Date.parse(at(minutes))
const old = { start: at(-60), end: at(-40), from: p(0), to: p(2) }
const rec = sessions => ({ position: p(3, 4), positionAt: epoch, sessions, notes: [], deleted: [] })
const live = (minutes = 0) => ({ start: at(minutes), end: null, from: p(3, 4), to: p(3, 4) })

// Every change must leave the record it was given as it was.
function untouched(before, change) {
  const copy = structuredClone(before)
  const after = change(before)
  assert.deepEqual(before, copy)
  assert.notEqual(after, before)
  return after
}

test('idleLimit is two minutes', () => assert.equal(idleLimit, 2 * 60 * 1000))

test('qualifiesForHistory needs ten minutes, up to now while running', () => {
  assert.equal(qualifiesForHistory(live(), ms(9.99)), false)
  assert.equal(qualifiesForHistory(live(), ms(10)), true)
  assert.equal(qualifiesForHistory({ ...live(), end: at(9) }, ms(60)), false)
  assert.equal(qualifiesForHistory({ ...live(), end: at(10) }, 0), true)
})

test('openSession starts at the current position', () => {
  const r = untouched(rec([old]), r => openSession(r, at(0)))
  assert.deepEqual(r.sessions, [old, live()])
})

test('placePosition moves the position and the running session along', () => {
  const r = untouched(rec([old, live()]), r => placePosition(r, p(5, 1), at(0), at(3)).record)
  assert.deepEqual(r.position, p(5, 1))
  assert.equal(r.positionAt, at(3))
  assert.deepEqual(r.sessions, [old, { ...live(), to: p(5, 1) }])
  assert.equal(placePosition(rec([old]), p(5), undefined, at(3)).record.sessions[0], old)
})

test('placePosition counts only a real, tracked move', () => {
  const restored = placePosition(rec([live()]), p(3, 4), at(0), at(3))
  assert.equal(restored.moved, false)
  assert.equal(restored.record.positionAt, epoch)
  const untracked = placePosition(rec([live()]), p(7), at(0))
  assert.equal(untracked.moved, false)
  assert.equal(untracked.record.positionAt, epoch)
  assert.deepEqual(untracked.record.position, p(7))
  assert.deepEqual(untracked.record.sessions[0].to, p(7))
  assert.equal(placePosition(rec([]), p(3, 5), undefined, at(1)).moved, true)
  // The chapter alone is not a move.
  assert.equal(placePosition(rec([]), { ...p(3, 4), chapter: 1 }, undefined, at(1)).moved, false)
})

test('closeSession keeps a session of ten minutes with the end the caller gives', () => {
  // Two idle minutes after the last move at minute 9.
  const r = untouched(rec([old, live()]), r => closeSession(r, at(0), new Date(ms(9) + idleLimit).toISOString()))
  assert.deepEqual(r.sessions, [old, { ...live(), end: at(11) }])
})

test('closeSession drops a session under ten minutes', () => {
  const r = untouched(rec([old, live()]), r => closeSession(r, at(0), at(7)))
  assert.deepEqual(r.sessions, [old])
  assert.deepEqual(r.deleted, [])
})

test('storedRecord leaves out a short running session, memory keeps it', () => {
  const memory = rec([old, live()])
  const stored = untouched(memory, r => storedRecord(r, at(0), ms(5)))
  assert.deepEqual(stored.sessions, [old])
  assert.equal(memory.sessions.length, 2)
  assert.deepEqual(storedRecord(memory, at(0), ms(10)).sessions, [old, live()])
  // A short session that already ended elsewhere is not the running one.
  assert.equal(storedRecord(rec([{ ...live(), end: at(1) }]), undefined, ms(5)).sessions.length, 1)
})

test('keepLiveSession uses the merged session of the same start', () => {
  const remote = { ...live(), end: at(12) }
  const merged = rec([old, remote])
  assert.equal(keepLiveSession(merged, rec([old, live()]), at(0)), merged)
  assert.equal(keepLiveSession(merged, rec([old]), undefined), merged)
})

test('keepLiveSession brings back a running session the merge dropped', () => {
  const previous = rec([old, live()])
  const merged = rec([{ ...old, start: at(-30) }])
  const r = untouched(merged, r => keepLiveSession(r, previous, at(0)))
  assert.deepEqual(r.sessions.map(item => item.start), [at(-30), at(0)])
  assert.equal(r.sessions[1], previous.sessions[1])
})

const view = (fields = {}) => ({ id: 'b', position: p(3, 4), pending: true, moved: false, needsRestore: false, ...fields })
const local = () => ({ ...rec([old, live()]), positionAt: at(1) })
// Merged with a phone that read on to block 9 and has not seen the running session.
const remote = () => ({ position: p(9), positionAt: at(5), sessions: [old], notes: [], deleted: [] })

test('samePosition compares the chapter too', () => {
  assert.equal(samePosition(p(3, 4), p(3, 4)), true)
  assert.equal(samePosition(p(3, 4), p(3, 5)), false)
  assert.equal(samePosition(p(3, 4), { ...p(3, 4), chapter: 1 }), false)
})

test('openingFor takes the response sent on open, or any while that one is out', () => {
  assert.equal(openingFor(undefined, 'b', true), undefined)
  assert.equal(openingFor(view(), 'c', true), undefined)
  const settled = view({ pending: false })
  assert.equal(openingFor(settled, 'b', false), undefined)
  assert.equal(openingFor(settled, 'b', true), settled)
  const pending = view()
  assert.equal(openingFor(pending, 'b', false), pending)
})

test('movedSinceOpen compares the screen with the opening position', () => {
  assert.equal(movedSinceOpen(undefined, p(5)), false)
  assert.equal(movedSinceOpen(view(), undefined), false)
  assert.equal(movedSinceOpen(view(), p(3, 4)), false)
  assert.equal(movedSinceOpen(view(), p(5)), true)
})

test('syncedRecord outside opening takes the merged position and moves nothing', () => {
  const { record, restore } = syncedRecord(local(), remote(), at(0), undefined, undefined, false)
  assert.deepEqual(record.position, p(9))
  assert.equal(record.positionAt, at(5))
  assert.equal(restore, undefined)
})

test('syncedRecord while opening follows the merged position', () => {
  const now = syncedRecord(local(), remote(), at(0), view(), p(3, 4), false)
  assert.deepEqual(now.record.position, p(9))
  assert.equal(now.restore, 'now')
  // The reading view is hidden: restore on entering it.
  assert.equal(syncedRecord(local(), remote(), at(0), view(), undefined, false).restore, 'later')
  // Already there.
  assert.equal(syncedRecord(local(), remote(), at(0), view({ position: p(9) }), p(9), false).restore, undefined)
})

test('syncedRecord keeps the local position after a move or with a search hit on screen', () => {
  for (const [opening, visible, searching] of [
    [view({ moved: true }), p(3, 4), false],
    [view(), p(5), false],
    [view(), p(3, 4), true],
    [view({ moved: true }), undefined, false],
  ]) {
    const { record, restore } = syncedRecord(local(), remote(), at(0), opening, visible, searching)
    assert.deepEqual(record.position, p(3, 4))
    assert.equal(record.positionAt, at(1))
    assert.equal(restore, undefined)
  }
})

test('syncedRecord brings back the running session and leaves its inputs as they were', () => {
  const previous = local()
  const merged = remote()
  const opening = view()
  const copies = structuredClone([previous, merged, opening])
  const { record } = syncedRecord(previous, merged, at(0), opening, p(5), true)
  assert.deepEqual([previous, merged, opening], copies)
  assert.deepEqual(record.sessions, [old, live()])
  assert.equal(record.sessions[1], previous.sessions[1])
})

const localMs = (month, day, hour = 0, minute = 0) => new Date(2026, month, day, hour, minute).getTime()
const stamp = ms => new Date(ms).toISOString()
const period = (start, end) => ({ start: stamp(start), end: end == null ? null : stamp(end), from: p(0), to: p(1) })
const calendarBook = (id, sessions, name = id) => ({ id, name, sessions })
const minute = 60000

test('readingCalendar splits sessions at midnight and clips them to the selected month and now', () => {
  const book = calendarBook('a', [
    period(localMs(0, 31, 23, 45), localMs(1, 1, 0, 25)),
    period(localMs(1, 1, 23, 50), localMs(1, 2, 0, 20)),
    period(localMs(1, 2, 0, 30), localMs(1, 2, 1)),
    period(localMs(1, 28, 23, 40), localMs(2, 1, 0, 15)),
  ])
  const early = readingCalendar(2026, 1, localMs(1, 2, 0, 40), [book])
  assert.equal(early.first.getDay(), 0)
  assert.equal(early.days.length, 28)
  assert.deepEqual(early.days.filter(day => day.ms).map(day => [day.key, day.ms / minute]), [
    ['2026-2-1', 35], ['2026-2-2', 30],
  ])
  const late = readingCalendar(2026, 1, localMs(2, 3), [book])
  assert.equal(late.days.at(-1).ms, 20 * minute)
  assert.equal(readingCalendar(2028, 1, localMs(2, 3), []).days.length, 29)
})

test('readingCalendar uses actual elapsed time on a local daylight-saving transition', () => {
  const previousZone = process.env.TZ
  process.env.TZ = 'America/New_York'
  try {
    const book = calendarBook('a', [period(localMs(2, 7, 23, 45), localMs(2, 9, 0, 15))])
    const { days } = readingCalendar(2026, 2, localMs(2, 10), [book])
    assert.deepEqual(days.filter(day => day.ms).map(day => day.ms / minute), [15, 23 * 60, 15])
  } finally {
    if (previousZone === undefined) delete process.env.TZ
    else process.env.TZ = previousZone
  }
})

test('readingCalendar includes a qualifying running session only for its own book', () => {
  const start = localMs(1, 1, 12)
  const books = ['a', 'b'].map(id => calendarBook(id, [period(start, null), period(start - minute, null)]))
  const live = { bookId: 'b', start: stamp(start) }
  assert.equal(readingCalendar(2026, 1, start + 9 * minute, books, live).days[0].ms, 0)
  assert.equal(readingCalendar(2026, 1, start + 10 * minute, books).days[0].ms, 0)
  const { days: [day] } = readingCalendar(2026, 1, start + 10 * minute, books, live)
  assert.equal(day.ms, 10 * minute)
  assert.deepEqual(day.booksByDuration(), [{ name: 'b', ms: 10 * minute }])
})

test('readingCalendar levels change at fifteen, thirty, and sixty minutes', () => {
  const durations = [0, 1, 15 * minute - 1, 15 * minute, 30 * minute - 1, 30 * minute, 60 * minute - 1, 60 * minute]
  const book = calendarBook('a', durations.map((duration, index) => {
    const start = localMs(1, index + 1, 12)
    return period(start, start + duration)
  }))
  const { days } = readingCalendar(2026, 1, localMs(2, 1), [book])
  assert.deepEqual(days.slice(0, 8).map(day => day.level), [0, 1, 1, 2, 2, 3, 3, 4])
})

test('readingCalendar groups by book ID and orders equal durations by library order', () => {
  const start = localMs(1, 1, 12)
  const books = [
    calendarBook('a', [period(start, start + minute), period(start + 2 * minute, start + 3 * minute)], '同名'),
    calendarBook('b', [period(start, start + 2 * minute)], '第二本'),
    calendarBook('c', [period(start, start + 4 * minute)], '同名'),
  ]
  const { days: [day] } = readingCalendar(2026, 1, localMs(2, 1), books)
  assert.equal(day.ms, 8 * minute)
  assert.deepEqual(day.booksByDuration(), [
    { name: '同名', ms: 4 * minute }, { name: '同名', ms: 2 * minute }, { name: '第二本', ms: 2 * minute },
  ])
})
