import { bookDisplayName, bookFileName, createBookshelf } from './bookshelf.js'
import { enablePanelResize } from './panel-resize.js'
import { paintChoices } from './sidebar-choices.js'
import { renderMarkdown } from './ai-markdown.js'
import { readAiReply } from './ai-reply-stream.js'
import { readerPlatform } from './reader-platform.js'
import { ReadingBlocks } from './reading-blocks.js'
import { PdfView } from './pdf.js'
import type { Epub, Target } from './epub.js'
import type { Block, Hit } from './document.js'

import { closeSession, idleLimit, movedSinceOpen, openingFor, openSession, placePosition, qualifiesForHistory, readingCalendar, storedRecord, syncedRecord, type Opening } from './reading-clock.js'
import { addNote, editNote, lastUnderline, redrawnExcerpts, removeNotes, removeSessions, underlineMarks, underlinesIn, type Marks } from './notes.js'
import { deleteRemoteBook, downloadBook, exchangeLast, exchangeRecord, listRemote, mergeRecord, newerLast, normalizeRecord, SyncError, uploadBook, type Book, type BookInfo, type Excerpt, type FreeNotePosition, type LastBook, type Note, type Position, type Record, type RemoteBook, type Session } from './sync.js'

type EpubMarker = { offset: number; chapter: number; order: number } &
  ({ id: string } | { key: string; alt: string })
type EpubBlock = { markers: EpubMarker[]; spans: Epub['spans'] }
type EpubAsset = { url: string; width: number; height: number }

type StoredBook = Book & { pdfCover?: Blob }

const origin: Position = { block: 0, offset: 0 }
const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const content = element('content')
const readingBlocks = new ReadingBlocks(content)
const pdfHost = element('pdf-reader')
let pdfView: PdfView | undefined
const selectionActions = element('selection-actions')
const freeNoteAction = element<HTMLButtonElement>('selection-free-note')
const noteEditor = element<HTMLFormElement>('note-editor')
const noteEditorActions = noteEditor.querySelector<HTMLElement>('.note-editor-actions')!
const noteEditorText = element<HTMLTextAreaElement>('note-editor-text')
const noteEditorDelete = element<HTMLButtonElement>('note-editor-delete')
const marginNotes = element('margin-notes')
const marginNoteTrack = element('margin-note-track')
let noteDraft: Pick<Note, 'at' | 'excerpt' | 'free'> | undefined
let freeNoteTarget: Pick<Note, 'at' | 'free'> | undefined
let editingNoteId: string | undefined
let savedMarginNotes: { card: HTMLButtonElement; note: Note }[] = []
const epubNote = element<HTMLDialogElement>('epub-note')
const epubNavigation = element<HTMLDetailsElement>('epub-navigation')
const previousChapter = element<HTMLButtonElement>('previous-chapter')
const nextChapter = element<HTMLButtonElement>('next-chapter')
const settingsPanel = element<HTMLDetailsElement>('settings')
const searchPanel = element<HTMLDetailsElement>('document-search')
const lineSpacing = element<HTMLSelectElement>('line-spacing')
const theme = element<HTMLSelectElement>('theme')
const readingWidth = element<HTMLSelectElement>('reading-width')
const readingFont = element<HTMLSelectElement>('reading-font')
const underlineColor = element<HTMLInputElement>('underline-color')
const notebookPanel = element<HTMLDetailsElement>('notebook')
const history = element('history')
const historyView = element('history-view')
const historyCalendar = element('history-calendar')
const historyYear = element<HTMLSelectElement>('history-year')
const historyMonth = element<HTMLSelectElement>('history-month')
let selectedHistoryDay: string | undefined
const historySelect = element<HTMLButtonElement>('history-select')
const historyDelete = element<HTMLButtonElement>('history-delete')
const historyCancel = element<HTMLButtonElement>('history-cancel')
const results = element('results')
const status = element('status')
const onComputer = !readerPlatform.android && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
const syncTimers = new Map<string, ReturnType<typeof setTimeout>>()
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
  loadBook, loadStoredBook, storeBook, savePdfCover, processDocument, queueUpload,
  syncBeforeShelfDelete, prepareStoredBookDeletion, closeDeletedBook,
  async removeRemoteCopy(id) {
    await uploading
    await deleteRemoteBook(id)
  },
})
let book: Book | undefined
let record: Record
// The start of the session being read.
let liveStart: string | undefined
// Session starts and note ids, so a replaced record keeps the selection.
let selectedHistory: Set<string> | undefined
let selectedNotes: Set<string> | undefined
const openNoteGroups = new Set<string>()
let fontSize = readLocal('fontSize', 20)
let searchDocumentId: string | undefined
let renderedHit: Hit | undefined
let menuExcerpt: Excerpt | undefined
let menuRange: Range | undefined
let underlines: Marks = new Map()
let noteUnderlines: Marks = new Map()
let openRevision = 0
let openingRecordView: Opening | undefined
let searchRevision = 0
let scrollTimer: number | undefined
let idleTimer: number | undefined
let lastScroll = 0
const epubAssets = new Map<string, EpubAsset>()
const epubBlocks = new Map<number, EpubBlock>()
const markerBlocks = new Map<string, number>()
let chapterBlocks: number[] = []
let tocButtons: HTMLButtonElement[] = []
let activeChapter = -1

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
    await syncRecord(info.id)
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
  if (readLast()?.id === info.id) saveLast(null)
  if (book?.id === info.id) {
    endSession()
    closeNoteEditor()
    endAiChat()
    closePdf()
    book = undefined
    openingRecordView = undefined
    searchRevision++
    resetSelectionMenu()
    prepareEpub()
    readingBlocks.reset()
    paintMarginNotes()
    content.hidden = true
    searchPanel.hidden = notebookPanel.hidden = true
    settingsPanel.open = searchPanel.open = notebookPanel.open = false
    element('empty').hidden = false
  }
}

function positionLabel(position: Position, separator = ' · ') {
  if (book?.pdf) return '第 ' + (position.block + 1) + ' 页'
  return '第 ' + (position.block + 1) + ' 段' + separator + '原文偏移 ' + position.offset
}

function positionPercentage(position: Position) {
  if (book?.pdf) return pdfView?.pageCount ? Math.min(100, Math.round((position.block + 1) * 100 / pdfView.pageCount)) : 0
  if (chapterBlocks.length && book?.blocks.length === 1 && !book.blocks[0].text) {
    return Math.round(((position.chapter ?? 0) + 1) * 100 / chapterBlocks.length)
  }
  return Math.min(100, Math.round((position.block + 1) * 100 / (book?.blocks.length || 1)))
}

function paintProgress() {
  if (book?.pdf) {
    element('progress').textContent = pdfView?.pageCount ? positionLabel(record.position) + ' / ' + pdfView.pageCount : ''
    return
  }
  const chapter = record.position.chapter
  const title = chapter === undefined ? undefined : book?.epub?.chapters[chapter]?.title
  element('progress').textContent = '约 ' + positionPercentage(record.position) + '% · ' +
    (title || '第 ' + (record.position.block + 1) + ' 段')
  if (chapter === undefined || chapter === activeChapter) return
  activeChapter = chapter
  previousChapter.disabled = chapter === 0
  nextChapter.disabled = chapter === chapterBlocks.length - 1
  book?.epub?.toc.forEach(({ target }, index) => {
    if (target.chapter === chapter) tocButtons[index].setAttribute('aria-current', 'true')
    else tocButtons[index].removeAttribute('aria-current')
  })
}

const historyDate = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'long', day: 'numeric',
})
const historyTime = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function historyTimeLabel(item: Session) {
  const start = new Date(item.start)
  const date = historyDate.format(start)
  const startLabel = date + ' ' + historyTime.format(start)
  if (!item.end) return startLabel + '　' + (item.start === liveStart ? '阅读中' : '结束时间缺失')

  const end = new Date(item.end)
  const endDate = historyDate.format(end)
  const endTime = historyTime.format(end)
  return startLabel + ' 至 ' + (endDate === date ? endTime : endDate + ' ' + endTime)
}

function paintHistory() {
  paintChoices(history, record.sessions.slice().reverse(), selectedHistory, item => item.start,
    historySelect, historyDelete, historyCancel, '暂无阅读记录', item => {
      const row = document.createElement('p')
      for (const label of [historyTimeLabel(item), positionLabel(item.from, '　') + ' → ' + positionLabel(item.to, '　')]) {
        const line = document.createElement('span')
        line.className = 'sidebar-preview'
        line.textContent = line.title = label
        row.append(line)
      }
      return row
    })
  if (notebookPanel.open && !historyView.hidden) paintHistoryCalendar()
}

function readingDuration(ms: number) {
  if (ms === 0) return '0 分钟'
  const minutes = Math.floor(ms / 60000)
  if (minutes === 0) return '不足 1 分钟'
  const hours = Math.floor(minutes / 60)
  return hours ? hours + ' 小时 ' + minutes % 60 + ' 分钟' : minutes + ' 分钟'
}

