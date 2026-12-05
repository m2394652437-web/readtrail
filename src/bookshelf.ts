import { addGroup, folderPile, groupPath, insideGroup, moveBooks, moveGroup, orderTiles, removeGroup, renameGroup, shelfDrop, type ShelfBook, type ShelfGroup } from './shelf.js'
import { renderPdfCover } from './pdf.js'
import { readEpub, type Epub } from './epub.js'
import type { Block } from './document.js'
import type { Book, BookInfo } from './sync.js'

export function bookFileName(name: string) {
  return name.slice(name.lastIndexOf('/') + 1) || name
}

export function bookDisplayName(name: string) {
  return name.trimEnd().replace(/\.(?:txt|md|markdown|epub|pdf)$/i, '') || name
}

type BookshelfServices = {
  readLocal: <T>(key: string, fallback: T) => T
  saveLocal: (key: string, value: unknown) => boolean
  onComputer: boolean
  currentBookId: () => string | undefined
  openBook: (id: string, refresh?: boolean) => Promise<boolean>
  setBookshelf: (expanded: boolean) => void
  showError: (error: unknown) => void
  loadBook: (id: string) => Promise<Book | undefined>
  loadStoredBook: (id: string) => Promise<(Book & { pdfCover?: Blob }) | undefined>
  storeBook: (book: Book) => Promise<void>
  savePdfCover: (id: string, image: Blob) => Promise<void>
  processDocument: <T>(request: object) => Promise<T>
  queueUpload: (book: Book) => void
  syncBeforeShelfDelete: (info: BookInfo) => Promise<void>
  prepareStoredBookDeletion: (id: string) => Promise<() => Promise<void>>
  closeDeletedBook: (info: BookInfo) => void
  removeRemoteCopy: (id: string) => Promise<void>
}

