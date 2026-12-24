type ZipEntry = { offset: number; length: number; method: number; flags: number }

async function openArchive(file: File) {
  const decoder = new TextDecoder()
  const invalid = () => new Error('EPUB 压缩包格式无效。')
  const tail = new DataView(await file.slice(Math.max(0, file.size - 65557)).arrayBuffer())
  let end = tail.byteLength - 22
  while (end >= 0 && (tail.getUint32(end, true) !== 0x06054b50 ||
    end + 22 + tail.getUint16(end + 20, true) !== tail.byteLength)) end--
  if (end < 0) throw invalid()

  const count = tail.getUint16(end + 10, true)
  const length = tail.getUint32(end + 12, true)
  const start = tail.getUint32(end + 16, true)
  if (tail.getUint32(end + 4, true) !== 0 || start + length > file.size - tail.byteLength + end) throw invalid()
  const directory = new DataView(await file.slice(start, start + length).arrayBuffer())
  const entries = new Map<string, ZipEntry>()
  for (let index = 0, cursor = 0; index < count; index++) {
    if (cursor + 46 > length || directory.getUint32(cursor, true) !== 0x02014b50) throw invalid()
    const nameLength = directory.getUint16(cursor + 28, true)
    const next = cursor + 46 + nameLength + directory.getUint16(cursor + 30, true) +
      directory.getUint16(cursor + 32, true)
    if (next > length) throw invalid()
    const name = decoder.decode(new Uint8Array(directory.buffer, cursor + 46, nameLength))
    entries.set(name, {
      flags: directory.getUint16(cursor + 8, true),
      method: directory.getUint16(cursor + 10, true),
      length: directory.getUint32(cursor + 20, true),
      offset: directory.getUint32(cursor + 42, true),
    })
    cursor = next
  }

  return async (path: string) => {
    const entry = entries.get(path)
    if (!entry) throw new Error('EPUB 缺少文件：' + path)
    if (entry.flags & 1) throw new Error('无法读取加密的 EPUB。')
    const header = new DataView(await file.slice(entry.offset, entry.offset + 30).arrayBuffer())
    if (header.byteLength !== 30 || header.getUint32(0, true) !== 0x04034b50) throw invalid()
    const dataStart = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true)
    if (dataStart + entry.length > start) throw invalid()
    const data = file.slice(dataStart, dataStart + entry.length)
    if (entry.method === 0) return data
    if (entry.method === 8) {
      const stream = data.stream().pipeThrough(new DecompressionStream('deflate-raw'))
      return new Response(stream).blob()
    }
    throw new Error('EPUB 使用了不支持的压缩格式。')
  }
}

const archiveRoot = new URL('https://epub.invalid/')
function archivePath(href: string, base = archiveRoot) {
  const url = new URL(href, base)
  if (url.origin !== archiveRoot.origin) throw new Error('EPUB 正文必须位于书内。')
  return decodeURIComponent(url.pathname.slice(1))
}

function parseXml(source: string, Parser: typeof DOMParser) {
  const doc = new Parser().parseFromString(source, 'application/xml')
  if (doc.getElementsByTagNameNS('*', 'parsererror').length) throw new Error('EPUB 目录格式无效。')
  return doc
}

export type Target = { chapter: number; anchor?: string }
type Image = { chapter: number; order: number; offset: number; key: string; alt: string }
type Span = { start: number; end: number; tag: string; target?: Target; color?: string; scale?: number; note?: string }
type NavEntry = { title: string; depth: number; target: Target }
type Chapter = { title: string; offset: number; anchors: [string, number, number][] }
export type Epub = {
  title?: string
  author?: string
  coverKey?: string | null
  chapters: Chapter[]
  toc: NavEntry[]
  pages?: NavEntry[]
  landmarks?: NavEntry[]
  images: Image[]
  assets: [string, Blob, number, number, string?][]
  spans: Span[]
}

function bookUrl(href: string, base: URL) {
  try {
    const url = new URL(href, base)
    if (url.origin !== archiveRoot.origin) return
    return { path: archivePath(url.href), anchor: decodeURIComponent(url.hash.slice(1)) || undefined }
  } catch {
    return
  }
}

const defaultTextColor = 'rgb(1, 2, 3)'