function paintHistoryCalendar() {
  const now = Date.now()
  const today = new Date(now)
  const monthLabel = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long' })
  const selectedYear = historyYear.value
  const selectedMonth = historyMonth.value || String(today.getMonth())
  const months = Array.from({ length: 13 }, (_, index) =>
    new Date(today.getFullYear(), today.getMonth() - index, 1))
  const years = [...new Set(months.map(month => month.getFullYear()))]
  if (historyYear.options[0]?.value !== String(years[0])) {
    historyYear.replaceChildren(...years.map(year => new Option(year + '年', String(year))))
    if (years.some(year => String(year) === selectedYear)) historyYear.value = selectedYear
  }
  const year = Number(historyYear.value)
  const availableMonths = months.filter(month => month.getFullYear() === year).map(month => month.getMonth())
  if (historyMonth.options[0]?.value !== String(availableMonths[0]) || historyMonth.length !== availableMonths.length) {
    historyMonth.replaceChildren(...availableMonths.map(month => new Option(month + 1 + '月', String(month))))
    if (availableMonths.some(month => String(month) === selectedMonth)) historyMonth.value = selectedMonth
  }
  const calendarBooks = bookshelf.books.map(({ id, name }) => ({
    id, name,
    sessions: id === book?.id ? record.sessions : normalizeRecord(readLocal('record.' + id, null)).sessions,
  }))
  const live = book && liveStart ? { bookId: book.id, start: liveStart } : undefined
  const { first, days } = readingCalendar(year, Number(historyMonth.value), now, calendarBooks, live)
  historyCalendar.setAttribute('aria-label', monthLabel.format(first) + '阅读日历')

  const buttons = new Map<string, HTMLButtonElement>()
  function selectDay(day: typeof days[number]) {
    if (selectedHistoryDay) buttons.get(selectedHistoryDay)?.setAttribute('aria-pressed', 'false')
    selectedHistoryDay = day.key
    buttons.get(day.key)?.setAttribute('aria-pressed', 'true')
    const books = day.booksByDuration()
    element('history-day-title').textContent = historyDate.format(day.date)
    element('history-day-total').textContent = books.length
      ? '总时长 ' + readingDuration(day.ms)
      : '当天没有阅读记录。'
    element('history-day-books').replaceChildren(...books.map(entry => {
      const row = document.createElement('li')
      const title = document.createElement('span')
      title.textContent = bookDisplayName(entry.name)
      const duration = document.createElement('span')
      duration.textContent = readingDuration(entry.ms)
      row.append(title, duration)
      return row
    }))
    element('history-day').hidden = false
  }

  const cells = document.createDocumentFragment()
  let selected: typeof days[number] | undefined
  for (const weekday of '日一二三四五六') {
    const label = document.createElement('span')
    label.textContent = weekday
    cells.append(label)
  }
  for (let blank = 0; blank < first.getDay(); blank++) cells.append(document.createElement('span'))
  for (const day of days) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = String(day.date.getDate())
    button.dataset.level = String(day.level)
    button.title = historyDate.format(day.date) + '　' + readingDuration(day.ms)
    button.setAttribute('aria-label', button.title)
    button.setAttribute('aria-pressed', 'false')
    button.onclick = () => selectDay(day)
    buttons.set(day.key, button)
    if (day.key === selectedHistoryDay) selected = day
    cells.append(button)
  }
  historyCalendar.replaceChildren(cells)
  if (selected) selectDay(selected)
  else element('history-day').hidden = true
}

historyYear.onchange = historyMonth.onchange = () => {
  selectedHistoryDay = undefined
  paintHistoryCalendar()
}

historySelect.onclick = () => {
  element<HTMLDetailsElement>('history-sessions').open = true
  selectedHistory = new Set()
  paintHistory()
  history.querySelector('button')?.focus()
}
historyCancel.onclick = () => {
  selectedHistory = undefined
  paintHistory()
  historySelect.focus()
}
historyDelete.onclick = () => {
  const selection = selectedHistory
  if (!book || !selection?.size) return
  const endsSession = Boolean(liveStart && selection.has(liveStart))
  if (!window.confirm('删除所选的 ' + selection.size + ' 条阅读记录？' +
    (endsSession ? '本次阅读也会结束。' : ''))) return
  if (!commitRecord(removeSessions(record, selection))) return
  if (endsSession) liveStart = undefined
  selectedHistory = undefined
  paintSidebar()
  if (historySelect.disabled) recordViewSwitch.focus()
  else historySelect.focus()
}

function paintSidebar() {
  if (selectedHistory) {
    for (const start of selectedHistory) {
      if (!record.sessions.some(item => item.start === start)) selectedHistory.delete(start)
    }
  }
  paintHistory()
  paintNotes()
}

const notes = element('notes')
const notesFilter = element<HTMLSelectElement>('notes-filter')
const notesSelect = element<HTMLButtonElement>('notes-select')
const notesDelete = element<HTMLButtonElement>('notes-delete')
const notesCancel = element<HTMLButtonElement>('notes-cancel')
const notesTools = element('notes-tools')
const historyTools = element('history-tools')
const recordViewSwitch = element<HTMLButtonElement>('record-view-switch')

notebookPanel.addEventListener('toggle', () => {
  if (notebookPanel.open && !historyView.hidden) paintHistoryCalendar()
})

recordViewSwitch.onclick = () => {
  const showHistory = historyView.hidden
  notes.hidden = notesTools.hidden = notesFilter.hidden = showHistory
  historyView.hidden = historyTools.hidden = !showHistory
  if (showHistory) paintHistoryCalendar()
  recordViewSwitch.textContent = showHistory ? '笔记与画线' : '阅读历程'
  recordViewSwitch.closest('.reading-sidebar-scroll')?.scrollTo(0, 0)
}

function paintNotes() {
  const filter = notesFilter.value
  const visible = record.notes.filter(item => filter === 'all' ||
    (filter === 'underline' ? item.underline : !item.underline))
  for (const id of selectedNotes || []) {
    if (!visible.some(item => item.id === id)) selectedNotes?.delete(id)
  }
  const ordered = visible.sort(({ at: a }, { at: b }) =>
    a.offset - b.offset || a.block - b.block)
  const empty = filter === 'note' ? '暂无笔记' : filter === 'underline' ? '暂无划线' : '暂无笔记与画线'
  paintChoices(notes, ordered, selectedNotes, item => item.id,
    notesSelect, notesDelete, notesCancel, empty, (item, selecting) => {
    const row = document.createElement('div')
    row.dataset.group = noteGroup(item.at)
    const meta = document.createElement(selecting ? 'span' : 'button')
    meta.className = 'note-meta'
    const kind = item.free ? 'free' : item.underline ? 'underline' : 'note'
    meta.innerHTML = noteIcons[kind]
    meta.title = { free: '自由便签', underline: '画线', note: '笔记' }[kind]
    meta.setAttribute('aria-label', meta.title)
    if (selecting) meta.setAttribute('role', 'img')
    if (meta instanceof HTMLButtonElement) meta.onclick = () => {
      notebookPanel.open = false
      markReturn()
      if (item.free) content.scrollTop = item.free.y
      else navigate(item.at.block)
      content.focus({ preventScroll: true })
    }
    row.append(meta)
    for (const [className, text] of [['note-quote', item.excerpt?.text], ['note-text', item.text]] as const) {
      if (!text) continue
      const line = document.createElement('span')
      line.className = className
      line.textContent = text
      row.append(line)
    }
    return row
  })
  // fold each chapter's rows after paintChoices, so its selection wiring stays per row
  let group: HTMLDetailsElement | undefined
  for (const row of Array.from(notes.children) as HTMLElement[]) {
    const title = row.dataset.group
    if (!title) continue
    if (group?.dataset.group !== title) {
      const details = group = document.createElement('details')
      details.dataset.group = title
      details.open = openNoteGroups.has(title)
      details.ontoggle = () => details.open ? openNoteGroups.add(title) : openNoteGroups.delete(title)
      const summary = document.createElement('summary')
      summary.textContent = title
      details.append(summary)
      row.before(details)
    }
    group.append(row)
  }
}

const noteIcons = {
  underline: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 10.5 8 2.5l3.5 8M5.8 7.5h4.4"/><path class="note-icon-accent" d="M2.5 13.5h11"/></svg>',
  note: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2.5l3 3-7.5 7.5H3v-3z"/><path class="note-icon-accent" d="M2.5 14.5h11"/></svg>',
  free: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 2.5h11v7l-4 4h-7zM13.5 9.5h-4v4"/><path class="note-icon-accent" d="M5 6h6"/></svg>',
}

