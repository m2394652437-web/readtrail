export type VocabEntry = {
  id: string
  bookId: string
  bookTitle: string
  blockIndex: number
  startOffset: number
  endOffset: number
  docStart: number
  docEnd: number
  chapter: number
  term: string
  definition: string
  context: string
  mastered: boolean
  created: string
  updated: string
}

export type VocabPayload = {
  version: 1
  entries: VocabEntry[]
  deleted: string[]
}

export function emptyVocabPayload(): VocabPayload {
  return { version: 1, entries: [], deleted: [] }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const toInt = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback

export function normalizeVocabEntry(input: unknown): VocabEntry | undefined {
  if (!isObject(input)) return undefined
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  const term = typeof input.term === 'string' ? input.term : ''
  if (!id || !term.trim()) return undefined
  const startOffset = Math.max(0, toInt(input.startOffset))
  const endOffset = Math.max(startOffset, toInt(input.endOffset))
  const docStart = Math.max(0, toInt(input.docStart))
  const docEnd = Math.max(docStart, toInt(input.docEnd))
  return {
    id,
    bookId: typeof input.bookId === 'string' ? input.bookId : '',
    bookTitle: typeof input.bookTitle === 'string' ? input.bookTitle : '',
    blockIndex: Math.max(0, toInt(input.blockIndex)),
    startOffset,
    endOffset,
    docStart,
    docEnd,
    chapter: typeof input.chapter === 'number' && Number.isFinite(input.chapter) ? Math.trunc(input.chapter) : -1,
    term,
    definition: typeof input.definition === 'string' ? input.definition : '',
    context: typeof input.context === 'string' ? input.context : '',
    mastered: Boolean(input.mastered),
    created: typeof input.created === 'string' ? input.created : '',
    updated: typeof input.updated === 'string' ? input.updated : '',
  }
}

export function sortVocabEntries(entries: VocabEntry[]): VocabEntry[] {
  return [...entries].sort((a, b) => {
    if (a.updated !== b.updated) return a.updated > b.updated ? -1 : 1
    if (a.created !== b.created) return a.created > b.created ? -1 : 1
    if (a.id !== b.id) return a.id > b.id ? -1 : 1
    return 0
  })
}

export function normalizeVocab(input: unknown): VocabPayload {
  const source = isObject(input) ? input : {}
  const deletedSet = new Set<string>()
  if (Array.isArray(source.deleted)) {
    for (const item of source.deleted) {
      if (typeof item === 'string') {
        const trimmed = item.trim()
        if (trimmed) deletedSet.add(trimmed)
      }
    }
  }
  const byId = new Map<string, VocabEntry>()
  if (Array.isArray(source.entries)) {
    for (const raw of source.entries) {
      const entry = normalizeVocabEntry(raw)
      if (!entry || deletedSet.has(entry.id)) continue
      const existing = byId.get(entry.id)
      if (!existing || compareEntryVersion(entry, existing) > 0) {
        byId.set(entry.id, entry)
      }
    }
  }
  return {
    version: 1,
    entries: sortVocabEntries([...byId.values()]),
    deleted: [...deletedSet].sort(),
  }
}

function compareEntryVersion(a: VocabEntry, b: VocabEntry): number {
  if (a.updated !== b.updated) return a.updated > b.updated ? 1 : -1
  if (a.created !== b.created) return a.created > b.created ? 1 : -1
  return 0
}

export function mergeVocab(local: VocabPayload, remote: VocabPayload): VocabPayload {
  const deletedSet = new Set<string>([...local.deleted, ...remote.deleted])
  const byId = new Map<string, VocabEntry>()
  for (const entry of [...local.entries, ...remote.entries]) {
    if (deletedSet.has(entry.id)) continue
    const existing = byId.get(entry.id)
    if (!existing || compareEntryVersion(entry, existing) > 0) {
      byId.set(entry.id, entry)
    }
  }
  return {
    version: 1,
    entries: sortVocabEntries([...byId.values()]),
    deleted: [...deletedSet].sort(),
  }
}
