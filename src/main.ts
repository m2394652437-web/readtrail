import { ReadingBlocks } from './reading-blocks.js'
import { PdfView } from './pdf.js'
import { readEpub, type Epub, type Target } from './epub.js'
import type { Block, Hit } from './document.js'

import { deleteRemoteBook, downloadBook, exchangeLast, exchangeRecord, listRemote, mergeRecord, newerLast, normalizeRecord, SyncError, uploadBook, type Book, type BookInfo, type Excerpt, type FreeNotePosition, type LastBook, type Note, type Position, type Record, type RemoteBook, type Session } from './sync.js'

type EpubMarker = { offset: number; chapter: number; order: number } &
  ({ id: string } | { key: string; alt: string })
type EpubBlock = { markers: EpubMarker[]; spans: Epub['spans'] }
type EpubAsset = { url: string; width: number; height: number }

const origin: Position = { block: 0, offset: 0 }
const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const content = element('content')
const readingBlocks = new ReadingBlocks(content)
const pdfHost = element('pdf-reader')
let pdfView: PdfView | undefined
const selectionActions = element('selection-actions')
const freeNoteAction = element<HTMLButtonElement>('selection-free-note')
const noteEditor = element<HTMLFormElement>('note-editor')
const noteEditorText = element<HTMLTextAreaElement>('note-editor-text')
const noteEditorDelete = element<HTMLButtonElement>('note-editor-delete')
const marginNotes = element('margin-notes')
const marginNoteTrack = element('margin-note-track')
let noteDraft: Pick<Note, 'at' | 'excerpt' | 'free'> | undefined
let freeNoteTarget: Pick<Note, 'at' | 'free'> | undefined
let editingMarginNote: Note | undefined
let savedMarginNotes: { card: HTMLButtonElement; note: Note }[] = []
const epubNote = element<HTMLDialogElement>('epub-note')
const epubNavigation = element<HTMLDetailsElement>('epub-navigation')
const previousChapter = element<HTMLButtonElement>('previous-chapter')
const nextChapter = element<HTMLButtonElement>('next-chapter')
const settingsPanel = element<HTMLDetailsElement>('settings')
const lineSpacing = element<HTMLSelectElement>('line-spacing')
const theme = element<HTMLSelectElement>('theme')
const readingWidth = element<HTMLSelectElement>('reading-width')
const readingFont = element<HTMLSelectElement>('reading-font')
const underlineColor = element<HTMLInputElement>('underline-color')
const notebookPanel = element<HTMLDetailsElement>('notebook')
const historyPanel = element<HTMLDetailsElement>('reading-history')
const history = element('history')
const historySelect = element<HTMLButtonElement>('history-select')
const historyDelete = element<HTMLButtonElement>('history-delete')
const historyCancel = element<HTMLButtonElement>('history-cancel')
const results = element('results')
const status = element('status')
const onComputer = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
const syncTimers = new Map<string, ReturnType<typeof setTimeout>>()
const bookActions = element('book-actions')
const removeBookButton = element<HTMLButtonElement>('remove-book')
const storagePrefix = 'readtrail.v1.'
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

const database = new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('readtrail', 1)
  request.onupgradeneeded = () => request.result.createObjectStore('books', { keyPath: 'id' })
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

async function loadBook(id: string): Promise<Book | undefined> {
  const db = await database
  return new Promise((resolve, reject) => {
    const request = db.transaction('books').objectStore('books').get(id)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function storeBook(book: Book) {
  const db = await database
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('books', 'readwrite')
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
    transaction.objectStore('books').put(book)
  })
}

function readLocal<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(storagePrefix + key)
    return value === null ? fallback : JSON.parse(value)
  } catch {
    return fallback
  }
}

function saveLocal(key: string, value: unknown) {
  try {
    localStorage.setItem(storagePrefix + key, JSON.stringify(value))
    return true
  } catch {
    status.textContent = '浏览器无法保存阅读数据。请导出当前记录留存。'
    return false
  }
}

let library = readLocal<BookInfo[]>('library', [])
let book: Book | undefined
let record: Record
let session: Session | undefined
let selectedHistory: Set<Session> | undefined
let selectedNotes: Set<Note> | undefined
const openNoteGroups = new Set<string>()
let fontSize = readLocal('fontSize', 20)
let searchDocumentId: string | undefined
let renderedHit: Hit | undefined
let menuExcerpt: Excerpt | undefined
let menuRange: Range | undefined
const underlines = new Map<number, { start: number; end: number }[]>()
const noteUnderlines: typeof underlines = new Map()
let openRevision = 0
let openingRecordView: {
  id: string
  position: Position
  pending: boolean
  moved: boolean
  needsRestore: boolean
} | undefined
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

async function loadShelfCover(id: string, cover: HTMLElement) {
  const epub = (await loadBook(id))?.epub
  if (!epub || !cover.isConnected) return
  // Older imports already stored cover images alongside the other EPUB assets.
  const coverChapter = epub.landmarks?.find(entry => /^(封面|cover)$/i.test(entry.title.trim()))?.target.chapter ??
    epub.chapters.findIndex(chapter => /^(封面|cover)$/i.test(chapter.title.trim()))
  const key = epub.coverKey ?? (epub.images.find(image => image.chapter === coverChapter || /(?:^| · )封面$|^cover$/i.test(image.alt.trim())) ??
    epub.images.find(image => /(?:^|\/)cover\.[^/]+$/i.test(image.key)))?.key
  const asset = epub.assets.find(([assetKey]) => assetKey === key)
  if (!asset) return
  const image = document.createElement('img')
  image.alt = ''
  const url = URL.createObjectURL(asset[1])
  image.src = url
  try {
    await image.decode()
    if (cover.isConnected) cover.append(image)
  } finally {
    URL.revokeObjectURL(url)
  }
}

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

// Moves shelf buttons in the DOM, then slides each one from where it was drawn.
function slideBooks(change: () => void, skip?: Element) {
  const buttons = Array.from(element('books').children) as HTMLElement[]
  const before = buttons.map(button => button.getBoundingClientRect())
  change()
  if (reducedMotion.matches) return
  buttons.forEach((button, index) => {
    if (button === skip) return
    const after = button.getBoundingClientRect()
    const dx = before[index].left - after.left
    const dy = before[index].top - after.top
    if (dx || dy) button.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: 220, easing: 'ease-out' })
  })
}