function noteGroup(position: Position) {
  const chapters = book?.epub?.chapters
  if (chapters?.length) {
    // excerpt positions carry no chapter, so look it up by text offset
    let chapter = 0
    while (chapter + 1 < chapters.length && chapters[chapter + 1].offset <= position.offset) chapter++
    return chapters[chapter].title.trim() || '第 ' + (chapter + 1) + ' 章'
  }
  if (!book || !/\.m(?:d|arkdown)$/i.test(book.name)) return ''
  for (let index = Math.min(position.block, book.blocks.length - 1); index >= 0; index--) {
    const heading = /^#{1,6}[ \t]+(?=\S)/u.exec(book.blocks[index].text)
    if (heading) return book.blocks[index].text.slice(heading[0].length).replace(/[ \t]+#+[ \t]*$/u, '').trim()
  }
  return ''
}

notesFilter.onchange = () => {
  selectedNotes = undefined
  paintNotes()
}
notesSelect.onclick = () => {
  selectedNotes = new Set()
  paintNotes()
  notes.querySelector('button')?.focus()
}
notesCancel.onclick = () => {
  selectedNotes = undefined
  paintNotes()
  notesSelect.focus()
}
notesDelete.onclick = () => {
  const selection = selectedNotes
  if (!book || !selection?.size || !window.confirm('删除所选的 ' + selection.size + ' 条记录？')) return
  if (!deleteNotes(selection)) return
  selectedNotes = undefined
  paintNotes()
  if (notesSelect.disabled) notebookPanel.querySelector('summary')?.focus()
  else notesSelect.focus()
}

function readLast(): LastBook | null {
  const last = readLocal<LastBook | string | null>('lastBook', null)
  return typeof last === 'string' ? { id: last, at: new Date(0).toISOString() } : last
}

function saveLast(id: string | null) {
  saveLocal('lastBook', id && { id, at: new Date().toISOString() })
}

function saveRecord(next = record, sync = onComputer || readerPlatform.android) {
  if (!book) return
  const saved = saveLocal('record.' + book.id, storedRecord(next, liveStart, Date.now()))
  if (saved && sync) {
    const id = book.id
    clearTimeout(syncTimers.get(id))
    syncTimers.set(id, setTimeout(() => {
      syncTimers.delete(id)
      if (readerPlatform.android) {
        void syncRecord(id).catch(() => {})
        readerPlatform.syncLast()
      } else {
        void syncRecord(id).catch(showError)
        void syncLast().catch(showError)
      }
    }, 3000))
  }
  return saved
}

// On a failed save the record in memory stays as it was.
function commitRecord(next: Record) {
  if (!saveRecord(next)) return false
  record = next
  return true
}

async function syncRecord(id: string, fromOpen = false) {
  const local = normalizeRecord(readLocal('record.' + id, null))
  const remote = readerPlatform.android
    ? normalizeRecord(await readerPlatform.exchangeRecord(local))
    : await exchangeRecord(id, local)
  // Merge again with the record as it is now, since reading went on during the request.
  if (book?.id !== id) {
    saveLocal('record.' + id, mergeRecord(normalizeRecord(readLocal('record.' + id, null)), remote))
    return
  }
  const opening = openingFor(openingRecordView, id, fromOpen)
  const visible = opening && !element('local-layout').hidden ? currentPosition() : undefined
  // The scroll handler may still be waiting to checkpoint a recent move.
  if (movedSinceOpen(opening, visible)) checkpoint()
  const previous = record
  const synced = syncedRecord(previous, mergeRecord(previous, remote), liveStart, opening, visible, Boolean(renderedHit))
  record = synced.record
  saveRecord(record, false)
  rebuildUnderlines()
  if (record.notes.some(note => note.free)) readingBlocks.finish()
  for (const excerpt of redrawnExcerpts(previous, record)) renderExcerptBlocks(excerpt)
  if (synced.restore === 'later') opening!.needsRestore = true
  else if (synced.restore === 'now') {
    restorePosition(record.position, false)
    opening!.position = currentPosition()
  }
  paintNotes()
  paintMarginNotes()
  paintSidebar()
}

async function syncLast() {
  const remote = await exchangeLast(readLast())
  saveLocal('lastBook', newerLast(readLast(), remote))
}

async function syncAll() {
  if (onComputer) {
    const remote = new Set((await listRemote()).map(item => item.id))
    for (const info of bookshelf.books) {
      const stored = !remote.has(info.id) && await loadBook(info.id)
      if (stored) await uploadBook(stored)
    }
  }
  for (const info of bookshelf.books) await syncRecord(info.id)
  await syncLast()
}

const syncButton = element<HTMLButtonElement>('sync')
const syncStatus = element('sync-status')
const phoneConnection = element<HTMLDetailsElement>('phone-connection')
const phonePairing = element('phone-pairing')

phoneConnection.addEventListener('toggle', async () => {
  if (!onComputer || !phoneConnection.open || phonePairing.dataset.loaded) return
  phonePairing.textContent = '正在读取连接信息…'
  try {
    const response = await fetch('/api/phone-connection', { cache: 'no-store' })
    if (!response.ok) throw new Error('无法读取连接信息，请重启 Reader 服务后重试。')
    const { addresses, code } = await response.json() as { addresses: string[], code: string }
    element('phone-addresses').replaceChildren(...addresses.map(address => {
      const item = document.createElement('li')
      item.textContent = address
      return item
    }))
    phonePairing.textContent = (addresses.length ? '' : '未找到可用的网络地址。') + '配对码：' + code
    phonePairing.dataset.loaded = 'true'
  } catch (error) {
    phonePairing.textContent = error instanceof Error ? error.message : String(error)
  }
})
const downloadButton = element<HTMLButtonElement>('download-books')
let remoteBooks: RemoteBook[] = []

function paintSyncStatus() {
  const last = readLocal<string | null>('lastSync', null)
  syncStatus.textContent = last ? '上次同步：' + new Date(last).toLocaleString() : '还没同步过'
}

// Books the phone lacks, or has an older copy of.
function paintRemoteBooks() {
  const shown = remoteBooks.filter(remote => {
    const local = bookshelf.books.find(info => info.id === remote.id)
    return !local || (local.updated ?? '') < remote.updated
  })
  element('remote-books').replaceChildren(...shown.map(remote => {
    const label = document.createElement('label')
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.value = remote.id
    box.onchange = () => {
      downloadButton.disabled = !element('remote-books').querySelector('input:checked')
    }
    label.append(box, remote.name + (bookshelf.books.some(info => info.id === remote.id) ? '（电脑上有新版本）' : ''))
    return label
  }))
  element('remote-library').hidden = !shown.length
  downloadButton.disabled = true
}

async function syncPhone() {
  syncButton.disabled = true
  syncStatus.textContent = '正在同步…'
  try {
    const before = book && record.positionAt
    try {
      await syncAll()
    } catch (error) {
      if (!(error instanceof SyncError) || error.message !== '配对码不对。') throw error
      const code = window.prompt('输入电脑「阅读设置 → 手机连接」里的配对码')?.trim()
      if (!code) throw error
      saveLocal('syncCode', code)
      await syncAll()
    }
    remoteBooks = (await listRemote()).map(info => ({ ...info, name: bookFileName(info.name) }))
    saveLocal('lastSync', new Date().toISOString())
    paintSyncStatus()
    paintRemoteBooks()
    // A manual sync means "take me to where I last read", on whichever device that was.
    const last = readLast()
    if (last && last.id !== book?.id) await openBook(last.id)
    else if (book && record.positionAt !== before) restorePosition(record.position)
  } catch (error) {
    syncStatus.textContent = error instanceof Error ? error.message : String(error)
  } finally {
    syncButton.disabled = false
  }
}

syncButton.onclick = () => void syncPhone()
downloadButton.onclick = async () => {
  if (bookshelf.busy) return
  const ids = Array.from(element('remote-books').querySelectorAll<HTMLInputElement>('input:checked'), box => box.value)
  downloadButton.disabled = syncButton.disabled = true
  bookshelf.setLibraryBusy(true)
  let failed = 0
  for (const [index, id] of ids.entries()) {
    syncStatus.textContent = '正在下载 ' + (index + 1) + ' / ' + ids.length + '…'
    try {
      const remote = remoteBooks.find(item => item.id === id)!
      const downloaded = await downloadBook(id)
      await storeBook({ ...downloaded, name: bookFileName(downloaded.name) })
      const entry = { id, name: remote.name, updated: remote.updated }
      if (!bookshelf.receiveBook(entry)) throw new Error('无法保存书架')
      await syncRecord(id)
      if (book?.id === id) await openBook(id, true)
    } catch {
      failed++
    }
  }
  syncStatus.textContent = failed ? '有 ' + failed + ' 本没下载成功。' : '已下载 ' + ids.length + ' 本。'
  syncButton.disabled = false
  bookshelf.setLibraryBusy(false)
  bookshelf.paintLibrary()
  paintRemoteBooks()
  const last = readLast()
  if (last && last.id !== book?.id) await openBook(last.id).catch(showError)
}
// One upload at a time, so importing a folder does not hold every encoded book in memory at once.
let uploading = Promise.resolve()
function queueUpload(stored: Book) {
  if (onComputer) uploading = uploading.then(() => uploadBook(stored)).then(() => {}, showError)
}

function currentPosition(top = content.getBoundingClientRect().top + content.clientTop): Position {
  if (book?.pdf) return { block: (pdfView?.page ?? 1) - 1, offset: 0 }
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

function checkpoint(trackMove = true) {
  if (!book || element('local-layout').hidden) return
  clearTimeout(scrollTimer)
  const placed = placePosition(record, currentPosition(), liveStart, trackMove ? new Date().toISOString() : undefined)
  if (placed.moved) {
    if (openingRecordView?.id === book.id) openingRecordView.moved = true
    saveLast(book.id)
  }
  record = placed.record
  saveRecord()
  paintProgress()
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

// A book's black or gray text is just its ink; dropping it lets the theme's ink show in dark mode.
function isGray(color: string) {
  const rgb = color.match(/^rgba?\((\d+), (\d+), (\d+)/)?.slice(1).map(Number)
  return !!rgb && Math.max(...rgb) - Math.min(...rgb) < 16
}

function renderBlock(text: string, index: number, markdown: boolean, hit?: Hit) {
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
    ranges: ReturnType<typeof underlines.get>, className: string, appendText: typeof appendSearch,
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
    appendMarked(parent, start, end, noteUnderlines.get(index), 'reader-note-underline',
      (target, from, to) => appendMarked(target, from, to, underlines.get(index), 'reader-underline', appendSearch))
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
  const chapter = book?.epub?.chapters[target.chapter]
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
  if (!book) return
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
  if (book?.pdf) {
    pdfView?.goTo(Math.max(1, Math.trunc(position.block) + 1))
    return
  }
  const { block, chapter } = position
  const marker = chapter !== undefined && chapterBlocks[chapter] === block ? chapterMarker(chapter) : undefined
  navigate(block, undefined, marker, trackMove)
}

function updateEpubScrollSpace() {
  if (book?.epub && content.clientHeight) {
    content.style.setProperty('--epub-scroll-space', content.clientHeight - 1 + 'px')
  }
}

new ResizeObserver(updateEpubScrollSpace).observe(content)

function resetSelectionMenu() {
  menuExcerpt = undefined
  freeNoteTarget = undefined
  selectionActions.hidePopover()
}

async function openBook(id: string, refresh = false) {
  if (!bookshelf.books.some(info => info.id === id)) return false
  const revision = ++openRevision
  if (book?.id === id && !refresh) return true
  const loaded = await loadBook(id)
  if (revision !== openRevision || !bookshelf.books.some(info => info.id === id)) return false
  if (!loaded) throw new Error('找不到文档')
  endSession()
  closeNoteEditor()
  if (book?.id !== loaded.id) endAiChat()
  searchRevision++
  closePdf()
  book = loaded
  returns.length = 0
  goBack.hidden = true
  selectedHistory = undefined
  prepareEpub(book)
  selectedNotes = undefined
  record = normalizeRecord(readLocal('record.' + id, null))
  rebuildUnderlines()
  if (readLast()?.id !== id) saveLast(id)
  resetSelectionMenu()
  renderedHit = undefined
  results.replaceChildren()
  element<HTMLInputElement>('query').value = ''
  element('title').textContent = book.epub?.title || book.name
  element('empty').hidden = true
  settingsPanel.hidden = searchPanel.hidden = notebookPanel.hidden = content.hidden = Boolean(book.pdf)
  if (book.pdf) {
    settingsPanel.open = searchPanel.open = notebookPanel.open = false
    readingBlocks.reset()
    paintMarginNotes()
    paintProgress()
    pdfView = new PdfView(pdfHost, book.pdf, book.name, Math.max(1, Math.trunc(record.position.block) + 1),
      checkpoint, readingActivity, showError)
  } else {
    const markdown = /\.m(?:d|arkdown)$/i.test(book.name)
    readingBlocks.reset(loaded.blocks.length, index => renderBlock(loaded.blocks[index].text, index, markdown,
      renderedHit?.block === index ? renderedHit : undefined), record.notes.some(note => note.free))
    paintMarginNotes()
    updateEpubScrollSpace()
    restorePosition(record.position, false)
  }
  paintSidebar()
  bookshelf.showOpenedBook(id, refresh)
  if (onComputer || readerPlatform.android) {
    const hidden = element('local-layout').hidden
    const opening = openingRecordView = {
      id, position: hidden ? record.position : currentPosition(), pending: true, moved: false, needsRestore: hidden,
    }
    void syncRecord(id, true).catch(() => {}).finally(() => { opening.pending = false })
  }
  return true
}

function closePdf() {
  pdfView?.close()
  pdfView = undefined
  pdfHost.hidden = true
}

function showError(error: unknown) {
  status.textContent = error instanceof Error ? error.message : String(error)
}

element<HTMLFormElement>('search-form').onsubmit = async event => {
  event.preventDefault()
  if (!book) return
  const active = book
  const revision = ++searchRevision
  const query = element<HTMLInputElement>('query').value.trim()
  results.textContent = '正在搜索…'
  try {
    const blocks = searchDocumentId === active.id ? undefined : active.blocks
    searchDocumentId = active.id
    const hits = await processDocument<Hit[]>({ kind: 'search', text: query, documentId: active.id, blocks })
    if (book !== active || revision !== searchRevision) return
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

function rangePosition(node: Node, offset: number): Position | undefined {
  const parent = node instanceof Element ? node : node.parentElement
  const block = parent?.closest<HTMLElement>('[data-index]')
  if (!book || !block || block.parentElement !== content) return
  const index = Number(block.dataset.index)
  const prefix = document.createRange()
  prefix.selectNodeContents(block)
  prefix.setEnd(node, offset)
  return { block: index, offset: book.blocks[index].offset + Math.min(prefix.toString().length, book.blocks[index].text.length) }
}

function readSelection(): Excerpt | undefined {
  const selection = getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  const start = rangePosition(range.startContainer, range.startOffset)
  const end = rangePosition(range.endContainer, range.endOffset)
  const text = selection.toString().trim()
  if (start && end && text) return { start, end, text }
}

function rebuildUnderlines() {
  const marks = underlineMarks(record, book?.blocks ?? [])
  underlines = marks.underlines
  noteUnderlines = marks.notes
}

function renderExcerptBlocks({ start, end }: Excerpt) {
  const opened = book
  if (!opened) return
  const markdown = /\.m(?:d|arkdown)$/i.test(book.name)
  for (let index = start.block; index <= end.block && index < book.blocks.length; index++) {
    const hit = renderedHit?.block === index ? renderedHit : undefined
    readingBlocks.replace(index, () => renderBlock(opened.blocks[index].text, index, markdown, hit))
  }
}

function deleteNotes(ids: ReadonlySet<string>) {
  const previous = record
  if (!commitRecord(removeNotes(record, ids))) return false
  if (editingNoteId && ids.has(editingNoteId)) closeNoteEditor()
  rebuildUnderlines()
  for (const excerpt of redrawnExcerpts(previous, record)) renderExcerptBlocks(excerpt)
  paintMarginNotes()
  return true
}

document.addEventListener('keydown', event => {
  if (!book || element('local-layout').hidden || event.defaultPrevented || event.isComposing ||
      !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.key.toLowerCase() !== 'z') return
  const target = event.target
  if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return
  const item = lastUnderline(record)
  if (!item) return
  event.preventDefault()
  if (event.repeat) return
  if (deleteNotes(new Set([item.id]))) {
    paintNotes()
    status.textContent = '已撤销画线。'
  }
})

function createNote(fields: Omit<Note, 'id' | 'updated'>) {
  const item: Note = { ...fields, id: crypto.randomUUID(), updated: new Date().toISOString() }
  const previous = record
  if (!commitRecord(addNote(record, item))) return false
  rebuildUnderlines()
  for (const excerpt of redrawnExcerpts(previous, record)) renderExcerptBlocks(excerpt)
  paintSidebar()
  paintMarginNotes()
  return true
}

function positionSelectionActions() {
  if (!selectionActions.matches(':popover-open')) return
  const viewport = content.getBoundingClientRect()
  const top = Math.max(0, viewport.top)
  const bottom = Math.min(innerHeight, viewport.bottom)
  const free = freeNoteTarget?.free
  const point = free && new DOMRect(viewport.left + free.x * content.clientWidth,
    viewport.top + free.y - content.scrollTop, 1, 1)
  const visible = (point ? [point] : Array.from(menuRange?.getClientRects() ?? []))
    .filter(rect => rect.width && rect.bottom > top && rect.top < bottom)
  if (!visible.length) {
    selectionActions.hidePopover()
    return
  }
  const first = visible[0]
  const { offsetWidth: width, offsetHeight: height } = selectionActions
  const below = first.top < height + 18
  // Inline formatting can produce several rectangles on the same visual line.
  const line = visible.filter(rect => rect.top < first.bottom && rect.bottom > first.top)
  const start = Math.min(...line.map(rect => rect.left))
  const end = Math.max(...line.map(rect => rect.right))
  const x = (Math.max(0, viewport.left, start) + Math.min(innerWidth, viewport.right, end)) / 2
  const y = below ? Math.max(...line.map(rect => rect.bottom)) + 10 :
    Math.min(...line.map(rect => rect.top)) - height - 10
  const left = Math.max(8, Math.min(x - width / 2, innerWidth - width - 8))
  selectionActions.toggleAttribute('data-below', below)
  selectionActions.style.left = left + 'px'
  selectionActions.style.top = Math.max(8, Math.min(y, innerHeight - height - 8)) + 'px'
  selectionActions.style.setProperty('--selection-tip', Math.max(16, Math.min(x - left, width - 16)) + 'px')
}

window.addEventListener('scroll', positionSelectionActions, { capture: true, passive: true })
window.addEventListener('resize', positionSelectionActions)
selectionActions.addEventListener('toggle', () => {
  if (!selectionActions.matches(':popover-open')) {
    menuRange = undefined
    freeNoteTarget = undefined
  }
})

function containsPoint(rect: DOMRect, x: number, y: number) {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
}

function pointsAtText(x: number, y: number) {
  const caret = document.caretPositionFromPoint?.(x, y)
  const fallback = caret ? null : document.caretRangeFromPoint?.(x, y)
  const node = caret?.offsetNode ?? fallback?.startContainer
  const position = caret?.offset ?? fallback?.startOffset
  if (!(node instanceof Text) || position === undefined || !content.contains(node)) return false
  const range = document.createRange()
  for (const offset of [position - 1, position]) {
    if (offset < 0 || offset >= node.length || !node.data[offset].trim()) continue
    range.setStart(node, offset)
    range.setEnd(node, offset + 1)
    if (Array.from(range.getClientRects()).some(rect => containsPoint(rect, x, y))) return true
  }
  return false
}

function openSelectionMenu(x: number, y: number, button: number) {
  if (!book) return false
  const selected = readSelection()
  const range = selected && getSelection()?.getRangeAt(0)
  const onSelection = range && (button !== 2 ||
    Array.from(range.getClientRects()).some(rect => containsPoint(rect, x, y)))
  const target = document.elementFromPoint(x, y)
  if (!onSelection && (button !== 2 || pointsAtText(x, y) || target?.closest('img, a, button'))) return false
  menuExcerpt = onSelection ? selected : undefined
  menuRange = onSelection ? range.cloneRange() : undefined
  const viewport = content.getBoundingClientRect()
  freeNoteTarget = onSelection ? undefined : {
    at: currentPosition(),
    free: { x: (x - viewport.left) / content.clientWidth, y: y - viewport.top + content.scrollTop },
  }
  freeNoteAction.hidden = !!onSelection
  element('selection-note').hidden = element('selection-underline').hidden = !onSelection
  element('selection-remove-underline').hidden = !onSelection || !underlinesIn(record, selected).length
  element('selection-ask').hidden = element('selection-translate').hidden = !onComputer || !onSelection
  selectionActions.showPopover()
  positionSelectionActions()
  selectionActions.querySelector<HTMLButtonElement>('button:not([hidden])')?.focus({ preventScroll: true })
  return true
}

const touch = matchMedia('(pointer: coarse)').matches
let selectionTimer: ReturnType<typeof setTimeout> | undefined

// Touch screens: long press selects text natively, so show the menu once the selection settles.
// Closing is left to the popover's light dismiss, so a tap on a menu button never loses the menu first.
if (touch) document.addEventListener('selectionchange', () => {
  clearTimeout(selectionTimer)
  selectionTimer = setTimeout(() => {
    const selection = getSelection()
    if (!selection || selection.isCollapsed || !content.contains(selection.anchorNode)) return
    const rects = selection.getRangeAt(0).getClientRects()
    const last = rects[rects.length - 1]
    if (last) openSelectionMenu(last.right - 1, last.bottom - 1, 2)
  }, 500)
})

content.addEventListener('contextmenu', event => {
  if (touch) return
  if (openSelectionMenu(event.clientX, event.clientY, event.button)) event.preventDefault()
})

freeNoteAction.onclick = () => {
  const target = freeNoteTarget
  if (!book || !target?.free) return
  selectionActions.hidePopover()
  // A free note stores an absolute document coordinate.
  const before = content.scrollTop
  readingBlocks.finish()
  target.free = { ...target.free, y: target.free.y + content.scrollTop - before }
  openNoteEditor(target)
}

element('selection-note').onclick = () => {
  if (!book || !menuExcerpt || !menuRange) return
  selectionActions.hidePopover()
  openNoteEditor({ at: menuExcerpt.start, excerpt: menuExcerpt })
}

function openNoteEditor(draft: NonNullable<typeof noteDraft>, note?: Note) {
  if (!noteDraft) {
    const before = draft.free ? undefined : marginNoteLineTop(draft.at)
    noteDraft = draft
    editingNoteId = note?.id
    noteEditorText.value = note?.text ?? ''
    noteEditorDelete.hidden = !note
    element('note-editor-label').textContent = draft.free ? '自由便签' : note ? '编辑笔记' : '做笔记'
    noteEditor.toggleAttribute('data-free', !!draft.free)
    noteEditor.hidden = false
    layoutMarginNotes()
    if (before !== undefined) content.scrollTop += marginNoteLineTop(draft.at) - before
    else if (draft.free) {
      const bottom = draft.free.y + noteEditor.offsetHeight + noteEditorActions.offsetHeight
      content.scrollTop = Math.max(content.scrollTop, bottom - content.clientHeight)
    }
    scrollMarginNotes()
  }
  noteEditorText.focus({ preventScroll: true })
}

function marginNoteLineTop({ block, offset }: Position) {
  const paragraph = readingBlocks.block(block)
  const source = book?.blocks[block]
  if (!paragraph || !source) return readingBlocks.bounds(block)?.top ?? content.getBoundingClientRect().top
  let remaining = Math.max(0, offset - source.offset)
  const text = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT)
  for (let node = text.nextNode() as Text | null; node; node = text.nextNode() as Text | null) {
    if (remaining >= node.length) {
      remaining -= node.length
      continue
    }
    const line = document.createRange()
    line.setStart(node, remaining)
    line.setEnd(node, remaining + 1)
    return line.getBoundingClientRect().top
  }
  return paragraph.getBoundingClientRect().top
}

function paintMarginNotes() {
  for (const { card } of savedMarginNotes) {
    marginNoteResize.unobserve(card)
    card.remove()
  }
  savedMarginNotes = []
  if (book && !book.pdf) {
    for (const note of record.notes) {
      if (!note.text || (!note.free && (!note.excerpt || !book.blocks[note.excerpt.start.block]))) continue
      const card = document.createElement('button')
      card.type = 'button'
      card.className = 'margin-note'
      if (note.free) {
        const text = document.createElement('span')
        text.className = 'free-note-text'
        text.textContent = note.text
        card.append(text)
      } else card.textContent = note.text
      card.toggleAttribute('data-free', !!note.free)
      const saved = { card, note }
      card.onclick = () => openNoteEditor({ at: saved.note.at, excerpt: saved.note.excerpt, free: saved.note.free }, saved.note)
      if (note.free) {
        enableFreeNoteDrag(saved)
        enableFreeNoteResize(card, size => updateFreeNote(saved, { ...saved.note.free!, ...size }, saved.note.at))
      }
      marginNoteTrack.append(card)
      marginNoteResize.observe(card)
      savedMarginNotes.push(saved)
    }
  }
  layoutMarginNotes()
}

function enableFreeNoteDrag(saved: typeof savedMarginNotes[number]) {
  const { card } = saved
  let moved = false
  const edit = card.onclick
  card.onclick = event => {
    if (!moved || event.detail === 0) edit?.call(card, event)
    moved = false
  }
  enableNoteDrag(card, card, position => {
    const at = currentPosition(content.getBoundingClientRect().top + position.y - content.scrollTop)
    updateFreeNote(saved, { ...saved.note.free, ...position }, at)
  }, didMove => { moved = didMove })
}

// The card stays; it moves on to the note's new version.
function updateFreeNote(saved: typeof savedMarginNotes[number], free: FreeNotePosition, at: Position) {
  const { id } = saved.note
  if (commitRecord(editNote(record, id, { at, free }, new Date().toISOString()))) {
    saved.note = record.notes.find(item => item.id === id)!
    paintNotes()
  }
  layoutMarginNotes()
}

function enableFreeNoteResize(card: HTMLElement, onResize: (size: { width: number; height: number }) => void) {
  const handle = document.createElement('span')
  handle.className = 'free-note-resize'
  handle.title = '拖动调整便签大小'
  handle.setAttribute('aria-hidden', 'true')
  card.append(handle)
  let start: { id: number; x: number; y: number; width: number; height: number; minHeight: number } | undefined
  handle.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    start = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      width: card.offsetWidth, height: card.offsetHeight,
      minHeight: parseFloat(getComputedStyle(card).minHeight) || 64,
    }
    handle.setPointerCapture(event.pointerId)
  }
  handle.onclick = event => event.stopPropagation()
  function sizeAt(event: PointerEvent) {
    if (start?.id !== event.pointerId) return
    return {
      width: Math.min(content.clientWidth, Math.max(144, start.width + event.clientX - start.x)),
      height: Math.min(content.clientHeight, Math.max(start.minHeight, start.height + event.clientY - start.y)),
    }
  }
  function clearPreview() {
    start = undefined
    card.style.removeProperty('--resize-width')
    card.style.removeProperty('--resize-height')
  }
  handle.onpointermove = event => {
    const size = sizeAt(event)
    if (!size) return
    card.style.setProperty('--resize-width', size.width + 'px')
    card.style.setProperty('--resize-height', size.height + 'px')
  }
  handle.onpointerup = event => {
    if (start?.id !== event.pointerId) return
    const size = event.clientX !== start.x || event.clientY !== start.y ? sizeAt(event) : undefined
    clearPreview()
    if (size) onResize(size)
  }
  handle.onlostpointercapture = event => {
    if (start?.id === event.pointerId) clearPreview()
  }
}

function enableNoteDrag(
  card: HTMLElement,
  handle: HTMLElement,
  onDrop: (position: FreeNotePosition) => void,
  onMove?: (moved: boolean) => void,
) {
  let drag: { id: number; x: number; y: number; left: number; top: number; scroll: number } | undefined
  let moved = false
  handle.onpointerdown = event => {
    if (!card.hasAttribute('data-free') || !event.isPrimary || event.button !== 0) return
    const rect = card.getBoundingClientRect()
    const viewport = content.getBoundingClientRect()
    drag = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      left: rect.left - viewport.left, top: rect.top - viewport.top + content.scrollTop,
      scroll: content.scrollTop,
    }
    moved = false
    onMove?.(false)
    handle.setPointerCapture(event.pointerId)
    window.addEventListener('wheel', scrollWhileDragging, { capture: true, passive: false })
  }
  function move(dx: number, dy: number, force = false) {
    if (!drag || (!moved && !force && Math.hypot(dx, dy) < 5)) return
    if (!moved) onMove?.(true)
    moved = true
    const x = Math.max(0, Math.min(drag.left + dx, content.clientWidth - card.offsetWidth))
    const y = Math.max(0, Math.min(drag.top + dy + content.scrollTop - drag.scroll, content.scrollHeight))
    card.style.translate = `${x - drag.left}px ${y - drag.top}px`
    card.setAttribute('data-dragging', '')
    return { x: x / content.clientWidth, y }
  }
  function movePointer(event: PointerEvent) {
    if (drag?.id === event.pointerId) return move(event.clientX - drag.x, event.clientY - drag.y)
  }
  function scrollWhileDragging(event: WheelEvent) {
    if (!drag || event.ctrlKey) return
    const mode = event.deltaMode
    if (!event.deltaY) return
    const scale = mode === 2 ? content.clientHeight
      : mode === 1 ? parseFloat(getComputedStyle(content).lineHeight) || 16 : 1
    event.preventDefault()
    const before = content.scrollTop
    content.scrollTop += event.deltaY * scale
    if (content.scrollTop !== before) {
      scrollMarginNotes()
      move(event.clientX - drag.x, event.clientY - drag.y, true)
    }
  }
  function clearDrag() {
    drag = undefined
    window.removeEventListener('wheel', scrollWhileDragging, true)
    card.style.translate = ''
    card.removeAttribute('data-dragging')
  }
  handle.onpointermove = movePointer
  handle.onpointerup = event => {
    if (drag?.id !== event.pointerId) return
    const position = movePointer(event)
    clearDrag()
    if (position) onDrop(position)
  }
  handle.onlostpointercapture = event => {
    if (drag?.id === event.pointerId) clearDrag()
  }
}

enableNoteDrag(noteEditor, element('note-editor-label'), position => {
  if (!noteDraft?.free) return
  noteDraft.at = currentPosition(content.getBoundingClientRect().top + position.y - content.scrollTop)
  noteDraft.free = { ...noteDraft.free, ...position }
  layoutMarginNotes()
})
enableFreeNoteResize(noteEditor, size => {
  if (!noteDraft?.free) return
  noteDraft.free = { ...noteDraft.free, ...size }
  layoutMarginNotes()
})

function scrollMarginNotes() {
  if (!marginNotes.hidden) marginNoteTrack.style.transform = `translateY(${-content.scrollTop}px)`
}

function layoutMarginNotes() {
  const cards: { card: HTMLElement; at: Position; free?: FreeNotePosition }[] = savedMarginNotes.map(({ card, note }) => {
    card.hidden = note.id === editingNoteId
    if (card.hidden && noteDraft) {
      return { card: noteEditor, at: noteDraft.excerpt?.start ?? noteDraft.at, free: noteDraft.free }
    }
    return { card, at: note.excerpt?.start ?? note.at, free: note.free }
  })
  if (noteDraft && !editingNoteId) cards.push({ card: noteEditor, at: noteDraft.at, free: noteDraft.free })
  marginNotes.hidden = !cards.length
  marginNotes.toggleAttribute('data-margin', cards.some(({ free }) => !free))
  if (marginNotes.hidden || !content.clientHeight) return
  for (const { card, free } of cards) {
    card.style.setProperty('--free-width', free?.width ? free.width + 'px' : '')
    card.style.setProperty('--free-height', free?.height ? free.height + 'px' : '')
  }
  const scrollOrigin = content.getBoundingClientRect().top - content.scrollTop
  const positions = cards.map(({ card, at, free }) => ({
    card, free, top: free?.y ?? marginNoteLineTop(at) - scrollOrigin, height: card.offsetHeight,
    x: free ? Math.max(0, Math.min(free.x * content.clientWidth, content.clientWidth - card.offsetWidth)) : 0,
  })).sort((a, b) => a.top - b.top)
  let nextTop = 0
  let notesEnd = 0
  for (const { card, free, x, top, height } of positions) {
    const y = free ? top : Math.max(top, nextTop)
    card.style.transform = `translate(${x}px, ${y}px)`
    if (!free) nextTop = y + height + 8
    const actionsHeight = free && card === noteEditor ? noteEditorActions.offsetHeight : 0
    notesEnd = Math.max(notesEnd, y + height + actionsHeight + 8)
  }
  const textEnd = (content.lastElementChild?.getBoundingClientRect().bottom ?? scrollOrigin) - scrollOrigin
  const epubTail = book?.epub ? parseFloat(getComputedStyle(content, '::after').height) || 0 : 0
  content.style.setProperty('--margin-note-tail', Math.max(0, notesEnd - textEnd - epubTail) + 'px')
  scrollMarginNotes()
}

function closeNoteEditor() {
  if (!noteDraft) return
  const { at, free } = noteDraft
  const before = free ? undefined : marginNoteLineTop(at)
  noteDraft = undefined
  editingNoteId = undefined
  noteEditor.hidden = true
  noteEditorText.value = ''
  layoutMarginNotes()
  if (before !== undefined) content.scrollTop += marginNoteLineTop(at) - before
  scrollMarginNotes()
}

content.addEventListener('scroll', scrollMarginNotes, { passive: true })

// A thumb beside the text column; the native scrollbar sits at the window edge, far from the words.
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
const marginNoteResize = new ResizeObserver(layoutMarginNotes)
marginNoteResize.observe(noteEditor)
marginNoteResize.observe(noteEditorActions)
marginNoteResize.observe(content)
new MutationObserver(layoutMarginNotes).observe(content, { childList: true })
element('note-editor-cancel').onclick = () => {
  closeNoteEditor()
  content.focus({ preventScroll: true })
}
content.addEventListener('pointerdown', event => {
  if (event.isPrimary && event.button === 0 && event.target === content && noteDraft?.free) {
    closeNoteEditor()
  }
})
noteEditor.onkeydown = event => {
  if (event.key !== 'Escape' || event.isComposing) return
  event.preventDefault()
  closeNoteEditor()
  content.focus({ preventScroll: true })
}
noteEditor.onsubmit = event => {
  event.preventDefault()
  if (!book || !noteDraft) return
  const text = noteEditorText.value.trim()
  if (!text) return
  const id = editingNoteId
  if (id) {
    const fields = noteDraft.free ? { text, at: noteDraft.at, free: noteDraft.free } : { text }
    if (!commitRecord(editNote(record, id, fields, new Date().toISOString()))) return
    paintNotes()
    paintMarginNotes()
  } else if (!createNote({ ...noteDraft, text })) return
  closeNoteEditor()
  const focusTarget = savedMarginNotes.find(item => item.note.id === id)?.card ?? content
  focusTarget.focus({ preventScroll: true })
}
noteEditorDelete.onclick = () => {
  const id = editingNoteId
  if (!id || !window.confirm('删除这条笔记？') || !deleteNotes(new Set([id]))) return
  paintNotes()
  content.focus({ preventScroll: true })
}

element('selection-remove-underline').onclick = () => {
  const selected = menuExcerpt
  if (!book || !selected || !deleteNotes(new Set(underlinesIn(record, selected).map(item => item.id)))) return
  paintNotes()
  selectionActions.hidePopover()
}

element('selection-underline').onclick = () => {
  const selected = menuExcerpt
  if (!book || !selected) return
  if (!createNote({ text: '', at: selected.start, excerpt: selected, underline: true })) return
  selectionActions.hidePopover()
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

content.onscroll = () => {
  if (book?.pdf || readingBlocks.consumeCompensatedScroll()) return
  readingBlocks.showViewport()
  readingActivity()
}

function resizeFont(delta: number) {
  const position = book ? currentPosition() : origin
  fontSize = Math.min(36, Math.max(14, fontSize + delta))
  content.style.setProperty('--reading-size', fontSize + 'px')
  if (delta) saveLocal('fontSize', fontSize)
  if (book) restorePosition(position)
  layoutMarginNotes()
}

element('smaller').onclick = () => resizeFont(-2)
element('larger').onclick = () => resizeFont(2)

const sidebarWidth = readLocal('sidebarWidth', readLocal('local-layout.library-width',
  readLocal('weread-layout.library-width', readLocal('notebook.notebook-width', 0))))
if (Number.isFinite(sidebarWidth) && sidebarWidth > 0) {
  document.body.style.setProperty('--shared-sidebar-width', sidebarWidth + 'px')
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
    if (book) clearTimeout(syncTimers.get(book.id))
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
const readerHeader = element('reader-header')
const readerControls = element('reader-controls')
const headerControls = Array.from(readerControls.children) as HTMLElement[]
const savedOrder = readLocal<unknown>('headerOrder', [])
if (Array.isArray(savedOrder)) {
  const savedControls = new Set(savedOrder.map(id => headerControls.find(control => control.id === id)))
  for (const control of new Set([...savedControls, ...headerControls])) {
    if (control) readerControls.append(control)
  }
}

function moveHeaderControl(control: HTMLElement, target: HTMLElement, after: boolean) {
  const focused = document.activeElement
  if (after) target.after(control)
  else target.before(control)
  if (focused instanceof HTMLElement && control.contains(focused)) focused.focus({ preventScroll: true })
  saveLocal('headerOrder', Array.from(readerControls.children, item => item.id))
}

const headerHandles = new Map(headerControls.map(control =>
  [control.querySelector<HTMLElement>(':scope > summary') ?? control, control]))
let suppressHeaderClick = false
window.addEventListener('pointerdown', () => { suppressHeaderClick = false }, { capture: true })
window.addEventListener('click', event => {
  if (!suppressHeaderClick || event.detail === 0) return
  suppressHeaderClick = false
  event.preventDefault()
  event.stopImmediatePropagation()
}, { capture: true })

for (const [handle, control] of headerHandles) {
  handle.addEventListener('keydown', event => {
    if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    const visible = Array.from(readerControls.children).filter(item => item.getClientRects().length)
    const target = visible[visible.indexOf(control) + (event.key === 'ArrowLeft' ? -1 : 1)]
    if (target instanceof HTMLElement) moveHeaderControl(control, target, event.key === 'ArrowRight')
  })

  handle.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return
    const listeners = new AbortController()
    const options = { signal: listeners.signal }
    let dragging = false
    let targetHandle: HTMLElement | null = null
    let after = false

    function finish() {
      listeners.abort()
      handle.classList.remove('reordering')
      targetHandle?.removeAttribute('data-reorder-target')
    }

    function updateTarget(pointer: PointerEvent) {
      targetHandle?.removeAttribute('data-reorder-target')
      targetHandle = null
      const { clientX: x, clientY: y } = pointer
      let closest = Infinity
      for (const candidate of headerHandles.keys()) {
        const { width, left, right, top, bottom } = candidate.getBoundingClientRect()
        if (!width || y < top || y > bottom) continue
        const distance = Math.min(Math.abs(x - left), Math.abs(x - right))
        if (distance >= closest) continue
        closest = distance
        targetHandle = candidate
        after = x >= (left + right) / 2
      }
      targetHandle?.setAttribute('data-reorder-target', after ? 'after' : 'before')
    }

    window.addEventListener('pointermove', move => {
      if (move.pointerId !== event.pointerId) return
      // Touchpad clicks can be held a while, so only movement starts a drag.
      if (!dragging && Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY) >= 5) {
        dragging = true
        suppressHeaderClick = true
        handle.classList.add('reordering')
        handle.setPointerCapture(event.pointerId)
      }
      if (dragging) updateTarget(move)
    }, options)
    window.addEventListener('pointerup', up => {
      if (up.pointerId !== event.pointerId) return
      if (dragging) updateTarget(up)
      const target = targetHandle && headerHandles.get(targetHandle)
      finish()
      if (target && target !== control) moveHeaderControl(control, target, after)
    }, options)
    window.addEventListener('pointercancel', cancel => {
      if (cancel.pointerId === event.pointerId) finish()
    }, options)
    window.addEventListener('blur', finish, options)
    handle.addEventListener('lostpointercapture', lost => {
      if (dragging && lost.pointerId === event.pointerId) finish()
    }, options)
    handle.addEventListener('contextmenu', menu => {
      if (menu.button === 0 || dragging) menu.preventDefault()
    }, options)
  })
}

const panelSizeStorage = {
  read: (key: string) => readLocal(key, 0),
  write: saveLocal,
}
for (const sidebar of readerHeader.querySelectorAll<HTMLElement>('.reading-sidebar')) {
  enablePanelResize(sidebar.querySelector('.reading-sidebar-width'), sidebar, readerHeader, [],
    () => ({ property: '--shared-sidebar-width', vertical: false, direction: 1 }), panelSizeStorage)
  enablePanelResize(sidebar.querySelector('.reading-sidebar-height'), sidebar, readerHeader, ['--notebook-height'],
    () => ({ property: '--notebook-height', vertical: true, direction: 1 }), panelSizeStorage, notebookPanel.id)
}

theme.onchange = () => {
  document.documentElement.dataset.theme = theme.value
  saveLocal('theme', theme.value)
}

lineSpacing.onchange = () => {
  const position = book ? currentPosition() : origin
  content.style.setProperty('--reading-line-height', lineSpacing.value)
  saveLocal('lineSpacing', lineSpacing.value)
  if (book) restorePosition(position)
  layoutMarginNotes()
}
let appliedFont = readingFont.value
const localFontStack = (family: string) => '"' + family.replace(/["\\]/g, '') + '", var(--serif)'
type LocalFont = { family: string; label: string }
function addLocalFonts(fonts: LocalFont[]) {
  let group = readingFont.querySelector('optgroup')
  if (!group) {
    group = document.createElement('optgroup')
    group.label = '本机字体'
    readingFont.append(group)
  }
  group.replaceChildren(...fonts.map(font => new Option(font.label, localFontStack(font.family))))
}
async function queryFonts(): Promise<LocalFont[]> {
  try {
    const response = await fetch('/api/fonts')
    if (response.ok) return (await response.json()).fonts
  } catch {}
  // Fallback when the server cannot list fonts (no fontconfig): Chrome and Edge only.
  const query = (window as Window & { queryLocalFonts?: () => Promise<{ family: string }[]> }).queryLocalFonts
  if (!query) return []
  return [...new Set((await query()).map(font => font.family))].map(family => ({ family, label: family }))
}
async function loadLocalFonts() {
  try {
    const fonts = (await queryFonts()).sort((left, right) => left.label.localeCompare(right.label, 'zh'))
    if (!fonts.length) throw new Error('empty')
    readingFont.querySelector('option[value="local"]')?.remove()
    addLocalFonts(fonts)
    readingFont.value = appliedFont
    try { readingFont.showPicker() } catch {}
  } catch {
    status.textContent = '没能读取本机字体。'
  }
}
readingFont.onchange = () => {
  if (readingFont.value === 'local') {
    readingFont.value = appliedFont
    void loadLocalFonts()
    return
  }
  const position = book ? currentPosition() : origin
  appliedFont = readingFont.value
  document.documentElement.style.setProperty('--reading-font', readingFont.value)
  saveLocal('readingFont', readingFont.value)
  if (book) restorePosition(position)
  layoutMarginNotes()
}
readingWidth.onchange = () => {
  const position = book ? currentPosition() : origin
  content.style.setProperty('--reading-width', readingWidth.value)
  saveLocal('readingWidth', readingWidth.value)
  if (book) restorePosition(position)
  layoutMarginNotes()
}
underlineColor.oninput = () => {
  content.style.setProperty('--reader-underline-color', underlineColor.value)
}
underlineColor.onchange = () => {
  content.style.setProperty('--reader-underline-color', underlineColor.value)
  saveLocal('underlineColor', underlineColor.value)
}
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
  else if (readerPlatform.android && book) void syncRecord(book.id, true).catch(() => {})
})

// Back at the computer: pick up what the phone read meanwhile, before a scroll here stamps an old position as new.
async function catchUp(id: string) {
  const before = record.positionAt
  const revision = openRevision
  await syncRecord(id)
  await syncLast()
  // The user opened another book meanwhile; their choice wins.
  if (revision !== openRevision) return
  const last = readLast()
  if (last && last.id !== book?.id) await openBook(last.id)
  else if (book?.id === id && record.positionAt !== before) restorePosition(record.position)
}

const aiSettings = element<HTMLDetailsElement>('ai-settings')
const aiSettingsForm = element<HTMLFormElement>('ai-settings-form')
const aiSettingsStatus = element('ai-settings-status')
const aiProvider = element<HTMLSelectElement>('ai-provider')
const aiApiFields = element('ai-api-fields')
const aiCodexHelp = element('ai-codex-help')
const aiCodexModel = element<HTMLSelectElement>('ai-codex-model')
const aiCodexEffort = element<HTMLSelectElement>('ai-codex-effort')
const aiCodexModelStatus = element('ai-codex-model-status')
let codexModels: { id: string, name: string, efforts: string[] }[] | undefined
let codexModelsLoading = false
const aiUrl = element<HTMLInputElement>('ai-url')
const aiKey = element<HTMLInputElement>('ai-key')
const aiModel = element<HTMLInputElement>('ai-model')
const aiPromptAsk = element<HTMLTextAreaElement>('ai-prompt-ask')
const aiPromptTranslate = element<HTMLTextAreaElement>('ai-prompt-translate')
const aiTemplateAsk = element<HTMLTextAreaElement>('ai-template-ask')
const aiTemplateTranslate = element<HTMLTextAreaElement>('ai-template-translate')
let aiConfigured = false

async function aiRequest(path: string, init?: RequestInit) {
  const response = await fetch('/api/ai/' + path, init)
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || 'AI 请求失败。')
  return response
}

