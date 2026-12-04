import test from 'node:test'
import assert from 'node:assert/strict'
import { addNote, removeNotes, editNote, removeSessions, underlinesIn, lastUnderline, underlineMarks, redrawnExcerpts } from '../src/notes.ts'

const p = (block, offset = 0) => ({ block, offset })
const epoch = new Date(0).toISOString()
const later = '2026-01-01T00:00:00.000Z'
const excerpt = (from, to) => ({ text: 'x', start: from, end: to })
const s = start => ({ start, end: null, from: p(0), to: p(1) })
const rec = () => ({
  position: p(0), positionAt: epoch,
  sessions: [s('s1'), s('s2'), s('s3')],
  notes: [
    { id: 'a', updated: epoch, text: 'a', at: p(1) },
    { id: 'u1', updated: epoch, text: '', at: p(2, 5), excerpt: excerpt(p(2, 5), p(2, 10)), underline: true },
    { id: 'f', updated: epoch, text: 'f', at: p(3), free: { x: 0.5, y: 100 } },
    { id: 'u2', updated: epoch, text: '', at: p(4), excerpt: excerpt(p(4), p(5, 3)), underline: true },
    { id: 'n', updated: epoch, text: 'n', at: p(6), excerpt: excerpt(p(6), p(6, 4)) },
  ],
  deleted: ['old'],
})
const ids = list => list.map(item => item.id)

// Every change must leave the record it was given as it was.
function untouched(change) {
  const before = rec()
  const copy = structuredClone(before)
  const after = change(before)
  assert.deepEqual(before, copy)
  assert.notEqual(after, before)
  return after
}

test('addNote appends the note', () => {
  const note = { id: 'b', updated: later, text: 'b', at: p(7) }
  const r = untouched(r => addNote(r, note))
  assert.deepEqual(ids(r.notes), ['a', 'u1', 'f', 'u2', 'n', 'b'])
  assert.equal(r.notes.at(-1), note)
  assert.deepEqual(r.deleted, ['old'])
})

test('removeNotes drops the notes and records their ids', () => {
  const r = untouched(r => removeNotes(r, new Set(['f', 'a'])))
  assert.deepEqual(ids(r.notes), ['u1', 'u2', 'n'])
  assert.deepEqual(r.deleted, ['old', 'f', 'a'])
  assert.equal(r.sessions.length, 3)
})

test('editNote changes the fields given and the time, nothing else', () => {
  const r = untouched(r => editNote(r, 'f', { text: 'g', at: p(8), free: { x: 0.1, y: 5, width: 200 } }, later))
  assert.deepEqual(r.notes[2], { id: 'f', updated: later, text: 'g', at: p(8), free: { x: 0.1, y: 5, width: 200 } })
  const t = untouched(r => editNote(r, 'a', { text: 'z' }, later))
  assert.deepEqual(t.notes[0], { id: 'a', updated: later, text: 'z', at: p(1) })
  const before = rec()
  const same = editNote(before, 'a', { text: 'z' }, later)
  assert.equal(same.notes[1], before.notes[1])
  assert.deepEqual(editNote(before, 'missing', { text: 'z' }, later).notes, before.notes)
})

test('removeSessions drops sessions by start and records the starts', () => {
  const before = rec()
  const r = untouched(r => removeSessions(r, new Set(['s2'])))
  assert.deepEqual(r.sessions.map(item => item.start), ['s1', 's3'])
  assert.deepEqual(r.deleted, ['old', 's2'])
  assert.deepEqual(ids(r.notes), ids(before.notes))
  // The open session keeps its object, so reading can go on updating it.
  const kept = removeSessions(before, new Set(['s1']))
  assert.equal(kept.sessions[1], before.sessions[2])
})

test('underlinesIn finds underlines overlapping the excerpt', () => {
  const r = rec()
  assert.deepEqual(ids(underlinesIn(r, excerpt(p(2, 9), p(4, 1)))), ['u1', 'u2'])
  assert.deepEqual(ids(underlinesIn(r, excerpt(p(5, 0), p(9)))), ['u2'])
  // Touching ends do not overlap, and plain notes with excerpts are not underlines.
  assert.deepEqual(ids(underlinesIn(r, excerpt(p(2, 10), p(3)))), [])
  assert.deepEqual(ids(underlinesIn(r, excerpt(p(6), p(6, 4)))), [])
})

test('lastUnderline is the latest underline, or nothing', () => {
  assert.equal(lastUnderline(rec()).id, 'u2')
  assert.equal(lastUnderline({ ...rec(), notes: [] }), undefined)
})

// Blocks 0..6, each 10 characters long, laid end to end.
const blocks = Array.from({ length: 7 }, (_, index) => ({ text: 'x'.repeat(10), offset: index * 10 }))
const at = (block, offset = 0) => p(block, block * 10 + offset)
const entries = marks => Object.fromEntries(marks)

test('underlineMarks splits excerpts into block ranges, underlines apart from notes', () => {
  const note = (id, from, to, fields) => ({ id, updated: epoch, text: '', at: from, excerpt: excerpt(from, to), ...fields })
  const r = { ...rec(), notes: [
    note('cross', at(1, 4), at(3, 2), { underline: true }),
    note('late', at(4, 6), at(4, 9), { underline: true }),
    note('early', at(4, 1), at(4, 3), { underline: true }),
    note('end', at(5, 8), at(6, 0), { underline: true }),
    note('text', at(4, 2), at(4, 5), { text: 'n' }),
    note('blank', at(2), at(2, 5)),
    note('outside', at(6, 5), at(9, 1), { underline: true }),
  ] }
  const { underlines, notes } = underlineMarks(r, blocks)
  assert.deepEqual(entries(underlines), {
    1: [{ start: 4, end: 10 }], 2: [{ start: 0, end: 10 }], 3: [{ start: 0, end: 2 }],
    4: [{ start: 1, end: 3 }, { start: 6, end: 9 }],
    // Ending at the start of block 6 leaves it empty, and blocks past the book are skipped.
    5: [{ start: 8, end: 10 }], 6: [{ start: 5, end: 10 }],
  })
  // A note without text, or without an excerpt, is not drawn.
  assert.deepEqual(entries(notes), { 4: [{ start: 2, end: 5 }] })
})

test('redrawnExcerpts lists the drawn notes added, removed or replaced', () => {
  const before = rec()
  const added = { id: 'u3', updated: later, text: '', at: p(7), excerpt: excerpt(p(7), p(8)), underline: true }
  const replaced = { ...before.notes[4], text: 'changed' }
  const after = { ...before, notes: [before.notes[0], before.notes[2], before.notes[3], replaced, added] }
  assert.deepEqual(redrawnExcerpts(before, after), [before.notes[1].excerpt, before.notes[4].excerpt, replaced.excerpt, added.excerpt])
  // Unchanged notes, and notes not drawn in the book, are left out.
  assert.deepEqual(redrawnExcerpts(before, { ...before, notes: [...before.notes] }), [])
  const plain = { id: 'b', updated: later, text: 'b', at: p(7) }
  const free = { id: 'g', updated: later, text: 'g', at: p(7), free: { x: 0, y: 0 } }
  const blank = { id: 'e', updated: later, text: '', at: p(7), excerpt: excerpt(p(7), p(8)) }
  assert.deepEqual(redrawnExcerpts(before, { ...before, notes: [...before.notes, plain, free, blank] }), [])
})