function saveShelfOrder() {
  const ids = Array.from(element('books').children, button => (button as HTMLElement).dataset.id)
  if (ids.every((id, index) => id === library[index]?.id)) return
  const updated = ids.map(id => library.find(info => info.id === id)!)
  if (saveLocal('library', updated)) library = updated
  else paintLibrary()
}

function enableShelfDrag(button: HTMLButtonElement) {
  let moved = false
  const open = button.onclick
  button.onclick = event => {
    if (!moved || event.detail === 0) open?.call(button, event)
    moved = false
  }
  // Cover images would otherwise start a native image drag.
  button.ondragstart = event => event.preventDefault()
  button.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || fileInput.disabled) return
    const listeners = new AbortController()
    const options = { signal: listeners.signal }
    const start = button.getBoundingClientRect()
    const grab = { x: event.clientX - start.left, y: event.clientY - start.top }
    moved = false

    function follow(pointer: PointerEvent) {
      const target = document.elementsFromPoint(pointer.clientX, pointer.clientY)
        .map(hit => hit.closest('#books > button')).find(hit => hit && hit !== button)
      // A book still sliding away would bounce straight back under the pointer.
      if (target && !target.getAnimations().length) {
        const books = Array.from(element('books').children)
        slideBooks(() => books.indexOf(button) < books.indexOf(target) ? target.after(button) : target.before(button), button)
      }
      button.style.translate = ''
      const slot = button.getBoundingClientRect()
      button.style.translate = `${pointer.clientX - grab.x - slot.left}px ${pointer.clientY - grab.y - slot.top}px`
    }

    function finish() {
      listeners.abort()
      if (!moved) return
      const from = button.style.translate
      button.style.translate = ''
      button.classList.remove('lifted')
      if (!reducedMotion.matches) {
        button.animate([{ translate: from }, { translate: '0 0' }], { duration: 260, easing: 'cubic-bezier(.2, .8, .2, 1)' })
      }
      saveShelfOrder()
    }

    window.addEventListener('pointermove', move => {
      if (move.pointerId !== event.pointerId) return
      // Touchpad clicks can be held a while, so only movement starts a drag.
      if (!moved && Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY) < 5) return
      if (!moved) {
        moved = true
        // A running settle animation would override the translate set below.
        for (const animation of button.getAnimations()) animation.cancel()
        button.classList.add('lifted')
      }
      follow(move)
    }, options)
    window.addEventListener('pointerup', up => {
      if (up.pointerId === event.pointerId) finish()
    }, options)
    window.addEventListener('pointercancel', cancel => {
      if (cancel.pointerId === event.pointerId) finish()
    }, options)
    // No pointer capture: moving the button in the DOM would release it mid-drag.
    window.addEventListener('blur', finish, options)
  })
}

function moveBook(button: HTMLButtonElement, step: -1 | 1) {
  const sibling = step < 0 ? button.previousElementSibling : button.nextElementSibling
  if (!sibling || fileInput.disabled) return
  slideBooks(() => step < 0 ? sibling.before(button) : sibling.after(button))
  button.focus()
  saveShelfOrder()
}

function paintLibrary() {
  element('books').replaceChildren(...library.map(info => {
    const button = document.createElement('button')
    button.dataset.id = info.id
    button.setAttribute('aria-keyshortcuts', 'Alt+ArrowLeft Alt+ArrowRight')
    button.onkeydown = event => {
      if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
      event.preventDefault()
      moveBook(button, event.key === 'ArrowLeft' ? -1 : 1)
    }
    const displayName = info.name.trimEnd().replace(/\.(?:txt|md|markdown|epub|pdf)$/i, '') || info.name
    const cover = document.createElement('span')
    cover.className = 'shelf-cover'
    cover.setAttribute('aria-hidden', 'true')
    if (info.id.startsWith('epub-')) void loadShelfCover(info.id, cover).catch(() => {})
    const title = document.createElement('span')
    title.className = 'shelf-title'
    title.textContent = displayName
    button.append(cover, title)
    if (info.id === book?.id) button.setAttribute('aria-current', 'true')
    button.onclick = async () => {
      try {
        const opened = await openBook(info.id)
        if (opened && !element('local-layout').hidden) setBookshelf(false)
      } catch (error) {
        showError(error)
        folderStatus.textContent = status.textContent
      }
    }
    button.oncontextmenu = event => {
      event.preventDefault()
      if (fileInput.disabled) return
      removeBookButton.setAttribute('aria-label', '删除 ' + displayName)
      removeBookButton.onclick = () => {
        bookActions.hidePopover()
        void removeBook(info).catch(showError)
      }
      bookActions.showPopover()
      const bounds = button.getBoundingClientRect()
      const fromPointer = event.clientX !== 0 || event.clientY !== 0
      const x = fromPointer ? event.clientX : bounds.left
      const y = fromPointer ? event.clientY : bounds.bottom
      bookActions.style.left = Math.max(0, Math.min(x, innerWidth - bookActions.offsetWidth)) + 'px'
      bookActions.style.top = Math.max(0, Math.min(y, innerHeight - bookActions.offsetHeight)) + 'px'
      removeBookButton.focus({ preventScroll: true })
    }
    enableShelfDrag(button)
    return button
  }))
}

function positionLabel(position: Position) {
  if (book?.pdf) return '第 ' + (position.block + 1) + ' 页'
  return '第 ' + (position.block + 1) + ' 段 · 原文偏移 ' + position.offset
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
  if (!item.end) return startLabel + ' · ' + (item === session ? '阅读中' : '结束时间缺失')

  const end = new Date(item.end)
  const endDate = historyDate.format(end)
  const endTime = historyTime.format(end)
  return startLabel + ' 至 ' + (endDate === date ? endTime : endDate + ' ' + endTime)
}

