type Book = { bookId: string; title: string; author?: string; cover?: string; readerLink?: string; deepLink?: string }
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
const libraryButton = get<HTMLButtonElement>('library')
const status = get('weread-status')
const shelfStatus = get('weread-shelf-status')
const openLink = get<HTMLAnchorElement>('weread-link')
const exportButton = get<HTMLButtonElement>('weread-export')
const syncButton = get<HTMLButtonElement>('weread-sync')
const refreshButton = get<HTMLButtonElement>('weread-refresh')
let selected: Book | undefined
let snapshot: Snapshot | undefined
let loaded = false
let revision = 0
let shelfRevision = 0

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch('/api/weread/' + path, { ...options, cache: 'no-store' })
  if (response.status === 404 || response.status === 405) throw new Error('请重启阅迹服务以启用微信读书设置。')
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || '微信读书请求失败。')
  return data
}

function switchSource(showWeRead: boolean, focusTarget: HTMLElement) {
  libraryButton.setAttribute('aria-controls', showWeRead ? 'weread-library-sidebar' : 'local-library-sidebar')
  if (showWeRead && !loaded && !refreshButton.disabled) void loadShelf()
  window.dispatchEvent(new Event('reader:open-library'))
  if (local.hidden === showWeRead) return
  if (showWeRead) window.dispatchEvent(new Event('reader:leave-local'))
  local.hidden = showWeRead
  remote.hidden = !showWeRead
  if (!showWeRead) window.dispatchEvent(new Event('reader:enter-local'))
  get('reader-controls').classList.toggle('weread-active', showWeRead)
  focusTarget.focus()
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
  const current = ++shelfRevision
  refreshButton.disabled = true
  shelfStatus.textContent = '正在读取微信读书书架…'
  try {
    const { books } = await request<{ books: Book[] }>('shelf')
    if (current !== shelfRevision) return
    const list = get('weread-books')
    list.replaceChildren(...books.map(book => {
      const button = document.createElement('button')
      button.dataset.bookId = book.bookId
      const cover = document.createElement('span')
      cover.className = 'shelf-cover'
      cover.setAttribute('aria-hidden', 'true')
      if (book.cover && /^https:\/\//i.test(book.cover)) {
        const image = document.createElement('img')
        image.alt = ''
        image.loading = 'lazy'
        image.referrerPolicy = 'no-referrer'
        image.addEventListener('error', () => image.remove(), { once: true })
        image.src = book.cover
        cover.append(image)
      }
      const title = document.createElement('span')
      title.className = 'shelf-title'
      title.textContent = book.title.trimEnd().replace(/\.(?:txt|md|markdown|epub)$/i, '') || book.title
      button.append(cover, title)
      button.onclick = () => {
        window.dispatchEvent(new Event('reader:close-library'))
        selectBook(book)
      }
      return button
    }))
    loaded = true
    shelfStatus.textContent = books.length ? '' : '书架里暂无电子书。'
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
    if (current === shelfRevision) shelfStatus.textContent = String(error instanceof Error ? error.message : error)
  } finally {
    if (current === shelfRevision) refreshButton.disabled = false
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

const sidebarLocalButton = get<HTMLButtonElement>('sidebar-source-local')
const sidebarRemoteButton = get<HTMLButtonElement>('sidebar-source-weread')
sidebarLocalButton.onclick = () => switchSource(false, sidebarRemoteButton)
sidebarRemoteButton.onclick = () => switchSource(true, sidebarLocalButton)
refreshButton.onclick = () => { void loadShelf() }
syncButton.onclick = () => { if (selected) void syncBook(selected) }
exportButton.onclick = exportNotes

const keyForm = get<HTMLFormElement>('weread-key-form')
const keyInput = get<HTMLInputElement>('weread-key')
const keyStatus = get('weread-key-status')
const keySave = keyForm.querySelector('button')!

keyForm.onsubmit = async event => {
  event.preventDefault()
  keySave.disabled = true
  keyStatus.textContent = '正在保存…'
  try {
    await request('settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: keyInput.value.trim() }),
    })
    keyInput.value = ''
    keyStatus.textContent = '已保存。'
    revision++
    loaded = false
    selected = undefined
    snapshot = undefined
    exportButton.disabled = true
    get('weread-book').hidden = true
    get('weread-books').replaceChildren()
    void loadShelf()
  } catch (error) {
    keyStatus.textContent = error instanceof Error ? error.message : '保存失败，请重试。'
  } finally {
    keySave.disabled = false
  }
}
