import type { Block, Hit } from './document.js'

type Position = { block: number; offset: number }
type Session = { start: string; end: string | null; from: Position; to: Position }
type Excerpt = { text: string; start: Position; end: Position }
type Note = { text: string; at: Position; excerpt?: Excerpt }
type Record = { position: Position; sessions: Session[]; notes: Note[] }
type BookInfo = { id: string; name: string }
type Book = BookInfo & { blocks: Block[] }

const pageSize = 48
const origin: Position = { block: 0, offset: 0 }
const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const content = element('content')
const noteInput = element<HTMLTextAreaElement>('note')
const quote = element('quote')
const results = element('results')
const status = element('status')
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
let page = 0
let fontSize = readLocal('fontSize', 20)
let excerpt: Excerpt | undefined
let captured: Excerpt | undefined
let searchDocumentId: string | undefined
let renderedHit: Hit | undefined
let openRevision = 0
let searchRevision = 0
let scrollTimer: number | undefined

function paintLibrary() {
  element('books').replaceChildren(...library.map(info => {
    const button = document.createElement('button')
    button.textContent = info.name
    if (info.id === book?.id) button.setAttribute('aria-current', 'true')
    button.onclick = () => { void openBook(info.id).catch(showError) }
    return button
  }))
}

function positionLabel(position: Position) {
  return '第 ' + (position.block + 1) + ' 段 · 原文偏移 ' + position.offset
}

function positionPercentage(position: Position) {
  return Math.min(100, Math.round((position.block + 1) * 100 / (book?.blocks.length || 1)))
}

function paintProgress() {
  element('progress').textContent = '约 ' + positionPercentage(record.position) + '% · 第 ' + (record.position.block + 1) + ' 段'
}

function paintSidebar() {
  element('history').replaceChildren(...record.sessions.slice().reverse().map(item => {
    const row = document.createElement('p')
    row.textContent = new Date(item.start).toLocaleString() + ' → ' +
      (item.end ? new Date(item.end).toLocaleString() : item === session ? '阅读中' : '结束时间缺失') +
      '\n' + positionLabel(item.from) + ' → ' + positionLabel(item.to)
    return row
  }))
  element('notes').replaceChildren(...record.notes.slice().reverse().map(item => {
    const row = document.createElement('p')
    row.textContent = [item.excerpt?.text, item.text].filter(Boolean).join('\n')
    const jump = document.createElement('button')
    jump.textContent = positionLabel(item.at)
    jump.onclick = () => navigate(item.at.block)
    row.append(document.createElement('br'), jump)
    return row
  }))
  element('session').textContent = session ? '结束阅读' : '开始阅读'
}

function saveRecord() {
  if (book) saveLocal('record.' + book.id, record)
}

function currentPosition(): Position {
  const top = content.getBoundingClientRect().top + content.clientTop
  const blocks = Array.from(content.children) as HTMLElement[]
  const visible = blocks.find(block => block.getBoundingClientRect().bottom > top) || blocks.at(-1)
  const index = visible ? Number(visible.dataset.index) : page * pageSize
  return { block: index, offset: book?.blocks[index]?.offset || 0 }
}

function checkpoint() {
  if (!book || element('local-layout').hidden) return
  clearTimeout(scrollTimer)
  record.position = currentPosition()
  if (session) session.to = record.position
  saveRecord()
  paintProgress()
}

function startSession() {
  if (!book || session || element('local-layout').hidden) return
  session = { start: new Date().toISOString(), end: null, from: record.position, to: record.position }
  record.sessions.push(session)
  saveRecord()
  paintSidebar()
}

function endSession() {
  if (!book) return
  checkpoint()
  if (!session) return
  session.end = new Date().toISOString()
  session = undefined
  saveRecord()
  paintSidebar()
}

