import { setupReaderControls } from './reader-controls.js'
import { createReaderViewport } from './reader-viewport.js'
import { createReadingHistory } from './reading-history.js'
import { createReaderSync } from './reader-sync.js'
import { createReaderNotes } from './reader-notes.js'
import { bookDisplayName, bookFileName, createBookshelf } from './bookshelf.js'
import { createAiReader } from './ai-reader.js'
import { readerPlatform } from './reader-platform.js'
import { projectShelfGroups } from './shelf-sync.js'

import { closeSession, idleLimit, movedSinceOpen, openingFor, openSession, placePosition, qualifiesForHistory, storedRecord, syncedRecord, type Opening } from './reading-clock.js'
import { redrawnExcerpts, removeSessions } from './notes.js'
import { downloadBook, listRemote, mergeRecord, normalizeRecord, type Book, type BookInfo, type Record } from './sync.js'

type StoredBook = Book & { pdfCover?: Blob }

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const content = element('content')
const selectionActions = element('selection-actions')
const settingsPanel = element<HTMLDetailsElement>('settings')
const searchPanel = element<HTMLDetailsElement>('document-search')
const notebookPanel = element<HTMLDetailsElement>('notebook')
const status = element('status')
const onComputer = !readerPlatform.android && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
const launch = new URLSearchParams(location.search)
const desktopLaunch = readerPlatform.desktop || (onComputer && launch.get('desktop') === '1')
const splitBook = window.frameElement?.id === 'split-reading-frame' ? launch.get('splitBook') : null
const canSplit = !readerPlatform.android && !desktopLaunch && !splitBook
const splitButton = element<HTMLButtonElement>('split-reading')
const splitClose = element<HTMLButtonElement>('split-reading-close')
const splitFrame = element<HTMLIFrameElement>('split-reading-frame')
const splitDivider = element('split-reading-divider')
const splitLayout = element('local-layout')
const splitDialog = element<HTMLDialogElement>('split-reading-dialog')
const splitBooks = element('split-reading-books')
const splitSubmit = element<HTMLButtonElement>('split-reading-submit')
let rightBookId: string | undefined
let splitReaderClosing = false
const engine = new Worker('/document.js', { type: 'module' })
let sequence = 0
const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()
engine.onmessage = ({ data }) => {
  const request = pending.get(data.id)
  if (!request) return
  pending.delete(data.id)
  if (data.error) request.reject(new Error(data.error))
  else request.resolve(data.value)
}
engine.onerror = event => {
  for (const request of pending.values()) request.reject(new Error(event.message))
  pending.clear()
}

function processDocument<T>(request: object): Promise<T> {
  const id = ++sequence
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    engine.postMessage({ ...request, id })
  })
}

const database = !readerPlatform.android && new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('readtrail', 1)
  request.onupgradeneeded = () => request.result.createObjectStore('books', { keyPath: 'id' })
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

const memoryBooks = new Map<string, Book>()
function cacheMemoryBook(book: Book) {
  memoryBooks.delete(book.id)
  memoryBooks.set(book.id, book)
  if (memoryBooks.size > 3) {
    const oldest = memoryBooks.keys().next().value
    if (oldest) memoryBooks.delete(oldest)
  }
}

async function loadBook(id: string) {
  return readerPlatform.loadBook(id, () => loadBrowserBook(id))
}

async function loadBrowserBook(id: string): Promise<Book | undefined> {
  const cached = memoryBooks.get(id)
  if (cached) {
    cacheMemoryBook(cached)
    return cached
  }
  if (readerPlatform.desktop && onComputer && id.startsWith('pdf-')) {
    const info = bookshelf.books.find(entry => entry.id === id)
    if (info) {
      const streamed: Book = {
        id: info.id,
        name: bookFileName(info.name),
        blocks: [],
        pdfUrl: new URL('/api/books/' + encodeURIComponent(id) + '?format=pdf', location.origin).href,
      }
      cacheMemoryBook(streamed)
      return streamed
    }
  }
  const stored = await loadStoredBook(id)
  if (!stored) {
    if (onComputer && bookshelf.books.some(info => info.id === id)) {
      const remote = await downloadBook(id)
      cacheMemoryBook(remote)
      void storeBook(remote).catch(() => {})
      return remote
    }
    return
  }
  const { pdfCover, ...book } = stored
  cacheMemoryBook(book)
  return book
}