function updateAiProvider() {
  const useCodex = aiProvider.value === 'codex'
  aiApiFields.hidden = useCodex
  aiCodexHelp.hidden = !useCodex
  aiUrl.disabled = useCodex
  if (useCodex && aiSettings.open) {
    void loadCodexModels()
    void refreshCodexLoginButton()
  }
}

aiProvider.onchange = updateAiProvider
aiSettings.addEventListener('toggle', updateAiProvider)

function showCodexEfforts(effort = '') {
  const model = codexModels?.find(model => model.id === aiCodexModel.value)
  const efforts = model?.efforts ?? (aiCodexModel.value && effort ? [effort] : [])
  aiCodexEffort.replaceChildren(new Option('模型默认', ''), ...efforts.map(value => new Option(value, value)))
  aiCodexEffort.value = efforts.includes(effort) ? effort : ''
  aiCodexEffort.disabled = !efforts.length
}

function showCodexModel(model: string, effort: string) {
  const options = (codexModels ?? []).map(item => new Option(item.name, item.id))
  if (model && !options.some(option => option.value === model)) options.push(new Option(model + '（已保存）', model))
  aiCodexModel.replaceChildren(new Option('自动选择', ''), ...options)
  aiCodexModel.value = model
  showCodexEfforts(effort)
}

