import { ReadingBlocks } from './reading-blocks.js'
import { PdfView, type PdfAiAction } from './pdf.js'
import type { Epub, Target } from './epub.js'
import type { Hit } from './document.js'
import type { Marks } from './notes.js'
import type { Book, Excerpt, Position } from './sync.js'

type EpubMarker = { offset: number; chapter: number; order: number } &
  ({ id: string } | { key: string; alt: string })
type EpubBlock = { markers: EpubMarker[]; spans: Epub['spans'] }
type EpubAsset = { url: string; width: number; height: number }

type ViewportContext = {
  content: HTMLElement
  currentBook: () => Book | undefined
  checkpoint: (trackMove?: boolean) => void
  readingActivity: () => void
  paintMarginNotes: () => void
  showError: (error: unknown) => void
  onPdfAiAction?: PdfAiAction
  processDocument: <T>(request: object) => Promise<T>
  marksAt: (index: number) => { underlines: ReturnType<Marks['get']>; notes: ReturnType<Marks['get']> }
}

export function createReaderViewport({
  content, currentBook, checkpoint, readingActivity, paintMarginNotes, showError, onPdfAiAction, processDocument, marksAt,
}: ViewportContext) {
  const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
  const readingBlocks = new ReadingBlocks(content)
  const pdfHost = element('pdf-reader')
  let pdfView: PdfView | undefined
  const epubNote = element<HTMLDialogElement>('epub-note')
  const epubNavigation = element<HTMLDetailsElement>('epub-navigation')
  const previousChapter = element<HTMLButtonElement>('previous-chapter')
  const nextChapter = element<HTMLButtonElement>('next-chapter')
  const searchPanel = element<HTMLDetailsElement>('document-search')
  const results = element('results')

  let searchDocumentId: string | undefined
  let renderedHit: Hit | undefined
  let searchRevision = 0
  const epubAssets = new Map<string, EpubAsset>()
  const epubBlocks = new Map<number, EpubBlock>()
  const markerBlocks = new Map<string, number>()
  let chapterBlocks: number[] = []
  let tocButtons: HTMLButtonElement[] = []
  let activeChapter = -1

  function positionLabel(position: Position, separator = ' · ') {
    const book = currentBook()
    if (book?.pdf || book?.pdfUrl) return '第 ' + (position.block + 1) + ' 页'
    return '第 ' + (position.block + 1) + ' 段' + separator + '原文偏移 ' + position.offset
  }

  function positionPercentage(position: Position) {
    const book = currentBook()
    if (book?.pdf || book?.pdfUrl) return pdfView?.pageCount ? Math.min(100, Math.round((position.block + 1) * 100 / pdfView.pageCount)) : 0
    if (chapterBlocks.length && book?.blocks.length === 1 && !book.blocks[0].text) {
      return Math.round(((position.chapter ?? 0) + 1) * 100 / chapterBlocks.length)
    }
    return Math.min(100, Math.round((position.block + 1) * 100 / (book?.blocks.length || 1)))
  }

  function paintProgress(position: Position) {
    const book = currentBook()
    if (book?.pdf || book?.pdfUrl) {
      element('progress').textContent = pdfView?.pageCount ? positionLabel(position) + ' / ' + pdfView.pageCount : ''
      return
    }
    const chapter = position.chapter
    const title = chapter === undefined ? undefined : book?.epub?.chapters[chapter]?.title
    element('progress').textContent = '约 ' + positionPercentage(position) + '% · ' +
      (title || '第 ' + (position.block + 1) + ' 段')
    if (chapter === undefined || chapter === activeChapter) return
    activeChapter = chapter
    previousChapter.disabled = chapter === 0
    nextChapter.disabled = chapter === chapterBlocks.length - 1
    book?.epub?.toc.forEach(({ target }, index) => {
      if (target.chapter === chapter) tocButtons[index].setAttribute('aria-current', 'true')
      else tocButtons[index].removeAttribute('aria-current')
    })
  }

  function currentPosition(top = content.getBoundingClientRect().top + content.clientTop): Position {
    const book = currentBook()
    if (book?.pdf || book?.pdfUrl) return { block: (pdfView?.page ?? 1) - 1, offset: 0 }
    const index = readingBlocks.indexAt(top)
    const position: Position = { block: index, offset: book?.blocks[index]?.offset || 0 }
    if (chapterBlocks.length) {
      let low = 0
      let high = chapterBlocks.length - 1
      while (low < high) {
        const middle = Math.ceil((low + high) / 2)
        const block = chapterBlocks[middle]
        const marker = document.getElementById(chapterMarker(middle))
        if (block < index || (block === index && marker && marker.getBoundingClientRect().top <= top + 1)) low = middle
        else high = middle - 1
      }
      position.chapter = low
    }
    return position
  }

  // Drop the book's gray ink so the reader theme can supply its own.
  function isGray(color: string) {
    const rgb = color.match(/^rgba?\((\d+), (\d+), (\d+)/)?.slice(1).map(Number)
    return !!rgb && Math.max(...rgb) - Math.min(...rgb) < 16
  }

  function renderBlock(text: string, index: number, markdown: boolean, hit?: Hit) {
    const book = currentBook()
    const { underlines, notes: noteUnderlines } = marksAt(index)
    const presentation = epubBlocks.get(index)
    const heading = markdown ? /^(#{1,6})[ \t]+(?=\S)/u.exec(text) : null
    const epubHeading = presentation?.spans.find(span => /^h[1-6]$/.test(span.tag))
    const block = document.createElement(epubHeading?.tag || (heading ? 'h' + Math.min(6, heading[1].length + 1) : 'p'))
    block.dataset.index = String(index)
    if (!text && !presentation) {
      block.textContent = '\u00a0'
      block.className = 'blank'
      return block
    }

    function appendSearch(parent: HTMLElement, start: number, end: number) {
      if (start >= end) return
      const markStart = hit ? Math.max(start, hit.start) : end
      const markEnd = hit ? Math.min(end, hit.start + hit.length) : end
      if (markStart >= markEnd) {
        parent.append(text.slice(start, end))
        return
      }
      const mark = document.createElement('mark')
      mark.textContent = text.slice(markStart, markEnd)
      parent.append(text.slice(start, markStart), mark, text.slice(markEnd, end))
    }

    function appendMarked(
      parent: HTMLElement, start: number, end: number,
      ranges: ReturnType<Marks['get']>, className: string, appendText: typeof appendSearch,
    ) {
      if (ranges) {
        for (const range of ranges) {
          const from = Math.max(start, range.start)
          const to = Math.min(end, range.end)
          if (from >= to) continue
          appendText(parent, start, from)
          const line = document.createElement('span')
          line.className = className
          appendText(line, from, to)
          parent.append(line)
          start = to
        }
      }
      appendText(parent, start, end)
    }

    function append(parent: HTMLElement, start: number, end: number) {
      appendMarked(parent, start, end, noteUnderlines, 'reader-note-underline',
        (target, from, to) => appendMarked(target, from, to, underlines, 'reader-underline', appendSearch))
    }

    function appendSyntax(start: number, end: number) {
      const syntax = document.createElement('span')
      // Keep the source text in the DOM so Range offsets still refer to the original.
      syntax.hidden = !hit || hit.start >= end || hit.start + hit.length <= start
      append(syntax, start, end)
      block.append(syntax)
    }

    if (presentation && book) {
      const offset = book.blocks[index].offset
      const points = new Set([offset, offset + text.length])
      for (const marker of presentation.markers) points.add(marker.offset)
      for (const span of presentation.spans) {
        points.add(Math.max(offset, span.start))
        points.add(Math.min(offset + text.length, span.end))
      }
      const boundaries = [...points].sort((left, right) => left - right)
      let markerIndex = 0
      for (const [i, point] of boundaries.entries()) {
        while (presentation.markers[markerIndex]?.offset === point) {
          const marker = presentation.markers[markerIndex++]
          if ('id' in marker) {
            const anchor = document.createElement('span')
            anchor.id = marker.id
            anchor.className = 'epub-anchor'
            block.append(anchor)
          } else {
            const asset = epubAssets.get(marker.key)
            if (!asset) continue
            const image = document.createElement('img')
            image.src = asset.url
            image.alt = marker.alt
            image.width = asset.width
            image.height = asset.height
            image.loading = 'lazy'
            image.decoding = 'async'
            block.append(image)
          }
        }
        const end = boundaries[i + 1]
        if (end === undefined) continue
        let parent: HTMLElement = block
        let color: string | undefined
        let scale: number | undefined
        for (const span of presentation.spans) {
          if (span.start > point || span.end < end || /^h[1-6]$/.test(span.tag)) continue
          if (span.color || span.scale) {
            color = span.color
            scale = span.scale
            continue
          }
          const styled = document.createElement(span.tag)
          if (styled instanceof HTMLAnchorElement && span.target) {
            const target = span.target
            styled.href = '#' + targetMarker(target)
            styled.onclick = event => {
              event.preventDefault()
              if (span.note) {
                element('epub-note-text').textContent = span.note
                element('epub-note-jump').onclick = () => {
                  epubNote.close()
                  jumpToChapter(target)
                }
                epubNote.showModal()
              } else jumpToChapter(target)
            }
          }
          parent.append(styled)
          parent = styled
        }
        if (color && parent.closest('a[href]')) color = undefined
        if (color || scale) {
          const textStyle = document.createElement('span')
          if (color && !isGray(color)) textStyle.style.color = color
          if (scale) textStyle.style.fontSize = scale + 'em'
          parent.append(textStyle)
          parent = textStyle
        }
        append(parent, point - offset, end - offset)
      }
      return block
    }

    let cursor = heading?.[0].length || 0
    if (heading) appendSyntax(0, cursor)
    if (markdown) {
      const inline = /(`)([^`]+)\1|(\*\*|__)(?=\S)(.+?)(?<=\S)\3|(\*)(?=\S)([^*]+?)(?<=\S)\5/gu
      for (const token of text.slice(cursor).matchAll(inline)) {
        const base = heading?.[0].length || 0
        const start = base + token.index
        const end = start + token[0].length
        const delimiter = (token[1] || token[3] || token[5]).length
        append(block, cursor, start)
        appendSyntax(start, start + delimiter)
        const styled = document.createElement(token[1] ? 'code' : token[3] ? 'strong' : 'em')
        append(styled, start + delimiter, end - delimiter)
        block.append(styled)
        appendSyntax(end - delimiter, end)
        cursor = end
      }
    }
    append(block, cursor, text.length)
    return block
  }

  function chapterMarker(chapter: number) {
    return 'epub-chapter-' + chapter
  }

  function targetMarker(target: Target) {
    const chapter = currentBook()?.epub?.chapters[target.chapter]
    const anchor = chapter?.anchors.findIndex(([id]) => id === target.anchor) ?? -1
    return chapterMarker(target.chapter) + (anchor < 0 ? '' : '-' + anchor)
  }

  // Save the return point relative to a block so mounting preceding blocks cannot move it.
  const returns: { block: number; offset: number }[] = []
  const goBack = element<HTMLButtonElement>('go-back')

  function markReturn() {
    const top = content.getBoundingClientRect().top + content.clientTop
    const block = readingBlocks.indexAt(top)
    returns.push({ block, offset: top - (readingBlocks.bounds(block)?.top ?? top) })
    goBack.hidden = false
  }

  goBack.onclick = () => {
    const target = returns.pop()
    if (target) {
      keyboardScrollRemaining = 0
      readingBlocks.show(target.block)
      const top = content.getBoundingClientRect().top + content.clientTop
      const bounds = readingBlocks.bounds(target.block)
      if (bounds) content.scrollTop += bounds.top + target.offset - top
    }
    goBack.hidden = !returns.length
    checkpoint()
    content.focus({ preventScroll: true })
  }

  function jumpToChapter(target: Target) {
    epubNavigation.open = false
    markReturn()
    navigate(chapterBlocks[target.chapter], undefined, targetMarker(target))
    content.focus({ preventScroll: true })
  }

  previousChapter.onclick = () => jumpToChapter({ chapter: activeChapter - 1 })
  nextChapter.onclick = () => jumpToChapter({ chapter: activeChapter + 1 })

  function prepareEpub(book?: Book) {
    keyboardScrollRemaining = 0
    for (const asset of epubAssets.values()) URL.revokeObjectURL(asset.url)
    epubAssets.clear()
    epubBlocks.clear()
    markerBlocks.clear()
    chapterBlocks = []
    tocButtons = []
    activeChapter = -1
    epubNavigation.hidden = !book?.epub
    epubNavigation.open = false
    content.classList.toggle('epub', Boolean(book?.epub))
    const toc = element('epub-toc')
    toc.replaceChildren()
    const extraNavigation = [
      [element<HTMLDetailsElement>('epub-pages'), book?.epub?.pages],
      [element<HTMLDetailsElement>('epub-landmarks'), book?.epub?.landmarks],
    ] as const
    for (const [section, entries] of extraNavigation) {
      section.hidden = !entries?.length
      section.open = false
      section.querySelector('.epub-links')?.replaceChildren(...(entries?.map(navigationButton) || []))
    }
    if (!book?.epub) return

    const blockAt = (offset: number) => {
      let low = 0
      let high = book.blocks.length - 1
      while (low < high) {
        const middle = Math.ceil((low + high) / 2)
        if (book.blocks[middle].offset <= offset) low = middle
        else high = middle - 1
      }
      return low
    }
    const presentation = (index: number) => {
      let item = epubBlocks.get(index)
      if (!item) epubBlocks.set(index, item = { markers: [], spans: [] })
      return item
    }
    const addMarker = (marker: EpubMarker) => {
      const index = blockAt(marker.offset)
      if ('id' in marker) markerBlocks.set(marker.id, index)
      const block = book.blocks[index]
      presentation(index).markers.push({ ...marker, offset: Math.min(marker.offset, block.offset + block.text.length) })
    }
    for (const [key, blob, width, height, localUrl] of book.epub.assets) {
      epubAssets.set(key, { url: localUrl ?? URL.createObjectURL(blob), width, height })
    }
    book.epub.chapters.forEach((chapter, index) => {
      const seen = new Set<string>()
      chapterBlocks.push(blockAt(chapter.offset))
      addMarker({ id: chapterMarker(index), offset: chapter.offset, chapter: index, order: -1 })
      chapter.anchors.forEach(([id, offset, order], anchor) => {
        if (seen.has(id)) return
        seen.add(id)
        addMarker({ id: chapterMarker(index) + '-' + anchor, offset, chapter: index, order })
      })
    })
    book.epub.images.forEach(addMarker)
    for (const span of book.epub.spans) {
      const last = blockAt(span.end - 1)
      for (let index = blockAt(span.start); index <= last; index++) {
        const block = book.blocks[index]
        if (block.text && block.offset < span.end && block.offset + block.text.length > span.start) {
          presentation(index).spans.push(span)
        }
      }
    }
    for (const item of epubBlocks.values()) {
      item.markers.sort((left, right) => left.offset - right.offset || left.chapter - right.chapter || left.order - right.order)
      item.spans.sort((left, right) => left.start - right.start || right.end - left.end)
    }
    function navigationButton({ title, depth, target }: NonNullable<Epub['pages']>[number]) {
      const button = document.createElement('button')
      button.className = 'sidebar-preview'
      button.textContent = button.title = title
      button.style.marginInlineStart = `min(${Math.min(depth, 5)}rem, 25%)`
      button.onclick = () => jumpToChapter(target)
      return button
    }
    tocButtons = book.epub.toc.map(navigationButton)
    toc.append(...tocButtons)
  }

  function navigate(index: number, hit?: Hit, marker?: string, trackMove = true) {
    const book = currentBook()
    if (!book) return
    keyboardScrollRemaining = 0
    index = Math.max(0, Math.min(book.blocks.length - 1, index))
    index = markerBlocks.get(marker ?? '') ?? index
    readingBlocks.show(index)
    const markdown = /\.m(?:d|arkdown)$/i.test(book.name)
    const opened = book
    if (renderedHit !== hit) {
      if (renderedHit) {
        const { block } = renderedHit
        readingBlocks.replace(block, () => renderBlock(opened.blocks[block].text, block, markdown))
      }
      if (hit) {
        const { block } = hit
        readingBlocks.replace(block, () => renderBlock(opened.blocks[block].text, block, markdown, hit))
      }
      renderedHit = hit
    }
    const target = readingBlocks.block(index)
    const anchor = marker ? document.getElementById(marker) || target :
      hit ? target?.querySelector('mark') || target : target
    content.scrollTop = anchor && (index > 0 || hit || marker)
      ? Math.ceil(content.scrollTop + anchor.getBoundingClientRect().top -
        content.getBoundingClientRect().top - content.clientTop)
      : 0
    checkpoint(trackMove)
  }

  function restorePosition(position: Position, trackMove = true) {
    const book = currentBook()
    if (book?.pdf || book?.pdfUrl) {
      pdfView?.goTo(Math.max(1, Math.trunc(position.block) + 1))
      return
    }
    const { block, chapter } = position
    const marker = chapter !== undefined && chapterBlocks[chapter] === block ? chapterMarker(chapter) : undefined
    navigate(block, undefined, marker, trackMove)
  }

  function updateEpubScrollSpace() {
    if (currentBook()?.epub && content.clientHeight) {
      content.style.setProperty('--epub-scroll-space', content.clientHeight - 1 + 'px')
    }
  }

  new ResizeObserver(updateEpubScrollSpace).observe(content)

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  let keyboardScrollRemaining = 0
  let keyboardScrollFrame = 0

  function animateKeyboardScroll() {
    keyboardScrollFrame = 0
    if (content.closest('[hidden], [inert]')) keyboardScrollRemaining = 0
    if (!keyboardScrollRemaining) return

    const step = Math.sign(keyboardScrollRemaining) * Math.ceil(Math.abs(keyboardScrollRemaining) / 3)
    const previous = content.scrollTop
    content.scrollTop += step
    keyboardScrollRemaining = content.scrollTop === previous ? 0 : keyboardScrollRemaining - step
    if (keyboardScrollRemaining) keyboardScrollFrame = requestAnimationFrame(animateKeyboardScroll)
  }

  document.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (!currentBook()?.epub || content.closest('[hidden], [inert]') || document.querySelector('dialog[open]')) return
    const target = event.target
    if (target instanceof HTMLElement && target.isContentEditable) return
    if (target instanceof Element && target.closest('input, textarea, select, [popover]')) return

    event.preventDefault()
    const distance = event.key === 'ArrowDown' ? 40 : -40
    if (reducedMotion.matches) {
      keyboardScrollRemaining = 0
      content.scrollTop += distance
      return
    }
    if (keyboardScrollRemaining * distance < 0) keyboardScrollRemaining = 0
    keyboardScrollRemaining += distance
    if (!keyboardScrollFrame) keyboardScrollFrame = requestAnimationFrame(animateKeyboardScroll)
  })

  function closePdf() {
    pdfView?.close()
    pdfView = undefined
    pdfHost.hidden = true
  }

  element<HTMLFormElement>('search-form').onsubmit = async event => {
    event.preventDefault()
    const active = currentBook()
    if (!active) return
    const revision = ++searchRevision
    const query = element<HTMLInputElement>('query').value.trim()
    results.textContent = '正在搜索…'
    try {
      const blocks = searchDocumentId === active.id ? undefined : active.blocks
      searchDocumentId = active.id
      const hits = await processDocument<Hit[]>({ kind: 'search', text: query, documentId: active.id, blocks })
      if (currentBook() !== active || revision !== searchRevision) return
      results.replaceChildren(...hits.map(hit => {
        const button = document.createElement('button')
        button.textContent = '第 ' + (hit.block + 1) + ' 段 · ' + hit.preview
        button.onclick = () => {
          searchPanel.open = false
          markReturn()
          navigate(hit.block, hit)
          content.focus({ preventScroll: true })
        }
        return button
      }))
      if (!hits.length) results.textContent = '未找到匹配内容。'
      if (hits.length === 100) results.append('最多显示 100 条匹配。')
    } catch (error) {
      searchDocumentId = undefined
      if (revision === searchRevision) results.textContent = String(error)
    }
  }

  // Keep the thumb beside the text column, near the words.
  const scrollThumb = element('scroll-thumb')
  let scrollThumbTimer = 0
  content.addEventListener('scroll', () => {
    const { scrollTop, scrollHeight, clientHeight, clientWidth, offsetTop, offsetLeft } = content
    if (scrollHeight <= clientHeight) return
    const height = Math.max(24, clientHeight * clientHeight / scrollHeight)
    scrollThumb.style.height = `${height}px`
    scrollThumb.style.top = `${offsetTop + scrollTop / (scrollHeight - clientHeight) * (clientHeight - height)}px`
    scrollThumb.style.left = `${offsetLeft + clientWidth - parseFloat(getComputedStyle(content).paddingRight) + 6}px`
    scrollThumb.dataset.on = ''
    clearTimeout(scrollThumbTimer)
    scrollThumbTimer = window.setTimeout(() => delete scrollThumb.dataset.on, 800)
  }, { passive: true })
  let thumbDrag: { y: number, top: number } | undefined
  scrollThumb.onpointerdown = event => {
    event.preventDefault()
    scrollThumb.setPointerCapture(event.pointerId)
    thumbDrag = { y: event.clientY, top: content.scrollTop }
    scrollThumb.dataset.drag = ''
  }
  scrollThumb.onpointermove = event => {
    if (!thumbDrag) return
    const { scrollHeight, clientHeight } = content
    content.scrollTop = thumbDrag.top + (event.clientY - thumbDrag.y) * (scrollHeight - clientHeight) / (clientHeight - scrollThumb.offsetHeight)
  }
  scrollThumb.onpointerup = scrollThumb.onpointercancel = () => {
    thumbDrag = undefined
    delete scrollThumb.dataset.drag
  }

  content.onscroll = () => {
    if (currentBook()?.pdf || currentBook()?.pdfUrl || readingBlocks.consumeCompensatedScroll()) return
    readingBlocks.showViewport()
    readingActivity()
  }

  function renderExcerptBlocks({ start, end }: Excerpt) {
    const opened = currentBook()
    if (!opened) return
    const markdown = /\.m(?:d|arkdown)$/i.test(opened.name)
    for (let index = start.block; index <= end.block && index < opened.blocks.length; index++) {
      const hit = renderedHit?.block === index ? renderedHit : undefined
      readingBlocks.replace(index, () => renderBlock(opened.blocks[index].text, index, markdown, hit))
    }
  }

  function resetNavigation() {
    searchRevision++
    returns.length = 0
    goBack.hidden = true
  }

  function resetSearch() {
    renderedHit = undefined
    results.replaceChildren()
    element<HTMLInputElement>('query').value = ''
  }

  function mount(book: Book, position: Position, keepMounted: boolean) {
    const pdf = book.pdfUrl ?? book.pdf
    content.hidden = Boolean(pdf)
    if (pdf) {
      readingBlocks.reset()
      paintMarginNotes()
      paintProgress(position)
      pdfView = new PdfView(pdfHost, pdf, book.id, book.name, Math.max(1, Math.trunc(position.block) + 1),
        checkpoint, readingActivity, showError, onPdfAiAction)
    } else {
      const markdown = /\.m(?:d|arkdown)$/i.test(book.name)
      readingBlocks.reset(book.blocks.length, index => renderBlock(book.blocks[index].text, index, markdown,
        renderedHit?.block === index ? renderedHit : undefined), keepMounted)
      paintMarginNotes()
      updateEpubScrollSpace()
      restorePosition(position, false)
    }
  }

  function clearDocument() {
    searchRevision++
    prepareEpub()
    readingBlocks.reset()
  }

  return {
    readingBlocks, positionLabel, positionPercentage, paintProgress, currentPosition, markReturn, navigate,
    restorePosition, prepareEpub, resetNavigation, resetSearch, mount, clearDocument, closePdf, renderExcerptBlocks,
    hasSearchHit() { return Boolean(renderedHit) },
    closeEpubNote() {
      if (!epubNote.open) return false
      epubNote.close()
      return true
    },
    hasReturnPoint() { return returns.length > 0 },
  }
}