async function loadStoredBook(id: string): Promise<StoredBook | undefined> {
  const db = await database
  if (!db) return
  return new Promise((resolve, reject) => {
    const request = db.transaction('books').objectStore('books').get(id)
    request.onsuccess = () => {
      const stored = request.result as StoredBook | undefined
      resolve(stored && { ...stored, name: bookFileName(stored.name) })
    }
    request.onerror = () => reject(request.error)
  })
}

async function storeBook(book: Book) {
  const db = await database
  if (!db) throw new Error('手机书架由 Android 管理。')
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('books', 'readwrite')
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
    transaction.objectStore('books').put(book)
  })
}

function readLocal<T>(key: string, fallback: T): T {
  return readerPlatform.read(key, fallback)
}

function saveLocal(key: string, value: unknown) {
  try {
    if (readerPlatform.write(key, value)) return true
  } catch {}
  status.textContent = '无法保存阅读数据。'
  return false
}

const bookshelf = createBookshelf({
  readLocal, saveLocal, onComputer, currentBookId: () => book?.id, openBook, setBookshelf, showError,
  loadBook, loadStoredBook, storeBook, savePdfCover, processDocument,
  queueUpload: stored => readerSync.queueUpload(stored),
  onShelfLayoutChange: () => readerSync.scheduleShelfSync(),
  syncBeforeShelfDelete, prepareStoredBookDeletion, closeDeletedBook,
  removeRemoteCopy: id => readerSync.removeRemoteCopy(id),
})
let book: Book | undefined
let record: Record
// The start of the session being read.
let liveStart: string | undefined
let openRevision = 0
let openingRecordView: Opening | undefined
let scrollTimer: number | undefined
let idleTimer: number | undefined
let lastScroll = 0
async function savePdfCover(id: string, image: Blob) {
  const db = await database
  if (!db) return
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('books', 'readwrite')
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
    const books = transaction.objectStore('books')
    const request = books.get(id)
    request.onsuccess = () => {
      const latest = request.result as StoredBook | undefined
      if (latest?.pdf && !latest.pdfCover) books.put({ ...latest, pdfCover: image })
    }
  })
}

async function syncBeforeShelfDelete(info: BookInfo) {
  // End the running session first so its end time reaches the computer.
  if (book?.id === info.id) endSession()
  if (rightBookId === info.id) closeSplitReading(false)
  try {
    await readerSync.syncRecord(info.id)
  } catch (error) {
    throw new Error('同步阅读记录失败：' + (error instanceof Error ? error.message : String(error)))
  }
}

async function prepareStoredBookDeletion(id: string) {
  const db = await database
  if (!db) throw new Error('无法访问本地书架。')
  return () => new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('books', 'readwrite')
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
    transaction.objectStore('books').delete(id)
  })
}

function closeDeletedBook(info: BookInfo) {
  if (rightBookId === info.id) closeSplitReading()
  if (readerSync.readLast()?.id === info.id) readerSync.saveLast(null)
  if (book?.id === info.id) {
    endSession()
    readerNotes.closeNoteEditor()
    aiReader.endChat()
    viewport.closePdf()
    book = undefined
    openingRecordView = undefined
    readerNotes.resetSelectionMenu()
    viewport.clearDocument()
    readerNotes.paintMarginNotes()
    content.hidden = true
    searchPanel.hidden = notebookPanel.hidden = true
    settingsPanel.open = searchPanel.open = notebookPanel.open = false
    element('empty').hidden = false
    closeSplitReading()
    splitButton.hidden = true
  }
}

function paintSidebar() {
  readingHistory.paint()
  readerNotes.paintNotes()
}

const viewport = createReaderViewport({
  content, currentBook: () => book, checkpoint, readingActivity, showError, processDocument,
  onPdfAiAction: onComputer ? (action, text, firstPage, lastPage) => {
    if (!book) return
    const pages = firstPage === lastPage ? `第 ${firstPage} 页` : `第 ${firstPage}–${lastPage} 页`
    aiReader.startChat(action, book.name, text, pages)
  } : undefined,
  paintMarginNotes: () => readerNotes.paintMarginNotes(),
  marksAt: index => ({ underlines: readerNotes.underlineRanges(index), notes: readerNotes.noteRanges(index) }),
})
const {
  readingBlocks, positionLabel, positionPercentage, paintProgress, currentPosition,
  markReturn, navigate, restorePosition, renderExcerptBlocks,
} = viewport