let codexSelectionSave = Promise.resolve()

function saveCodexSelection() {
  const body = JSON.stringify({ codexModel: aiCodexModel.value, codexEffort: aiCodexEffort.value })
  aiSettingsStatus.textContent = '正在保存 Codex 选择…'
  const pending = codexSelectionSave.then(async () => {
    try {
      await aiRequest('settings', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body, keepalive: true,
      })
      if (codexSelectionSave === pending) aiSettingsStatus.textContent = '已保存。'
    } catch (error) {
      if (codexSelectionSave === pending) aiSettingsStatus.textContent = error instanceof Error ? error.message : String(error)
    }
  })
  codexSelectionSave = pending
}

aiCodexModel.onchange = () => {
  showCodexEfforts()
  saveCodexSelection()
}
aiCodexEffort.onchange = saveCodexSelection

async function loadCodexModels() {
  if (codexModels || codexModelsLoading) return
  codexModelsLoading = true
  aiCodexModelStatus.hidden = false
  aiCodexModelStatus.textContent = '正在加载 Codex 模型…'
  try {
    const response = await fetch('/api/ai/codex-models', { cache: 'no-store' })
    if (response.status === 404) throw new Error('请重启 Reader 服务并刷新页面，以加载 Codex 模型列表。')
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || '无法读取 Codex 模型列表。')
    codexModels = result
    showCodexModel(aiCodexModel.value, aiCodexEffort.value)
    aiCodexModelStatus.hidden = true
  } catch (error) {
    aiCodexModelStatus.textContent = error instanceof Error ? error.message : String(error)
  } finally {
    codexModelsLoading = false
  }
}

