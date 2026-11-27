export type Block = { text: string; offset: number }
export type Hit = { block: number; start: number; length: number; preview: string }
type Request = { id: number; kind: 'parse' | 'search'; text: string; documentId?: string; blocks?: Block[] }

export function parse(text: string): Block[] {
  const blocks: Block[] = []
  const lines = /[^\r\n]+|\r\n|[\r\n]/gu
  let lineStart = true
  for (const match of text.matchAll(lines)) {
    const value = match[0]
    if (/^[\r\n]/u.test(value)) {
      if (lineStart) blocks.push({ text: '', offset: match.index })
      lineStart = true
      continue
    }
    lineStart = false
    for (let start = 0; start < value.length;) {
      let end = Math.min(start + 1200, value.length)
      const last = value.charCodeAt(end - 1)
      if (end < value.length && last >= 0xd800 && last <= 0xdbff) end++
      blocks.push({ text: value.slice(start, end), offset: match.index + start })
      start = end
    }
  }
  return blocks
}

export function search(blocks: Block[], query: string): Hit[] {
  if (!query.trim()) return []
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(literal, 'giu')
  const hits: Hit[] = []
  for (const [block, { text }] of blocks.entries()) {
    for (const match of text.matchAll(pattern)) {
      hits.push({ block, start: match.index, length: match[0].length,
        preview: text.slice(Math.max(0, match.index - 24), match.index + match[0].length + 45) })
      if (hits.length === 100) return hits
    }
  }
  return hits
}

let cachedId: string | undefined
let cachedBlocks: Block[] = []
if (typeof self !== 'undefined') self.onmessage = async ({ data }: MessageEvent<Request>) => {
  const { id, kind, text, documentId, blocks } = data
  try {
    if (kind === 'search') {
      if (blocks) {
        cachedId = documentId
        cachedBlocks = blocks
      }
      if (cachedId !== documentId) throw new Error('文档尚未加载')
      self.postMessage({ id, value: search(cachedBlocks, text) })
      return
    }
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
    const parsedId = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    self.postMessage({ id, value: { id: parsedId, blocks: parse(text) } })
  } catch (error) {
    self.postMessage({ id, error: String(error) })
  }
}