const recordViewSwitch = element<HTMLButtonElement>('record-view-switch')

const readingHistory = createReadingHistory({
  notebookPanel, recordViewSwitch, positionLabel,
  getSessions: () => record.sessions,
  getCalendarBooks: () => bookshelf.books.map(({ id, name }) => ({
    id, name,
    sessions: id === book?.id ? record.sessions : readRecord(id).sessions,
  })),
  getLiveSession: () => book && liveStart ? { bookId: book.id, start: liveStart } : undefined,
  getLiveStart: () => liveStart,
  hasBook: () => Boolean(book),
  deleteSessions(selection, endsSession) {
    if (!commitRecord(removeSessions(record, selection))) return false
    if (endsSession) liveStart = undefined
    return true
  },
  refreshSidebar: paintSidebar,
})

recordViewSwitch.onclick = () => {
  const showHistory = readingHistory.hidden
  readerNotes.showList(!showHistory)
  readingHistory.show(showHistory)
  recordViewSwitch.textContent = showHistory ? '笔记与画线' : '阅读历程'
  recordViewSwitch.closest('.reading-sidebar-scroll')?.scrollTo(0, 0)
}

function saveRecord(next = record, sync = onComputer || readerPlatform.android) {
  if (!book) return
  const saved = saveLocal('record.' + book.id, storedRecord(next, liveStart, Date.now()))
  if (saved && sync) readerSync.scheduleRecordSync(book.id)
  return saved
}

// On a failed save the record in memory stays as it was.
function commitRecord(next: Record) {
  if (!saveRecord(next)) return false
  record = next
  return true
}

function readRecord(id: string) {
  return normalizeRecord(readLocal('record.' + id, null))
}

function applyRemoteRecord(id: string, remote: Record, fromOpen: boolean) {
  // Merge again with the record as it is now, since reading went on during the request.
  if (book?.id !== id) {
    saveLocal('record.' + id, mergeRecord(readRecord(id), remote))
    return
  }
  const opening = openingFor(openingRecordView, id, fromOpen)
  const visible = opening && !element('local-layout').hidden ? currentPosition() : undefined
  // The scroll handler may still be waiting to checkpoint a recent move.
  if (movedSinceOpen(opening, visible)) checkpoint()
  const previous = record
  const synced = syncedRecord(previous, mergeRecord(previous, remote), liveStart, opening, visible, viewport.hasSearchHit())
  record = synced.record
  saveRecord(record, false)
  readerNotes.rebuildUnderlines()
  if (record.notes.some(note => note.free)) readingBlocks.finish()
  for (const excerpt of redrawnExcerpts(previous, record)) renderExcerptBlocks(excerpt)
  if (synced.restore === 'later') opening!.needsRestore = true
  else if (synced.restore === 'now') {
    restorePosition(record.position, false)
    opening!.position = currentPosition()
  }
  readerNotes.paintNotes()
  readerNotes.paintMarginNotes()
  paintSidebar()
}

const readerSync = createReaderSync({
  onComputer, trackLastBook: !splitBook, bookshelf, readLocal, saveLocal, readRecord, applyRemoteRecord,
  currentReading: () => book && { id: book.id, positionAt: record.positionAt },
  restoreReadingPosition: () => restorePosition(record.position),
  loadBook, storeBook, openBook, showError,
})

function checkpoint(trackMove = true) {
  if (!book || splitReaderClosing || element('local-layout').hidden) return
  clearTimeout(scrollTimer)
  const placed = placePosition(record, currentPosition(), liveStart, trackMove ? new Date().toISOString() : undefined)
  if (placed.moved) {
    if (openingRecordView?.id === book.id) openingRecordView.moved = true
    readerSync.saveLast(book.id)
  }
  record = placed.record
  saveRecord()
  paintProgress(record.position)
}

function startSession() {
  if (!book || liveStart || element('local-layout').hidden) return
  liveStart = new Date().toISOString()
  record = openSession(record, liveStart)
  paintSidebar()
}

// Without input, cap the end at two idle minutes in case a background tab delayed the timer.
function endSession(end = Math.min(Date.now(), lastScroll + idleLimit)) {
  clearTimeout(idleTimer)
  if (!book) return
  checkpoint()
  if (!liveStart) return
  record = closeSession(record, liveStart, new Date(end).toISOString())
  liveStart = undefined
  saveRecord()
  paintSidebar()
}