const codexLoginButton = element<HTMLButtonElement>('ai-codex-login')
const codexVerifyLink = element<HTMLAnchorElement>('ai-codex-verify')
const codexLoginStatus = element('ai-codex-login-status')

async function refreshCodexLoginButton() {
  if (codexLoginButton.disabled) return
  codexLoginButton.disabled = true
  try {
    const { signedIn } = await (await aiRequest('codex-status', { cache: 'no-store' })).json()
    codexLoginButton.textContent = signedIn ? '切换账号' : '登录 ChatGPT'
  } catch {
    // The sign-in action remains available if the status check fails.
  } finally {
    codexLoginButton.disabled = false
  }
}

codexLoginButton.onclick = async () => {
  codexLoginButton.disabled = true
  codexVerifyLink.hidden = true
  codexLoginStatus.textContent = '正在请求设备授权…'
  try {
    let state = await (await aiRequest('codex-login', { method: 'POST' })).json()
    while (state.status === 'pending') {
      if (state.code && state.url) {
        codexVerifyLink.href = state.url
        codexVerifyLink.hidden = false
        codexLoginStatus.textContent = '请打开授权页面并输入一次性代码 ' + state.code
      }
      await new Promise(resolve => setTimeout(resolve, 2000))
      state = await (await aiRequest('codex-login', { cache: 'no-store' })).json()
    }
    if (state.status !== 'complete') throw new Error(state.error || '设备授权已结束，请重试。')
    codexLoginButton.textContent = '切换账号'
    codexLoginStatus.textContent = ''
  } catch (error) {
    codexLoginStatus.textContent = error instanceof Error ? error.message : String(error)
  } finally {
    codexVerifyLink.hidden = true
    codexLoginButton.disabled = false
  }
}