function paintChoices<T>(
  list: HTMLElement, entries: T[], selection: Set<T> | undefined,
  select: HTMLButtonElement, remove: HTMLButtonElement, cancel: HTMLButtonElement,
  empty: string, render: (item: T, selecting: boolean) => HTMLElement,
) {
  select.hidden = Boolean(selection)
  select.disabled = !entries.length
  remove.hidden = cancel.hidden = !selection
  let drag: { pointer: number; start: number; initial: Set<T>; moved: boolean } | undefined
  const rows = entries.map((item, index) => {
    const row = render(item, Boolean(selection))
    if (!selection) return row
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'history-choice'
    toggle.append(...Array.from(row.childNodes))
    toggle.onclick = event => {
      if (event.detail && drag?.moved) return
      if (selection.has(item)) selection.delete(item)
      else selection.add(item)
      updateSelection()
    }
    toggle.onpointerdown = event => {
      if (!event.isPrimary || event.button !== 0) return
      drag = { pointer: event.pointerId, start: index, initial: new Set(selection), moved: false }
      toggle.setPointerCapture(event.pointerId)
    }
    toggle.onpointermove = event => {
      if (!drag || drag.pointer !== event.pointerId || !toggle.hasPointerCapture(event.pointerId)) return
      const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest('.history-choice')
      const end = rows.findIndex(row => row.firstElementChild === hit)
      if (end < 0 || end === drag.start && !drag.moved) return
      drag.moved = true
      selection.clear()
      for (const entry of drag.initial) selection.add(entry)
      for (const entry of entries.slice(Math.min(drag.start, end), Math.max(drag.start, end) + 1)) {
        selection.add(entry)
      }
      updateSelection()
    }
    toggle.onpointercancel = () => { drag = undefined }
    row.append(toggle)
    return row
  })
  function updateSelection() {
    rows.forEach((row, index) => row.firstElementChild?.setAttribute('aria-pressed', String(selection?.has(entries[index]))))
    const count = selection?.size || 0
    remove.disabled = !count
    remove.textContent = count ? '删除所选（' + count + '）' : '删除所选'
  }
  list.replaceChildren(...rows)
  if (!rows.length) list.textContent = empty
  updateSelection()
}

function paintHistory() {
  paintChoices(history, record.sessions.slice().reverse(), selectedHistory,
    historySelect, historyDelete, historyCancel, '暂无阅读记录', item => {
      const row = document.createElement('p')
      for (const label of [historyTimeLabel(item), positionLabel(item.from) + ' → ' + positionLabel(item.to)]) {
        const line = document.createElement('span')
        line.className = 'sidebar-preview'
        line.textContent = line.title = label
        row.append(line)
      }
      return row
    })
}

historySelect.onclick = () => {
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
  const endsSession = Boolean(session && selection.has(session))
  if (!window.confirm('删除所选的 ' + selection.size + ' 条阅读记录？' +
    (endsSession ? '本次阅读也会结束。' : ''))) return
  const previous = record.sessions
  const deleted = record.deleted
  record.sessions = previous.filter(entry => !selection.has(entry))
  record.deleted = [...deleted, ...[...selection].map(entry => entry.start)]
  if (!saveRecord()) {
    record.sessions = previous
    record.deleted = deleted
    return
  }
  if (endsSession) session = undefined
  selectedHistory = undefined
  paintSidebar()
  if (historySelect.disabled) historyPanel.querySelector('summary')?.focus()
  else historySelect.focus()
}

function paintSidebar() {
  if (selectedHistory) {
    for (const item of selectedHistory) {
      if (!record.sessions.includes(item)) selectedHistory.delete(item)
    }
  }
  paintHistory()
  paintNotes()
}

const notes = element('notes')
const notesSelect = element<HTMLButtonElement>('notes-select')
const notesDelete = element<HTMLButtonElement>('notes-delete')
const notesCancel = element<HTMLButtonElement>('notes-cancel')