async function openBook(id: string, refresh = false) {
  if ((splitBook && id !== splitBook) || !bookshelf.books.some(info => info.id === id)) return false
  const revision = ++openRevision
  if (book?.id === id && !refresh) return true
  const loaded = await loadBook(id)
  if (revision !== openRevision || !bookshelf.books.some(info => info.id === id)) return false
  if (!loaded) throw new Error('找不到文档')
  const fromRightPane = rightBookId === id
  if (fromRightPane) closeSplitReading(false)
  endSession()
  readerNotes.closeNoteEditor()
  if (book?.id !== loaded.id) aiReader.endChat()
  viewport.closePdf()
  book = loaded
  viewport.resetNavigation()
  readingHistory.resetSelection()
  viewport.prepareEpub(book)
  readerNotes.resetSelection()
  record = readRecord(id)
  readerNotes.rebuildUnderlines()
  openingRecordView = undefined
  if (readerSync.readLast()?.id !== id) readerSync.saveLast(id)
  readerNotes.resetSelectionMenu()
  viewport.resetSearch()
  const displayTitle = book.epub?.title || book.name
  element('title').textContent = displayTitle
  if (splitBook) {
    const splitTitle = element('split-reading-title')
    splitTitle.textContent = displayTitle
    splitTitle.title = displayTitle
    splitTitle.hidden = false
  }
  splitButton.hidden = !canSplit
  readerPlatform.desktopTitle(displayTitle)
  element('empty').hidden = true
  const isPdf = Boolean(book.pdf || book.pdfUrl)
  settingsPanel.toggleAttribute('data-pdf', isPdf)
  settingsPanel.hidden = isPdf && !onComputer
  searchPanel.hidden = notebookPanel.hidden = isPdf
  if (isPdf) settingsPanel.open = searchPanel.open = notebookPanel.open = false
  viewport.mount(book, record.position, record.notes.some(note => note.free))
  paintSidebar()
  bookshelf.showOpenedBook(id, refresh)
  if (rightBookId) saveSplitReading()
  if (onComputer || readerPlatform.android || fromRightPane) {
    const hidden = element('local-layout').hidden
    const opening = openingRecordView = {
      id, position: hidden ? record.position : currentPosition(), pending: true, moved: false, needsRestore: hidden,
    }
    void readerSync.syncRecord(id, true).catch(() => {}).finally(() => { opening.pending = false })
  }
  return true
}

function showError(error: unknown) {
  status.textContent = error instanceof Error ? error.message : String(error)
}

