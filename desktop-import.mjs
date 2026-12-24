import { createHash } from 'node:crypto'
import { parse } from './src/document.ts'
import { readEpub } from './src/epub.ts'
import { encodeBook } from './src/sync.ts'

const hash = data => createHash('sha256').update(data).digest('hex')

export async function parseDesktopImport(name, bytes) {
  if (/\.pdf$/i.test(name)) {
    if (!bytes.subarray(0, 1024).includes('%PDF-')) throw new Error('文件不是有效的 PDF 文档。')
    return { id: 'pdf-' + hash(bytes), name, blocks: [], pdf: bytes.toString('base64') }
  }
  if (/\.epub$/i.test(name)) {
    const [{ JSDOM }, { imageSize }] = await Promise.all([import('jsdom'), import('image-size')])
    const { window } = new JSDOM()
    try {
      const { text, epub } = await readEpub(new File([bytes], name), {
        dom: window,
        imageDimensions: async blob => imageSize(await blob.bytes()),
      })
      return await encodeBook({
        id: 'epub-' + hash(text || bytes), name, epub,
        blocks: text ? parse(text) : [{ text: '', offset: 0 }],
      })
    } finally {
      window.close()
    }
  }
  const text = new TextDecoder().decode(bytes)
  if (!text.trim()) throw new Error('文档没有可阅读的文字。')
  return { id: hash(text), name, blocks: parse(text) }
}
