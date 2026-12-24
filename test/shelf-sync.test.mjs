import test from 'node:test'
import assert from 'node:assert/strict'
import { emptyShelfLayout, mergeShelfLayout, normalizeShelfLayout, parseShelfLayout, projectShelfGroups, shelfLayoutTime } from '../src/shelf-sync.ts'

const edit = (at, value) => ({ at, value })
const folder = (id, at, parentId = null) => edit(at, { name: id.toUpperCase(), parentId })
const layout = fields => ({ ...emptyShelfLayout(), ...fields })

test('shelf sync combines separate changes and picks the latest move and order independently', () => {
  const desktop = layout({
    groups: { a: folder('a', 1) },
    placements: { book1: edit(3, 'a'), undownloaded: edit(2, 'a') },
    orders: { '': edit(4, ['group:a']), a: edit(6, ['book:undownloaded', 'book:book1']) },
  })
  const phone = layout({
    groups: { b: folder('b', 2) },
    placements: { book1: edit(5, 'b'), book2: edit(1, 'b') },
    orders: { a: edit(5, ['book:book1']), b: edit(7, ['book:book1', 'book:book2']) },
  })
  const merged = mergeShelfLayout(desktop, phone)
  assert.deepEqual(merged, {
    groups: { a: desktop.groups.a, b: phone.groups.b },
    placements: { book1: phone.placements.book1, undownloaded: desktop.placements.undownloaded, book2: phone.placements.book2 },
    orders: { '': desktop.orders[''], a: desktop.orders.a, b: phone.orders.b },
  })
  assert.deepEqual(mergeShelfLayout(phone, desktop), merged)
  assert.deepEqual(mergeShelfLayout(merged, merged), merged)
  assert.equal(shelfLayoutTime(merged), 7)
})

test('folder tombstones survive later offline edits while keeping independent placements', () => {
  const deletion = layout({ groups: { a: edit(3, null) } })
  const offline = layout({
    groups: { a: folder('a', 10), b: folder('b', 11, 'a') },
    placements: { book1: edit(12, 'a') },
  })
  const merged = mergeShelfLayout(deletion, offline)
  assert.deepEqual(mergeShelfLayout(offline, deletion), merged)
  assert.deepEqual(merged.groups.a, edit(3, null))
  assert.deepEqual(projectShelfGroups(merged), [{ id: 'b', name: 'B', parentId: undefined }])
  assert.deepEqual(merged.placements.book1, edit(12, 'a'))
})

test('equal timestamps converge and a concurrent parent cycle releases its greatest ID', () => {
  const first = layout({ groups: { a: folder('a', 8, 'b'), b: folder('b', 4) }, orders: { '': edit(9, ['group:a', 'group:b']) } })
  const other = layout({ groups: { b: folder('b', 8, 'a'), z: folder('z', 8, 'z') }, orders: { '': edit(9, ['group:b', 'group:a']) } })
  const merged = mergeShelfLayout(first, other)
  assert.deepEqual(mergeShelfLayout(other, first), merged)
  assert.deepEqual(projectShelfGroups(merged), [
    { id: 'a', name: 'A', parentId: 'b' },
    { id: 'b', name: 'B', parentId: undefined },
    { id: 'z', name: 'Z', parentId: undefined },
  ])
  assert.equal(merged.groups.b.value.parentId, 'a')
})

test('layout parsing rejects malformed changes and normalizes repeated order keys', () => {
  assert.equal(parseShelfLayout({}), undefined)
  assert.equal(parseShelfLayout(layout({ placements: { bad: edit(-1, null) } })), undefined)
  assert.equal(parseShelfLayout(layout({ groups: { bad: edit(5, { name: 'invalid' }) } })), undefined)
  assert.equal(parseShelfLayout(layout({ orders: { '': edit(5, ['invalid']) } })), undefined)
  const input = layout({ orders: { '': edit(5, ['group:b', 'group:b']) } })
  assert.deepEqual(parseShelfLayout(input).orders[''].value, ['group:b'])
  assert.deepEqual(normalizeShelfLayout(layout({ groups: JSON.parse('{"__proto__":{"at":3,"value":null}}') })), emptyShelfLayout())
})
