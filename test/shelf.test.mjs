import test from 'node:test'
import assert from 'node:assert/strict'
import { groupPath, insideGroup, nameTaken, addGroup, renameGroup, moveGroup, removeGroup, moveBooks, orderTiles, shelfDrop, folderPile } from '../src/shelf.ts'

const g = (id, parentId, name = id) => ({ id, name, parentId })
// a > b > c, plus d at the root
const groups = [g('a'), g('b', 'a'), g('c', 'b'), g('d')]
const ids = list => list.map(item => item.id)

test('groupPath runs from the root down and stops at a loop', () => {
  assert.deepEqual(ids(groupPath(groups, groups[2])), ['a', 'b', 'c'])
  assert.deepEqual(ids(groupPath(groups, groups[3])), ['d'])
  const loop = [g('x', 'y'), g('y', 'x')]
  assert.deepEqual(ids(groupPath(loop, loop[0])), ['y', 'x'])
})

test('insideGroup covers the folder and all below it', () => {
  assert.deepEqual(groups.filter(item => insideGroup(groups, item, 'a')).map(item => item.id), ['a', 'b', 'c'])
  assert.deepEqual(groups.filter(item => insideGroup(groups, item, 'b')).map(item => item.id), ['b', 'c'])
})

test('nameTaken looks only at the same level, skipping the folder itself', () => {
  assert.equal(nameTaken(groups, 'a', 'b'), true)
  assert.equal(nameTaken(groups, undefined, 'b'), false)
  assert.equal(nameTaken(groups, 'a', 'b', 'b'), false)
})

test('addGroup appends, or refuses an empty or taken name', () => {
  assert.deepEqual(addGroup(groups, g('e', 'a')), [...groups, g('e', 'a')])
  assert.equal(addGroup(groups, g('e', 'a', '')), '请输入文件夹名称。')
  assert.equal(addGroup(groups, g('e', 'a', 'b')), '已存在同名文件夹。')
  assert.deepEqual(addGroup(groups, g('e', 'b', 'b')).at(-1), g('e', 'b', 'b'))
})

test('renameGroup renames, keeps the list when the name is the same, refuses bad names', () => {
  assert.deepEqual(renameGroup(groups, groups[1], 'z')[1], g('b', 'a', 'z'))
  assert.equal(renameGroup(groups, groups[1], 'b'), groups)
  assert.equal(renameGroup(groups, groups[1], ''), '请输入文件夹名称。')
  const twins = [g('a'), g('b')]
  assert.equal(renameGroup(twins, twins[1], 'a'), '已存在同名文件夹。')
})

test('moveGroup refuses itself, its children and missing folders', () => {
  for (const target of ['a', 'b', 'c', 'gone']) {
    assert.equal(moveGroup(groups, groups[0], target), '无法移到该文件夹。')
  }
})

test('moveGroup keeps the list when nothing moves and refuses a taken name', () => {
  assert.equal(moveGroup(groups, groups[1], 'a'), groups)
  assert.equal(moveGroup(groups, groups[0]), groups)
  const clash = [...groups, g('e', 'd', 'b')]
  assert.equal(moveGroup(clash, groups[1], 'd'), '目标文件夹已有同名文件夹。')
})

test('moveGroup moves under another folder or to the root', () => {
  assert.deepEqual(moveGroup(groups, groups[1], 'd')[1], g('b', 'd'))
  assert.deepEqual(moveGroup(groups, groups[2])[2], g('c', undefined))
})

test('removeGroup lifts subfolders, renaming clashes with (2), (3)', () => {
  const list = [g('p'), g('q', 'p'), g('v', 'p', 'x'), g('w', 'p', 'x (2)'), g('r', 'q', 'x'), g('s', 'q', 'x (2)'), g('t', 'q', 'y')]
  const { groups: left, books } = removeGroup(list, [], list[1])
  assert.deepEqual(left, [g('p'), g('v', 'p', 'x'), g('w', 'p', 'x (2)'), g('r', 'p', 'x (3)'), g('s', 'p', 'x (2) (2)'), g('t', 'p', 'y')])
  assert.deepEqual(books, [])
})

test('removeGroup moves the folder\'s own books up a level', () => {
  const library = [{ id: '1', name: 'one', groupId: 'b' }, { id: '2', name: 'two', groupId: 'c' }, { id: '3', name: 'three' }]
  const { groups: left, books } = removeGroup(groups, library, groups[1])
  assert.deepEqual(ids(left), ['a', 'c', 'd'])
  assert.equal(left[1].parentId, 'a')
  assert.deepEqual(books.map(info => info.groupId), ['a', 'c', undefined])
})

test('removeGroup leaves books of a root folder alone', () => {
  const library = [{ id: '1', name: 'one', groupId: 'a' }]
  assert.equal(removeGroup(groups, library, groups[0]).books, library)
  assert.equal(removeGroup(groups, library, groups[2]).books, library)
})

