import type { Epub } from './epub.js'

export function epubCoverKey(epub: Pick<Epub, 'coverKey' | 'chapters' | 'images' | 'landmarks'>) {
  const coverChapter = epub.landmarks?.find(entry => /^(封面|cover)$/i.test(entry.title.trim()))?.target.chapter ??
    epub.chapters.findIndex(chapter => /^(封面|cover)$/i.test(chapter.title.trim()))
  return epub.coverKey ?? (epub.images.find(image => image.chapter === coverChapter || /(?:^| · )封面$|^cover$/i.test(image.alt.trim())) ??
    epub.images.find(image => /(?:^|\/)cover\.[^/]+$/i.test(image.key)))?.key
}
