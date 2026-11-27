type Book = { bookId: string; title: string; author?: string; readerLink?: string; deepLink?: string }
type Progress = { chapterUid?: string; chapterOffset?: number; progress?: number; updateTime?: number; recordReadingTime?: number }
type Highlight = { chapterUid?: string; markText?: string; range?: string }
type Note = { chapterUid?: string; chapterName?: string; abstract?: string; content?: string; range?: string }
type Snapshot = {
  progress: Progress
  highlights: Highlight[]
  notes: Note[]
  chapters: { chapterUid: string; title: string }[]
}

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const local = get('local-layout')
const remote = get('weread-layout')
const localButton = get<HTMLButtonElement>('source-local')
const remoteButton = get<HTMLButtonElement>('source-weread')
const status = get('weread-status')
const openLink = get<HTMLAnchorElement>('weread-link')
const exportButton = get<HTMLButtonElement>('weread-export')
const syncButton = get<HTMLButtonElement>('weread-sync')
const refreshButton = get<HTMLButtonElement>('weread-refresh')
let selected: Book | undefined
let snapshot: Snapshot | undefined
let loaded = false
let revision = 0

async function request<T>(path: string): Promise<T> {
  const response = await fetch('/api/weread/' + path, { cache: 'no-store' })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || '微信读书请求失败。')
  return data
}

function switchSource(showWeRead: boolean) {
  if (local.hidden === showWeRead) return
  if (showWeRead) window.dispatchEvent(new Event('reader:leave-local'))
  local.hidden = showWeRead
  remote.hidden = !showWeRead
  get('local-controls').hidden = showWeRead
  localButton.setAttribute('aria-pressed', String(!showWeRead))
  remoteButton.setAttribute('aria-pressed', String(showWeRead))
  if (!showWeRead) window.dispatchEvent(new Event('reader:enter-local'))
  if (showWeRead && !loaded && !refreshButton.disabled) void loadShelf()
}

function displayLink(book: Book) {
  openLink.hidden = true
  openLink.removeAttribute('href')
  for (const [target, title] of [[book.readerLink, '在微信读书打开'], [book.deepLink, '查看微信读书详情']]) {
    if (!target) continue
    try {
      const url = new URL(target)
      if (url.protocol !== 'https:' || url.hostname !== 'weread.qq.com') continue
      openLink.href = url.href
      openLink.textContent = title
      openLink.hidden = false
      break
    } catch {
      continue
    }
  }
}

function progressLines(data: Snapshot): string[] {
  const { progress } = data
  const lines: string[] = []
  if (Number.isFinite(progress.progress)) lines.push('阅读进度：' + progress.progress + '%')
  if (progress.chapterUid) {
    const chapter = data.chapters.find(item => String(item.chapterUid) === String(progress.chapterUid))
    lines.push('当前章节：' + (chapter?.title || progress.chapterUid))
  }
  if (Number.isFinite(progress.chapterOffset)) lines.push('章节内偏移：' + progress.chapterOffset)
  if (Number.isFinite(progress.recordReadingTime)) {
    const seconds = progress.recordReadingTime!
    lines.push('累计阅读：' + Math.floor(seconds / 3600) + ' 小时 ' + Math.floor(seconds % 3600 / 60) + ' 分 ' + seconds % 60 + ' 秒')
  }
  if (Number(progress.updateTime) > 0) lines.push('最后阅读时间：' + new Date(Number(progress.updateTime) * 1000).toLocaleString('zh-CN'))
  return lines
}

function entries(data: Snapshot) {
  const chapterTitle = new Map(data.chapters.map(chapter => [String(chapter.chapterUid), chapter.title]))
  return [...data.highlights.map(highlight => ({
    title: '划线 · ' + (chapterTitle.get(String(highlight.chapterUid)) || highlight.chapterUid || '全书'),
    range: highlight.range,
    quote: highlight.markText,
    text: '',
  })), ...data.notes.map(note => ({
    title: '笔记 · ' + (note.chapterName || chapterTitle.get(String(note.chapterUid)) || note.chapterUid || '全书'),
    range: note.range,
    quote: note.abstract,
    text: note.content,
  }))]
}

