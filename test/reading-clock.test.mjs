import test from 'node:test'
import assert from 'node:assert/strict'
import { idleLimit, qualifiesForHistory, openSession, placePosition, closeSession, storedRecord, keepLiveSession } from '../src/reading-clock.ts'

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
