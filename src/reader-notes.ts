import { addNote, editNote, lastUnderline, redrawnExcerpts, removeNotes, underlineMarks, underlinesIn, type Marks } from './notes.js'
import { paintChoices } from './sidebar-choices.js'
import type { ReadingBlocks } from './reading-blocks.js'
import type { Book, Excerpt, FreeNotePosition, Note, Position, Record } from './sync.js'

type ReaderNotesContext = {
  content: HTMLElement
  readingBlocks: ReadingBlocks
  selectionActions: HTMLElement
  notebookPanel: HTMLDetailsElement
  status: HTMLElement
  currentBook: () => Book | undefined
  currentRecord: () => Record
  currentPosition: (top?: number) => Position
  navigate: (index: number) => void
  markReturn: () => void
  commitRecord: (record: Record) => boolean
  renderExcerptBlocks: (excerpt: Excerpt) => void
  paintSidebar: () => void
  showSelectionActions: (visible: boolean) => void
}

export function createReaderNotes({
  content, readingBlocks, selectionActions, notebookPanel, status, currentBook, currentRecord,
  currentPosition, navigate, markReturn, commitRecord, renderExcerptBlocks, paintSidebar,
  showSelectionActions,
}: ReaderNotesContext) {
  const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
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
  let menuExcerpt: Excerpt | undefined
  let menuRange: Range | undefined
  let menuClick: { x: number; y: number } | undefined
  let underlines: Marks = new Map()
  let noteUnderlines: Marks = new Map()
  const notes = element('notes')
  const notesFilter = element<HTMLSelectElement>('notes-filter')
  const notesSelect = element<HTMLButtonElement>('notes-select')
  const notesDelete = element<HTMLButtonElement>('notes-delete')
  const notesCancel = element<HTMLButtonElement>('notes-cancel')
  const notesTools = element('notes-tools')
  let selectedNotes: Set<string> | undefined
  const openNoteGroups = new Set<string>()

  function paintNotes() {
    const filter = notesFilter.value
    const visible = currentRecord().notes.filter(item => filter === 'all' ||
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
    const book = currentBook()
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
    if (!currentBook() || !selection?.size || !window.confirm('删除所选的 ' + selection.size + ' 条记录？')) return
    if (!deleteNotes(selection)) return
    selectedNotes = undefined
    paintNotes()
    if (notesSelect.disabled) notebookPanel.querySelector('summary')?.focus()
    else notesSelect.focus()
  }

  function resetSelectionMenu() {
    menuExcerpt = undefined
    freeNoteTarget = undefined
    selectionActions.hidePopover()
  }

  function rangePosition(node: Node, offset: number): Position | undefined {
    const book = currentBook()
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
    const marks = underlineMarks(currentRecord(), currentBook()?.blocks ?? [])
    underlines = marks.underlines
    noteUnderlines = marks.notes
  }

  function deleteNotes(ids: ReadonlySet<string>) {
    const previous = currentRecord()
    if (!commitRecord(removeNotes(previous, ids))) return false
    if (editingNoteId && ids.has(editingNoteId)) closeNoteEditor()
    rebuildUnderlines()
    const updated = currentRecord()
    for (const excerpt of redrawnExcerpts(previous, updated)) renderExcerptBlocks(excerpt)
    paintMarginNotes()
    return true
  }

  document.addEventListener('keydown', event => {
    if (!currentBook() || element('local-layout').hidden || event.defaultPrevented || event.isComposing ||
        !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.key.toLowerCase() !== 'z') return
    const target = event.target
    if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return
    const item = lastUnderline(currentRecord())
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
    const previous = currentRecord()
    if (!commitRecord(addNote(previous, item))) return false
    rebuildUnderlines()
    const updated = currentRecord()
    for (const excerpt of redrawnExcerpts(previous, updated)) renderExcerptBlocks(excerpt)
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
    const point = menuClick
      ? new DOMRect(viewport.left + menuClick.x, viewport.top + menuClick.y - content.scrollTop, 1, 1)
      : free && new DOMRect(viewport.left + free.x * content.clientWidth,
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
      menuClick = undefined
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

  function openSelectionMenu(x: number, y: number, button: number, anchorAtClick = false) {
    if (!currentBook()) return false
    const selected = readSelection()
    const range = selected && getSelection()?.getRangeAt(0)
    const onSelection = range && (button !== 2 ||
      Array.from(range.getClientRects()).some(rect => containsPoint(rect, x, y)))
    const target = document.elementFromPoint(x, y)
    if (!onSelection && (button !== 2 || pointsAtText(x, y) || target?.closest('img, a, button'))) return false
    menuExcerpt = onSelection ? selected : undefined
    menuRange = onSelection ? range.cloneRange() : undefined
    const viewport = content.getBoundingClientRect()
    menuClick = anchorAtClick && onSelection
      ? { x: x - viewport.left, y: y - viewport.top + content.scrollTop }
      : undefined
    freeNoteTarget = onSelection ? undefined : {
      at: currentPosition(),
      free: { x: (x - viewport.left) / content.clientWidth, y: y - viewport.top + content.scrollTop },
    }
    freeNoteAction.hidden = !!onSelection
    element('selection-note').hidden = element('selection-underline').hidden = !onSelection
    element('selection-remove-underline').hidden = !onSelection || !underlinesIn(currentRecord(), selected).length
    showSelectionActions(Boolean(onSelection))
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
    if (openSelectionMenu(event.clientX, event.clientY, event.button, true)) event.preventDefault()
  })

  freeNoteAction.onclick = () => {
    const target = freeNoteTarget
    if (!currentBook() || !target?.free) return
    selectionActions.hidePopover()
    // A free note stores an absolute document coordinate.
    const before = content.scrollTop
    readingBlocks.finish()
    target.free = { ...target.free, y: target.free.y + content.scrollTop - before }
    openNoteEditor(target)
  }

  element('selection-note').onclick = () => {
    if (!currentBook() || !menuExcerpt || !menuRange) return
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
    const book = currentBook()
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
    const book = currentBook()
    for (const { card } of savedMarginNotes) {
      marginNoteResize.unobserve(card)
      card.remove()
    }
    savedMarginNotes = []
    if (book && !book.pdf && !book.pdfUrl) {
      for (const note of currentRecord().notes) {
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
    if (commitRecord(editNote(currentRecord(), id, { at, free }, new Date().toISOString()))) {
      saved.note = currentRecord().notes.find(item => item.id === id)!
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
    const epubTail = currentBook()?.epub ? parseFloat(getComputedStyle(content, '::after').height) || 0 : 0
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
    if (!currentBook() || !noteDraft) return
    const text = noteEditorText.value.trim()
    if (!text) return
    const id = editingNoteId
    if (id) {
      const fields = noteDraft.free ? { text, at: noteDraft.at, free: noteDraft.free } : { text }
      if (!commitRecord(editNote(currentRecord(), id, fields, new Date().toISOString()))) return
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
    if (!currentBook() || !selected || !deleteNotes(new Set(underlinesIn(currentRecord(), selected).map(item => item.id)))) return
    paintNotes()
    selectionActions.hidePopover()
  }

  element('selection-underline').onclick = () => {
    const selected = menuExcerpt
    if (!currentBook() || !selected) return
    if (!createNote({ text: '', at: selected.start, excerpt: selected, underline: true })) return
    selectionActions.hidePopover()
  }


  return {
    closeNoteEditor,
    get editing() { return !!noteDraft },
    resetSelectionMenu,
    get menuExcerpt() { return menuExcerpt },
    paintNotes,
    paintMarginNotes,
    layoutMarginNotes,
    resetSelection() { selectedNotes = undefined },
    showList(visible: boolean) { notes.hidden = notesTools.hidden = notesFilter.hidden = !visible },
    noteGroup,
    createNote,
    rebuildUnderlines,
    underlineRanges(index: number) { return underlines.get(index) },
    noteRanges(index: number) { return noteUnderlines.get(index) },
  }
}