function renderBlock(text: string, index: number, markdown: boolean, hit?: Hit) {
  const heading = markdown ? /^(#{1,6})[ \t]+(?=\S)/u.exec(text) : null
  const block = document.createElement(heading ? 'h' + Math.min(6, heading[1].length + 1) : 'p')
  block.dataset.index = String(index)
  if (!text) {
    block.textContent = '\u00a0'
    block.className = 'blank'
    return block
  }

  function append(parent: HTMLElement, start: number, end: number) {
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

  function appendSyntax(start: number, end: number) {
    const syntax = document.createElement('span')
    // Keep the source text in the DOM so Range offsets still refer to the original.
    syntax.hidden = !hit || hit.start >= end || hit.start + hit.length <= start
    append(syntax, start, end)
    block.append(syntax)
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

function navigate(index: number, hit?: Hit) {
  if (!book) return
  index = Math.max(0, Math.min(book.blocks.length - 1, index))
  const nextPage = Math.floor(index / pageSize)
  if (page !== nextPage || renderedHit !== hit || !content.firstChild) {
    page = nextPage
    renderedHit = hit
    const first = page * pageSize
    const markdown = /\.m(?:d|arkdown)$/i.test(book.name)
    content.replaceChildren(...book.blocks.slice(first, first + pageSize).map(({ text }, offset) => {
      const index = first + offset
      return renderBlock(text, index, markdown, hit?.block === index ? hit : undefined)
    }))
  }
  const target = content.children[index % pageSize]
  const anchor = hit ? target?.querySelector('mark') || target : target
  const last = content.lastElementChild as HTMLElement | null
  last?.style.removeProperty('margin-bottom')
  if (anchor && (index !== page * pageSize || hit)) {
    const scrollTop = Math.ceil(content.scrollTop + anchor.getBoundingClientRect().top -
      content.getBoundingClientRect().top - content.clientTop)
    const maxScroll = content.scrollHeight - content.clientHeight
    if (last && scrollTop > maxScroll) {
      const remaining = last.getBoundingClientRect().bottom - anchor.getBoundingClientRect().top
      last.style.marginBottom = Math.max(0, Math.ceil(content.clientHeight - remaining)) + 'px'
    }
    content.scrollTop = scrollTop
  } else {
    content.scrollTop = 0
  }
  const count = Math.ceil(book.blocks.length / pageSize)
  element('page').textContent = (page + 1) + ' / ' + count
  element<HTMLButtonElement>('prev').disabled = page === 0
  element<HTMLButtonElement>('next').disabled = page + 1 === count
  checkpoint()
}

function resetExcerpt() {
  excerpt = undefined
  captured = undefined
  quote.hidden = true
  quote.textContent = ''
}

async function openBook(id: string) {
  const revision = ++openRevision
  if (book?.id === id) return
  const loaded = await loadBook(id)
  if (revision !== openRevision) return
  if (!loaded) throw new Error('找不到文档')
  endSession()
  searchRevision++
  book = loaded
  record = readLocal<Record>('record.' + id, { position: origin, sessions: [], notes: [] })
  saveLocal('lastBook', id)
  noteInput.value = ''
  resetExcerpt()
  results.replaceChildren()
  element<HTMLInputElement>('query').value = ''
  element('title').textContent = book.name
  element('empty').hidden = true
  element('reader').hidden = false
  element('notebook').hidden = false
  content.replaceChildren()
  navigate(record.position.block)
  startSession()
  paintLibrary()
}

function showError(error: unknown) {
  status.textContent = error instanceof Error ? error.message : String(error)
}

const fileInput = element<HTMLInputElement>('file')
fileInput.hidden = false
fileInput.onchange = async () => {
  const file = fileInput.files?.[0]
  fileInput.value = ''
  if (!file) return
  status.textContent = '正在导入…'
  try {
    const parsed = await processDocument<{ id: string; blocks: Block[] }>({ kind: 'parse', text: await file.text() })
    if (!parsed.blocks.some(block => block.text.trim())) throw new Error('文档没有可阅读的文字')
    if (!library.some(info => info.id === parsed.id)) {
      await storeBook({ ...parsed, name: file.name })
      library = [...library, { id: parsed.id, name: file.name }]
      status.textContent = ''
      saveLocal('library', library)
    } else {
      status.textContent = '这份文档已在书库中。'
    }
    await openBook(parsed.id)
  } catch (error) {
    showError(error)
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
      button.onclick = () => navigate(hit.block, hit)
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

function captureSelection() {
  const selection = getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  const start = rangePosition(range.startContainer, range.startOffset)
  const end = rangePosition(range.endContainer, range.endOffset)
  const text = selection.toString().trim()
  if (start && end && text) excerpt = { start, end, text }
}

content.addEventListener('pointerup', captureSelection)
content.addEventListener('keyup', captureSelection)
element('capture').onmousedown = event => event.preventDefault()
element('capture').onclick = () => {
  captureSelection()
  if (!excerpt) {
    status.textContent = '请先在正文中选择要摘录的文字。'
    return
  }
  status.textContent = ''
  captured = excerpt
  quote.textContent = captured.text
  quote.hidden = false
}

element('save-note').onclick = () => {
  if (!book) return
  const text = noteInput.value.trim()
  const selected = captured
  if (!text && !selected) return
  record.notes.push({ text, at: selected?.start || currentPosition(), excerpt: selected })
  saveRecord()
  noteInput.value = ''
  resetExcerpt()
  paintSidebar()
}

element('export').onclick = () => {
  if (!book) return
  checkpoint()
  const lines = ['# 阅读记录', '', '文档：' + book.name, '文档 ID：' + book.id,
    '当前位置：' + positionLabel(record.position) + '（约 ' + positionPercentage(record.position) + '%）',
    '', '## 阅读会话', '']
  for (const item of record.sessions) {
    lines.push('- ' + item.start + ' → ' + (item.end || (item === session ? '进行中' : '结束时间缺失')) +
      ' · ' + positionLabel(item.from) + ' → ' + positionLabel(item.to))
  }
  lines.push('', '## 摘录与笔记', '')
  for (const item of record.notes) {
    lines.push('### ' + positionLabel(item.at), '')
    if (item.excerpt) lines.push('摘录结束位置：' + positionLabel(item.excerpt.end), '',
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

element('session').onclick = () => {
  if (session) endSession()
  else startSession()
}
element('prev').onclick = () => navigate((page - 1) * pageSize)
element('next').onclick = () => navigate((page + 1) * pageSize)
content.onscroll = () => {
  clearTimeout(scrollTimer)
  scrollTimer = window.setTimeout(checkpoint, 120)
}

function resizeFont(delta: number) {
  const position = book ? currentPosition() : origin
  fontSize = Math.min(36, Math.max(14, fontSize + delta))
  content.style.setProperty('--reading-size', fontSize + 'px')
  if (delta) saveLocal('fontSize', fontSize)
  if (book) navigate(position.block)
}

element('smaller').onclick = () => resizeFont(-2)
element('larger').onclick = () => resizeFont(2)
window.addEventListener('reader:leave-local', endSession)
window.addEventListener('reader:enter-local', startSession)
window.addEventListener('pagehide', endSession)
window.addEventListener('pageshow', event => {
  if (event.persisted) startSession()
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) checkpoint()
})
paintLibrary()
resizeFont(0)
const last = readLocal<string | undefined>('lastBook', undefined)
if (last) void openBook(last).catch(showError)
