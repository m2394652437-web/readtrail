type Versioned<T> = { at: number; value: T }
type Folder = { name: string; parentId: string | null }

export type ShelfLayout = {
  groups: Record<string, Versioned<Folder | null>>
  placements: Record<string, Versioned<string | null>>
  orders: Record<string, Versioned<string[]>>
}

export function emptyShelfLayout(): ShelfLayout {
  return { groups: {}, placements: {}, orders: {} }
}

function dictionary(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
}

function validId(input: unknown): input is string {
  return typeof input === 'string' && /^[\w-]{1,80}$/.test(input) && !Object.hasOwn(Object.prototype, input)
}

function folderValue(input: unknown): Folder | null | undefined {
  if (input === null) return null
  const { name, parentId } = dictionary(input)
  if (typeof name === 'string' && name.trim() && (parentId === null || validId(parentId))) return { name, parentId }
}

function placementValue(input: unknown): string | null | undefined {
  if (input === null || validId(input)) return input
}

function orderValue(input: unknown): string[] | undefined {
  if (!Array.isArray(input) || !input.every(key => typeof key === 'string' && /^(book|group):/.test(key) &&
    validId(key.slice(key.indexOf(':') + 1)))) return
  return [...new Set(input)]
}

function normalizeEntries<T>(input: unknown, readValue: (value: unknown) => T | undefined, root = false) {
  const entries: [string, Versioned<T>][] = []
  for (const [id, entry] of Object.entries(dictionary(input))) {
    const { at, value } = dictionary(entry)
    if ((!validId(id) && !(root && id === '')) || typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) continue
    const decoded = readValue(value)
    if (decoded !== undefined) entries.push([id, { at, value: decoded }])
  }
  return Object.fromEntries(entries)
}

export function normalizeShelfLayout(input: unknown): ShelfLayout {
  const { groups, placements, orders } = dictionary(input)
  return {
    groups: normalizeEntries(groups, folderValue),
    placements: normalizeEntries(placements, placementValue),
    orders: normalizeEntries(orders, orderValue, true),
  }
}

export function parseShelfLayout(input: unknown): ShelfLayout | undefined {
  const layout = normalizeShelfLayout(input)
  const source = dictionary(input)
  for (const key of ['groups', 'placements', 'orders'] as const) {
    const entries = dictionary(source[key])
    if (entries !== source[key] || Object.keys(entries).length !== Object.keys(layout[key]).length) return
  }
  return layout
}

function mergeEntries<T>(left: Record<string, Versioned<T>>, right: Record<string, Versioned<T>>, retainDeletes = false) {
  const entries = { ...left }
  for (const [id, next] of Object.entries(right)) {
    const previous = Object.hasOwn(entries, id) ? entries[id] : undefined
    if (previous && retainDeletes && (next.value === null) !== (previous.value === null)) {
      if (next.value === null) entries[id] = next
    } else if (!previous || next.at > previous.at || (next.at === previous.at &&
      JSON.stringify(next.value) > JSON.stringify(previous.value))) {
      entries[id] = next
    }
  }
  return entries
}

export function mergeShelfLayout(local: ShelfLayout, remote: ShelfLayout): ShelfLayout {
  return {
    groups: mergeEntries(local.groups, remote.groups, true),
    placements: mergeEntries(local.placements, remote.placements),
    orders: mergeEntries(local.orders, remote.orders),
  }
}

export function shelfLayoutTime(layout: ShelfLayout): number {
  let time = 0
  for (const entries of [layout.groups, layout.placements, layout.orders]) {
    for (const { at } of Object.values(entries)) time = Math.max(time, at)
  }
  return time
}

export function projectShelfGroups(layout: ShelfLayout): { id: string; name: string; parentId?: string }[] {
  const groups = Object.entries(layout.groups).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .flatMap(([id, { value }]) => value ? [{ id, name: value.name, parentId: value.parentId ?? undefined }] : [])
  const byId = new Map(groups.map(group => [group.id, group]))
  const visited = new Set<string>()
  for (const group of groups) {
    if (group.parentId && !byId.has(group.parentId)) group.parentId = undefined
    const path = new Set<string>()
    let node: typeof group | undefined = group
    while (node && !visited.has(node.id)) {
      path.add(node.id)
      visited.add(node.id)
      node = node.parentId ? byId.get(node.parentId) : undefined
    }
    if (node && path.has(node.id)) {
      let root = node
      let parent = byId.get(node.parentId!)!
      while (parent !== node) {
        if (parent.id > root.id) root = parent
        parent = byId.get(parent.parentId!)!
      }
      root.parentId = undefined
    }
  }
  return groups
}