export function createBookshelf({
  readLocal, saveLocal, onComputer, currentBookId, openBook, setBookshelf, showError,
  loadBook, loadStoredBook, storeBook, savePdfCover, processDocument, queueUpload,
  syncBeforeShelfDelete, prepareStoredBookDeletion, closeDeletedBook, removeRemoteCopy,
}: BookshelfServices) {
  const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
  const status = element('status')
  const bookActions = element('book-actions')
  const removeShelfFolder = element<HTMLButtonElement>('remove-shelf-folder')
  const removeBookButton = element<HTMLButtonElement>('remove-book')
  const bookGroupSelect = element<HTMLSelectElement>('book-group')
  const moveShelfBook = element<HTMLButtonElement>('move-shelf-book')
  const ungroupShelfBook = element<HTMLButtonElement>('ungroup-shelf-book')
  const moveShelfDialog = element<HTMLDialogElement>('move-shelf-dialog')
  const moveShelfForm = element<HTMLFormElement>('move-shelf-form')
  const moveShelfList = element('move-shelf-list')
  const moveShelfStatus = element('move-shelf-status')
  const confirmShelfMove = element<HTMLButtonElement>('confirm-shelf-move')
  const shelfTree = element('shelf-tree')
  const shelfTreeToggle = element<HTMLButtonElement>('shelf-tree-toggle')
  const shelfMoreMenu = element('shelf-more-menu')
  const moveShelfFolder = element<HTMLButtonElement>('move-shelf-folder')
  const renameShelfFolder = element<HTMLButtonElement>('rename-shelf-folder')
  const folderMoveDialog = element<HTMLDialogElement>('folder-move-dialog')
  const folderMoveForm = element<HTMLFormElement>('folder-move-form')
  const folderMoveTarget = element<HTMLSelectElement>('folder-move-target')
  const folderMoveStatus = element('folder-move-status')
  const createShelfGroup = element<HTMLButtonElement>('create-shelf-group')
  const shelfGroupStatus = element('shelf-group-status')
  const selectShelfBooks = element<HTMLButtonElement>('select-shelf-books')
  const finishShelfSelection = element<HTMLButtonElement>('finish-shelf-selection')
  const shelfSelection = element('shelf-selection')
  const shelfGrid = element('books')
  const localShelf = element('local-library-sidebar')
  const selectAllShelfBooks = element<HTMLButtonElement>('select-all-shelf-books')
  const shelfSelectionCount = element('shelf-selection-count')
  const moveSelectedShelfBooks = element<HTMLButtonElement>('move-selected-shelf-books')
  const deleteSelectedShelfBooks = element<HTMLButtonElement>('delete-selected-shelf-books')
  const moveShelfChoices = element('move-shelf-choices')
  const moveShelfSelectionCount = element('move-shelf-selection-count')
  const allShelfGroups = '*'
  const ungroupedShelf = ''
  const fileInput = element<HTMLInputElement>('file')
  const folderInput = element<HTMLInputElement>('folder')
  const addFolder = element<HTMLButtonElement>('add-folder')
  const folderStatus = element('folder-status')

  let library = readLocal<ShelfBook[]>('library', []).map(info => ({ ...info, name: bookFileName(info.name) }))
  let shelfGroups = readLocal<ShelfGroup[]>('shelfGroups', [])
  let shelfRootOrder = readLocal<string[]>('shelfRootOrder', [])
  let shelfFolderOrders = readLocal<Record<string, string[]>>('shelfFolderOrders', {})
  let shelfFilter = allShelfGroups
  let selectedShelfBooks: Set<string> | undefined
  let shelfMoveSelection: ReadonlySet<string> | undefined
  const pendingPdfCovers = new Map<string, Promise<Blob | null>>()
  let pdfCoverQueue: Promise<unknown> = Promise.resolve()
  const pdfCoverObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const cover = entry.target as HTMLElement
      if (!entry.isIntersecting || !cover.isConnected) continue
      pdfCoverObserver.unobserve(cover)
      void loadShelfCover(cover.dataset.pdfId!, cover).catch(() => {})
    }
  })

  async function loadPdfCover(id: string): Promise<Blob | null> {
    const pending = pendingPdfCovers.get(id)
    if (pending) return pending
    const task = pdfCoverQueue.then(async () => {
      const stored = await loadStoredBook(id)
      if (!stored?.pdf) return null
      if (stored.pdfCover) return stored.pdfCover
      const image = await renderPdfCover(stored.pdf)
      if (image) await savePdfCover(id, image).catch(() => {})
      return image
    }).catch(() => null).finally(() => pendingPdfCovers.delete(id))
    pendingPdfCovers.set(id, task)
    pdfCoverQueue = task
    return task
  }

  // Folder piles repaint the same covers often, and an EPUB cover costs a whole-book read.
  // shortcut: covers stay in memory until reload, add eviction if large libraries run short of memory.
  const shelfCovers = new Map<string, Promise<Blob | null | undefined>>()

  async function loadShelfCover(id: string, cover: HTMLElement) {
    let pending = shelfCovers.get(id)
    if (!pending) {
      pending = id.startsWith('pdf-') ? loadPdfCover(id) : loadBook(id).then(book => epubCover(book?.epub))
      shelfCovers.set(id, pending)
      pending.catch(() => shelfCovers.delete(id))
    }
    const asset = await pending
    if (!asset || !cover.isConnected) return
    const image = document.createElement('img')
    image.alt = ''
    const url = URL.createObjectURL(asset)
    image.src = url
    try {
      await image.decode()
      if (cover.isConnected) cover.append(image)
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  function epubCover(epub?: Epub) {
    if (!epub) return
    // Older imports already stored cover images alongside the other EPUB assets.
    const coverChapter = epub.landmarks?.find(entry => /^(封面|cover)$/i.test(entry.title.trim()))?.target.chapter ??
      epub.chapters.findIndex(chapter => /^(封面|cover)$/i.test(chapter.title.trim()))
    const key = epub.coverKey ?? (epub.images.find(image => image.chapter === coverChapter || /(?:^| · )封面$|^cover$/i.test(image.alt.trim())) ??
      epub.images.find(image => /(?:^|\/)cover\.[^/]+$/i.test(image.key)))?.key
    return epub.assets.find(([assetKey]) => assetKey === key)?.[1]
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

  function shelfTileKey(tile: HTMLElement) {
    return tile.dataset.groupId ? 'group:' + tile.dataset.groupId : 'book:' + tile.dataset.id
  }

  function saveShelfTileOrder() {
    const group = currentShelfGroup()
    const tiles = shelfGrid.querySelectorAll<HTMLButtonElement>(':scope > button')
    const order = Array.from(tiles, shelfTileKey)
    const previous = group ? shelfFolderOrders[group.id] ?? [] : shelfRootOrder
    if (order.length === previous.length && order.every((key, index) => key === previous[index])) return
    const folderOrders = group && { ...shelfFolderOrders, [group.id]: order }
    if (folderOrders ? saveLocal('shelfFolderOrders', folderOrders) : saveLocal('shelfRootOrder', order)) {
      if (folderOrders) shelfFolderOrders = folderOrders
      else shelfRootOrder = order
      paintShelfGroups()
    } else {
      paintLibrary()
      showShelfGroupStatus(status.textContent ?? '')
    }
  }

  function enableShelfDrag(button: HTMLButtonElement) {
    const folderTile = !!button.dataset.groupId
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
      const touchBody = event.pointerType === 'touch' && !(event.target as Element).closest('.shelf-drag-handle')
      if (touchBody && !folderTile) return
      const listeners = new AbortController()
      const options = { signal: listeners.signal }
      const start = button.getBoundingClientRect()
      const grab = { x: event.clientX - start.left, y: event.clientY - start.top }
      moved = false

      let highlighted: HTMLButtonElement | undefined

      function highlight(tile?: HTMLButtonElement) {
        if (highlighted === tile) return
        highlighted?.classList.remove('drop-target')
        highlighted = tile
        tile?.classList.add('drop-target')
      }

      function shelfTarget(pointer: { clientX: number; clientY: number }) {
        return document.elementsFromPoint(pointer.clientX, pointer.clientY)
          .map(hit => hit.closest<HTMLButtonElement>('#books > button'))
          .find(tile => tile && tile !== button) ?? undefined
      }

      function dropAt(pointer: { clientX: number; clientY: number }) {
        const target = shelfTarget(pointer)
        if (!target) return {}
        const tiles = Array.from(shelfGrid.children)
        const { left, width } = target.getBoundingClientRect()
        const drop = shelfDrop(tiles.indexOf(button), { index: tiles.indexOf(target), folder: !!target.dataset.groupId, left, width }, pointer.clientX)
        return { target, drop }
      }

      function follow(pointer: { clientX: number; clientY: number }) {
        const { target, drop } = dropAt(pointer)
        highlight(drop === 'into' ? target : undefined)
        // A tile still sliding away would bounce straight back under the pointer.
        if (target && (drop === 'before' || drop === 'after') && !target.getAnimations().length) {
          slideBooks(() => drop === 'after' ? target.after(button) : target.before(button), button)
        }
        button.style.translate = ''
        const slot = button.getBoundingClientRect()
        button.style.translate = `${pointer.clientX - grab.x - slot.left}px ${pointer.clientY - grab.y - slot.top}px`
      }

      function finish(pointer?: { clientX: number; clientY: number }) {
        listeners.abort()
        highlight()
        if (!moved) return
        const { target, drop } = pointer ? dropAt(pointer) : {}
        const from = button.style.translate
        button.style.translate = ''
        button.classList.remove('lifted')
        if (!button.isConnected) return
        if (!pointer || fileInput.disabled) {
          paintLibrary()
          return
        }
        const groupId = drop === 'into' ? target?.dataset.groupId : undefined
        if (groupId && folderTile) {
          const group = shelfGroups.find(item => item.id === button.dataset.groupId)
          if (group) showShelfGroupStatus(moveFolderTo(group, groupId))
          return
        }
        if (groupId) {
          const saved = saveLibrary(moveBooks(library, new Set([button.dataset.id!]), groupId))
          paintLibrary()
          showShelfGroupStatus(saved ? '已移动 1 份文档。' : status.textContent ?? '')
          return
        }
        if (!reducedMotion.matches) {
          button.animate([{ translate: from }, { translate: '0 0' }], { duration: 260, easing: 'cubic-bezier(.2, .8, .2, 1)' })
        }
        saveShelfTileOrder()
      }

      function lift() {
        moved = true
        // A running settle animation would override the translate set below.
        for (const animation of button.getAnimations()) animation.cancel()
        button.classList.add('lifted')
      }

      if (touchBody) {
        const hold = window.setTimeout(() => {
          if (button.isConnected && !fileInput.disabled) lift()
        }, 350)
        listeners.signal.addEventListener('abort', () => window.clearTimeout(hold))
        window.addEventListener('touchmove', move => {
          const touch = move.touches[0]
          if (move.touches.length !== 1 || !button.isConnected || fileInput.disabled) {
            finish()
            return
          }
          if (!moved) {
            if (Math.hypot(touch.clientX - event.clientX, touch.clientY - event.clientY) >= 5) finish()
            return
          }
          // Leave a swipe before the hold to the browser. After the hold, keep the finger on the tile.
          if (move.cancelable) move.preventDefault()
          follow(touch)
        }, { ...options, passive: false })
        window.addEventListener('touchend', end => {
          if (!end.touches.length) {
            if (moved && end.cancelable) end.preventDefault()
            finish(end.changedTouches[0])
          }
        }, { ...options, passive: false })
        window.addEventListener('touchcancel', () => finish(), options)
        window.addEventListener('touchstart', start => {
          if (start.touches.length > 1) finish()
        }, options)
        button.addEventListener('contextmenu', menu => menu.preventDefault(), options)
        window.addEventListener('blur', () => finish(), options)
        return
      }

      window.addEventListener('pointermove', move => {
        if (move.pointerId !== event.pointerId) return
        if (!button.isConnected) {
          finish()
          return
        }
        // Touchpad clicks can be held a while, so only movement starts a drag.
        if (!moved && Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY) < 5) return
        if (!moved) lift()
        follow(move)
      }, options)
      window.addEventListener('pointerup', up => {
        if (up.pointerId === event.pointerId) finish(up)
      }, options)
      window.addEventListener('pointercancel', cancel => {
        if (cancel.pointerId === event.pointerId) finish()
      }, options)
      // No pointer capture: moving the button in the DOM would release it mid-drag.
      window.addEventListener('blur', () => finish(), options)
    })
  }

  function moveShelfTile(button: HTMLButtonElement, step: -1 | 1) {
    const sibling = step < 0 ? button.previousElementSibling : button.nextElementSibling
    if (!sibling?.matches('button[data-id], button[data-group-id]') || fileInput.disabled) return
    slideBooks(() => step < 0 ? sibling.before(button) : sibling.after(button))
    button.focus()
    saveShelfTileOrder()
  }

  function moveShelfTileByKey(button: HTMLButtonElement, event: KeyboardEvent) {
    if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    moveShelfTile(button, event.key === 'ArrowLeft' ? -1 : 1)
  }

  function addShelfDragHandle(tile: HTMLElement) {
    const handle = document.createElement('span')
    handle.className = 'shelf-drag-handle'
    handle.setAttribute('aria-hidden', 'true')
    handle.textContent = '⠿'
    tile.append(handle)
  }

  function effectiveGroup(info: ShelfBook) {
    return shelfGroups.find(group => group.id === info.groupId)
  }

  function matchesShelfFilter(info: ShelfBook) {
    const groupId = effectiveGroup(info)?.id ?? ungroupedShelf
    return groupId === (shelfFilter === allShelfGroups ? ungroupedShelf : shelfFilter)
  }

  function currentShelfGroup() {
    return shelfGroups.find(group => group.id === shelfFilter)
  }

  function shelfGroupLabel(group: ShelfGroup) {
    return groupPath(shelfGroups, group).map(item => item.name).join(' / ')
  }

  function groupOptions(exclude?: ShelfGroup) {
    const groups = shelfGroups.filter(group => !exclude || !insideGroup(shelfGroups, group, exclude.id))
    return [new Option('书架', ungroupedShelf),
      ...groups.map(group => new Option(shelfGroupLabel(group), group.id))]
  }

  const shelfTreeOpen = new Set([allShelfGroups])

  function shelfTreeList(groups: (ShelfGroup | undefined)[]) {
    const list = document.createElement('ul')
    list.append(...groups.map(group => {
      const id = group?.id ?? allShelfGroups
      const order = group ? shelfFolderOrders[group.id] ?? [] : shelfRootOrder
      const children = orderTiles(shelfGroups.filter(item => item.parentId === group?.id).map(item => 'group:' + item.id), order)
        .map(key => shelfGroups.find(item => 'group:' + item.id === key)!)
      const open = shelfTreeOpen.has(id)
      const item = document.createElement('li')
      item.dataset.treeId = id
      if (children.length) {
        const toggle = document.createElement('button')
        toggle.type = 'button'
        toggle.className = 'shelf-tree-toggle'
        toggle.textContent = open ? '▾' : '▸'
        toggle.setAttribute('aria-expanded', String(open))
        toggle.setAttribute('aria-label', group?.name ?? '书架')
        toggle.onclick = () => {
          if (open) shelfTreeOpen.delete(id)
          else shelfTreeOpen.add(id)
          paintShelfGroups()
          shelfTree.querySelector<HTMLElement>(`[data-tree-id="${id}"] > .shelf-tree-toggle`)?.focus()
        }
        item.append(toggle)
      }
      const name = document.createElement('button')
      name.type = 'button'
      name.className = 'shelf-tree-name'
      name.textContent = group?.name ?? '书架'
      if (id === shelfFilter) name.setAttribute('aria-current', 'true')
      name.onclick = () => {
        shelfTree.hidePopover()
        openShelfGroup(id)
        focusCurrentShelf()
      }
      // Android fires contextmenu on a long press; tree names are not draggable, so it is free here.
      if (group) name.oncontextmenu = event => showFolderActions(event, name, group)
      item.append(name)
      if (open && children.length) item.append(shelfTreeList(children))
      return item
    }))
    return list
  }

  function paintShelfGroups() {
    shelfTreeToggle.textContent = currentShelfGroup()?.name ?? '书架'
    shelfTree.replaceChildren(shelfTreeList([undefined]))
    // With no folders the title is just a title.
    shelfTreeToggle.popoverTargetElement = shelfGroups.length ? shelfTree : null
    if (!shelfGroups.length && shelfTree.matches(':popover-open')) shelfTree.hidePopover()
  }

  function focusCurrentShelf() {
    const node = shelfTree.querySelector<HTMLElement>('[aria-current]')
    node?.focus()
    if (document.activeElement !== node) shelfTreeToggle.focus()
  }

  shelfTree.addEventListener('beforetoggle', event => {
    if ((event as ToggleEvent).newState !== 'open') return
    const bounds = shelfTreeToggle.getBoundingClientRect()
    shelfTree.style.left = bounds.left + 'px'
    shelfTree.style.top = bounds.bottom + 'px'
  })

  function paintShelfSelection() {
    const visible = library.filter(matchesShelfFilter)
    const count = selectedShelfBooks?.size ?? 0
    const allSelected = visible.length > 0 && count === visible.length
    shelfGrid.classList.toggle('shelf-grid-selectable', !!selectedShelfBooks)
    // The bar keeps its room while idle so the books below never shift.
    shelfSelection.style.visibility = selectedShelfBooks ? 'visible' : ''
    selectShelfBooks.hidden = !!selectedShelfBooks
    selectShelfBooks.disabled = fileInput.disabled || !visible.length
    selectAllShelfBooks.textContent = allSelected ? '取消全选' : '全选当前视图'
    selectAllShelfBooks.disabled = fileInput.disabled || !visible.length
    shelfSelectionCount.textContent = '已选 ' + count + ' 份'
    moveSelectedShelfBooks.disabled = fileInput.disabled || !count || !shelfGroups.length
    deleteSelectedShelfBooks.disabled = fileInput.disabled || !count
  }

  function toggleShelfSelection() {
    finishShelfSelectionBox()
    shelfMoreMenu.hidePopover()
    selectedShelfBooks = selectedShelfBooks ? undefined : new Set()
    showShelfGroupStatus('')
    paintLibrary()
  }
  selectShelfBooks.onclick = () => {
    toggleShelfSelection()
    finishShelfSelection.focus()
  }
  finishShelfSelection.onclick = () => {
    toggleShelfSelection()
    element('shelf-more').focus()
  }
  // Right-align the menu under its button; it has no size yet before it opens.
  shelfMoreMenu.addEventListener('beforetoggle', event => {
    if ((event as ToggleEvent).newState !== 'open') return
    const bounds = element('shelf-more').getBoundingClientRect()
    shelfMoreMenu.style.right = innerWidth - bounds.right + 'px'
    shelfMoreMenu.style.top = bounds.bottom + 'px'
  })
  selectAllShelfBooks.onclick = () => {
    finishShelfSelectionBox()
    if (!selectedShelfBooks) return
    const visible = library.filter(matchesShelfFilter)
    setShelfSelection(new Set(selectedShelfBooks.size === visible.length ? [] : visible.map(info => info.id)))
  }
  moveSelectedShelfBooks.onclick = () => {
    finishShelfSelectionBox()
    if (selectedShelfBooks?.size) openShelfMove(undefined, new Set(selectedShelfBooks))
  }
  deleteSelectedShelfBooks.onclick = () => {
    finishShelfSelectionBox()
    if (!selectedShelfBooks?.size) return
    const chosen = library.filter(info => selectedShelfBooks?.has(info.id))
    void removeShelfBooks(chosen, true).catch(showError)
  }

  function setShelfSelection(selected: Set<string>) {
    selectedShelfBooks = selected
    for (const tile of shelfGrid.querySelectorAll<HTMLButtonElement>('button[data-id]')) {
      tile.setAttribute('aria-pressed', String(selected.has(tile.dataset.id!)))
    }
    paintShelfSelection()
  }

  const shelfSelectionBox = document.createElement('div')
  shelfSelectionBox.className = 'shelf-selection-box'
  shelfSelectionBox.setAttribute('aria-hidden', 'true')
  let shelfBoxDrag: {
    pointerId: number
    startX: number
    startY: number
    pointerX: number
    pointerY: number
    active: boolean
    original?: Set<string>
    selected?: Set<string>
  } | undefined

  localShelf.addEventListener('pointerdown', event => {
    if (fileInput.disabled || shelfBoxDrag || event.pointerType !== 'mouse' || event.button !== 0
      || (event.target !== localShelf && event.target !== shelfGrid) || !shelfGrid.querySelector('button[data-id]')) return
    const bounds = localShelf.getBoundingClientRect()
    shelfBoxDrag = {
      pointerId: event.pointerId,
      startX: event.clientX - bounds.left + localShelf.scrollLeft,
      startY: event.clientY - bounds.top + localShelf.scrollTop,
      pointerX: event.clientX,
      pointerY: event.clientY,
      active: false,
      original: selectedShelfBooks,
    }
    event.preventDefault()
    localShelf.setPointerCapture(event.pointerId)
  })

  function updateShelfSelectionBox() {
    const drag = shelfBoxDrag
    if (!drag) return
    const bounds = localShelf.getBoundingClientRect()
    const originX = bounds.left - localShelf.scrollLeft
    const originY = bounds.top - localShelf.scrollTop
    const x = Math.max(0, Math.min(localShelf.scrollWidth, drag.pointerX - originX))
    const y = Math.max(0, Math.min(localShelf.scrollHeight, drag.pointerY - originY))
    if (!drag.active) {
      if (Math.hypot(x - drag.startX, y - drag.startY) < 5) return
      drag.active = true
      localShelf.append(shelfSelectionBox)
    }
    const left = Math.min(x, drag.startX)
    const top = Math.min(y, drag.startY)
    const right = Math.max(x, drag.startX)
    const bottom = Math.max(y, drag.startY)
    Object.assign(shelfSelectionBox.style, {
      left: left + 'px',
      top: top + 'px',
      width: (right - left) + 'px',
      height: (bottom - top) + 'px',
    })
    const selected = new Set(drag.original)
    for (const tile of shelfGrid.querySelectorAll<HTMLButtonElement>('button[data-id]')) {
      const card = tile.getBoundingClientRect()
      const inside = card.left < originX + right && card.right > originX + left
        && card.top < originY + bottom && card.bottom > originY + top
      if (inside) selected.add(tile.dataset.id!)
      if (!drag.original) tile.classList.toggle('shelf-selection-preview', inside)
    }
    drag.selected = selected
    // Keep the grid in place until the batch toolbar can open after the drag.
    if (drag.original) setShelfSelection(selected)
  }

  function finishShelfSelectionBox(commit = false) {
    const drag = shelfBoxDrag
    if (!drag) return
    shelfBoxDrag = undefined
    shelfSelectionBox.remove()
    // Pointer capture ends on release, so ending over a card cannot click it.
    if (!drag.active) return
    if (drag.original) {
      if (!commit) setShelfSelection(drag.original)
    } else if (commit && drag.selected?.size) {
      selectedShelfBooks = drag.selected
      paintLibrary()
    } else {
      for (const tile of shelfGrid.querySelectorAll('.shelf-selection-preview')) tile.classList.remove('shelf-selection-preview')
    }
  }

  localShelf.addEventListener('pointermove', event => {
    if (shelfBoxDrag?.pointerId !== event.pointerId) return
    shelfBoxDrag.pointerX = event.clientX
    shelfBoxDrag.pointerY = event.clientY
    updateShelfSelectionBox()
  })
  localShelf.addEventListener('pointerup', event => {
    if (shelfBoxDrag?.pointerId !== event.pointerId) return
    shelfBoxDrag.pointerX = event.clientX
    shelfBoxDrag.pointerY = event.clientY
    updateShelfSelectionBox()
    finishShelfSelectionBox(true)
  })
  localShelf.addEventListener('lostpointercapture', event => {
    if (shelfBoxDrag?.pointerId === event.pointerId) finishShelfSelectionBox()
  })
  window.addEventListener('blur', () => finishShelfSelectionBox())
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !shelfBoxDrag) return
    event.preventDefault()
    finishShelfSelectionBox()
  })
  localShelf.addEventListener('scroll', () => {
    if (shelfBoxDrag?.active) updateShelfSelectionBox()
  })

  function showShelfGroupStatus(message: string) {
    shelfGroupStatus.textContent = message
    shelfGroupStatus.hidden = !message
  }

  function updateShelfGroups(groups: ShelfGroup[], filter: string) {
    if (!saveLocal('shelfGroups', groups)) {
      showShelfGroupStatus(status.textContent ?? '')
      return
    }
    finishShelfSelectionBox()
    shelfGroups = groups
    if (filter !== shelfFilter) selectedShelfBooks?.clear()
    shelfFilter = filter
    showShelfGroupStatus('')
    paintLibrary()
    focusCurrentShelf()
    return true
  }

  function promptShelfGroupName(group?: ShelfGroup) {
    return window.prompt(group ? '输入新的文件夹名称' : '输入文件夹名称', group?.name ?? '')?.trim()
  }

  function openShelfGroup(groupId: string, remember = true) {
    // Browser history gives Alt+Left/Right, mouse side buttons and the Android back gesture for free.
    if (remember && groupId !== shelfFilter) window.history.pushState({ shelfGroup: groupId }, '')
    const group = shelfGroups.find(item => item.id === groupId)
    if (group) for (const item of [undefined, ...groupPath(shelfGroups, group)]) shelfTreeOpen.add(item?.id ?? allShelfGroups)
    finishShelfSelectionBox()
    if (groupId !== shelfFilter) selectedShelfBooks?.clear()
    const left = currentShelfGroup()
    const leaving = [...shelfGrid.querySelectorAll<HTMLElement>(':scope > button > .shelf-cover, :scope > button > .shelf-folder')]
      .map(cover => ({ cover, rect: cover.getBoundingClientRect() }))
      .filter(({ rect }) => rect.bottom > 0 && rect.top < innerHeight)
    shelfFilter = groupId
    showShelfGroupStatus('')
    paintLibrary()
    if (left) closeFolderPile(left, leaving)
  }

  // Leaving a folder for one of its ancestors gathers its visible tiles back into its pile.
  function closeFolderPile(left: ShelfGroup, leaving: { cover: HTMLElement; rect: DOMRect }[]) {
    if (!leaving.length || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const path = groupPath(shelfGroups, left)
    const at = path.findIndex(item => item.id === shelfFilter)
    const shown = at < 0 ? shelfFilter === allShelfGroups ? path[0] : undefined : path[at + 1]
    const pile = shown && shelfGrid.querySelector<HTMLElement>(`:scope > button[data-group-id="${CSS.escape(shown.id)}"] > .shelf-folder`)
    if (!pile) return
    const to = pile.getBoundingClientRect()
    const tilts = [...pile.querySelectorAll<HTMLElement>(':scope > .shelf-cover')].reverse().map(cover => cover.style.getPropertyValue('--tilt'))
    // The old covers are already out of the grid; they fly in a fixed layer above it.
    const layer = document.createElement('div')
    layer.setAttribute('aria-hidden', 'true')
    layer.style.cssText = 'position: fixed; inset: 0; z-index: 5; pointer-events: none'
    document.body.append(layer)
    const flights = leaving.map(({ cover, rect }, index) => {
      cover.style.cssText += `; position: fixed; left: ${rect.x}px; top: ${rect.y}px; width: ${rect.width}px; height: ${rect.height}px; margin: 0; z-index: ${leaving.length - index}`
      layer.append(cover)
      const x = to.x + to.width / 2 - rect.x - rect.width / 2
      const y = to.y + to.height / 2 - rect.y - rect.height / 2
      const end = `translate(${x}px, ${y}px) scale(${to.width / rect.width}) rotate(${tilts[index % tilts.length] ?? '0deg'})`
      const delay = Math.min(leaving.length - 1 - index, 12) * 30
      return cover.animate([{ transform: 'none' }, { transform: end, opacity: 1, offset: .85 }, { transform: end, opacity: 0 }],
        { duration: 400, delay, easing: 'cubic-bezier(.4, 0, .6, 1)', fill: 'both' }).finished
    })
    void Promise.allSettled(flights).then(() => layer.remove())
  }

  addEventListener('popstate', event => {
    const groupId: unknown = event.state?.shelfGroup
    // A folder deleted since this entry was pushed falls back to the root.
    const known = shelfGroups.some(group => group.id === groupId)
    openShelfGroup(known ? groupId as string : allShelfGroups, false)
  })
  createShelfGroup.onclick = () => {
    const parentId = currentShelfGroup()?.id
    const name = promptShelfGroupName()
    if (name === undefined) return
    const id = crypto.getRandomValues(new Uint32Array(4)).join('-')
    const groups = addGroup(shelfGroups, { id, name, parentId })
    if (typeof groups === 'string') showShelfGroupStatus(groups)
    else updateShelfGroups(groups, parentId ?? allShelfGroups)
  }
  function renameShelfGroup(group: ShelfGroup) {
    if (fileInput.disabled) return
    const name = promptShelfGroupName(group)
    if (name === undefined) return
    const groups = renameGroup(shelfGroups, group, name)
    if (typeof groups === 'string') showShelfGroupStatus(groups)
    else if (groups !== shelfGroups) updateShelfGroups(groups, shelfFilter)
  }
  function removeShelfGroup(group: ShelfGroup) {
    if (fileInput.disabled || !window.confirm('删除文件夹「' + group.name + '」？其中的文档和子文件夹将移到上一级。')) return
    const previous = library
    const { groups, books } = removeGroup(shelfGroups, library, group)
    if (books !== library && !saveLibrary(books)) {
      showShelfGroupStatus(status.textContent ?? '')
      return
    }
    if (!updateShelfGroups(groups, group.parentId ?? allShelfGroups) && library !== previous) {
      if (saveLocal('library', previous)) library = previous
      else paintLibrary()
    }
  }

  function moveFolderTo(group: ShelfGroup, parentId?: string) {
    const groups = moveGroup(shelfGroups, group, parentId)
    if (typeof groups === 'string') return groups
    if (groups === shelfGroups) return ''
    return updateShelfGroups(groups, shelfFilter) ? '' : status.textContent ?? ''
  }

  function openFolderMove(group: ShelfGroup) {
    folderMoveTarget.replaceChildren(...groupOptions(group))
    folderMoveTarget.value = group.parentId ?? ungroupedShelf
    folderMoveStatus.hidden = true
    folderMoveForm.onsubmit = event => {
      event.preventDefault()
      if (fileInput.disabled) return
      const message = moveFolderTo(group, folderMoveTarget.value || undefined)
      if (message) {
        folderMoveStatus.textContent = message
        folderMoveStatus.hidden = false
      } else {
        folderMoveDialog.close()
        focusCurrentShelf()
      }
    }
    folderMoveDialog.showModal()
  }
  element('cancel-folder-move').onclick = () => folderMoveDialog.close()

  function openShelfMove(bookToMove?: ShelfBook, selected?: ReadonlySet<string>) {
    shelfMoveSelection = selected
    moveShelfChoices.hidden = !!selected
    moveShelfSelectionCount.hidden = !selected
    moveShelfSelectionCount.textContent = selected ? '已选 ' + selected.size + ' 份文档' : ''
    bookGroupSelect.replaceChildren(...groupOptions())
    bookGroupSelect.value = bookToMove
      ? effectiveGroup(bookToMove)?.id ?? ungroupedShelf
      : shelfFilter === allShelfGroups ? ungroupedShelf : shelfFilter
    moveShelfList.replaceChildren(...(selected ? [] : library).map(info => {
      const label = document.createElement('label')
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.value = info.id
      box.checked = info.id === bookToMove?.id
      const currentGroup = effectiveGroup(info)
      const name = bookDisplayName(info.name)
      label.append(box, currentGroup ? name + '（' + shelfGroupLabel(currentGroup) + '）' : name)
      return label
    }))
    confirmShelfMove.disabled = !bookToMove && !selected?.size
    moveShelfStatus.hidden = true
    moveShelfDialog.showModal()
  }

  moveShelfList.onchange = () => {
    confirmShelfMove.disabled = !moveShelfList.querySelector('input:checked')
  }
  element('cancel-shelf-move').onclick = () => moveShelfDialog.close()
  function saveLibrary(updated: ShelfBook[]) {
    if (!saveLocal('library', updated)) return false
    library = updated
    return true
  }

  moveShelfForm.onsubmit = event => {
    event.preventDefault()
    const selected = shelfMoveSelection ?? new Set(Array.from(moveShelfList.querySelectorAll<HTMLInputElement>('input:checked'), box => box.value))
    const groupId = bookGroupSelect.value || undefined
    if (fileInput.disabled || !selected.size || (groupId && !shelfGroups.some(group => group.id === groupId))) return
    if (!saveLibrary(moveBooks(library, selected, groupId))) {
      moveShelfStatus.textContent = status.textContent
      moveShelfStatus.hidden = false
      return
    }
    if (shelfMoveSelection) selectedShelfBooks?.clear()
    moveShelfDialog.close()
    paintLibrary()
    showShelfGroupStatus('已移动 ' + selected.size + ' 份文档。')
    if (shelfMoveSelection) finishShelfSelection.focus()
    else focusCurrentShelf()
  }

  function showShelfTileActions(event: MouseEvent, tile: HTMLButtonElement, action: HTMLButtonElement) {
    bookActions.showPopover()
    const bounds = tile.getBoundingClientRect()
    const fromPointer = event.clientX !== 0 || event.clientY !== 0
    const x = fromPointer ? event.clientX : bounds.left
    const y = fromPointer ? event.clientY : bounds.bottom
    bookActions.style.left = Math.max(0, Math.min(x, innerWidth - bookActions.offsetWidth)) + 'px'
    bookActions.style.top = Math.max(0, Math.min(y, innerHeight - bookActions.offsetHeight)) + 'px'
    action.focus({ preventScroll: true })
  }

  function showFolderActions(event: MouseEvent, anchor: HTMLButtonElement, group: ShelfGroup) {
    event.preventDefault()
    if (fileInput.disabled) return
    finishShelfSelectionBox()
    moveShelfBook.hidden = ungroupShelfBook.hidden = removeBookButton.hidden = true
    renameShelfFolder.hidden = moveShelfFolder.hidden = removeShelfFolder.hidden = false
    const act = (action: (group: ShelfGroup) => void) => () => {
      bookActions.hidePopover()
      anchor.focus({ preventScroll: true })
      action(group)
    }
    renameShelfFolder.onclick = act(renameShelfGroup)
    moveShelfFolder.onclick = act(openFolderMove)
    removeShelfFolder.onclick = act(removeShelfGroup)
    showShelfTileActions(event, anchor, removeShelfFolder)
  }

  function shelfCover(id?: string) {
    const cover = document.createElement('span')
    cover.className = 'shelf-cover'
    cover.setAttribute('aria-hidden', 'true')
    if (id?.startsWith('pdf-')) {
      cover.dataset.pdfId = id
      pdfCoverObserver.observe(cover)
    } else if (id?.startsWith('epub-')) {
      void loadShelfCover(id, cover).catch(() => {})
    }
    return cover
  }

  // Opening a folder spreads its pile: every tile flies out from where the pile stood.
  function openFolderPile(icon: HTMLElement, group: ShelfGroup) {
    const from = icon.getBoundingClientRect()
    const tilts = [...icon.querySelectorAll<HTMLElement>(':scope > .shelf-cover')].reverse().map(cover => cover.style.getPropertyValue('--tilt'))
    openShelfGroup(group.id)
    focusCurrentShelf()
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const tiles = [...document.querySelectorAll<HTMLElement>('#books > button')]
    tiles.forEach((tile, index) => {
      const cover = tile.querySelector<HTMLElement>(':scope > .shelf-cover, :scope > .shelf-folder')
      if (!cover) return
      const to = cover.getBoundingClientRect()
      const x = from.x + from.width / 2 - to.x - to.width / 2
      const y = from.y + from.height / 2 - to.y - to.height / 2
      const start = `translate(${x}px, ${y}px) scale(${from.width / to.width}) rotate(${tilts[index % tilts.length] ?? '0deg'})`
      const timing: KeyframeAnimationOptions = { duration: 450, delay: Math.min(index, 12) * 30, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: 'backwards' }
      // The first tile starts on top, as it lay in the pile.
      const zIndex = String(tiles.length - index)
      cover.animate([{ transform: start, zIndex }, { transform: 'none', zIndex }], timing)
      tile.querySelector(':scope > .shelf-title')?.animate([{ opacity: 0 }, { opacity: 1 }], timing)
    })
  }

  function shelfFolderButton(group: ShelfGroup, sortable: boolean) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.groupId = group.id
    const icon = document.createElement('span')
    icon.className = 'shelf-folder'
    icon.setAttribute('aria-hidden', 'true')
    const pile = folderPile(shelfGroups, library, shelfFolderOrders, group)
    if (!pile.length) icon.classList.add('shelf-empty')
    // The first child is the bottom layer, so later layers paint on top.
    // Each folder leans its own way, the same on every repaint.
    let seed = 2166136261
    for (const char of group.id) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619)
    const tilts = [-4 - (seed >>> 8) % 6, 3 + (seed >>> 16) % 6, (seed >>> 24) % 5 - 2]
    for (const [index, layer] of pile.reverse().entries()) {
      const cover = shelfCover(layer.bookId)
      cover.style.setProperty('--tilt', tilts[index] + 'deg')
      if (layer.bundle) {
        const tape = document.createElement('span')
        tape.className = 'shelf-tape'
        cover.classList.add('shelf-bundle')
        cover.append(tape)
      }
      icon.append(cover)
    }
    const title = document.createElement('span')
    title.className = 'shelf-title'
    title.textContent = group.name
    button.append(icon, title)
    button.setAttribute('aria-label', '打开文件夹「' + group.name + '」')
    button.onclick = () => openFolderPile(icon, group)
    button.oncontextmenu = event => {
      // A long press on a folder tile drags it; touch reaches this menu from the tree instead.
      if (event instanceof PointerEvent && event.pointerType === 'touch') event.preventDefault()
      else showFolderActions(event, button, group)
    }
    button.setAttribute('aria-keyshortcuts', sortable ? 'Alt+ArrowLeft Alt+ArrowRight Shift+F10' : 'Shift+F10')
    button.onkeydown = event => moveShelfTileByKey(button, event)
    if (sortable) {
      addShelfDragHandle(icon)
      enableShelfDrag(button)
    }
    return button
  }

  function paintLibrary() {
    pdfCoverObserver.disconnect()
    finishShelfSelectionBox()
    bookActions.hidePopover()
    paintShelfGroups()
    const visible = library.filter(matchesShelfFilter)
    if (selectedShelfBooks) {
      const visibleIds = new Set(visible.map(info => info.id))
      for (const id of selectedShelfBooks) {
        if (!visibleIds.has(id)) selectedShelfBooks.delete(id)
      }
    }
    paintShelfSelection()
    const group = currentShelfGroup()
    const childGroups = shelfGroups.filter(item => item.parentId === group?.id)
    element('shelf-group-empty').hidden = visible.length + childGroups.length > 0 || shelfFilter === allShelfGroups
    const sortable = childGroups.length + visible.length > 1
    const folders = childGroups.map(item => shelfFolderButton(item, sortable))
    const books = visible.map(info => {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.id = info.id
      button.setAttribute('aria-keyshortcuts', 'Alt+ArrowLeft Alt+ArrowRight Shift+F10')
      button.onkeydown = event => moveShelfTileByKey(button, event)
      const displayName = bookDisplayName(info.name)
      const cover = shelfCover(info.id)
      const title = document.createElement('span')
      title.className = 'shelf-title'
      title.textContent = displayName
      button.append(cover, title)
      if (selectedShelfBooks) {
        const mark = document.createElement('span')
        mark.className = 'shelf-selection-mark'
        mark.setAttribute('aria-hidden', 'true')
        mark.textContent = '✓'
        cover.append(mark)
        button.removeAttribute('aria-keyshortcuts')
        button.onkeydown = null
        button.setAttribute('aria-pressed', String(selectedShelfBooks.has(info.id)))
        button.onclick = () => {
          finishShelfSelectionBox()
          if (fileInput.disabled || !selectedShelfBooks) return
          if (selectedShelfBooks.has(info.id)) selectedShelfBooks.delete(info.id)
          else selectedShelfBooks.add(info.id)
          button.setAttribute('aria-pressed', String(selectedShelfBooks.has(info.id)))
          paintShelfSelection()
        }
        return button
      }
      addShelfDragHandle(cover)
      if (info.id === currentBookId()) button.setAttribute('aria-current', 'true')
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
        renameShelfFolder.hidden = moveShelfFolder.hidden = removeShelfFolder.hidden = true
        removeBookButton.hidden = false
        moveShelfBook.hidden = !shelfGroups.length
        moveShelfBook.onclick = () => {
          bookActions.hidePopover()
          button.focus({ preventScroll: true })
          openShelfMove(info)
        }
        const group = effectiveGroup(info)
        ungroupShelfBook.hidden = !group || group.id !== shelfFilter
        ungroupShelfBook.onclick = () => {
          bookActions.hidePopover()
          if (fileInput.disabled) return
          if (!saveLibrary(moveBooks(library, new Set([info.id])))) {
            showShelfGroupStatus(status.textContent ?? '')
            button.focus({ preventScroll: true })
            return
          }
          paintLibrary()
          showShelfGroupStatus('已将「' + displayName + '」移回书架。')
          focusCurrentShelf()
        }
        removeBookButton.setAttribute('aria-label', '删除 ' + displayName)
        removeBookButton.onclick = () => {
          bookActions.hidePopover()
          void removeShelfBooks([info]).catch(showError)
        }
        showShelfTileActions(event, button, shelfGroups.length ? moveShelfBook : removeBookButton)
      }
      enableShelfDrag(button)
      return button
    })
    const tiles = [...folders, ...books]
    const byKey = new Map(tiles.map(tile => [shelfTileKey(tile), tile]))
    const order = group ? shelfFolderOrders[group.id] ?? [] : shelfRootOrder
    shelfGrid.replaceChildren(...orderTiles([...byKey.keys()], order).map(key => byKey.get(key)!))
  }

  async function deleteShelfBook(info: BookInfo) {
    if (!onComputer) await syncBeforeShelfDelete(info)
    const deleteStoredBook = await prepareStoredBookDeletion(info.id)
    const previous = library
    if (!saveLibrary(library.filter(item => item.id !== info.id))) {
      throw new Error(status.textContent ?? '无法保存书架。')
    }
    try {
      await deleteStoredBook()
    } catch (error) {
      library = previous
      saveLocal('library', previous)
      throw error
    }
    closeDeletedBook(info)
  }

  async function removeShelfBooks(chosen: BookInfo[], batch = false) {
    if (fileInput.disabled || !chosen.length) return
    const subject = batch ? '所选 ' + chosen.length + ' 份文档' : '「' + chosen[0].name + '」'
    const message = onComputer
      ? '从本地书架删除' + subject + '？原文件、阅读记录和笔记会保留。'
      : '从手机删除' + subject + '？阅迹会先同步各文档的阅读记录和笔记，成功后再删除。'
    if (!window.confirm(message)) return
    setLibraryBusy(true)
    let removed = 0
    const failures: string[] = []
    try {
      showShelfGroupStatus('正在删除 ' + chosen.length + ' 份文档…')
      for (const info of chosen) {
        try {
          await deleteShelfBook(info)
        } catch (error) {
          failures.push('「' + info.name + '」未删除：' + (error instanceof Error ? error.message : String(error)))
          continue
        }
        removed++
        selectedShelfBooks?.delete(info.id)
        if (onComputer) {
          try {
            await removeRemoteCopy(info.id)
          } catch (error) {
            failures.push('「' + info.name + '」已从本地删除，同步副本删除失败：' + (error instanceof Error ? error.message : String(error)))
          }
        }
      }
      paintLibrary()
      const result = batch ? '已从书架删除 ' + removed + ' 份文档。' : removed ? '已从书架删除' + subject + '。' : ''
      const message = [result, ...failures].filter(Boolean).join(' ')
      status.textContent = message
      showShelfGroupStatus(message)
    } finally {
      setLibraryBusy(false)
      if (batch) finishShelfSelection.focus()
    }
  }

  async function importBook(file: File) {
    const name = file.name
    const pdf = /\.pdf$/i.test(name) ? file.slice(0, file.size, 'application/pdf') : undefined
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
    if (!saveLibrary(updated)) throw new Error('无法保存书架')
    queueUpload(stored)
    return { id: parsed.id, added: true, upgraded: false }
  }

  function setLibraryBusy(busy: boolean) {
    fileInput.disabled = busy
    addFolder.disabled = busy
    createShelfGroup.disabled = busy
    if (busy) {
      finishShelfSelectionBox()
      bookActions.hidePopover()
    }
    paintShelfSelection()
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

  addFolder.onclick = () => {
    shelfMoreMenu.hidePopover()
    folderInput.click()
  }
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
          const imported = await importBook(file)
          if (imported.added) added++
          else if (imported.upgraded) {
            upgraded++
            if (imported.id === currentBookId()) refresh = imported.id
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
      if (refresh && currentBookId() === refresh) await openBook(refresh, true)
    } catch (error) {
      showError(error)
    } finally {
      setLibraryBusy(false)
    }
  }


  document.addEventListener('click', event => {
    if (bookActions.matches(':popover-open') && !event.composedPath().includes(bookActions)) {
      bookActions.hidePopover()
    }
  }, { capture: true })

  return {
    get books(): readonly ShelfBook[] { return library },
    get busy() { return fileInput.disabled },
    setLibraryBusy,
    hideImportControls() {
      fileInput.closest('label')!.hidden = true
      addFolder.hidden = true
    },
    useAndroidBook(info: BookInfo) { library = [info] },
    receiveBook(entry: BookInfo) {
      const updated = library.some(info => info.id === entry.id)
        ? library.map(info => info.id === entry.id ? { ...info, ...entry } : info)
        : [...library, entry]
      return saveLibrary(updated)
    },
    paintLibrary,
    showOpenedBook(id: string, refresh: boolean) {
      if (refresh) return paintLibrary()
      shelfGrid.querySelector('[aria-current]')?.removeAttribute('aria-current')
      for (const button of shelfGrid.querySelectorAll('button')) {
        if (button.dataset.id === id) {
          button.setAttribute('aria-current', 'true')
          break
        }
      }
    },
    finishShelfSelectionBox,
  }
}