function paintSnapshot(data: Snapshot) {
  get('weread-progress').textContent = progressLines(data).join(' · ') || '微信读书暂无进度记录。'
  const rows = entries(data).map(item => {
    const row = document.createElement('section')
    const title = document.createElement('h3')
    title.textContent = item.title
    row.append(title)
    if (item.quote) {
      const quote = document.createElement('blockquote')
      quote.textContent = item.quote
      row.append(quote)
    }
    if (item.text) {
      const text = document.createElement('p')
      text.textContent = item.text
      row.append(text)
    }
    return row
  })
  get('weread-notes').replaceChildren(...rows)
  if (!rows.length) get('weread-notes').textContent = '暂无划线或笔记。'
}

async function syncBook(book: Book) {
  const current = ++revision
  syncButton.disabled = true
  status.textContent = '正在同步进度和笔记…'
  try {
    const data = await request<Snapshot>('books/' + encodeURIComponent(book.bookId))
    if (current !== revision) return
    snapshot = data
    paintSnapshot(data)
    exportButton.disabled = false
    status.textContent = ''
  } catch (error) {
    if (current === revision) status.textContent = String(error instanceof Error ? error.message : error)
  } finally {
    if (current === revision) syncButton.disabled = false
  }
}

function selectBook(book: Book) {
  selected = book
  snapshot = undefined
  exportButton.disabled = true
  const bookList = get('weread-books')
  for (const button of bookList.querySelectorAll('button')) {
    button.toggleAttribute('aria-current', button.dataset.bookId === book.bookId)
    if (button.hasAttribute('aria-current')) button.setAttribute('aria-current', 'true')
  }
  get('weread-title').textContent = book.title
  get('weread-author').textContent = book.author || ''
  get('weread-progress').textContent = ''
  get('weread-notes').replaceChildren()
  get('weread-book').hidden = false
  displayLink(book)
  void syncBook(book)
}

async function loadShelf() {
  refreshButton.disabled = true
  status.textContent = '正在读取微信读书书架…'
  try {
    const { books } = await request<{ books: Book[] }>('shelf')
    const list = get('weread-books')
    list.replaceChildren(...books.map(book => {
      const button = document.createElement('button')
      button.dataset.bookId = book.bookId
      button.textContent = book.title + (book.author ? ' · ' + book.author : '')
      button.onclick = () => selectBook(book)
      return button
    }))
    loaded = true
    const retained = books.find(book => book.bookId === selected?.bookId)
    if (retained) {
      selectBook(retained)
    } else {
      revision++
      selected = undefined
      snapshot = undefined
      get('weread-book').hidden = true
      status.textContent = books.length ? '请选择一本书。' : '书架里暂无电子书。'
    }
  } catch (error) {
    status.textContent = String(error instanceof Error ? error.message : error)
  } finally {
    refreshButton.disabled = false
  }
}

function exportNotes() {
  if (!selected || !snapshot) return
  const lines = ['# 微信读书阅读记录', '', '书名：' + selected.title, '书籍 ID：' + selected.bookId]
  if (selected.author) lines.push('作者：' + selected.author)
  if (!openLink.hidden) lines.push('微信读书：' + openLink.href)
  lines.push('', '## 阅读进度', '', ...progressLines(snapshot), '', '## 划线与笔记', '')
  for (const entry of entries(snapshot)) {
    lines.push('### ' + entry.title, '')
    if (entry.range) lines.push('原文范围：' + entry.range, '')
    if (entry.quote) lines.push(...entry.quote.split('\n').map(line => '> ' + line), '')
    if (entry.text) lines.push(entry.text, '')
  }
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = selected.title + '.weread.md'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

localButton.onclick = () => switchSource(false)
remoteButton.onclick = () => switchSource(true)
refreshButton.onclick = () => { void loadShelf() }
syncButton.onclick = () => { if (selected) void syncBook(selected) }
exportButton.onclick = exportNotes
