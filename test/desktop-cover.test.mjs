import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { imageSize } from 'image-size'
import { desktopCover, clearCoverCache } from '../desktop-cover.mjs'

test('desktopCover caches extracted cover on disk and invalidates when book updates', async () => {
  const root = mkdtempSync(join(tmpdir(), 'readtrail-cover-'))
  try {
    const booksDir = pathToFileURL(join(root, 'books') + '/')
    const coversDir = pathToFileURL(join(root, 'covers') + '/')
    const id = 'epub-test123'
    const bookPath = join(root, 'books', id + '.json')
    mkdirSync(join(root, 'books'), { recursive: true })

    const img1 = Buffer.from('fake-jpeg-bytes-v1')
    const book1 = {
      id,
      name: 'Sample.epub',
      epub: {
        coverKey: 'cover.jpg',
        chapters: [],
        images: [],
        assets: [['cover.jpg', img1.toString('base64'), 100, 150, 'image/jpeg']],
      },
    }
    writeFileSync(bookPath, JSON.stringify(book1))

    // 1. Cold miss: extracts and writes disk cache
    const first = await desktopCover(new URL(id + '.json', booksDir), id, coversDir)
    assert.equal(first?.type, 'image/jpeg')
    assert.deepEqual(first?.bytes, img1)
    assert.equal(existsSync(join(root, 'covers', id + '.jpg')), true)

    // 2. Warm hit: still returns cached bytes even if JSON is corrupted without newer mtime
    const second = await desktopCover(new URL(id + '.json', booksDir), id, coversDir)
    assert.equal(second?.type, 'image/jpeg')
    assert.deepEqual(second?.bytes, img1)

    // 3. Updated book with newer mtime invalidates cache
    const img2 = Buffer.from('fake-jpeg-bytes-v2')
    const book2 = {
      ...book1,
      epub: { coverKey: 'cover.jpg', chapters: [], images: [], assets: [['cover.jpg', img2.toString('base64'), 100, 150, 'image/jpeg']] },
    }
    writeFileSync(bookPath, JSON.stringify(book2))
    const future = new Date(Date.now() + 5000)
    utimesSync(bookPath, future, future)

    const third = await desktopCover(new URL(id + '.json', booksDir), id, coversDir)
    assert.equal(third?.type, 'image/jpeg')
    assert.deepEqual(third?.bytes, img2)

    // 4. Negative cache for coverless book
    const noCoverId = 'epub-nocover'
    const noCoverPath = join(root, 'books', noCoverId + '.json')
    writeFileSync(noCoverPath, JSON.stringify({ id: noCoverId, name: 'NoCover.epub', epub: { chapters: [], images: [], assets: [] } }))
    assert.equal(await desktopCover(new URL(noCoverId + '.json', booksDir), noCoverId, coversDir), null)
    assert.equal(existsSync(join(root, 'covers', noCoverId + '.none')), true)

    await clearCoverCache(coversDir, id)
    assert.equal(existsSync(join(root, 'covers', id + '.jpg')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('desktopCover replaces legacy PDF thumbnails and clears both cache versions', async t => {
  if (spawnSync('pdftoppm', ['-v']).error?.code === 'ENOENT') {
    t.skip('pdftoppm is not installed')
    return
  }

  const root = mkdtempSync(join(tmpdir(), 'readtrail-pdf-cover-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const covers = join(root, 'covers')
  mkdirSync(covers)
  const coversDir = pathToFileURL(covers + '/')
  const id = 'pdf-test123'
  const file = pathToFileURL(join(root, id + '.json'))
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] >>',
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = pdf.length
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = pdf.length
  pdf += 'xref\n0 4\n0000000000 65535 f \n'
  pdf += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  pdf += `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  writeFileSync(file, JSON.stringify({ id, pdf: Buffer.from(pdf).toString('base64') }))

  const legacy = join(covers, id + '.jpg')
  const legacyNegative = join(covers, id + '.none')
  const current = join(covers, id + '.v2.jpg')
  writeFileSync(legacy, 'legacy thumbnail')
  writeFileSync(legacyNegative, '')

  const cover = await desktopCover(file, id, coversDir)
  assert.equal(cover?.type, 'image/jpeg')
  assert.equal(imageSize(cover.bytes).height, 1280)
  assert.equal(existsSync(current), true)
  assert.equal(existsSync(legacy), false)
  assert.equal(existsSync(legacyNegative), false)
  assert.deepEqual(await desktopCover(file, id, coversDir), cover)

  writeFileSync(legacy, 'legacy thumbnail')
  writeFileSync(legacyNegative, '')
  await clearCoverCache(coversDir, id)
  assert.equal(existsSync(current), false)
  assert.equal(existsSync(legacy), false)
  assert.equal(existsSync(legacyNegative), false)
})