element('export').onclick = () => {
  if (!book) return
  checkpoint()
  const lines = ['# 阅读记录', '', '文档：' + book.name, '文档 ID：' + book.id,
    '当前位置：' + positionLabel(record.position) + '（约 ' + positionPercentage(record.position) + '%）',
    '', '## 阅读会话', '']
  for (const item of record.sessions) {
    if (item.start === liveStart && !qualifiesForHistory(item, Date.now())) continue
    lines.push('- ' + item.start + ' → ' + (item.end || (item.start === liveStart ? '进行中' : '结束时间缺失')) +
      ' · ' + positionLabel(item.from) + ' → ' + positionLabel(item.to))
  }
  lines.push('', '## 笔记与画线', '')
  for (const item of record.notes) {
    lines.push('### ' + (item.free ? '自由便签 · ' : item.underline ? '画线 · ' : '') + positionLabel(item.at), '')
    if (item.excerpt) lines.push('原文结束位置：' + positionLabel(item.excerpt.end), '',
      ...item.excerpt.text.split('\n').map(line => '> ' + line), '')
    if (item.text) lines.push(item.text, '')
  }
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = book.name + '.reading.md'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function readingActivity() {
  if (element('local-layout').hidden) return
  lastScroll = Date.now()
  startSession()
  clearTimeout(scrollTimer)
  scrollTimer = window.setTimeout(checkpoint, 120)
  clearTimeout(idleTimer)
  // Two still minutes were not reading, so the session ends at the last scroll.
  idleTimer = window.setTimeout(() => endSession(lastScroll), idleLimit)
}

const bookshelves = document.querySelectorAll<HTMLElement>('.bookshelf')
const readingViews = document.querySelectorAll<HTMLElement>('.source-layout > main')
const libraryButton = element<HTMLButtonElement>('library')
const readingPanels = document.querySelectorAll<HTMLDetailsElement>('details[name="reader-panels"]')

type SplitReading = { left: string; right: string; leftPercent: number }
function saveSplitReading() {
  saveLocal('splitReading', book && rightBookId
    ? { left: book.id, right: rightBookId, leftPercent: splitLeftPercent }
    : null)
}

function closeSplitReading(sync = true) {
  const id = rightBookId
  if (!id) return
  splitFrame.contentWindow?.dispatchEvent(new Event('reader:close-split'))
  rightBookId = undefined
  splitFrame.hidden = true
  splitDivider.hidden = true
  splitFrame.contentWindow?.location.replace('about:blank')
  splitClose.hidden = true
  splitButton.textContent = '并排阅读'
  saveSplitReading()
  if (sync) void readerSync.syncRecord(id).catch(error => {
    if (onComputer) showError(error)
  })
}

function openSplitReading(id: string) {
  closeSplitReading()
  rightBookId = id
  const url = new URL('/', location.origin)
  url.searchParams.set('splitBook', id)
  splitFrame.contentWindow?.location.replace(url.href)
  splitFrame.hidden = splitClose.hidden = splitDivider.hidden = false
  splitButton.textContent = '更换右侧'
  saveSplitReading()
}

splitButton.onclick = () => {
  if (!book) return
  setBookshelf(false)
  const options = bookshelf.books.filter(info => info.id !== book?.id)
  const groups = projectShelfGroups(bookshelf.shelfLayout)
  const folders = new Map(groups.map(group => {
    const folder = document.createElement('details')
    const title = document.createElement('summary')
    title.textContent = group.name
    folder.append(title)
    return [group.id, folder] as const
  }))
  splitBooks.replaceChildren()
  for (const group of groups) {
    const parent = folders.get(group.parentId ?? '') ?? splitBooks
    parent.append(folders.get(group.id)!)
  }
  for (const info of options) {
    const label = document.createElement('label')
    const choice = document.createElement('input')
    choice.type = 'radio'
    choice.name = 'split-reading-book'
    choice.value = info.id
    label.append(choice, bookDisplayName(info.name))
    const folder = folders.get(info.groupId ?? '') ?? splitBooks
    folder.append(label)
  }
  element('split-reading-empty').hidden = options.length > 0
  splitBooks.hidden = !options.length
  splitSubmit.disabled = true
  splitDialog.returnValue = ''
  splitDialog.showModal()
}
splitBooks.onchange = () => { splitSubmit.disabled = false }
splitDialog.addEventListener('close', () => {
  const id = splitBooks.querySelector<HTMLInputElement>('input:checked')?.value
  if (splitDialog.returnValue !== 'open' || !book || !id || id === book.id || id === rightBookId ||
      !bookshelf.books.some(info => info.id === id)) return
  openSplitReading(id)
})
const splitHeading = element('split-reading-heading')
let splitDrag: { pointer: number; x: number; y: number } | undefined
function positionSplitDialog(left: number, top: number) {
  const { width, height } = splitDialog.getBoundingClientRect()
  splitDialog.style.left = Math.max(0, Math.min(left, document.documentElement.clientWidth - width)) + 'px'
  splitDialog.style.top = Math.max(0, Math.min(top, document.documentElement.clientHeight - height)) + 'px'
}
splitHeading.onpointerdown = event => {
  if (!event.isPrimary || event.button !== 0) return
  const { left, top } = splitDialog.getBoundingClientRect()
  splitDrag = { pointer: event.pointerId, x: event.clientX - left, y: event.clientY - top }
  splitHeading.setPointerCapture(event.pointerId)
}
window.addEventListener('pointermove', event => {
  if (splitDrag?.pointer !== event.pointerId) return
  positionSplitDialog(event.clientX - splitDrag.x, event.clientY - splitDrag.y)
})
function endSplitDrag(event: PointerEvent) {
  if (splitDrag?.pointer === event.pointerId) splitDrag = undefined
}
window.addEventListener('pointerup', endSplitDrag)
window.addEventListener('pointercancel', endSplitDrag)
function keepSplitDialogInView() {
  if (!splitDialog.open || !splitDialog.style.left) return
  positionSplitDialog(parseFloat(splitDialog.style.left), parseFloat(splitDialog.style.top))
}
new ResizeObserver(keepSplitDialogInView).observe(splitDialog)
window.addEventListener('resize', keepSplitDialogInView)
splitClose.onclick = () => {
  closeSplitReading()
  splitButton.focus()
}
let splitLeftPercent = 50
let splitResizePointer: number | undefined
function resizeSplit(percent: number) {
  splitLeftPercent = Math.max(20, Math.min(80, Math.round(percent)))
  splitLayout.style.setProperty('--split-left', splitLeftPercent + 'fr')
  splitLayout.style.setProperty('--split-right', (100 - splitLeftPercent) + 'fr')
  splitDivider.setAttribute('aria-valuenow', String(splitLeftPercent))
}
splitDivider.onpointerdown = event => {
  if (!event.isPrimary || event.button !== 0) return
  splitResizePointer = event.pointerId
  splitDivider.setPointerCapture(event.pointerId)
  splitLayout.dataset.splitResizing = ''
}
window.addEventListener('pointermove', event => {
  if (event.pointerId !== splitResizePointer || splitDivider.hidden) return
  const { left, width } = splitLayout.getBoundingClientRect()
  const dividerWidth = splitDivider.offsetWidth
  resizeSplit(100 * (event.clientX - left - dividerWidth / 2) / (width - dividerWidth))
})
function endSplitResize(event: PointerEvent) {
  if (event.pointerId !== splitResizePointer) return
  splitResizePointer = undefined
  delete splitLayout.dataset.splitResizing
  if (rightBookId) saveSplitReading()
}
window.addEventListener('pointerup', endSplitResize)
window.addEventListener('pointercancel', endSplitResize)
splitDivider.onlostpointercapture = endSplitResize
splitDivider.onkeydown = event => {
  if (event.key === 'ArrowLeft') resizeSplit(splitLeftPercent - 5)
  else if (event.key === 'ArrowRight') resizeSplit(splitLeftPercent + 5)
  else if (event.key === 'Home') resizeSplit(20)
  else if (event.key === 'End') resizeSplit(80)
  else return
  event.preventDefault()
  saveSplitReading()
}

function setBookshelf(expanded: boolean) {
  if (expanded) {
    for (const panel of readingPanels) panel.open = false
  }
  if (bookshelves[0].hidden === !expanded) return
  if (!expanded) {
    bookshelf.finishShelfSelectionBox()
    bookshelf.finishFolderTransition()
  }
  const focusWasOnShelf = Array.from(bookshelves).some(shelf => shelf.contains(document.activeElement))
  if (expanded) bookshelf.refreshRecentOrder()
  for (const shelf of bookshelves) shelf.hidden = !expanded
  for (const view of readingViews) view.inert = expanded
  splitFrame.inert = expanded
  splitDivider.inert = expanded
  if (!expanded && focusWasOnShelf) libraryButton.focus()
  libraryButton.setAttribute('aria-expanded', String(expanded))
  if (expanded && onComputer) void readerSync.syncShelf().catch(showError)
}
let leavingAndroidReader = false
let leavingDesktopReader = false

async function flushDesktopSession() {
  const currentId = book?.id
  endSession()
  if (!currentId) return
  readerSync.cancelScheduledSync(currentId)
  await Promise.allSettled([
    readerSync.syncRecord(currentId),
    readerSync.syncLast(),
  ])
}

function clearDesktopView() {
  for (const panel of readingPanels) {
    panel.open = false
    panel.hidden = true
  }
  readerNotes.closeNoteEditor()
  readerNotes.resetSelectionMenu()
  viewport.closePdf()
  content.hidden = true
  content.replaceChildren()
  element('margin-notes').hidden = true
  element('go-back').hidden = true
  element('title').textContent = ''
  status.textContent = ''
  const empty = element('empty')
  empty.textContent = '正在打开…'
  empty.hidden = false
}

async function openDesktopBook(bookId: string) {
  if (!bookId) return false
  setBookshelf(false)
  for (const panel of readingPanels) panel.open = false
  if (book?.id === bookId) {
    readerPlatform.desktopTitle(book.epub?.title || book.name)
    if (onComputer) void readerSync.syncRecord(bookId, true).catch(() => {})
    return true
  }
  const previousBook = book
  book = undefined
  aiReader.endChat()
  clearDesktopView()
  if (previousBook) {
    book = previousBook
    await flushDesktopSession()
    book = undefined
  }
  if (!bookshelf.books.some(info => info.id === bookId)) {
    const remote = (await listRemote()).filter(entry => entry.id === bookId)
    if (remote.length) bookshelf.receiveMissingBooks(remote)
  }
  const opened = await openBook(bookId)
  if (!opened) throw new Error('找不到文档')
  return true
}

async function leaveDesktopReader() {
  try {
    await flushDesktopSession()
  } finally {
    readerPlatform.desktopLeft()
  }
}

libraryButton.onclick = () => {
  if (readerPlatform.android) {
    leavingAndroidReader = true
    endSession()
    if (book) readerSync.cancelScheduledSync(book.id)
    readerPlatform.close()
  } else if (readerPlatform.desktop) {
    if (leavingDesktopReader) return
    leavingDesktopReader = true
    void flushDesktopSession().finally(() => {
      leavingDesktopReader = false
      book = undefined
      aiReader.endChat()
      readerPlatform.desktopClose()
      clearDesktopView()
    })
  } else setBookshelf(bookshelves[0].hidden)
}
window.addEventListener('reader:open-library', () => {
  if (readerPlatform.desktop) libraryButton.click()
  else setBookshelf(true)
})
window.addEventListener('reader:close-library', () => setBookshelf(false))
for (const panel of readingPanels) {
  panel.addEventListener('toggle', () => {
    if (panel.open) setBookshelf(false)
  })
}
const applyReaderPreferences = setupReaderControls({
  content, status, readLocal, saveLocal,
  currentPosition: () => book ? currentPosition() : undefined,
  restorePosition, layoutMarginNotes: () => readerNotes.layoutMarginNotes(),
})

window.addEventListener('reader:leave-local', () => {
  bookshelf.finishFolderTransition()
  endSession()
})
window.addEventListener('reader:enter-local', () => {
  const opening = openingRecordView
  if (opening?.needsRestore && book?.id === opening.id) {
    opening.needsRestore = false
    restorePosition(record.position, false)
    opening.position = currentPosition()
  } else readingBlocks.showViewport()
})
window.addEventListener('pagehide', () => endSession())
if (splitBook) {
  libraryButton.hidden = true
  window.addEventListener('reader:close-split', () => {
    endSession()
    splitReaderClosing = true
  })
}
document.addEventListener('click', event => {
  const path = event.composedPath()
  for (const panel of document.querySelectorAll<HTMLDetailsElement>('details[name="reader-panels"][open]')) {
    if (!path.includes(panel)) panel.open = false
  }
}, { capture: true })
document.addEventListener('visibilitychange', () => {
  if (document.hidden) checkpoint()
  else if (onComputer && book) {
    if (splitBook) void readerSync.syncRecord(book.id).catch(showError)
    else void catchUp(book.id).catch(showError)
  } else if (readerPlatform.android && book) void readerSync.syncRecord(book.id, true).catch(() => {})
})

// Back at the computer: pick up what the phone read meanwhile, before a scroll here stamps an old position as new.
async function catchUp(id: string) {
  const before = record.positionAt
  const revision = openRevision
  await readerSync.syncRecord(id)
  await readerSync.syncLast()
  // The user opened another book meanwhile; their choice wins.
  if (revision !== openRevision) return
  const last = readerSync.readLast()
  if (last && last.id !== book?.id) await openBook(last.id)
  else if (book?.id === id && record.positionAt !== before) restorePosition(record.position)
}

const readerNotes = createReaderNotes({
  content, readingBlocks, selectionActions, notebookPanel, status,
  currentBook: () => book, currentRecord: () => record, currentPosition,
  navigate, markReturn, commitRecord, renderExcerptBlocks, paintSidebar,
  showSelectionActions: visible => aiReader.showSelectionActions(visible),
})

const aiReader = createAiReader({
  onComputer, settingsPanel, selectionActions, noteGroup: readerNotes.noteGroup, createNote: readerNotes.createNote, showError,
  currentSelection: () => book && readerNotes.menuExcerpt ? { bookName: book.name, excerpt: readerNotes.menuExcerpt } : undefined,
})

bookshelf.paintLibrary()
applyReaderPreferences()
if (readerPlatform.android) {
  libraryButton.textContent = '书架'
  libraryButton.removeAttribute('aria-expanded')
  libraryButton.removeAttribute('aria-controls')
  element('phone-connection').hidden = true
  element('export').hidden = true
  element('reading-font').querySelector('[value="local"]')?.remove()
  element('empty').textContent = '正在打开…'
  window.addEventListener('reader:android-pause', () => {
    if (leavingAndroidReader) return
    endSession()
    if (book) {
      readerSync.cancelScheduledSync(book.id)
      void readerSync.syncRecord(book.id).catch(() => {})
    }
    readerPlatform.syncLast()
  })
  window.addEventListener('reader:android-back', () => {
    if (viewport.closeEpubNote()) return
    else if (selectionActions.matches(':popover-open')) readerNotes.resetSelectionMenu()
    else if (readerNotes.editing) readerNotes.closeNoteEditor()
    else if (!viewport.hasReturnPoint()) libraryButton.click()
  })
} else if (onComputer) {
  element('phone-connection-info').hidden = false
  if (readerPlatform.desktop) {
    libraryButton.textContent = '‹ 书架'
    libraryButton.title = '返回书架'
    libraryButton.removeAttribute('aria-expanded')
    libraryButton.removeAttribute('aria-controls')
    element('empty').textContent = '正在打开…'
    const hostWindow = window as Window & {
      __readtrailDesktopOpenBook?: (bookId: string) => Promise<boolean>
      __readtrailDesktopLeave?: () => Promise<void>
    }
    hostWindow.__readtrailDesktopOpenBook = (bookId: string) =>
      openDesktopBook(bookId).catch(error => {
        showError(error)
        return false
      })
    hostWindow.__readtrailDesktopLeave = () => leaveDesktopReader()
  }
  // While the shelf is visible, pick up Android edits even if this window stays open.
  const refreshShelf = () => {
    if (!document.hidden && !bookshelves[0].hidden && !element('local-layout').hidden) {
      void readerSync.syncShelf().catch(() => {})
    }
  }
  window.addEventListener('focus', refreshShelf)
  window.setInterval(refreshShelf, 10_000)
} else {
  element('sync-bar').hidden = false
  bookshelf.hideImportControls()
  readerSync.paintSyncStatus()
}

if (!readerPlatform.android) navigator.serviceWorker?.register('/sw.js').catch(() => {})

void (async () => {
  if (readerPlatform.android) {
    const info = await readerPlatform.openAndroidBook()
    bookshelf.useAndroidBook(info)
    if (!await openBook(info.id)) throw new Error('无法打开手机上的书籍。')
    readerPlatform.ready()
    return
  }
  if (splitBook) {
    if (!await openBook(splitBook)) throw new Error('找不到文档')
    return
  }
  const requestedBook = onComputer ? launch.get('book') : null
  const requestedShelf = onComputer && launch.get('shelf') === '1'
  if (desktopLaunch) {
    try {
      if (requestedBook) {
        await openDesktopBook(requestedBook)
      } else if (onComputer) {
        void listRemote().then(remote => {
          if (remote.length) bookshelf.receiveMissingBooks(remote)
        }).catch(() => {})
      }
    } finally {
      readerPlatform.desktopReady()
    }
    return
  }
  if (requestedBook || requestedShelf) {
    if (requestedShelf) setBookshelf(true)
    if (requestedShelf || !bookshelf.books.some(info => info.id === requestedBook)) {
      bookshelf.receiveMissingBooks((await listRemote()).filter(entry => requestedShelf || entry.id === requestedBook))
    }
    if (requestedBook && !requestedShelf && !await openBook(requestedBook)) throw new Error('找不到文档')
    if (requestedShelf) await readerSync.syncShelf().catch(showError)
    return
  }
  if (onComputer) await readerSync.syncLast().catch(showError)
  const last = readerSync.readLast()
  const split = canSplit ? readLocal<SplitReading | null>('splitReading', null) : null
  const restored = split && split.left !== split.right &&
    bookshelf.books.some(info => info.id === split.right) &&
    await openBook(split.left).catch(error => { showError(error); return false })
  if (split && restored) {
    if (Number.isFinite(split.leftPercent)) resizeSplit(split.leftPercent)
    openSplitReading(split.right)
  } else {
    if (split) saveSplitReading()
    if (last) await openBook(last.id).catch(showError)
  }
  if (onComputer) await readerSync.syncAll().catch(showError)
})().catch(error => {
  if (readerPlatform.android) readerPlatform.failed()
  else showError(error)
})