function paintNotes() {
  for (const item of selectedNotes || []) {
    if (!record.notes.includes(item)) selectedNotes?.delete(item)
  }
  const ordered = record.notes.slice().sort(({ at: a }, { at: b }) =>
    a.offset - b.offset || a.block - b.block)
  paintChoices(notes, ordered, selectedNotes,
    notesSelect, notesDelete, notesCancel, '暂无笔记与画线', (item, selecting) => {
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
  if (!removeNotes(selection)) return
  selectedNotes = undefined
  paintNotes()
  if (notesSelect.disabled) notebookPanel.querySelector('summary')?.focus()
  else notesSelect.focus()
}

function qualifiesForHistory(item: Session) {
  const end = item.end ? Date.parse(item.end) : Date.now()
  return end - Date.parse(item.start) >= 10 * 60 * 1000
}

function readLast(): LastBook | null {
  const last = readLocal<LastBook | string | null>('lastBook', null)
  return typeof last === 'string' ? { id: last, at: new Date(0).toISOString() } : last
}

function saveLast(id: string | null) {
  saveLocal('lastBook', id && { id, at: new Date().toISOString() })
}

function saveRecord(sync = onComputer) {
  if (!book) return
  const sessions = session && !qualifiesForHistory(session)
    ? record.sessions.filter(item => item !== session)
    : record.sessions
  const saved = saveLocal('record.' + book.id, { ...record, sessions })
  if (saved && sync) {
    const id = book.id
    clearTimeout(syncTimers.get(id))
    syncTimers.set(id, setTimeout(() => {
      syncTimers.delete(id)
      void syncRecord(id).catch(showError)
      void syncLast().catch(showError)
    }, 3000))
  }
  return saved
}

async function syncRecord(id: string, fromOpen = false) {
  const remote = await exchangeRecord(id, normalizeRecord(readLocal('record.' + id, null)))
  // Merge again with the record as it is now, since reading went on during the request.
  if (book?.id !== id) {
    saveLocal('record.' + id, mergeRecord(normalizeRecord(readLocal('record.' + id, null)), remote))
    return
  }
  // An older response for the same book can arrive after the book was reopened.
  const opening = openingRecordView?.id === id && (fromOpen || openingRecordView.pending)
    ? openingRecordView : undefined
  const visiblePosition = opening && !element('local-layout').hidden ? currentPosition() : undefined
  const samePosition = (a: Position, b: Position) =>
    a.block === b.block && a.offset === b.offset && a.chapter === b.chapter
  const moved = opening && visiblePosition && !samePosition(visiblePosition, opening.position)
  // The scroll handler may still be waiting to checkpoint a recent move.
  if (moved) checkpoint()
  const keepPosition = opening && (opening.moved || moved || renderedHit)
  const previous = record
  record = mergeRecord(record, remote)
  if (keepPosition) {
    record.position = previous.position
    record.positionAt = previous.positionAt
  }
  if (session && !record.sessions.includes(session)) {
    const kept = record.sessions.find(item => item.start === session?.start)
    if (kept) session = kept
    else record.sessions.push(session)
  }
  saveRecord(false)
  rebuildUnderlines()
  if (record.notes.some(note => note.free)) readingBlocks.finish()
  const oldNotes = new Set(previous.notes)
  const newNotes = new Set(record.notes)
  for (const note of previous.notes) {
    if (!newNotes.has(note) && note.excerpt && (note.underline || note.text)) renderExcerptBlocks(note.excerpt)
  }
  for (const note of record.notes) {
    if (!oldNotes.has(note) && note.excerpt && (note.underline || note.text)) renderExcerptBlocks(note.excerpt)
  }
  if (opening && !keepPosition) {
    if (!visiblePosition) opening.needsRestore = true
    else if (!samePosition(visiblePosition, record.position)) {
      restorePosition(record.position, false)
      opening.position = currentPosition()
    }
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
    for (const info of library) {
      const stored = !remote.has(info.id) && await loadBook(info.id)
      if (stored) await uploadBook(stored)
    }
  }
  for (const info of library) await syncRecord(info.id)
  await syncLast()
}

const syncButton = element<HTMLButtonElement>('sync')
const syncStatus = element('sync-status')
const downloadButton = element<HTMLButtonElement>('download-books')
let remoteBooks: RemoteBook[] = []

function paintSyncStatus() {
  const last = readLocal<string | null>('lastSync', null)
  syncStatus.textContent = last ? '上次同步：' + new Date(last).toLocaleString() : '还没同步过'
}

// Books the phone lacks, or has an older copy of.
function paintRemoteBooks() {
  const shown = remoteBooks.filter(remote => {
    const local = library.find(info => info.id === remote.id)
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
    label.append(box, remote.name + (library.some(info => info.id === remote.id) ? '（电脑上有新版本）' : ''))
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
      const code = window.prompt('输入电脑终端里显示的配对码')?.trim()
      if (!code) throw error
      saveLocal('syncCode', code)
      await syncAll()
    }
    remoteBooks = await listRemote()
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
  const ids = Array.from(element('remote-books').querySelectorAll<HTMLInputElement>('input:checked'), box => box.value)
  downloadButton.disabled = syncButton.disabled = true
  let failed = 0
  for (const [index, id] of ids.entries()) {
    syncStatus.textContent = '正在下载 ' + (index + 1) + ' / ' + ids.length + '…'
    try {
      const remote = remoteBooks.find(item => item.id === id)!
      await storeBook(await downloadBook(id))
      const entry = { id, name: remote.name, updated: remote.updated }
      const updated = library.some(info => info.id === id)
        ? library.map(info => info.id === id ? entry : info)
        : [...library, entry]
      if (!saveLocal('library', updated)) throw new Error('无法保存书架')
      library = updated
      await syncRecord(id)
      if (book?.id === id) await openBook(id, true)
    } catch {
      failed++
    }
  }
  syncStatus.textContent = failed ? '有 ' + failed + ' 本没下载成功。' : '已下载 ' + ids.length + ' 本。'
  syncButton.disabled = false
  paintLibrary()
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
  const position = currentPosition()
  // Only a real move counts, so restoring a book on open does not make it the latest read.
  if (trackMove && (position.block !== record.position.block || position.offset !== record.position.offset)) {
    record.positionAt = new Date().toISOString()
    if (openingRecordView?.id === book.id) openingRecordView.moved = true
    saveLast(book.id)
  }
  record.position = position
  if (session) session.to = record.position
  saveRecord()
  paintProgress()
}

const idleLimit = 2 * 60 * 1000

function startSession() {
  if (!book || session || element('local-layout').hidden) return
  session = { start: new Date().toISOString(), end: null, from: record.position, to: record.position }
  record.sessions.push(session)
  paintSidebar()
}

// Without input, cap the end at two idle minutes in case a background tab delayed the timer.
function endSession(end = Math.min(Date.now(), lastScroll + idleLimit)) {
  clearTimeout(idleTimer)
  if (!book) return
  checkpoint()
  if (!session) return
  session.end = new Date(end).toISOString()
  if (!qualifiesForHistory(session)) {
    record.sessions = record.sessions.filter(item => item !== session)
  }
  session = undefined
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

function jumpToChapter(target: Target) {
  epubNavigation.open = false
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
  for (const [key, blob, width, height] of book.epub.assets) {
    epubAssets.set(key, { url: URL.createObjectURL(blob), width, height })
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
  if (!library.some(info => info.id === id)) return false
  const revision = ++openRevision
  if (book?.id === id && !refresh) return true
  const loaded = await loadBook(id)
  if (revision !== openRevision || !library.some(info => info.id === id)) return false
  if (!loaded) throw new Error('找不到文档')
  endSession()
  closeNoteEditor()
  if (book?.id !== loaded.id) endAiChat()
  searchRevision++
  closePdf()
  book = loaded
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
  settingsPanel.hidden = notebookPanel.hidden = content.hidden = Boolean(book.pdf)
  historyPanel.hidden = false
  if (book.pdf) {
    settingsPanel.open = notebookPanel.open = false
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
  if (refresh) paintLibrary()
  else {
    const shelf = element('books')
    shelf.querySelector('[aria-current]')?.removeAttribute('aria-current')
    for (const button of shelf.querySelectorAll('button')) {
      if (button.dataset.id === id) {
        button.setAttribute('aria-current', 'true')
        break
      }
    }
  }
  if (onComputer) {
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

const fileInput = element<HTMLInputElement>('file')
const folderInput = element<HTMLInputElement>('folder')
const addFolder = element<HTMLButtonElement>('add-folder')
const folderStatus = element('folder-status')

async function removeBook(info: BookInfo) {
  if (fileInput.disabled || !window.confirm(onComputer
    ? '从本地书架删除「' + info.name + '」？原文件、阅读记录和笔记会保留。'
    : '从手机删除「' + info.name + '」？阅读记录和笔记已同步到电脑。')) return
  setLibraryBusy(true)
  try {
    if (!onComputer) {
      // End the running session first so its end time reaches the computer.
      if (book?.id === info.id) endSession()
      try {
        await syncRecord(info.id)
      } catch (error) {
        status.textContent = '没同步成功，先不删：' + (error instanceof Error ? error.message : String(error))
        return
      }
    }
    const db = await database
    const previous = library
    const updated = library.filter(item => item.id !== info.id)
    if (!saveLocal('library', updated)) return
    library = updated
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction('books', 'readwrite')
        transaction.oncomplete = () => resolve()
        transaction.onabort = () => reject(transaction.error)
        transaction.objectStore('books').delete(info.id)
      })
    } catch (error) {
      library = previous
      saveLocal('library', previous)
      throw error
    }
    if (readLast()?.id === info.id) saveLast(null)
    if (onComputer) void deleteRemoteBook(info.id).catch(showError)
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
      settingsPanel.hidden = notebookPanel.hidden = historyPanel.hidden = true
      settingsPanel.open = notebookPanel.open = historyPanel.open = false
      element('empty').hidden = false
    }
    paintLibrary()
    status.textContent = '已从书架删除「' + info.name + '」。'
  } finally {
    setLibraryBusy(false)
  }
}

async function importBook(file: File, name = file.name) {
  const pdf = /\.pdf$/i.test(file.name) ? file.slice(0, file.size, 'application/pdf') : undefined
  const imported = /\.epub$/i.test(file.name) ? await readEpub(file) : undefined
  const text = imported?.text ?? (pdf ? '' : await file.text())
  let parsed: { id: string; blocks: Block[] }
  if (pdf) {
    if (!(await pdf.slice(0, 1024).text()).includes('%PDF-')) throw new Error('文件不是有效的 PDF 文档')
    const digest = await crypto.subtle.digest('SHA-256', await pdf.arrayBuffer())
    const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    parsed = { id: 'pdf-' + hex, blocks: [] }
  } else {
    parsed = await processDocument({ kind: 'parse', text })
  }
  if (imported) {
    // Keep existing text-based IDs for books with reading records.
    if (!text) {
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
      parsed.id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
      parsed.blocks = [{ text: '', offset: 0 }]
    }
    parsed.id = 'epub-' + parsed.id
  }
  const existing = library.find(info => info.id === parsed.id)
  if (existing) {
    const stored = imported && await loadBook(parsed.id)
    const upgraded = Boolean(imported && (!stored?.epub?.pages || stored.epub.coverKey === undefined))
    if (upgraded) {
      const stored = { ...parsed, name: existing.name, epub: imported?.epub }
      await storeBook(stored)
      queueUpload(stored)
    }
    return { id: parsed.id, added: false, upgraded }
  }
  if (!pdf && !imported && !parsed.blocks.some(block => block.text.trim())) throw new Error('文档没有可阅读的文字')
  const stored = { ...parsed, name, epub: imported?.epub, ...(pdf && { pdf }) }
  await storeBook(stored)
  const updated = [...library, { id: parsed.id, name }]
  if (!saveLocal('library', updated)) throw new Error('无法保存书架')
  library = updated
  queueUpload(stored)
  return { id: parsed.id, added: true, upgraded: false }
}

function setLibraryBusy(busy: boolean) {
  fileInput.disabled = busy
  addFolder.disabled = busy
  if (busy) bookActions.hidePopover()
}

fileInput.hidden = false
fileInput.onchange = async () => {
  const file = fileInput.files?.[0]
  fileInput.value = ''
  if (!file || fileInput.disabled) return
  status.textContent = '正在导入…'
  setLibraryBusy(true)
  try {
    const { id, added, upgraded } = await importBook(file)
    if (added) paintLibrary()
    status.textContent = upgraded ? '已更新 EPUB 的显示样式和书内资源。' : added ? '' : '这份文档已在书架中。'
    await openBook(id, upgraded)
    if (!element('local-layout').hidden) setBookshelf(false)
  } catch (error) {
    showError(error)
    folderStatus.textContent = status.textContent
  } finally {
    setLibraryBusy(false)
  }
}

addFolder.onclick = () => folderInput.click()
folderInput.onchange = async () => {
  const files = Array.from(folderInput.files || [])
  folderInput.value = ''
  if (fileInput.disabled) return
  const documents = files
    .filter(file => /\.(txt|md|markdown|epub|pdf)$/i.test(file.name))
    .sort((a, b) => a.webkitRelativePath.localeCompare(b.webkitRelativePath, 'zh-CN', { numeric: true }))
  if (!documents.length) {
    folderStatus.textContent = '文件夹中没有 TXT、Markdown、EPUB 或 PDF 文档。'
    return
  }

  let added = 0
  let duplicates = 0
  let upgraded = 0
  let failed = 0
  let refresh: string | undefined
  setLibraryBusy(true)
  try {
    for (const [index, file] of documents.entries()) {
      folderStatus.textContent = '正在读取文件 ' + (index + 1) + ' / ' + documents.length + '…'
      try {
        const imported = await importBook(file, file.webkitRelativePath || file.name)
        if (imported.added) added++
        else if (imported.upgraded) {
          upgraded++
          if (imported.id === book?.id) refresh = imported.id
        }
        else duplicates++
      } catch {
        failed++
      }
    }
    folderStatus.textContent = '已添加 ' + added + ' 份文档。' +
      (upgraded ? '已更新 ' + upgraded + ' 本 EPUB。' : '') +
      (duplicates ? '已跳过 ' + duplicates + ' 份重复文档。' : '') +
      (failed ? '有 ' + failed + ' 份文档无法导入。' : '')
    paintLibrary()
    if (refresh && book?.id === refresh) await openBook(refresh, true)
  } catch (error) {
    showError(error)
  } finally {
    setLibraryBusy(false)
  }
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
        settingsPanel.open = false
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

function indexUnderline({ start, end }: Excerpt, marks: typeof underlines) {
  if (!book) return
  for (let index = start.block; index <= end.block && index < book.blocks.length; index++) {
    const block = book.blocks[index]
    const from = index === start.block ? start.offset - block.offset : 0
    const to = index === end.block ? end.offset - block.offset : block.text.length
    if (from >= to) continue
    const ranges = marks.get(index) || []
    ranges.push({ start: from, end: to })
    ranges.sort((left, right) => left.start - right.start)
    marks.set(index, ranges)
  }
}

function rebuildUnderlines() {
  underlines.clear()
  noteUnderlines.clear()
  for (const item of record.notes) {
    if (item.excerpt && (item.underline || item.text)) {
      indexUnderline(item.excerpt, item.underline ? underlines : noteUnderlines)
    }
  }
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

function removeNotes(selection: Set<Note>) {
  const previous = record.notes
  const deleted = record.deleted
  record.notes = previous.filter(item => !selection.has(item))
  record.deleted = [...deleted, ...[...selection].map(item => item.id)]
  if (!saveRecord()) {
    record.notes = previous
    record.deleted = deleted
    return false
  }
  if (editingMarginNote && selection.has(editingMarginNote)) closeNoteEditor()
  const underlinedExcerpts = [...selection].flatMap(item => item.excerpt && (item.underline || item.text) ? [item.excerpt] : [])
  if (underlinedExcerpts.length) {
    rebuildUnderlines()
    for (const excerpt of underlinedExcerpts) renderExcerptBlocks(excerpt)
  }
  paintMarginNotes()
  return true
}

document.addEventListener('keydown', event => {
  if (!book || element('local-layout').hidden || event.defaultPrevented || event.isComposing ||
      !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.key.toLowerCase() !== 'z') return
  const target = event.target
  if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return
  const index = record.notes.findLastIndex(item => item.excerpt && item.underline)
  if (index < 0) return
  event.preventDefault()
  if (event.repeat) return
  const item = record.notes[index]
  if (removeNotes(new Set([item]))) {
    paintNotes()
    status.textContent = '已撤销画线。'
  }
})

const precedes = (left: Position, right: Position) =>
  left.block < right.block || left.block === right.block && left.offset < right.offset

function underlinesIn({ start, end }: Excerpt) {
  return record.notes.filter(item => item.underline && item.excerpt &&
    precedes(item.excerpt.start, end) && precedes(start, item.excerpt.end))
}

function addNote(fields: Omit<Note, 'id' | 'updated'>) {
  const item: Note = { ...fields, id: crypto.randomUUID(), updated: new Date().toISOString() }
  record.notes.push(item)
  if (!saveRecord()) {
    record.notes.pop()
    return false
  }
  if (item.excerpt && (item.underline || item.text)) {
    indexUnderline(item.excerpt, item.underline ? underlines : noteUnderlines)
    renderExcerptBlocks(item.excerpt)
  }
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
  element('selection-remove-underline').hidden = !onSelection || !underlinesIn(selected).length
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
    editingMarginNote = note
    noteEditorText.value = note?.text ?? ''
    noteEditorDelete.hidden = !note
    element('note-editor-label').textContent = draft.free ? '自由便签' : note ? '编辑笔记' : '做笔记'
    noteEditor.toggleAttribute('data-free', !!draft.free)
    noteEditor.hidden = false
    layoutMarginNotes()
    if (before !== undefined) content.scrollTop += marginNoteLineTop(draft.at) - before
    else if (draft.free) {
      const bottom = draft.free.y + noteEditor.offsetHeight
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
      card.textContent = note.text
      card.toggleAttribute('data-free', !!note.free)
      card.onclick = () => openNoteEditor({ at: note.at, excerpt: note.excerpt, free: note.free }, note)
      if (note.free) enableFreeNoteDrag(card, note)
      marginNoteTrack.append(card)
      marginNoteResize.observe(card)
      savedMarginNotes.push({ card, note })
    }
  }
  layoutMarginNotes()
}

function enableFreeNoteDrag(card: HTMLButtonElement, note: Note) {
  let drag: { id: number; x: number; y: number; left: number; top: number; scroll: number } | undefined
  let moved = false
  const edit = card.onclick
  card.onclick = event => {
    if (!moved || event.detail === 0) edit?.call(card, event)
    moved = false
  }
  card.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return
    const rect = card.getBoundingClientRect()
    const viewport = content.getBoundingClientRect()
    drag = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      left: rect.left - viewport.left, top: rect.top - viewport.top + content.scrollTop,
      scroll: content.scrollTop,
    }
    moved = false
    card.setPointerCapture(event.pointerId)
  }
  function move(event: PointerEvent) {
    if (!drag || drag.id !== event.pointerId) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (!moved && Math.hypot(dx, dy) < 5) return
    moved = true
    const x = Math.max(0, Math.min(drag.left + dx, content.clientWidth - card.offsetWidth))
    const y = Math.max(0, Math.min(drag.top + dy + content.scrollTop - drag.scroll, content.scrollHeight))
    card.style.translate = `${x - drag.left}px ${y - drag.top}px`
    card.setAttribute('data-dragging', '')
    return { x: x / content.clientWidth, y }
  }
  function clearDrag() {
    drag = undefined
    card.style.translate = ''
    card.removeAttribute('data-dragging')
  }
  card.onpointermove = move
  card.onpointerup = event => {
    if (drag?.id !== event.pointerId) return
    const position = move(event)
    clearDrag()
    if (!position) return
    const { at, free, updated } = note
    note.at = currentPosition(content.getBoundingClientRect().top + position.y - content.scrollTop)
    note.free = position
    note.updated = new Date().toISOString()
    if (saveRecord()) paintNotes()
    else {
      note.at = at
      note.free = free
      note.updated = updated
    }
    layoutMarginNotes()
  }
  card.onlostpointercapture = event => {
    if (drag?.id === event.pointerId) clearDrag()
  }
}

function scrollMarginNotes() {
  if (!marginNotes.hidden) marginNoteTrack.style.transform = `translateY(${-content.scrollTop}px)`
}

function layoutMarginNotes() {
  const cards: { card: HTMLElement; at: Position; free?: FreeNotePosition }[] = savedMarginNotes.map(({ card, note }) => {
    card.hidden = note === editingMarginNote
    return { card: card.hidden ? noteEditor : card, at: note.excerpt?.start ?? note.at, free: note.free }
  })
  if (noteDraft && !editingMarginNote) cards.push({ card: noteEditor, at: noteDraft.at, free: noteDraft.free })
  marginNotes.hidden = !cards.length
  marginNotes.toggleAttribute('data-margin', cards.some(({ free }) => !free))
  if (marginNotes.hidden || !content.clientHeight) return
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
    notesEnd = Math.max(notesEnd, y + height + 8)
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
  editingMarginNote = undefined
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
marginNoteResize.observe(content)
new MutationObserver(layoutMarginNotes).observe(content, { childList: true })
element('note-editor-cancel').onclick = () => {
  closeNoteEditor()
  content.focus({ preventScroll: true })
}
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
  const note = editingMarginNote
  if (note) {
    const { text: previous, updated } = note
    note.text = text
    note.updated = new Date().toISOString()
    if (!saveRecord()) {
      note.text = previous
      note.updated = updated
      return
    }
    paintNotes()
    paintMarginNotes()
  } else if (!addNote({ ...noteDraft, text })) return
  closeNoteEditor()
  const focusTarget = savedMarginNotes.find(item => item.note === note)?.card ?? content
  focusTarget.focus({ preventScroll: true })
}
noteEditorDelete.onclick = () => {
  const note = editingMarginNote
  if (!note || !window.confirm('删除这条笔记？') || !removeNotes(new Set([note]))) return
  paintNotes()
  content.focus({ preventScroll: true })
}

element('selection-remove-underline').onclick = () => {
  const selected = menuExcerpt
  if (!book || !selected || !removeNotes(new Set(underlinesIn(selected)))) return
  paintNotes()
  selectionActions.hidePopover()
}

element('selection-underline').onclick = () => {
  const selected = menuExcerpt
  if (!book || !selected) return
  if (!addNote({ text: '', at: selected.start, excerpt: selected, underline: true })) return
  selectionActions.hidePopover()
}

element('export').onclick = () => {
  if (!book) return
  checkpoint()
  const lines = ['# 阅读记录', '', '文档：' + book.name, '文档 ID：' + book.id,
    '当前位置：' + positionLabel(record.position) + '（约 ' + positionPercentage(record.position) + '%）',
    '', '## 阅读会话', '']
  for (const item of record.sessions) {
    if (item === session && !qualifiesForHistory(item)) continue
    lines.push('- ' + item.start + ' → ' + (item.end || (item === session ? '进行中' : '结束时间缺失')) +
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

function enablePanelResize(
  handle: HTMLButtonElement | null,
  panel: HTMLElement | null,
  container: HTMLElement,
  properties: string[],
  size: () => { property: string; vertical: boolean; direction: number },
  storageScope = container.id,
) {
  if (!handle || !panel) return
  const storageKey = (property: string) => storageScope + '.' + property.slice(2)
  for (const property of properties) {
    const saved = readLocal(storageKey(property), 0)
    if (Number.isFinite(saved) && saved > 0) container.style.setProperty(property, saved + 'px')
  }

  function measure() {
    const { property, vertical, direction } = size()
    const axis = vertical ? 'height' : 'width'
    const initial = panel.getBoundingClientRect()[axis]
    const maximum = property === '--shared-sidebar-width' ? document.documentElement.clientWidth * .65 :
      vertical ? document.documentElement.clientHeight * .85 : document.documentElement.clientWidth
    const minimum = vertical ? 72 : 144
    const sharedWidth = property === '--shared-sidebar-width'
    const style = (sharedWidth ? document.body : container).style
    const previous = style.getPropertyValue(property)
    const apply = (value: string) => style.setProperty(property, value)
    const pixels = (delta: number) => Math.round(Math.min(maximum, Math.max(minimum, initial + delta * direction)))
    return {
      vertical,
      preview(delta: number) {
        apply(delta ? pixels(delta) + 'px' : previous)
      },
      commit(delta: number) {
        const value = pixels(delta)
        apply(value + 'px')
        saveLocal(sharedWidth ? 'sidebarWidth' : storageKey(property), value)
      },
    }
  }

  handle.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return
    event.preventDefault()
    handle.focus({ preventScroll: true })
    const { vertical, preview, commit } = measure()
    const axis = vertical ? 'clientY' : 'clientX'
    const start = event[axis]
    const pointer = event.pointerId
    let delta = 0
    let frame = 0
    let released = false
    handle.classList.add('resizing')
    handle.setPointerCapture(pointer)
    handle.onpointermove = move => {
      if (move.pointerId !== pointer) return
      delta = move[axis] - start
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        preview(delta)
      })
    }
    handle.onpointerup = up => {
      if (up.pointerId !== pointer) return
      delta = up[axis] - start
      released = true
    }
    handle.onlostpointercapture = () => {
      cancelAnimationFrame(frame)
      handle.onpointermove = null
      handle.onpointerup = null
      handle.classList.remove('resizing')
      if (released && delta) commit(delta)
      else preview(0)
    }
  }
  handle.onkeydown = event => {
    const { vertical, commit } = measure()
    const [back, forward] = vertical ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
    if (event.key !== back && event.key !== forward) return
    event.preventDefault()
    commit(event.key === forward ? 16 : -16)
  }
}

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
  const focusWasOnShelf = Array.from(bookshelves).some(shelf => shelf.contains(document.activeElement))
  for (const shelf of bookshelves) shelf.hidden = !expanded
  for (const view of readingViews) view.inert = expanded
  if (!expanded && focusWasOnShelf) libraryButton.focus()
  libraryButton.setAttribute('aria-expanded', String(expanded))
}
libraryButton.onclick = () => setBookshelf(bookshelves[0].hidden)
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

for (const sidebar of readerHeader.querySelectorAll<HTMLElement>('.reading-sidebar')) {
  enablePanelResize(sidebar.querySelector('.reading-sidebar-width'), sidebar, readerHeader, [],
    () => ({ property: '--shared-sidebar-width', vertical: false, direction: 1 }))
  enablePanelResize(sidebar.querySelector('.reading-sidebar-height'), sidebar, readerHeader, ['--notebook-height'],
    () => ({ property: '--notebook-height', vertical: true, direction: 1 }), notebookPanel.id)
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
  if (bookActions.matches(':popover-open') && !path.includes(bookActions)) {
    bookActions.hidePopover()
  }
  for (const panel of document.querySelectorAll<HTMLDetailsElement>('details[name="reader-panels"][open]')) {
    if (!path.includes(panel)) panel.open = false
  }
}, { capture: true })
document.addEventListener('visibilitychange', () => {
  if (document.hidden) checkpoint()
  else if (onComputer && book) void catchUp(book.id).catch(showError)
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

function appendInline(parent: Node, text: string) {
  const pattern = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*(.+?)\*\*|__(.+?)__|\*(?!\s)(.+?)\*|(?<!\w)_(?!\s)(.+?)_(?!\w)|\[([^\]]+)\]\(([^)\s]+)\)/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    parent.appendChild(document.createTextNode(text.slice(last, match.index)))
    last = match.index + match[0].length
    const code = match[2], bold = match[3] ?? match[4], italic = match[5] ?? match[6], label = match[7], href = match[8]
    let node: HTMLElement
    if (code !== undefined) {
      node = document.createElement('code')
      node.textContent = code
    } else if (bold !== undefined || italic !== undefined) {
      node = document.createElement(bold !== undefined ? 'strong' : 'em')
      appendInline(node, bold ?? italic)
    } else {
      let protocol = ''
      try { protocol = new URL(href).protocol } catch {}
      if (protocol !== 'http:' && protocol !== 'https:') {
        parent.appendChild(document.createTextNode(match[0]))
        continue
      }
      const link = node = document.createElement('a')
      link.href = href
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      appendInline(node, label)
    }
    parent.appendChild(node)
  }
  parent.appendChild(document.createTextNode(text.slice(last)))
}

