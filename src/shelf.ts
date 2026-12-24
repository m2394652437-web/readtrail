import type { BookInfo } from './sync.js'

export type ShelfBook = BookInfo & { groupId?: string }
export type ShelfGroup = { id: string; name: string; parentId?: string }

// From the root down to the group; stops at a loop in damaged data.
export function groupPath(groups: ShelfGroup[], group: ShelfGroup) {
  const path = [group]
  const seen = new Set([group.id])
  let parent = groups.find(item => item.id === group.parentId)
  while (parent && !seen.has(parent.id)) {
    path.unshift(parent)
    seen.add(parent.id)
    const parentId = parent.parentId
    parent = groups.find(item => item.id === parentId)
  }
  return path
}

// True for the ancestor itself and every folder below it.
export function insideGroup(groups: ShelfGroup[], group: ShelfGroup, ancestorId: string) {
  return groupPath(groups, group).some(item => item.id === ancestorId)
}

export function nameTaken(groups: ShelfGroup[], parentId: string | undefined, name: string, id?: string) {
  return groups.some(item => item.id !== id && item.parentId === parentId && item.name === name)
}

function nameError(groups: ShelfGroup[], parentId: string | undefined, name: string, id?: string) {
  if (!name) return '请输入文件夹名称。'
  return nameTaken(groups, parentId, name, id) ? '已存在同名文件夹。' : ''
}

// Each change returns the new list, or a message for the user.
export function addGroup(groups: ShelfGroup[], group: ShelfGroup) {
  return nameError(groups, group.parentId, group.name) || [...groups, group]
}

export function renameGroup(groups: ShelfGroup[], group: ShelfGroup, name: string) {
  const error = nameError(groups, group.parentId, name, group.id)
  if (error) return error
  return name === group.name ? groups : groups.map(item => item.id === group.id ? { ...item, name } : item)
}

export function moveGroup(groups: ShelfGroup[], group: ShelfGroup, parentId?: string) {
  const parent = groups.find(item => item.id === parentId)
  if (parentId && (!parent || insideGroup(groups, parent, group.id))) return '无法移到该文件夹。'
  if (parentId === group.parentId) return groups
  if (nameTaken(groups, parentId, group.name)) return '目标文件夹已有同名文件夹。'
  return groups.map(item => item.id === group.id ? { ...item, parentId } : item)
}

// Subfolders and books go up one level; a subfolder whose name is taken there gets " (2)", " (3)"…
// Books in a top-level folder keep their dead groupId and show on the root shelf.
export function removeGroup(groups: ShelfGroup[], books: ShelfBook[], group: ShelfGroup) {
  const siblingNames = new Set(groups.filter(item => item.parentId === group.parentId && item.id !== group.id).map(item => item.name))
  const left = groups.filter(item => item.id !== group.id).map(item => {
    if (item.parentId !== group.id) return item
    let name = item.name
    for (let suffix = 2; siblingNames.has(name); suffix++) name = item.name + ' (' + suffix + ')'
    siblingNames.add(name)
    return { ...item, name, parentId: group.parentId }
  })
  const direct = new Set(books.filter(info => info.groupId === group.id).map(info => info.id))
  return { groups: left, books: group.parentId && direct.size ? moveBooks(books, direct, group.parentId) : books }
}

export function moveBooks(books: ShelfBook[], ids: ReadonlySet<string>, groupId?: string) {
  return books.map(info => ids.has(info.id) ? { ...info, groupId } : info)
}

// Saved keys first in saved order, then new ones in the order given.
export function orderTiles(keys: string[], order: string[]) {
  const remaining = new Set(keys)
  const ordered = order.filter(key => remaining.delete(key))
  return [...ordered, ...remaining]
}

export type DropTarget = { index: number; folder: boolean; left: number; width: number }

// Where a tile dragged from `dragged` lands over `target`: into the folder, beside the target, or nowhere.
export function shelfDrop(dragged: number, target: DropTarget | undefined, x: number) {
  if (!target) return
  // Only a folder's middle takes the drop; its edges place the tile beside it.
  const fraction = (x - target.left) / target.width
  if (target.folder && fraction >= .2 && fraction <= .8) return 'into'
  // Beside a folder its own slot stays put, so the pointer can go on to its center.
  const after = target.folder ? x >= target.left + target.width / 2 : target.index > dragged
  if (target.index + (after ? 1 : -1) !== dragged) return after ? 'after' : 'before'
}

export type PileLayer = { bookId?: string; bundle: boolean }

// Same order as the folder's own grid: subfolders, then books, then the saved order.
function folderTiles(groups: ShelfGroup[], books: ShelfBook[], orders: Record<string, string[]>, id?: string, rootOrder: string[] = []) {
  const rootGroupIds = id === undefined ? new Set(groups.map(group => group.id)) : undefined
  const keys = [
    ...groups.filter(g => g.parentId === id).map(g => `group:${g.id}`),
    ...books.filter(b => rootGroupIds
      ? !b.groupId || !rootGroupIds.has(b.groupId)
      : b.groupId === id).map(b => `book:${b.id}`),
  ]
  return orderTiles(keys, id === undefined ? rootOrder : orders[id] ?? [])
}

export function folderPile(groups: ShelfGroup[], books: ShelfBook[], orders: Record<string, string[]>, group?: ShelfGroup, rootOrder: string[] = [],
  displayOrder?: (keys: string[], groupId?: string) => string[]): PileLayer[] {
  const tiles = (id?: string) => {
    const keys = folderTiles(groups, books, orders, id, rootOrder)
    return displayOrder ? displayOrder(keys, id) : keys
  }
  const seen = new Set([group?.id])
  const firstBook = (id: string): string | undefined => {
    if (seen.has(id)) return
    seen.add(id)
    for (const key of tiles(id)) {
      const found = key.startsWith('book:') ? key.slice(5) : firstBook(key.slice(6))
      if (found) return found
    }
  }
  return tiles(group?.id).map((key): PileLayer => {
    if (key.startsWith('book:')) return { bookId: key.slice(5), bundle: false }
    const bookId = firstBook(key.slice(6))
    return bookId ? { bookId, bundle: true } : { bundle: true }
  })
}
