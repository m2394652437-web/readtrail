import { setupReaderControls } from './reader-controls.js'
import { createReaderViewport } from './reader-viewport.js'
import { createReadingHistory } from './reading-history.js'
import { createReaderSync } from './reader-sync.js'
import { createReaderNotes } from './reader-notes.js'
import { bookFileName, createBookshelf } from './bookshelf.js'
import { createAiReader } from './ai-reader.js'
import { readerPlatform } from './reader-platform.js'

import { closeSession, idleLimit, movedSinceOpen, openingFor, openSession, placePosition, qualifiesForHistory, storedRecord, syncedRecord, type Opening } from './reading-clock.js'
import { redrawnExcerpts, removeSessions } from './notes.js'
import { mergeRecord, normalizeRecord, type Book, type BookInfo, type Record } from './sync.js'

type StoredBook = Book & { pdfCover?: Blob }

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const content = element('content')
const selectionActions = element('selection-actions')
const settingsPanel = element<HTMLDetailsElement>('settings')
const searchPanel = element<HTMLDetailsElement>('document-search')
const notebookPanel = element<HTMLDetailsElement>('notebook')
const status = element('status')
const onComputer = !readerPlatform.android && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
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

async function loadBook(id: string) {
  return readerPlatform.loadBook(id, () => loadBrowserBook(id))
}

async function loadBrowserBook(id: string): Promise<Book | undefined> {
  const stored = await loadStoredBook(id)
  if (!stored) return
  const { pdfCover, ...book } = stored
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
  }
}

function paintSidebar() {
  readingHistory.paint()
  readerNotes.paintNotes()
}

const viewport = createReaderViewport({
  content, currentBook: () => book, checkpoint, readingActivity, showError, processDocument,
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
  onComputer, bookshelf, readLocal, saveLocal, readRecord, applyRemoteRecord,
  currentReading: () => book && { id: book.id, positionAt: record.positionAt },
  restoreReadingPosition: () => restorePosition(record.position),
  loadBook, storeBook, openBook, showError,
})

function checkpoint(trackMove = true) {
  if (!book || element('local-layout').hidden) return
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
  if (!bookshelf.books.some(info => info.id === id)) return false
  const revision = ++openRevision
  if (book?.id === id && !refresh) return true
  const loaded = await loadBook(id)
  if (revision !== openRevision || !bookshelf.books.some(info => info.id === id)) return false
  if (!loaded) throw new Error('找不到文档')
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
  element('title').textContent = book.epub?.title || book.name
  element('empty').hidden = true
  settingsPanel.hidden = searchPanel.hidden = notebookPanel.hidden = Boolean(book.pdf)
  if (book.pdf) settingsPanel.open = searchPanel.open = notebookPanel.open = false
  viewport.mount(book, record.position, record.notes.some(note => note.free))
  paintSidebar()
  bookshelf.showOpenedBook(id, refresh)
  if (onComputer || readerPlatform.android) {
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
function setBookshelf(expanded: boolean) {
  if (expanded) {
    for (const panel of readingPanels) panel.open = false
  }
  if (bookshelves[0].hidden === !expanded) return
  if (!expanded) bookshelf.finishShelfSelectionBox()
  const focusWasOnShelf = Array.from(bookshelves).some(shelf => shelf.contains(document.activeElement))
  for (const shelf of bookshelves) shelf.hidden = !expanded
  for (const view of readingViews) view.inert = expanded
  if (!expanded && focusWasOnShelf) libraryButton.focus()
  libraryButton.setAttribute('aria-expanded', String(expanded))
}
let leavingAndroidReader = false
libraryButton.onclick = () => {
  if (readerPlatform.android) {
    leavingAndroidReader = true
    endSession()
    if (book) readerSync.cancelScheduledSync(book.id)
    readerPlatform.close()
  } else setBookshelf(bookshelves[0].hidden)
}
window.addEventListener('reader:open-library', () => setBookshelf(true))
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

window.addEventListener('reader:leave-local', () => endSession())
window.addEventListener('reader:enter-local', () => {
  const opening = openingRecordView
  if (opening?.needsRestore && book?.id === opening.id) {
    opening.needsRestore = false
    restorePosition(record.position, false)
    opening.position = currentPosition()
  } else readingBlocks.showViewport()
})
window.addEventListener('pagehide', () => endSession())
document.addEventListener('click', event => {
  const path = event.composedPath()
  for (const panel of document.querySelectorAll<HTMLDetailsElement>('details[name="reader-panels"][open]')) {
    if (!path.includes(panel)) panel.open = false
  }
}, { capture: true })
document.addEventListener('visibilitychange', () => {
  if (document.hidden) checkpoint()
  else if (onComputer && book) void catchUp(book.id).catch(showError)
  else if (readerPlatform.android && book) void readerSync.syncRecord(book.id, true).catch(() => {})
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
    else if (!viewport.goBackIfAvailable()) libraryButton.click()
  })
} else if (onComputer) {
  element('phone-connection-info').hidden = false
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
  if (onComputer) await readerSync.syncLast().catch(showError)
  const last = readerSync.readLast()
  if (last) await openBook(last.id).catch(showError)
  if (onComputer) await readerSync.syncAll().catch(showError)
})().catch(error => {
  if (readerPlatform.android) readerPlatform.failed()
  else showError(error)
})