// shortcut: 自写的小渲染器，不支持数学、图片和多层嵌套；回答格式更复杂时再换库。
function renderMarkdown(text: string): DocumentFragment {
  const fragment = document.createDocumentFragment()
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const listItem = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
  const separator = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
  const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
  const isTable = (at: number) => lines[at].includes('|') && separator.test(lines[at + 1] ?? '')
  const startsBlock = (at: number) => /^\s*(#{1,6}\s|>|```)/.test(lines[at]) || listItem.test(lines[at]) || isTable(at)
  const add = <K extends keyof HTMLElementTagNameMap>(parent: Node, tag: K, inline?: string) => {
    const node = document.createElement(tag)
    if (inline !== undefined) appendInline(node, inline)
    parent.appendChild(node)
    return node
  }
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const heading = /^\s*(#{1,6})\s+(.*)$/.exec(line)
    if (!line.trim()) {
      i++
    } else if (/^\s*```/.test(line)) {
      const body = []
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) body.push(lines[i])
      i++
      add(add(fragment, 'pre'), 'code').textContent = body.join('\n')
    } else if (heading) {
      add(fragment, ('h' + heading[1].length) as 'h1', heading[2])
      i++
    } else if (/^\s*>/.test(line)) {
      const body = []
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*> ?/, ''))
      add(fragment, 'blockquote').appendChild(renderMarkdown(body.join('\n')))
    } else if (isTable(i)) {
      const table = add(fragment, 'table')
      const head = add(add(table, 'thead'), 'tr')
      for (const cell of cells(line)) add(head, 'th', cell)
      const body = add(table, 'tbody')
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) {
        const row = add(body, 'tr')
        for (const cell of cells(lines[i])) add(row, 'td', cell)
      }
    } else if (listItem.test(line)) {
      const ordered = (marker: string) => /\d/.test(marker)
      const first = listItem.exec(line)!
      const list = add(fragment, ordered(first[2]) ? 'ol' : 'ul')
      if (ordered(first[2]) && parseInt(first[2]) !== 1) list.setAttribute('start', String(parseInt(first[2])))
      let item: HTMLLIElement | undefined
      let nested: HTMLElement | undefined
      for (; i < lines.length; i++) {
        const match = listItem.exec(lines[i])
        if (match && match[1].length >= 2 && item) {
          nested ??= add(item, ordered(match[2]) ? 'ol' : 'ul')
          add(nested, 'li', match[3])
        } else if (match) {
          if (ordered(match[2]) !== (list.tagName === 'OL')) break
          item = add(list, 'li', match[3])
          nested = undefined
        } else if (lines[i].trim() && /^\s/.test(lines[i])) {
          item!.appendChild(document.createElement('br'))
          appendInline(item!, lines[i].trim())
        } else if (lines[i].trim() || !listItem.test(lines.slice(i).find(next => next.trim()) ?? '')) {
          break
        }
      }
    } else {
      const paragraph = add(fragment, 'p')
      for (; i < lines.length && lines[i].trim() && (paragraph.firstChild === null || !startsBlock(i)); i++) {
        if (paragraph.firstChild) paragraph.appendChild(document.createElement('br'))
        appendInline(paragraph, lines[i])
      }
    }
  }
  return fragment
}

const aiSettings = element<HTMLDetailsElement>('ai-settings')
const aiSettingsForm = element<HTMLFormElement>('ai-settings-form')
const aiSettingsStatus = element('ai-settings-status')
const aiUrl = element<HTMLInputElement>('ai-url')
const aiKey = element<HTMLInputElement>('ai-key')
const aiModel = element<HTMLInputElement>('ai-model')
const aiPromptAsk = element<HTMLTextAreaElement>('ai-prompt-ask')
const aiPromptTranslate = element<HTMLTextAreaElement>('ai-prompt-translate')
let aiConfigured = false

async function aiRequest(path: string, init?: RequestInit) {
  const response = await fetch('/api/ai/' + path, init)
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || 'AI 请求失败。')
  return response
}

function showAiSettings(settings: { url: string, model: string, prompts: { ask: string, translate: string }, configured: boolean, hasKey: boolean }) {
  aiUrl.value = settings.url
  aiModel.value = settings.model
  aiPromptAsk.value = settings.prompts.ask
  aiPromptTranslate.value = settings.prompts.translate
  aiKey.value = ''
  aiKey.placeholder = settings.hasKey ? '已保存' : ''
  aiConfigured = settings.configured
}

function openAiSettings(message: string) {
  settingsPanel.open = aiSettings.open = true
  aiSettingsStatus.textContent = message
  ;(aiUrl.value ? aiModel : aiUrl).focus()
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
  aiSettingsStatus.textContent = '正在保存…'
  try {
    const response = await aiRequest('settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: aiUrl.value.trim(), key: aiKey.value.trim(), model: aiModel.value.trim(),
        prompts: { ask: aiPromptAsk.value, translate: aiPromptTranslate.value },
      }),
    })
    showAiSettings(await response.json())
    aiSettingsStatus.textContent = '已保存。'
  } catch (error) {
    aiSettingsStatus.textContent = error instanceof Error ? error.message : String(error)
  } finally {
    save.disabled = false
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
    let buffer = ''
    read: for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      const lines = (buffer + chunk).split('\n')
      buffer = lines.pop()!
      for (const line of lines) {
        const data = line.match(/^data: ?(.*)/)?.[1].trim()
        if (!data) continue
        if (data === '[DONE]') break read
        text += JSON.parse(data).choices?.[0]?.delta?.content ?? ''
      }
      reply.replaceChildren(renderMarkdown(text))
    }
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
  if (addNote({ text, at: aiChat.excerpt.start, excerpt: aiChat.excerpt })) aiChatStatus.textContent = '已存为笔记。'
}

element('ai-chat-end').onclick = endAiChat
element('selection-ask').onclick = () => startAiChat('ask')
element('selection-translate').onclick = () => startAiChat('translate')

if (onComputer) {
  aiSettings.hidden = false
  void aiRequest('settings').then(response => response.json()).then(showAiSettings).catch(showError)
}
paintLibrary()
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
if (!onComputer) {
  element('sync-bar').hidden = false
  fileInput.closest('label')!.hidden = true
  addFolder.hidden = true
  paintSyncStatus()
}

navigator.serviceWorker?.register('/sw.js').catch(() => {})

void (async () => {
  if (onComputer) await syncLast().catch(showError)
  const last = readLast()
  if (last) await openBook(last.id).catch(showError)
  if (onComputer) await syncAll().catch(showError)
})()