function showAiSettings(settings: { provider?: string, url: string, model: string, codexModel?: string, codexEffort?: string, prompts: { ask: string, translate: string }, templates: { ask: string, translate: string }, configured: boolean, hasKey: boolean }) {
  aiProvider.value = settings.provider ?? 'api'
  updateAiProvider()
  aiUrl.value = settings.url
  aiModel.value = settings.model
  showCodexModel(settings.codexModel ?? '', settings.codexEffort ?? '')
  aiPromptAsk.value = settings.prompts.ask
  aiPromptTranslate.value = settings.prompts.translate
  aiTemplateAsk.value = settings.templates.ask
  aiTemplateTranslate.value = settings.templates.translate
  aiKey.value = ''
  aiKey.placeholder = settings.hasKey ? '已保存' : ''
  aiConfigured = settings.configured
}

function openAiSettings(message: string) {
  settingsPanel.open = aiSettings.open = true
  aiSettingsStatus.textContent = message
  const input = aiProvider.value === 'codex' ? aiCodexModel : aiUrl.value ? aiModel : aiUrl
  input.focus()
}

element('ai-openrouter').onclick = () => {
  aiUrl.value = 'https://openrouter.ai/api/v1'
  aiModel.value = 'openrouter/free'
  aiSettingsStatus.textContent = '填上 OpenRouter 的密钥，再保存。'
  aiKey.focus()
}