test('moveBooks sets or clears the folder of the chosen books', () => {
  const library = [{ id: '1', name: 'one', groupId: 'a' }, { id: '2', name: 'two' }]
  assert.deepEqual(moveBooks(library, new Set(['2']), 'b'), [library[0], { id: '2', name: 'two', groupId: 'b' }])
  assert.deepEqual(moveBooks(library, new Set(['1'])), [{ id: '1', name: 'one', groupId: undefined }, library[1]])
})

test('orderTiles keeps saved order, drops gone keys, adds new ones at the end', () => {
  assert.deepEqual(orderTiles(['book:1', 'group:a', 'book:2', 'book:3'], ['book:2', 'gone', 'group:a']),
    ['book:2', 'group:a', 'book:1', 'book:3'])
  assert.deepEqual(orderTiles(['a', 'b'], []), ['a', 'b'])
})

// Tiles 100 wide; the dragged tile sits at index 2.
const at = (index, folder = false) => ({ index, folder, left: index * 100, width: 100 })

test('shelfDrop: nothing under the pointer', () => {
  assert.equal(shelfDrop(2, undefined, 0), undefined)
})

test('shelfDrop: a folder takes the drop across its central 60 percent', () => {
  for (const x of [20, 50, 80]) assert.equal(shelfDrop(2, at(0, true), x), 'into')
  for (const x of [420, 480]) assert.equal(shelfDrop(2, at(4, true), x), 'into')
})

test('shelfDrop: a folder\'s edges place the tile beside it', () => {
  assert.equal(shelfDrop(2, at(0, true), 19), 'before')
  assert.equal(shelfDrop(2, at(0, true), 81), 'after')
  assert.equal(shelfDrop(2, at(4, true), 410), 'before')
  assert.equal(shelfDrop(2, at(4, true), 490), 'after')
})

test('shelfDrop: no move when already beside the folder on that side', () => {
  assert.equal(shelfDrop(2, at(1, true), 190), undefined)
  assert.equal(shelfDrop(2, at(3, true), 310), undefined)
  assert.equal(shelfDrop(2, at(1, true), 110), 'before')
  assert.equal(shelfDrop(2, at(3, true), 390), 'after')
})

test('shelfDrop: over a book the tile takes its place, wherever the pointer is', () => {
  for (const x of [0, 50, 99]) {
    assert.equal(shelfDrop(2, at(0), x), 'before')
    assert.equal(shelfDrop(2, at(1), 100 + x), 'before')
    assert.equal(shelfDrop(2, at(3), 300 + x), 'after')
    assert.equal(shelfDrop(2, at(4), 400 + x), 'after')
  }
})

const book = (id, groupId) => ({ id, name: id, groupId })

test('folderPile follows the grid order, folders first, saved order wins', () => {
  const shelf = [g('top'), g('sub', 'top')]
  const books = [book('1', 'top'), book('2', 'top'), book('3', 'top'), book('s1', 'sub')]
  assert.deepEqual(folderPile(shelf, books, {}, shelf[0]),
    [{ bookId: 's1', bundle: true }, { bookId: '1', bundle: false }, { bookId: '2', bundle: false }, { bookId: '3', bundle: false }])
  assert.deepEqual(folderPile(shelf, books, { top: ['book:3', 'group:sub'] }, shelf[0]),
    [{ bookId: '3', bundle: false }, { bookId: 's1', bundle: true }, { bookId: '1', bundle: false }, { bookId: '2', bundle: false }])
})

test('folderPile shows only the layers present in the folder', () => {
  const shelf = [g('top')]
  assert.deepEqual(folderPile(shelf, [book('1', 'top')], {}, shelf[0]),
    [{ bookId: '1', bundle: false }])
  assert.deepEqual(folderPile(shelf, [], {}, shelf[0]), [])
})

test('the root pile follows the saved root order and includes books with missing folders', () => {
  const shelf = [g('top')]
  const books = [book('root'), book('orphan', 'missing'), book('nested', 'top')]
  assert.deepEqual(folderPile(shelf, books, {}, undefined, ['book:orphan', 'group:top']),
    [{ bookId: 'orphan', bundle: false }, { bookId: 'nested', bundle: true }, { bookId: 'root', bundle: false }])
})

test('folderPile finds a bundle cover deeper down, in that folder\'s order', () => {
  const shelf = [g('top'), g('sub', 'top'), g('deep', 'sub')]
  const books = [book('d1', 'deep'), book('d2', 'deep')]
  assert.deepEqual(folderPile(shelf, books, { deep: ['book:d2'] }, shelf[0])[0], { bookId: 'd2', bundle: true })
})

test('folderPile bundles an empty subfolder with a blank cover', () => {
  const shelf = [g('top'), g('sub', 'top'), g('deep', 'sub')]
  assert.deepEqual(folderPile(shelf, [], {}, shelf[0]),
    [{ bundle: true }])
})

test('folderPile stops at a folder loop', () => {
  // damaged data: top and y are each other's parent
  const shelf = [g('top', 'y'), g('y', 'top')]
  assert.deepEqual(folderPile(shelf, [], {}, shelf[0]), [{ bundle: true }])
})
