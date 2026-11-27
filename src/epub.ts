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
    if (entry.method === 0) return data.text()
    if (entry.method === 8) {
      const stream = data.stream().pipeThrough(new DecompressionStream('deflate-raw'))
      return new Response(stream).text()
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

function parseXml(source: string) {
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  if (doc.getElementsByTagNameNS('*', 'parsererror').length) throw new Error('EPUB 目录格式无效。')
  return doc
}

function chapterText(source: string) {
  // Template contents are inert. Only extracted text is passed to the reader.
  const template = document.createElement('template')
  template.innerHTML = source
  template.content.querySelectorAll('title, style, script, noscript, iframe, object, svg, [hidden]').forEach(node => node.remove())
  const textNodes = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT)
  while (textNodes.nextNode()) {
    const node = textNodes.currentNode as Text
    if (!node.parentElement?.closest('pre')) node.data = node.data.replace(/[\t\r\n\f ]+/g, ' ')
  }
  template.content.querySelectorAll('br').forEach(node => node.replaceWith('\n'))
  template.content.querySelectorAll('address, article, aside, blockquote, div, dl, dt, dd, figcaption, figure, h1, h2, h3, h4, h5, h6, hr, li, ol, p, pre, section, table, tr, ul').forEach(node => {
    node.before('\n')
    node.after('\n')
  })
  template.content.querySelectorAll('td, th').forEach(node => node.after(' '))
  return (template.content.textContent || '').replace(/[^\S\n]+/g, ' ').split('\n')
    .map(line => line.trim()).filter(Boolean).join('\n')
}

export async function readEpub(file: File) {
  const read = await openArchive(file)
  const container = parseXml(await read('META-INF/container.xml'))
  const rootfile = container.getElementsByTagNameNS('*', 'rootfile')[0]?.getAttribute('full-path')
  if (!rootfile) throw new Error('EPUB 缺少书籍目录。')
  const packagePath = archivePath(rootfile)
  const base = new URL(packagePath.split('/').map(encodeURIComponent).join('/'), archiveRoot)
  const metadata = parseXml(await read(packagePath))
  const manifest = metadata.getElementsByTagNameNS('*', 'manifest')[0]
  const spine = metadata.getElementsByTagNameNS('*', 'spine')[0]
  if (!manifest || !spine) throw new Error('EPUB 缺少章节目录。')

  const items = new Map(Array.from(manifest.children, item => [item.getAttribute('id'), item]))
  const chapters: string[] = []
  for (const ref of Array.from(spine.getElementsByTagNameNS('*', 'itemref'))) {
    const item = items.get(ref.getAttribute('idref'))
    const href = item?.getAttribute('href')
    if (!href || !['application/xhtml+xml', 'text/html'].includes(item?.getAttribute('media-type') || '')) continue
    const chapter = chapterText(await read(archivePath(href, base)))
    if (chapter) chapters.push(chapter)
  }
  if (!chapters.length) throw new Error('EPUB 中没有可阅读的文字。')
  return chapters.join('\n\n')
}