aiSettingsForm.onsubmit = async event => {
  event.preventDefault()
  const save = aiSettingsForm.querySelector<HTMLButtonElement>('button[type="submit"]')!
  save.disabled = true
  aiCodexModel.disabled = true
  aiCodexEffort.disabled = true
  aiSettingsStatus.textContent = '正在保存…'
  try {
    await codexSelectionSave
    const response = await aiRequest('settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: aiProvider.value,
        url: aiUrl.value.trim(), key: aiKey.value.trim(), model: aiModel.value.trim(),
        codexModel: aiCodexModel.value, codexEffort: aiCodexEffort.value,
        prompts: { ask: aiPromptAsk.value, translate: aiPromptTranslate.value },
        templates: { ask: aiTemplateAsk.value, translate: aiTemplateTranslate.value },
      }),
    })
    showAiSettings(await response.json())
    aiSettingsStatus.textContent = '已保存。'
  } catch (error) {
    aiSettingsStatus.textContent = error instanceof Error ? error.message : String(error)
  } finally {
    save.disabled = false
    aiCodexModel.disabled = false
    showCodexEfforts(aiCodexEffort.value)
  }
}

type AiAction = 'ask' | 'translate'
type AiChat = {
  action: AiAction, excerpt: Excerpt, book: string, chapter: string,
  messages: { role: 'user' | 'assistant', content: string }[],
}
const aiChatPanel = element<HTMLDetailsElement>('ai-chat')
const aiChatMessages = element('ai-chat-messages')
const aiChatForm = element<HTMLFormElement>('ai-chat-form')
const aiChatInput = element<HTMLTextAreaElement>('ai-chat-input')
const aiChatSend = element<HTMLButtonElement>('ai-chat-send')
const aiChatSave = element<HTMLButtonElement>('ai-chat-save')
const aiChatStatus = element('ai-chat-status')
let aiChat: AiChat | undefined
let aiController: AbortController | undefined

function endAiChat() {
  aiController?.abort()
  aiChat = undefined
  aiChatMessages.replaceChildren()
  aiChatInput.value = aiChatStatus.textContent = ''
  aiChatSave.disabled = true
  aiChatPanel.open = false
  aiChatPanel.hidden = true
}

function startAiChat(action: AiAction) {
  const excerpt = menuExcerpt
  if (!book || !excerpt) return
  selectionActions.hidePopover()
  if (!aiConfigured) return openAiSettings('先填好 AI 地址和模型名。')
  if (aiChat && !confirm('结束当前对话？')) return
  endAiChat()
  aiChat = { action, excerpt, book: book.name.replace(/\.[^.]+$/, ''), chapter: noteGroup(excerpt.start), messages: [] }
  element('ai-chat-head').textContent = action === 'ask' ? '询问' : '翻译'
  element('ai-chat-excerpt').textContent = excerpt.text
  aiChatPanel.hidden = false
  aiChatPanel.open = true
  if (action === 'translate') void sendAi('')
  else aiChatInput.focus()
}

async function sendAi(content: string) {
  const chat = aiChat
  if (!chat || aiController) return
  const controller = aiController = new AbortController()
  chat.messages.push({ role: 'user', content })
  const asked = document.createElement('p')
  asked.className = 'ai-question'
  asked.textContent = content
  if (content) aiChatMessages.append(asked)
  const reply = document.createElement('div')
  reply.className = 'ai-reply'
  aiChatMessages.append(reply)
  aiChatInput.value = aiChatStatus.textContent = ''
  aiChatSend.textContent = '停止'
  let text = ''
  try {
    const response = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: chat.action, book: chat.book, chapter: chat.chapter, excerpt: chat.excerpt.text, messages: chat.messages }),
      signal: controller.signal,
    })
    if (!response.ok || !response.body) throw new Error((await response.json().catch(() => null))?.error || 'AI 请求失败。')
    await readAiReply(response.body, content => { text += content },
      () => reply.replaceChildren(renderMarkdown(text)))
    reply.replaceChildren(renderMarkdown(text))
  } catch (error) {
    if (!controller.signal.aborted) aiChatStatus.textContent = text ? '回答没有收完。' : error instanceof Error ? error.message : String(error)
  } finally {
    if (aiController === controller) {
      aiController = undefined
      aiChatSend.textContent = '发送'
    }
  }
  if (aiChat !== chat) return
  if (text) chat.messages.push({ role: 'assistant', content: text })
  else {
    // Drop the unanswered question so sending again does not repeat it.
    chat.messages.pop()
    asked.remove()
    reply.remove()
    aiChatInput.value = content
    if (!controller.signal.aborted) aiChatStatus.textContent ||= '没有收到回答。'
  }
}

aiChatForm.onsubmit = event => {
  event.preventDefault()
  if (aiController) return aiController.abort()
  const content = aiChatInput.value.trim()
  if (content) void sendAi(content)
  // A failed translation has no question to type, so 发送 on an empty box retries it.
  else if (aiChat?.action === 'translate' && !aiChat.messages.length) void sendAi('')
}

aiChatInput.onkeydown = event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
  event.preventDefault()
  aiChatForm.requestSubmit()
}

document.addEventListener('selectionchange', () => {
  const selection = getSelection()
  const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : undefined
  const container = range?.commonAncestorContainer
  const reply = (container instanceof Element ? container : container?.parentElement)?.closest('.ai-reply')
  aiChatSave.disabled = !reply || !aiChatMessages.contains(reply) || !selection!.toString().trim()
})

aiChatSave.onclick = () => {
  const text = getSelection()?.toString().trim()
  if (!aiChat || !text) return
  if (createNote({ text, at: aiChat.excerpt.start, excerpt: aiChat.excerpt })) aiChatStatus.textContent = '已存为笔记。'
}

element('ai-chat-end').onclick = endAiChat
element('selection-ask').onclick = () => startAiChat('ask')
element('selection-translate').onclick = () => startAiChat('translate')

if (onComputer) {
  aiSettings.hidden = false
  void aiRequest('settings', { cache: 'no-store' }).then(response => response.json()).then(showAiSettings).catch(showError)
}
bookshelf.paintLibrary()
resizeFont(0)
const savedLineSpacing = readLocal('lineSpacing', lineSpacing.value)
if (Array.from(lineSpacing.options).some(option => option.value === savedLineSpacing)) {
  lineSpacing.value = savedLineSpacing
  content.style.setProperty('--reading-line-height', lineSpacing.value)
}
const savedTheme = readLocal('theme', '')
if (savedTheme === 'light' || savedTheme === 'dark') theme.value = document.documentElement.dataset.theme = savedTheme
const savedReadingWidth = readLocal('readingWidth', readingWidth.value)
if (Array.from(readingWidth.options).some(option => option.value === savedReadingWidth)) {
  readingWidth.value = savedReadingWidth
  content.style.setProperty('--reading-width', savedReadingWidth)
}
const savedReadingFont = readLocal('readingFont', readingFont.value)
const savedLocalFont = /^"([^"\\]+)", var\(--serif\)$/.exec(savedReadingFont)?.[1]
if (savedLocalFont) addLocalFonts([{ family: savedLocalFont, label: savedLocalFont }])
if (savedReadingFont !== 'local' && Array.from(readingFont.options).some(option => option.value === savedReadingFont)) {
  readingFont.value = appliedFont = savedReadingFont
  document.documentElement.style.setProperty('--reading-font', savedReadingFont)
}
const savedUnderlineColor = readLocal('underlineColor', underlineColor.value)
if (/^#[\da-f]{6}$/i.test(savedUnderlineColor)) {
  underlineColor.value = savedUnderlineColor
  content.style.setProperty('--reader-underline-color', underlineColor.value)
}
settingsPanel.hidden = false
if (readerPlatform.android) {
  libraryButton.textContent = '书架'
  libraryButton.removeAttribute('aria-expanded')
  libraryButton.removeAttribute('aria-controls')
  element('phone-connection').hidden = true
  element('export').hidden = true
  readingFont.querySelector('[value="local"]')?.remove()
  element('empty').textContent = '正在打开…'
  window.addEventListener('reader:android-pause', () => {
    if (leavingAndroidReader) return
    endSession()
    if (book) {
      clearTimeout(syncTimers.get(book.id))
      void syncRecord(book.id).catch(() => {})
    }
    readerPlatform.syncLast()
  })
  window.addEventListener('reader:android-back', () => {
    if (epubNote.open) epubNote.close()
    else if (selectionActions.matches(':popover-open')) resetSelectionMenu()
    else if (noteDraft) closeNoteEditor()
    else if (!goBack.hidden) goBack.click()
    else libraryButton.click()
  })
} else if (onComputer) {
  element('phone-connection-info').hidden = false
} else {
  element('sync-bar').hidden = false
  bookshelf.hideImportControls()
  paintSyncStatus()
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
  if (onComputer) await syncLast().catch(showError)
  const last = readLast()
  if (last) await openBook(last.id).catch(showError)
  if (onComputer) await syncAll().catch(showError)
})().catch(error => {
  if (readerPlatform.android) readerPlatform.failed()
  else showError(error)
})
