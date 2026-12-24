import { execFile } from 'node:child_process'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { epubCoverKey } from './src/epub-cover.ts'

const typeToExt = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['image/bmp', '.bmp'],
])
const extEntries = [...typeToExt.entries()]
const pdfCoverVersion = '.v2'

let pending = Promise.resolve()
const inFlight = new Map()

function pdfThumbnail(data) {
  return new Promise(resolve => {
    const renderer = execFile('pdftoppm', ['-f', '1', '-singlefile', '-scale-to', '1280', '-jpeg', '-'], {
      encoding: 'buffer', timeout: 10000, maxBuffer: 8 << 20,
    }, (error, bytes) => resolve(error || !bytes.length ? null : { type: 'image/jpeg', bytes }))
    renderer.stdin.on('error', () => {})
    renderer.stdin.end(Buffer.from(data, 'base64'))
  })
}

async function readCachedCover(cacheDir, cacheId, bookMtimeMs) {
  if (!cacheDir) return undefined
  for (const [type, ext] of extEntries) {
    const candidate = new URL(cacheId + ext, cacheDir)
    try {
      const info = await stat(candidate)
      if (bookMtimeMs > 0 && info.mtimeMs < bookMtimeMs) continue
      const bytes = await readFile(candidate)
      if (bytes.length) return { type, bytes }
    } catch {}
  }
  try {
    const none = new URL(cacheId + '.none', cacheDir)
    const info = await stat(none)
    if (bookMtimeMs <= 0 || info.mtimeMs >= bookMtimeMs) return null
  } catch {}
  return undefined
}

async function writeCachedCover(cacheDir, id, image) {
  if (!cacheDir) return
  try {
    await mkdir(cacheDir, { recursive: true })
    await clearCoverCache(cacheDir, id)
    const cacheId = coverCacheId(id)
    const ext = image ? typeToExt.get(image.type) : '.none'
    if (!ext) return
    const target = new URL(cacheId + ext, cacheDir)
    const tmp = new URL(`${cacheId}${ext}.${process.pid}.${Date.now()}.tmp`, cacheDir)
    await writeFile(tmp, image ? image.bytes : Buffer.alloc(0))
    await rename(tmp, target)
  } catch {}
}

function coverCacheId(id) {
  return id.startsWith('pdf-') ? id + pdfCoverVersion : id
}

export async function clearCoverCache(cacheDir, id) {
  if (!cacheDir || !id) return
  const cacheIds = new Set([id, coverCacheId(id)])
  const extensions = [...extEntries.map(([, ext]) => ext), '.none']
  const targets = [...cacheIds].flatMap(cacheId => extensions.map(ext => new URL(cacheId + ext, cacheDir)))
  await Promise.all(targets.map(target => rm(target, { force: true }).catch(() => {})))
}

export async function desktopCover(file, id, cacheDir = new URL('../covers/', file)) {
  if (!id.startsWith('epub-') && !id.startsWith('pdf-')) return null

  let bookMtimeMs = 0
  try {
    bookMtimeMs = (await stat(file)).mtimeMs
  } catch (error) {
    if (error.code === 'ENOENT') return null
  }

  // Fast path: serve from disk cache outside the serial extraction queue.
  const cacheId = coverCacheId(id)
  const cached = await readCachedCover(cacheDir, cacheId, bookMtimeMs)
  if (cached !== undefined) return cached

  const key = `${cacheDir?.href ?? ''}|${id}`
  if (inFlight.has(key)) return inFlight.get(key)

  // Slow path: serialize heavy full-book JSON reads & PDF rendering.
  const work = pending.then(async () => {
    const secondCheck = await readCachedCover(cacheDir, cacheId, bookMtimeMs)
    if (secondCheck !== undefined) return secondCheck
    const image = await readCover(file, id)
    await writeCachedCover(cacheDir, id, image)
    return image
  })
  pending = work.then(() => {}, () => {})
  inFlight.set(key, work)
  try {
    return await work
  } finally {
    inFlight.delete(key)
  }
}

async function readCover(file, id) {
  try {
    const book = JSON.parse(await readFile(file, 'utf8'))
    if (book.id !== id) return null
    if (id.startsWith('pdf-') && typeof book.pdf === 'string') return await pdfThumbnail(book.pdf)
    if (!book.epub) return null
    const key = epubCoverKey(book.epub)
    const asset = book.epub.assets.find(([assetKey]) => assetKey === key)
    if (!asset || typeof asset[1] !== 'string' || !typeToExt.has(asset[4])) return null
    return { type: asset[4], bytes: Buffer.from(asset[1], 'base64') }
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError || error instanceof TypeError) return null
    throw error
  }
}