async function openColorFrame() {
  const frame = document.createElement('iframe')
  frame.tabIndex = -1
  frame.setAttribute('aria-hidden', 'true')
  frame.setAttribute('sandbox', 'allow-same-origin')
  Object.assign(frame.style, {
    position: 'fixed', inset: '0', width: '100%', height: '100%',
    border: '0', visibility: 'hidden', pointerEvents: 'none',
  })
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><body></body>`
  const loaded = new Promise<void>(resolve => frame.addEventListener('load', () => resolve(), { once: true }))
  document.body.append(frame)
  await loaded
  return frame
}

type TextStyle = { color?: string; scale?: number }
type Colors = { elements: Map<Element, TextStyle>; body?: TextStyle }
type ColorReader = (root: DocumentFragment, source: string) => Promise<Colors | undefined>

async function chapterColors(root: DocumentFragment, source: string, frame: HTMLIFrameElement,
  readStyle: (href: string) => Promise<string>): Promise<Colors | undefined> {
  const doc = frame.contentDocument
  const view = frame.contentWindow
  if (!doc || !view) return
  const elements = new Map<Element, TextStyle>()

  const clone = root.cloneNode(true) as DocumentFragment
  const original = [...root.querySelectorAll('*')]
  const mirrors = [...clone.querySelectorAll('*')]
  const styles = await Promise.all([...clone.querySelectorAll('style, link[rel~="stylesheet" i]')].map(async node => {
    if (node.hasAttribute('disabled') || node.hasAttribute('title') && node.getAttribute('rel')?.includes('alternate')) return
    const css = node.localName === 'style' ? node.textContent : await readStyle(node.getAttribute('href') || '')
    return css ? { css, media: node.getAttribute('media') || '' } : undefined
  }))

  // The author stylesheet runs only in this sandbox. Keep navigation elements out
  // of the mirror and copy only computed color values back to the reader.
  clone.querySelectorAll('script, iframe, frame, object, embed, meta, base, link, style').forEach(node => node.remove())
  const xml = new DOMParser().parseFromString(source, 'application/xhtml+xml')
  const html = xml.documentElement.localName === 'html' ? xml.documentElement : undefined
  const body = html && [...html.children].find(node => node.localName === 'body')
  for (const [target, model] of [[doc.documentElement, html], [doc.body, body]] as const) {
    for (const { name } of [...target.attributes]) target.removeAttribute(name)
    for (const { name, value } of [...(model?.attributes || [])]) {
      if (/^(class|id|style|lang|dir|data-[\w-]+)$/.test(name)) target.setAttribute(name, value)
    }
  }

  const style = (css: string, media = '') => {
    const node = doc.createElement('style')
    node.textContent = css
    node.media = media
    return node
  }
  const sheets = [style(`:where(:root) { color: ${defaultTextColor} } :where(a:any-link) { color: inherit }`)]
  for (const sheet of styles) if (sheet) sheets.push(style(sheet.css, sheet.media))
  doc.head.querySelectorAll('style').forEach(node => node.remove())
  doc.head.append(...sheets)
  doc.body.replaceChildren(clone)

  function textStyle(node: Element): TextStyle {
    const computed = view!.getComputedStyle(node)
    const size = Number.parseFloat(computed.fontSize)
    const heading = node.closest('h1, h2, h3, h4, h5, h6')
    const headingScale = heading ? [2, 1.5, 1.17, 1, .83, .67][Number(heading.localName[1]) - 1] : 1
    const semanticScale = node.closest('small, sup, sub') ? 5 / 6 : 1
    const scale = Math.max(.25, Math.min(8, size / (16 * headingScale * semanticScale)))
    return {
      color: computed.color === defaultTextColor ? undefined : computed.color,
      scale: Math.abs(scale - 1) > .015 ? scale : undefined,
    }
  }
  for (const [index, node] of mirrors.entries()) {
    if (node.isConnected && [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE)) {
      elements.set(original[index], textStyle(node))
    }
  }
  return { elements, body: textStyle(doc.body) }
}

type EpubDom = Pick<Window & typeof globalThis, 'document' | 'DOMParser' | 'Element' | 'Node' | 'NodeFilter' | 'XMLSerializer'>

async function extractChapter(source: string, dom: EpubDom, readColors?: ColorReader) {
  const { document, Element, Node, NodeFilter, XMLSerializer } = dom
  const template = document.createElement('template')
  template.innerHTML = source
  const root = template.content
  const colors = await readColors?.(root, source)
  const title = root.querySelector('h1, h2, h3, h4, h5, h6')?.textContent?.trim() ||
    root.querySelector('title')?.textContent?.trim()
  root.querySelectorAll('title, style, script, noscript, iframe, object, [hidden]').forEach(node => node.remove())
  const textNodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (textNodes.nextNode()) {
    const node = textNodes.currentNode as Text
    if (!node.parentElement?.closest('pre')) node.data = node.data.replace(/[\t\r\n\f ]+/g, ' ')
  }
  root.querySelectorAll('br').forEach(node => {
    node.before('\n')
    node.remove()
  })
  root.querySelectorAll('address, article, aside, blockquote, div, dl, dt, dd, figcaption, figure, h1, h2, h3, h4, h5, h6, hr, li, ol, p, pre, section, table, tr, ul').forEach(node => {
    node.before('\n')
    node.after('\n')
  })
  root.querySelectorAll('td, th').forEach(node => node.after(' '))

  let raw = ''
  let order = 0
  const anchors: [string, number, number][] = []
  const images: { order: number; offset: number; src: string | null; alt: string; svg?: string }[] = []
  const spans: { start: number; end: number; tag: string; href: string | null; color?: string; scale?: number; noteref?: boolean }[] = []
  const notes: { id: string; start: number; end: number }[] = []
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const start = raw.length
      raw += node.nodeValue || ''
      const style = node.parentElement ? colors?.elements.get(node.parentElement) : colors?.body
      if ((style?.color || style?.scale) && start < raw.length) {
        spans.push({ start, end: raw.length, tag: 'span', href: null, ...style })
      }
      return
    }
    if (!(node instanceof Element)) return
    const tag = node.localName
    const start = raw.length
    const id = node.id || (tag === 'a' ? node.getAttribute('name') : null)
    if (id) anchors.push([id, start, order++])
    if (tag === 'img' || tag === 'svg') {
      const image = node.querySelector('image')
      const src = tag === 'img' ? node.getAttribute('src') :
        image?.getAttribute('href') || image?.getAttribute('xlink:href') || null
      const alt = node.getAttribute('alt') || node.getAttribute('aria-label') ||
        node.querySelector('title')?.textContent || ''
      images.push({ order: order++, offset: start, src, alt, svg: tag === 'svg' ? new XMLSerializer().serializeToString(node) : undefined })
      return
    }
    node.childNodes.forEach(visit)
    const semantic = (node.getAttribute('epub:type') || '').split(/\s+/)
    const roles = (node.getAttribute('role') || '').split(/\s+/)
    if (id && (semantic.some(type => ['footnote', 'endnote', 'rearnote'].includes(type)) ||
        roles.some(role => ['doc-footnote', 'doc-endnote'].includes(role)))) {
      notes.push({ id, start, end: raw.length })
    }
    if (/^(a|h[1-6]|em|strong|i|b|code|sup|sub|small|big|abbr|cite|del|ins|kbd|s|samp|u|var)$/.test(tag) && start < raw.length) {
      spans.push({ start, end: raw.length, tag, href: node.getAttribute('href'),
        noteref: semantic.includes('noteref') || roles.includes('doc-noteref') })
    }
  }
  root.childNodes.forEach(visit)

  // Preserve the text and offsets used by earlier imports.
  let text = ''
  let previousEnd = 0
  const words: { start: number; end: number; offset: number }[] = []
  for (const match of raw.matchAll(/\S+/gu)) {
    const start = match.index
    if (text) text += raw.slice(previousEnd, start).includes('\n') ? '\n' : ' '
    words.push({ start, end: start + match[0].length, offset: text.length })
    text += match[0]
    previousEnd = start + match[0].length
  }
  function offsetAt(rawOffset: number, end = false) {
    let low = 0
    let high = words.length
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if (words[middle].end <= rawOffset) low = middle + 1
      else high = middle
    }
    const word = words[low]
    if (word && rawOffset >= word.start) return word.offset + rawOffset - word.start
    if (!end) return word?.offset ?? text.length
    return low ? words[low - 1].offset + words[low - 1].end - words[low - 1].start : 0
  }
  return { text, title, anchors, images, spans, notes, offsetAt }
}

export async function readEpub(file: File, importer?: {
  dom: EpubDom
  imageDimensions: (blob: Blob) => Promise<{ width: number; height: number }>
}): Promise<{ text: string; epub: Epub }> {
  const dom = importer?.dom ?? window
  const { document, DOMParser } = dom
  const read = await openArchive(file)
  const readText = async (path: string) => (await read(path)).text()
  const container = parseXml(await readText('META-INF/container.xml'), DOMParser)
  const rootfile = container.getElementsByTagNameNS('*', 'rootfile')[0]?.getAttribute('full-path')
  if (!rootfile) throw new Error('EPUB 缺少书籍目录。')
  const packagePath = archivePath(rootfile)
  const urlFor = (path: string) => new URL(path.split('/').map(encodeURIComponent).join('/'), archiveRoot)
  const base = urlFor(packagePath)
  const pkg = parseXml(await readText(packagePath), DOMParser)
  const manifest = pkg.getElementsByTagNameNS('*', 'manifest')[0]
  const spine = pkg.getElementsByTagNameNS('*', 'spine')[0]
  if (!manifest || !spine) throw new Error('EPUB 缺少章节目录。')

  const items = Array.from(manifest.children, item => ({
    id: item.getAttribute('id'),
    path: bookUrl(item.getAttribute('href') || '', base)?.path,
    type: item.getAttribute('media-type') || '',
    fallback: item.getAttribute('fallback'),
    properties: (item.getAttribute('properties') || '').split(/\s+/),
  }))
  const byId = new Map(items.map(item => [item.id, item]))
  const imageTypes = new Map(items.filter(item => item.path &&
    /^image\/(avif|bmp|gif|jpeg|png|svg\+xml|webp|x-icon|vnd\.microsoft\.icon)$/.test(item.type))
    .map(item => [item.path, item.type]))
  const contentTypes = ['application/xhtml+xml', 'text/html']
  function spineItem(id: string | null) {
    const seen = new Set<string>()
    while (id && !seen.has(id)) {
      seen.add(id)
      const item = byId.get(id)
      if (!item) break
      if (item.path && (contentTypes.includes(item.type) || imageTypes.has(item.path))) {
        return { ...item, path: item.path }
      }
      id = item.fallback
    }
  }
  const metadata = pkg.getElementsByTagNameNS('*', 'metadata')[0]
  const title = metadata?.getElementsByTagNameNS('*', 'title')[0]?.textContent?.trim() || undefined
  const author = Array.from(metadata?.getElementsByTagNameNS('*', 'creator') ?? [],
    creator => creator.textContent?.trim()).filter(Boolean).join('、') || undefined
  const pages: NavEntry[] = []
  const landmarks: NavEntry[] = []
  const epub: Epub = { title, author, chapters: [], toc: [], pages, landmarks, images: [], assets: [], spans: [] }
  const assets = new Map<string, Blob | undefined>()
  const paths = new Map<string, number>()
  const spineSources: { source: Awaited<ReturnType<typeof extractChapter>>; path: string; originalPath?: string }[] = []
  const imageChapter = (path: string) => extractChapter('<img src="' + urlFor(path).href + '">', dom)
  const styleCache = new Map<string, Promise<string>>()
  let frame: HTMLIFrameElement | undefined
  try {
    for (const ref of Array.from(spine.getElementsByTagNameNS('*', 'itemref'))) {
      const id = ref.getAttribute('idref')
      const item = spineItem(id)
      if (!item) continue
      const base = urlFor(item.path)
      const source = contentTypes.includes(item.type)
        ? await extractChapter(await readText(item.path), dom, importer ? undefined : async (root, source) => {
          if (!root.querySelector('style, link[rel~="stylesheet" i], [style], font[color]') &&
              !/<(?:html|body)\b[^>]*\bstyle\s*=/i.test(source)) return
          frame ??= await openColorFrame()
          return chapterColors(root, source, frame, async href => {
            const path = href && bookUrl(href, base)?.path
            if (!path) return ''
            let css = styleCache.get(path)
            if (!css) {
              css = readText(path).catch(() => '')
              styleCache.set(path, css)
            }
            return css
          })
        })
        : imageTypes.has(item.path)
          ? await imageChapter(item.path)
          : undefined
      if (source) spineSources.push({ source, path: item.path, originalPath: byId.get(id)?.path })
    }
  } finally {
    frame?.remove()
  }

  const coverId = Array.from(pkg.getElementsByTagNameNS('*', 'meta'))
    .find(node => node.getAttribute('name') === 'cover')?.getAttribute('content')
  const cover = (items.find(item => item.properties.includes('cover-image')) || (coverId ? byId.get(coverId) : undefined))?.path
  if (cover && imageTypes.has(cover) && !spineSources.some(({ source, path }) =>
    source.images.some(image => image.src && bookUrl(image.src, urlFor(path))?.path === cover))) {
    const source = await imageChapter(cover)
    source.title = '封面'
    source.images[0].alt = title ? title + ' · 封面' : '封面'
    spineSources.unshift({ source, path: cover })
  }

  let text = ''
  const sources = spineSources.map(({ source, path, originalPath }, chapter) => {
    if (source.text && text) text += '\n\n'
    const offset = text.length
    if (!paths.has(path)) paths.set(path, chapter)
    if (originalPath && !paths.has(originalPath)) paths.set(originalPath, chapter)
    epub.chapters.push({
      title: source.title || '第 ' + (chapter + 1) + ' 章',
      offset,
      anchors: source.anchors.map(([id, position, order]) => [id, offset + source.offsetAt(position), order]),
    })
    text += source.text
    return { source, offset, chapter, path }
  })

  const targetFor = (href: string, base: URL, current?: number): Target | undefined => {
    const url = bookUrl(href, base)
    if (!url) return
    const chapter = href.startsWith('#') && current !== undefined ? current :
      paths.get(url.path)
    if (chapter === undefined) return
    // Unknown ids (e.g. on <body>, which the parser drops) open the chapter start, as browsers do.
    const anchor = epub.chapters[chapter].anchors.some(([id]) => id === url.anchor) ? url.anchor : undefined
    return { chapter, anchor }
  }

  for (const { source, offset, chapter, path } of sources) {
    const base = urlFor(path)
    for (const span of source.spans) {
      const target = span.href ? targetFor(span.href, base, chapter) : undefined
      if (span.tag === 'a' && !target) continue
      const start = offset + source.offsetAt(span.start)
      const end = offset + source.offsetAt(span.end, true)
      const targetSource = target && sources[target.chapter]?.source
      const noteRange = targetSource?.notes.find(note => note.id === target?.anchor)
      const note = targetSource && noteRange
        ? targetSource.text.slice(targetSource.offsetAt(noteRange.start), targetSource.offsetAt(noteRange.end, true))
        : span.noteref && targetSource && target?.anchor
          ? targetSource.text.slice(epub.chapters[target.chapter].anchors.find(([id]) => id === target.anchor)![1] -
              sources[target.chapter].offset).split('\n')[0]
          : undefined
      if (start < end) epub.spans.push({ start, end, tag: span.tag, target, color: span.color, scale: span.scale, note })
    }
    for (const [index, image] of source.images.entries()) {
      const path = image.src ? bookUrl(image.src, base)?.path : undefined
      const type = path && imageTypes.get(path)
      let key = 'inline:' + chapter + ':' + index
      if (path && type) {
        key = path
        if (!assets.has(key)) assets.set(key, (await read(path).catch(() => undefined))?.slice(0, undefined, type))
      } else if (image.svg) {
        assets.set(key, new Blob([image.svg], { type: 'image/svg+xml' }))
      }
      if (assets.get(key)) epub.images.push({ chapter, order: image.order, offset: offset + source.offsetAt(image.offset), key, alt: image.alt })
    }
  }
  for (const [key, blob] of assets) {
    if (!blob) continue
    if (importer) {
      try {
        const { width, height } = await importer.imageDimensions(blob)
        if (width > 0 && height > 0) epub.assets.push([key, blob, width, height])
      } catch {
        // A broken illustration should not prevent reading the chapter.
      }
      continue
    }
    const image = document.createElement('img')
    image.src = URL.createObjectURL(blob)
    try {
      await image.decode()
      epub.assets.push([key, blob, image.naturalWidth, image.naturalHeight])
    } catch {
      // A broken illustration should not prevent reading the chapter.
    } finally {
      URL.revokeObjectURL(image.src)
    }
  }
  const available = new Set(epub.assets.map(([key]) => key))
  epub.coverKey = cover && available.has(cover) ? cover : null
  epub.images = epub.images.filter(image => available.has(image.key))
  if (!text && !epub.images.length) throw new Error('EPUB 中没有可阅读的正文或图片。')

  function addEntry(title: string, href: string, path: string, depth: number, entries = epub.toc) {
    if (!href || !title.trim()) return
    const target = targetFor(href, urlFor(path))
    if (!target) return
    title = title.trim().replace(/\s+/g, ' ')
    entries.push({ title, depth, target })
    if (entries !== epub.toc) return
    const chapter = epub.chapters[target.chapter]
    if (!target.anchor || chapter.title === '第 ' + (target.chapter + 1) + ' 章') chapter.title = title
  }

  const nav = items.find(item => item.properties.includes('nav'))?.path
  if (nav) {
    const template = document.createElement('template')
    template.innerHTML = await readText(nav).catch(() => '')
    for (const section of template.content.querySelectorAll('nav')) {
      const kinds = (section.getAttribute('epub:type') || '').split(/\s+/)
      const roles = (section.getAttribute('role') || '').split(/\s+/)
      const entries = kinds.includes('toc') || roles.includes('doc-toc') ? epub.toc :
        kinds.includes('page-list') || roles.includes('doc-pagelist') ? pages :
        kinds.includes('landmarks') ? landmarks : undefined
      if (!entries) continue
      for (const link of section.querySelectorAll('a[href]')) {
        let depth = 0
        for (let parent = link.parentElement; parent && parent !== section; parent = parent.parentElement) {
          if (parent.localName === 'ol' || parent.localName === 'ul') depth++
        }
        addEntry(link.textContent?.trim() || link.getAttribute('aria-label') || '',
          link.getAttribute('href') || '', nav, Math.max(0, depth - 1), entries)
      }
    }
  }
  const ncx = (byId.get(spine.getAttribute('toc')) || items.find(item => item.type === 'application/x-dtbncx+xml'))?.path
  if ((!epub.toc.length || !pages.length) && ncx) {
    const doc = new DOMParser().parseFromString(await readText(ncx).catch(() => ''), 'application/xml')
    const points = epub.toc.length ? [] : Array.from(doc.getElementsByTagNameNS('*', 'navPoint'))
    for (const point of points) {
      let depth = 0
      for (let parent = point.parentElement; parent?.localName === 'navPoint'; parent = parent.parentElement) depth++
      const children = Array.from(point.children)
      addEntry(children.find(node => node.localName === 'navLabel')?.textContent || '',
        children.find(node => node.localName === 'content')?.getAttribute('src') || '', ncx, depth)
    }
    if (!pages.length) {
      for (const point of Array.from(doc.getElementsByTagNameNS('*', 'pageTarget'))) {
        const children = Array.from(point.children)
        addEntry(children.find(node => node.localName === 'navLabel')?.textContent?.trim() ||
          point.getAttribute('value') || '', children.find(node => node.localName === 'content')
          ?.getAttribute('src') || '', ncx, 0, pages)
      }
    }
  }
  if (!landmarks.length) {
    const guide = pkg.getElementsByTagNameNS('*', 'guide')[0]
    const labels = new Map([['cover', '封面'], ['toc', '目录'], ['text', '正文']])
    for (const reference of Array.from(guide?.children || [])) {
      if (reference.localName !== 'reference') continue
      const type = reference.getAttribute('type') || ''
      addEntry(reference.getAttribute('title')?.trim() || labels.get(type) || type,
        reference.getAttribute('href') || '', packagePath, 0, landmarks)
    }
  }
  if (!epub.toc.length) epub.toc = epub.chapters.map(({ title }, chapter) => ({ title, depth: 0, target: { chapter } }))
  else if (spineSources[0]?.path === cover && !epub.toc.some(entry => entry.target.chapter === 0)) {
    epub.toc.unshift({ title: '封面', depth: 0, target: { chapter: 0 } })
  }
  return { text, epub }
}
