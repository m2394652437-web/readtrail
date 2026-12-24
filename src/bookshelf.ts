import { addGroup, folderPile, groupPath, insideGroup, moveGroup, orderTiles, removeGroup, renameGroup, shelfDrop, type ShelfBook, type ShelfGroup } from './shelf.js'
import { renderPdfCover } from './pdf.js'
import { readEpub, type Epub } from './epub.js'
import { epubCoverKey } from './epub-cover.js'
import type { Block } from './document.js'
import type { Book, BookInfo, Record } from './sync.js'
import { emptyShelfLayout, mergeShelfLayout, normalizeShelfLayout, projectShelfGroups, shelfLayoutTime, type ShelfLayout } from './shelf-sync.js'

export function bookFileName(name: string) {
  return name.slice(name.lastIndexOf('/') + 1) || name
}

export function bookDisplayName(name: string) {
  return name.trimEnd()
    .replace(/\.(?:txt|md|markdown|epub|pdf)$/i, '')
    .replace(/\s+\(z-library\.sk,\s*1lib\.sk,\s*z-lib\.sk\)(?:\s+\([0-9]+\))?$/i, '')
    .trimEnd() || name
}

type ShelfDisplayOrder = (keys: string[], groupId?: string) => string[]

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
  queueUpload: (book: Book) => Promise<void>
  onShelfLayoutChange: () => void
  syncBeforeShelfDelete: (info: BookInfo) => Promise<void>
  prepareStoredBookDeletion: (id: string) => Promise<() => Promise<void>>
  closeDeletedBook: (info: BookInfo) => void
  removeRemoteCopy: (id: string) => Promise<void>
}

export function createBookshelf({
  readLocal, saveLocal, onComputer, currentBookId, openBook, setBookshelf, showError,
  loadBook, loadStoredBook, storeBook, savePdfCover, processDocument, queueUpload, onShelfLayoutChange,
  syncBeforeShelfDelete, prepareStoredBookDeletion, closeDeletedBook, removeRemoteCopy,
}: BookshelfServices) {
  const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
  const status = element('status')
  const bookActions = element('book-actions')
  const openShelfLocation = element<HTMLButtonElement>('open-shelf-location')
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
  const shelfSort = element<HTMLSelectElement>('shelf-sort')
  let sortMode: 'manual' | 'name' | 'recent' = 'manual'
  const compareNames = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' }).compare
  function shelfSortKey(groupId?: string) {
    return groupId === undefined ? 'shelfSort' : 'shelfSort.' + groupId
  }

  function readShelfSort(groupId?: string) {
    const mode = readLocal(shelfSortKey(groupId), '')
    if (mode === 'manual' || mode === 'name' || mode === 'recent') return mode
    return groupId === undefined ? 'manual' : 'name'
  }

  shelfSort.onchange = () => {
    const mode = shelfSort.value
    if ((mode === 'manual' || mode === 'name' || mode === 'recent') && saveLocal(shelfSortKey(currentShelfGroup()?.id), mode)) {
      paintLibrary()
    } else {
      shelfSort.value = sortMode
      showShelfGroupStatus(status.textContent ?? '')
    }
  }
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
  function legacyShelfLayout(): ShelfLayout {
    const layout = emptyShelfLayout()
    const groups = readLocal<ShelfGroup[]>('shelfGroups', [])
    for (const { id, name, parentId } of groups) {
      layout.groups[id] = { at: 0, value: { name, parentId: parentId ?? null } }
    }
    for (const { id, groupId } of library) {
      if (groupId) layout.placements[id] = { at: 0, value: groupId }
    }
    const root = readLocal<string[]>('shelfRootOrder', [])
    const orders = readLocal<Record<string, string[]>>('shelfFolderOrders', {})
    const known = new Set(groups.map(group => group.id))
    for (const parentId of [undefined, ...known]) {
      const tiles = [
        ...groups.filter(group => group.parentId === parentId).map(group => 'group:' + group.id),
        ...library.filter(book => (book.groupId && known.has(book.groupId) ? book.groupId : undefined) === parentId)
          .map(book => 'book:' + book.id),
      ]
      const saved = parentId ? orders[parentId] ?? [] : root
      const order = orderTiles(tiles, saved)
      if (order.length) layout.orders[parentId ?? ''] = { at: saved.length ? 1 : 0, value: order }
    }
    return normalizeShelfLayout(layout)
  }

  const cachedShelfLayout = readLocal<unknown>('shelfLayout', null)
  let shelfLayout = cachedShelfLayout ? normalizeShelfLayout(cachedShelfLayout) : legacyShelfLayout()
  let shelfGroups = projectShelfGroups(shelfLayout)
  let shelfRootOrder: string[] = []
  let shelfFolderOrders: Record<string, string[]> = {}

  function bookPlacement(info: ShelfBook): ShelfBook {
    const placement = shelfLayout.placements[info.id]?.value
    const groupId = placement && shelfLayout.groups[placement]?.value ? placement : undefined
    return info.groupId === groupId ? info : { ...info, groupId }
  }

  function updateShelfOrders() {
    shelfFolderOrders = {}
    shelfRootOrder = []
    for (const [id, order] of Object.entries(shelfLayout.orders)) {
      const keys = order.value.filter(key => !key.startsWith('book:') ||
        (shelfLayout.placements[key.slice(5)]?.at ?? 0) <= order.at)
      if (id) shelfFolderOrders[id] = keys
      else shelfRootOrder = keys
    }
  }

  function installShelfLayout(next: ShelfLayout) {
    shelfLayout = next
    shelfGroups = projectShelfGroups(next)
    library = library.map(bookPlacement)
    updateShelfOrders()
  }
  installShelfLayout(shelfLayout)

  function commitShelfLayout(change: (next: ShelfLayout, at: number) => void) {
    const next = {
      groups: { ...shelfLayout.groups },
      placements: { ...shelfLayout.placements },
      orders: { ...shelfLayout.orders },
    }
    change(next, Math.max(Date.now(), shelfLayoutTime(shelfLayout) + 1))
    if (!saveLocal('shelfLayout', next)) return false
    installShelfLayout(next)
    onShelfLayoutChange()
    return true
  }

  function receiveShelfLayout(remote: ShelfLayout) {
    const next = mergeShelfLayout(shelfLayout, remote)
    if (JSON.stringify(shelfLayout) === JSON.stringify(next)) return
    if (!saveLocal('shelfLayout', next)) throw new Error('无法保存书架布局。')
    installShelfLayout(next)
    if (shelfFilter !== allShelfGroups && !currentShelfGroup()) shelfFilter = allShelfGroups
    clearShelfPile?.()
    paintLibrary()
  }
  let shelfFilter = allShelfGroups
  let selectedShelfBooks: Set<string> | undefined
  let shelfMoveSelection: ReadonlySet<string> | undefined
  let pdfCoverQueue: Promise<unknown> = Promise.resolve()
  const loadingShelfCovers = new WeakSet<HTMLElement>()
  const shelfCoverObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const cover = entry.target as HTMLElement
      if (!entry.isIntersecting || !cover.isConnected) continue
      startShelfCover(cover)
    }
  })

  function startShelfCover(cover: HTMLElement) {
    const id = cover.dataset.coverId
    if (!id || !id.startsWith('pdf-') && !id.startsWith('epub-') ||
      loadingShelfCovers.has(cover) || cover.querySelector('img')) return
    shelfCoverObserver.unobserve(cover)
    loadingShelfCovers.add(cover)
    void loadShelfCover(id, cover).catch(() => {}).finally(() => loadingShelfCovers.delete(cover))
  }

  function loadPdfCover(id: string, pdf: Blob): Promise<Blob | null> {
    const task = pdfCoverQueue.then(async () => {
      const image = await renderPdfCover(pdf)
      if (image) await savePdfCover(id, image).catch(() => {})
      return image
    }).catch(() => null)
    pdfCoverQueue = task
    return task
  }

  async function readShelfCover(id: string) {
    const isPdf = id.startsWith('pdf-')
    if (onComputer || isPdf) {
      const stored = await loadStoredBook(id)
      if (stored?.pdfCover && isPdf) return stored.pdfCover
      if (stored?.pdf && isPdf) return loadPdfCover(id, stored.pdf)
      if (stored?.epub && !isPdf) return epubCover(stored.epub)
    }
    if (onComputer) {
      try {
        const response = await fetch('/api/covers/' + encodeURIComponent(id))
        if (response.ok && response.headers.get('Content-Type')?.startsWith('image/')) {
          return await response.blob()
        }
      } catch {}
    }
    return isPdf ? null : epubCover((await loadBook(id))?.epub)
  }

  // Keep one image URL per book for the page so repeated visits can reuse its decoded cover.
  const shelfCovers = new Map<string, HTMLImageElement | Promise<HTMLImageElement | undefined>>()

  async function decodeShelfCover(id: string) {
    const asset = await readShelfCover(id)
    if (!asset) return
    const image = document.createElement('img')
    image.alt = ''
    const url = URL.createObjectURL(asset)
    image.src = url
    try {
      await image.decode()
      return image
    } catch (error) {
      URL.revokeObjectURL(url)
      throw error
    }
  }

  async function loadShelfCover(id: string, cover: HTMLElement) {
    if (cover.querySelector('img')) return
    let pending = shelfCovers.get(id)
    if (!pending) {
      pending = decodeShelfCover(id)
      shelfCovers.set(id, pending)
      // The book data may arrive after its shelf entry, so a miss must allow a later read.
      void pending.then(asset => {
        if (asset) shelfCovers.set(id, asset)
        else shelfCovers.delete(id)
      }, () => shelfCovers.delete(id))
    }
    const image = await pending
    if (image && cover.isConnected && !cover.querySelector('img')) cover.append(image.cloneNode())
  }

  function epubCover(epub?: Epub) {
    if (!epub) return
    const key = epubCoverKey(epub)
    return epub.assets.find(([assetKey]) => assetKey === key)?.[1]
  }

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  const folderFlights = new Set<Animation>()
  reducedMotion.addEventListener('change', finishFolderTransition)

  function finishFolderTransition() {
    for (const flight of folderFlights) flight.cancel()
    folderFlights.clear()
  }

  function trackFolderFlight(flight: Animation) {
    folderFlights.add(flight)
    const clear = () => folderFlights.delete(flight)
    void flight.finished.then(clear, clear)
    return flight.finished
  }

  // Moves shelf buttons in the DOM, then slides each one from where it was drawn.
  function slideBooks(change: () => void, skip?: Element) {
    const buttons = Array.from(element('books').children) as HTMLElement[]
    const before = buttons.map(button => button.getBoundingClientRect())
    change()
    if (reducedMotion.matches) return
    buttons.forEach((button, index) => {
      if (button === skip) return
      slideShelfTile(button, before[index])
    })
  }

  function slideShelfTile(button: HTMLElement, before: DOMRect) {
    const after = button.getBoundingClientRect()
    const dx = before.left - after.left
    const dy = before.top - after.top
    if (dx || dy) button.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: 220, easing: 'ease-out' })
  }

  function shelfTileKey(tile: HTMLElement) {
    return tile.dataset.groupId ? 'group:' + tile.dataset.groupId : 'book:' + tile.dataset.id
  }

  function visibleShelfOrder() {
    const tiles = shelfGrid.querySelectorAll<HTMLButtonElement>(':scope > button:not([data-parent-pile])')
    return Array.from(tiles, shelfTileKey)
  }

  function saveShelfTileOrder(beforeOrder?: string[]) {
    const group = currentShelfGroup()
    const visible = visibleShelfOrder()
    if (beforeOrder && visible.length === beforeOrder.length && visible.every((key, index) => key === beforeOrder[index])) return
    const visibleKeys = new Set(visible)
    const localBooks = new Set(library.map(book => 'book:' + book.id))
    const previous = group ? shelfFolderOrders[group.id] ?? [] : shelfRootOrder
    // Preserve slots for books that are in the layout but have not been downloaded here.
    const order: string[] = []
    let index = 0
    for (const key of previous) {
      if (visibleKeys.has(key)) order.push(visible[index++])
      else if (key.startsWith('book:') && !localBooks.has(key)) {
        const placement = shelfLayout.placements[key.slice(5)]?.value
        const parentId = placement && shelfLayout.groups[placement]?.value ? placement : undefined
        if (parentId === group?.id) order.push(key)
      }
    }
    order.push(...visible.slice(index))
    const previousSort = sortMode
    const switchedToManual = previousSort !== 'manual'
    const orderChanged = order.length !== previous.length || order.some((key, index) => key !== previous[index])
    if (!switchedToManual && !orderChanged) return
    if (switchedToManual) {
      if (!saveLocal(shelfSortKey(group?.id), 'manual')) {
        paintLibrary()
        showShelfGroupStatus(status.textContent ?? '')
        return
      }
      sortMode = 'manual'
      shelfSort.value = 'manual'
    }
    if (!orderChanged) {
      paintShelfGroups()
      return
    }
    if (commitShelfLayout((next, at) => { next.orders[group?.id ?? ''] = { at, value: order } })) {
      paintShelfGroups()
    } else {
      if (switchedToManual) saveLocal(shelfSortKey(group?.id), previousSort)
      paintLibrary()
      showShelfGroupStatus(status.textContent ?? '')
    }
  }

  let clearShelfPile: (() => void) | undefined

  function liftShelfPile(button: HTMLButtonElement, chosen: ReadonlySet<string>) {
    clearShelfPile?.()
    const layer = document.createElement('div')
    layer.className = 'shelf-drag-pile'
    layer.setAttribute('aria-hidden', 'true')
    const cover = button.querySelector<HTMLElement>(':scope > .shelf-cover')!
    const origin = cover.getBoundingClientRect()
    const tiles = Array.from(shelfGrid.querySelectorAll<HTMLButtonElement>(':scope > button[data-id]'))
      .filter(tile => chosen.has(tile.dataset.id!))
    // Only the top six layers can be seen. The full selection still moves together.
    const maxLayers = 6
    const grabbedIndex = tiles.indexOf(button)
    const first = Math.max(0, Math.min(grabbedIndex - 2, tiles.length - maxLayers))
    const nearby = tiles.slice(first, first + maxLayers).filter(tile => tile !== button)
    const cards = [button, ...nearby].map((tile, index) => {
      const source = tile.querySelector<HTMLElement>(':scope > .shelf-cover')!
      const bounds = source.getBoundingClientRect()
      const copy = source.cloneNode(true) as HTMLElement
      copy.querySelector('.shelf-selection-mark')?.remove()
      copy.querySelector('.shelf-drag-handle')?.remove()
      const image = source.querySelector('img')
      if (image?.naturalWidth) {
        // Use the decoded pixels because shelf covers revoke their object URLs.
        const canvas = document.createElement('canvas')
        const scale = Math.min(1, 2 * origin.width / image.naturalWidth, 2 * origin.height / image.naturalHeight)
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
        canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height)
        copy.querySelector('img')?.replaceWith(canvas)
      }
      const side = index % 2 ? 1 : -1
      copy.style.width = origin.width + 'px'
      copy.style.height = origin.height + 'px'
      copy.style.zIndex = String(maxLayers - index)
      copy.style.transform = `translate(${side * index * 4}px, ${-index * 4}px) rotate(${side * index * 2}deg)`
      layer.append(copy)
      return { source, bounds, copy }
    })
    document.body.append(layer)
    shelfGrid.classList.add('shelf-pile-dragging')
    for (const { bounds, copy } of cards) {
      if (!reducedMotion.matches) {
        copy.animate([
          { transform: `translate(${bounds.left - origin.left}px, ${bounds.top - origin.top}px)` },
          { transform: copy.style.transform },
        ], { duration: 220, easing: 'cubic-bezier(.2, .8, .2, 1)' })
      }
    }
    let left = origin.left
    let top = origin.top
    function move(dx: number, dy: number) {
      left = origin.left + dx
      top = origin.top + dy
      layer.style.translate = `${left}px ${top}px`
    }
    const cleanup = () => {
      if (clearShelfPile !== cleanup) return
      clearShelfPile = undefined
      layer.remove()
      shelfGrid.classList.remove('shelf-pile-dragging')
    }
    clearShelfPile = cleanup
    move(0, 0)
    return {
      move,
      settle(destination?: DOMRect) {
        if (reducedMotion.matches || !button.isConnected && !destination) {
          cleanup()
          return
        }
        const endPositions = cards.map(({ source, copy }) => {
          const bounds = destination ?? source.getBoundingClientRect()
          const from = getComputedStyle(copy).transform
          const to = `translate(${bounds.left - left}px, ${bounds.top - top}px) scale(${bounds.width / origin.width}, ${bounds.height / origin.height})`
          return { copy, from, to }
        })
        const flights = endPositions.map(({ copy, from, to }) => {
          for (const animation of copy.getAnimations()) animation.cancel()
          return copy.animate([
            { transform: from, opacity: 1 },
            { transform: to, opacity: destination ? 0 : 1 },
          ], { duration: 240, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: 'forwards' }).finished
        })
        void Promise.allSettled(flights).then(cleanup)
      },
    }
  }

  function enableShelfDrag(button: HTMLButtonElement, fromSelection = false) {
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
      const selection = fromSelection && selectedShelfBooks
      if (fromSelection && (!selection || !selection.has(button.dataset.id!))) return
      const batch = selection ? new Set(selection) : undefined
      const touchBody = event.pointerType === 'touch' && !(event.target as Element).closest('.shelf-drag-handle')
      if (touchBody && !folderTile) return
      const listeners = new AbortController()
      const options = { signal: listeners.signal }
      const start = button.getBoundingClientRect()
      const grab = { x: event.clientX - start.left, y: event.clientY - start.top }
      const beforeOrder = visibleShelfOrder()
      moved = false

      let highlighted: HTMLButtonElement | undefined
      let pile: ReturnType<typeof liftShelfPile> | undefined

      function highlight(tile?: HTMLButtonElement) {
        if (highlighted === tile) return
        highlighted?.classList.remove('drop-target')
        highlighted = tile
        tile?.classList.add('drop-target')
      }

      function shelfTarget(pointer: { clientX: number; clientY: number }) {
        return document.elementsFromPoint(pointer.clientX, pointer.clientY)
          .map(hit => hit.closest<HTMLButtonElement>('#books > button'))
          .find(tile => tile && tile !== button && (folderTile || !tile.hasAttribute('data-parent-pile'))) ?? undefined
      }

      function dropAt(pointer: { clientX: number; clientY: number }) {
        const target = shelfTarget(pointer)
        if (!target) return {}
        if (batch) return target.dataset.groupId ? { target, drop: 'into' as const } : {}
        if (target.hasAttribute('data-parent-pile')) return { target, drop: 'into' as const }
        const tiles = Array.from(shelfGrid.children)
        const { left, width } = target.getBoundingClientRect()
        const drop = shelfDrop(tiles.indexOf(button), { index: tiles.indexOf(target), folder: !!target.dataset.groupId, left, width }, pointer.clientX)
        return { target, drop }
      }

      function follow(pointer: { clientX: number; clientY: number }) {
        const { target, drop } = dropAt(pointer)
        highlight(drop === 'into' ? target : undefined)
        if (pile) {
          pile.move(pointer.clientX - event.clientX, pointer.clientY - event.clientY)
          return
        }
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
        if (!button.isConnected) {
          pile?.settle()
          return
        }
        if (!pointer || fileInput.disabled) {
          if (pile) pile.settle()
          else paintLibrary()
          return
        }
        const groupId = drop === 'into' ? target?.dataset.groupId : undefined
        const parentPile = drop === 'into' && target?.hasAttribute('data-parent-pile')
        if (folderTile && (groupId || parentPile)) {
          const group = shelfGroups.find(item => item.id === button.dataset.groupId)
          if (group) showShelfGroupStatus(moveFolderTo(group, parentPile ? currentShelfGroup()?.parentId : groupId))
          return
        }
        if (groupId) {
          const chosen = batch ?? new Set([button.dataset.id!])
          const saved = saveBookPlacement(chosen, groupId)
          pile?.settle(saved ? target?.querySelector('.shelf-folder')?.getBoundingClientRect() : undefined)
          if (saved && batch) {
            for (const id of batch) selectedShelfBooks?.delete(id)
          }
          if (saved || !pile) repaintShelfAfterMove(saved ? chosen : undefined)
          showShelfGroupStatus(saved ? '已移动 ' + chosen.size + ' 份文档。' : status.textContent ?? '')
          return
        }
        if (pile) {
          pile.settle()
          return
        }
        if (!reducedMotion.matches) {
          button.animate([{ translate: from }, { translate: '0 0' }], { duration: 260, easing: 'cubic-bezier(.2, .8, .2, 1)' })
        }
        if (!batch) saveShelfTileOrder(beforeOrder)
      }

      function lift() {
        moved = true
        // A running settle animation would override the translate set below.
        for (const animation of button.getAnimations()) animation.cancel()
        if (batch && batch.size > 1) {
          pile = liftShelfPile(button, batch)
          return
        }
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
    const beforeOrder = visibleShelfOrder()
    slideBooks(() => step < 0 ? sibling.before(button) : sibling.after(button))
    button.focus()
    saveShelfTileOrder(beforeOrder)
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
      if (readShelfSort(group?.id) !== 'manual') children.sort((a, b) => compareNames(a.name, b.name))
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

  function setShelfSelectionMode(active: boolean) {
    finishShelfSelectionBox()
    shelfMoreMenu.hidePopover()
    if (!active) clearShelfPile?.()
    selectedShelfBooks = active ? new Set() : undefined
    showShelfGroupStatus('')
    paintLibrary()
  }
  selectShelfBooks.onclick = () => {
    setShelfSelectionMode(true)
    finishShelfSelection.focus()
  }
  function exitShelfSelection() {
    setShelfSelectionMode(false)
    element('shelf-more').focus()
  }
  finishShelfSelection.onclick = exitShelfSelection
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
      || !isShelfBlank(event.target) || (!selectedShelfBooks && !shelfGrid.querySelector('button[data-id]'))) return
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

  function isShelfBlank(target: EventTarget | null) {
    return target === localShelf || target === shelfGrid || target === shelfGrid.parentElement
      || target === shelfGrid.parentElement?.parentElement
  }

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
    const clickedBlank = !shelfBoxDrag.active && event.button === 0
      && isShelfBlank(document.elementFromPoint(event.clientX, event.clientY))
    finishShelfSelectionBox(true)
    if (clickedBlank && selectedShelfBooks) exitShelfSelection()
  })
  localShelf.addEventListener('lostpointercapture', event => {
    if (shelfBoxDrag?.pointerId === event.pointerId) finishShelfSelectionBox()
  })
  window.addEventListener('blur', () => finishShelfSelectionBox())
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || localShelf.hidden || element('local-layout').hidden
      || document.querySelector(':modal, :popover-open') || (!shelfBoxDrag && !selectedShelfBooks)) return
    event.preventDefault()
    if (selectedShelfBooks) exitShelfSelection()
    else finishShelfSelectionBox()
  })
  localShelf.addEventListener('scroll', () => {
    if (shelfBoxDrag?.active) updateShelfSelectionBox()
  })

  function showShelfGroupStatus(message: string) {
    shelfGroupStatus.textContent = message
    shelfGroupStatus.hidden = !message
  }

  function updateShelfGroups(groups: ShelfGroup[], filter: string, moved = false) {
    const previous = new Map(shelfGroups.map(group => [group.id, group]))
    if (!commitShelfLayout((next, at) => {
      for (const { id, name, parentId } of groups) {
        const old = previous.get(id)
        if (old?.name !== name || old.parentId !== parentId) {
          next.groups[id] = { at, value: { name, parentId: parentId ?? null } }
        }
        previous.delete(id)
      }
      for (const { id, parentId } of previous.values()) {
        next.groups[id] = { at, value: null }
        for (const [bookId, placement] of Object.entries(next.placements)) {
          if (placement.value === id) next.placements[bookId] = { at, value: parentId ?? null }
        }
      }
    })) {
      showShelfGroupStatus(status.textContent ?? '')
      return
    }
    finishShelfSelectionBox()
    if (filter !== shelfFilter) selectedShelfBooks?.clear()
    shelfFilter = filter
    showShelfGroupStatus('')
    if (moved) repaintShelfAfterMove()
    else paintLibrary()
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
    finishFolderTransition()
    const left = currentShelfGroup()
    const returningToParent = left && groupId === (left.parentId ?? allShelfGroups) && groupId !== shelfFilter
    const parentPile = returningToParent
      ? shelfGrid.querySelector<HTMLElement>(':scope > [data-parent-pile] > .shelf-folder')
      : null
    const parentOrigin = parentPile ? capturePileOrigin(parentPile) : undefined
    const enteringChild = group && (group.parentId ?? allShelfGroups) === shelfFilter
    const leaving = !reducedMotion.matches && (enteringChild || left)
      ? visiblePileCovers(enteringChild ? groupId : undefined)
      : []
    shelfFilter = groupId
    showShelfGroupStatus('')
    paintLibrary()
    if (enteringChild) {
      gatherIntoPile(shelfGrid.querySelector(':scope > [data-parent-pile] > .shelf-folder'), leaving)
    } else if (left) closeFolderPile(left, leaving)
    if (parentOrigin) spreadFolderPile(parentOrigin)
  }

  // Leaving a folder for one of its ancestors gathers its visible tiles back into its pile.
  function closeFolderPile(left: ShelfGroup, leaving: { cover: HTMLElement; rect: DOMRect }[]) {
    const path = groupPath(shelfGroups, left)
    const at = path.findIndex(item => item.id === shelfFilter)
    const shown = at < 0 ? shelfFilter === allShelfGroups ? path[0] : undefined : path[at + 1]
    const pile = shown ? shelfGrid.querySelector<HTMLElement>(`:scope > button[data-group-id="${CSS.escape(shown.id)}"] > .shelf-folder`) : null
    gatherIntoPile(pile, leaving)
  }

  function gatherIntoPile(pile: HTMLElement | null, leaving: { cover: HTMLElement; rect: DOMRect }[]) {
    if (!pile || !leaving.length) return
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
      const end = `translate(${x}px, ${y}px) scale(${to.width / rect.width}) rotate(${tilts[index] ?? '0deg'})`
      const delay = Math.min(leaving.length - 1 - index, 12) * 24
      return trackFolderFlight(cover.animate([{ transform: 'none' }, { transform: end, opacity: 1, offset: .85 }, { transform: end, opacity: 0 }],
        { duration: 300, delay, easing: 'cubic-bezier(.4, 0, .6, 1)', fill: 'both' }))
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
    const { groups } = removeGroup(shelfGroups, [], group)
    updateShelfGroups(groups, group.parentId ?? allShelfGroups)
  }

  function moveFolderTo(group: ShelfGroup, parentId?: string) {
    const groups = moveGroup(shelfGroups, group, parentId)
    if (typeof groups === 'string') return groups
    if (groups === shelfGroups) return ''
    return updateShelfGroups(groups, shelfFilter, true) ? '' : status.textContent ?? ''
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
    library = updated.map(bookPlacement)
    return true
  }

  function saveBookPlacement(ids: ReadonlySet<string>, groupId?: string) {
    const changed = library.filter(info => ids.has(info.id) && info.groupId !== groupId)
    if (!changed.length) return true
    return commitShelfLayout((next, at) => {
      for (const { id } of changed) next.placements[id] = { at, value: groupId ?? null }
    })
  }

  moveShelfForm.onsubmit = event => {
    event.preventDefault()
    const selected = shelfMoveSelection ?? new Set(Array.from(moveShelfList.querySelectorAll<HTMLInputElement>('input:checked'), box => box.value))
    const groupId = bookGroupSelect.value || undefined
    if (fileInput.disabled || !selected.size || (groupId && !shelfGroups.some(group => group.id === groupId))) return
    if (!saveBookPlacement(selected, groupId)) {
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
    openShelfLocation.hidden = moveShelfBook.hidden = ungroupShelfBook.hidden = removeBookButton.hidden = true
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
    if (id) cover.dataset.coverId = id
    if (id?.startsWith('pdf-') || id?.startsWith('epub-')) {
      const cached = shelfCovers.get(id)
      if (cached instanceof HTMLImageElement) cover.append(cached.cloneNode())
      else shelfCoverObserver.observe(cover)
    }
    return cover
  }

  async function openReadableBookLocation(info: ShelfBook) {
    const book = await loadBook(info.id)
    if (!book) throw new Error('电脑上没有这份文档。')
    let name = bookFileName(info.name)
    let data = book.pdf ?? book.source
    if (!data) {
      let end = 0
      const text = book.blocks.map(block => {
        const separator = block.offset > end ? '\n' : ''
        end = block.offset + block.text.length
        return separator + block.text
      }).join('')
      if (!text.trim()) throw new Error('请重新导入原文件，再打开文件所在位置。')
      if (book.epub || !/\.(txt|md|markdown)$/i.test(name)) name = bookDisplayName(name) + '.txt'
      data = new Blob([text], { type: 'text/plain;charset=utf-8' })
    }
    const result = await fetch('/api/open-book-location/' + encodeURIComponent(info.id), {
      method: 'POST', headers: { 'X-Reader-Filename': encodeURIComponent(name) }, body: data,
    })
    if (!result.ok) throw new Error('无法生成或打开可读副本。')
    return name
  }

  function capturePileOrigin(icon: HTMLElement) {
    if (reducedMotion.matches) return
    const from = icon.getBoundingClientRect()
    const tilts = [...icon.querySelectorAll<HTMLElement>(':scope > .shelf-cover')].reverse().map(cover => cover.style.getPropertyValue('--tilt'))
    return { from, tilts }
  }

  function openFolderPile(icon: HTMLElement, group: ShelfGroup) {
    const origin = capturePileOrigin(icon)
    openShelfGroup(group.id)
    focusCurrentShelf()
    if (origin) spreadFolderPile(origin)
  }

  function visiblePileCovers(excludedGroupId?: string) {
    const viewport = localShelf.getBoundingClientRect()
    const covers = shelfGrid.querySelectorAll<HTMLElement>(
      ':scope > button:not([data-parent-pile]) > :is(.shelf-cover, .shelf-folder)',
    )
    return Array.from(covers, cover => ({ cover, rect: cover.getBoundingClientRect() }))
      .filter(({ cover, rect }) => (!excludedGroupId || cover.parentElement?.dataset.groupId !== excludedGroupId) &&
        rect.width > 0 && rect.height > 0 && rect.bottom > Math.max(0, viewport.top) &&
        rect.top < Math.min(innerHeight, viewport.bottom))
  }

  function spreadFolderPile({ from, tilts }: { from: DOMRect; tilts: string[] }) {
    // Measure the entire visible set before starting animations that invalidate styles.
    const tiles = visiblePileCovers()
    for (const { cover } of tiles) {
      startShelfCover(cover)
      for (const layer of cover.querySelectorAll<HTMLElement>('[data-cover-id]')) startShelfCover(layer)
    }
    tiles.forEach(({ cover, rect: to }, index) => {
      const x = from.x + from.width / 2 - to.x - to.width / 2
      const y = from.y + from.height / 2 - to.y - to.height / 2
      const start = `translate(${x}px, ${y}px) scale(${from.width / to.width}) rotate(${tilts[index] ?? '0deg'})`
      const timing: KeyframeAnimationOptions = { duration: 450, delay: Math.min(index, 12) * 30, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: 'backwards' }
      // The first tile starts on top, as it lay in the pile.
      const tile = cover.parentElement
      cover.style.zIndex = String(tiles.length - index)
      const flight = cover.animate([{ transform: start }, { transform: 'none' }], timing)
      const clearStacking = () => {
        if (cover.parentElement === tile) cover.style.zIndex = ''
      }
      void trackFolderFlight(flight).then(clearStacking, clearStacking)
      const title = tile?.querySelector(':scope > .shelf-title')
      if (title) trackFolderFlight(title.animate([{ opacity: 0 }, { opacity: 1 }], timing))
    })
  }

  function shelfFolderIcon(displayOrder: ShelfDisplayOrder, group?: ShelfGroup) {
    const icon = document.createElement('span')
    icon.className = 'shelf-folder'
    icon.setAttribute('aria-hidden', 'true')
    const pile = folderPile(shelfGroups, library, shelfFolderOrders, group, shelfRootOrder, displayOrder)
    if (!pile.length) icon.classList.add('shelf-empty')
    // The first child is the bottom layer, so later layers paint on top.
    // Each folder leans its own way, the same on every repaint.
    let seed = 2166136261
    for (const char of group?.id ?? allShelfGroups) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619)
    const lean = (seed >>> 24) % 5 - 2
    for (const [index, layer] of pile.reverse().entries()) {
      const cover = shelfCover(layer.bookId)
      const spread = pile.length === 1 ? 0 : 2 * index / (pile.length - 1) - 1
      cover.style.setProperty('--tilt', `${lean + spread * 8}deg`)
      cover.style.setProperty('--fan-x', `${spread * 18}%`)
      cover.style.setProperty('--fan-tilt', `${lean + spread * 13}deg`)
      cover.style.setProperty('--drop-x', `${spread * 30}%`)
      cover.style.setProperty('--drop-tilt', `${lean + spread * 19}deg`)
      cover.style.transitionDelay = `${Math.min(index, 4) * 20}ms`
      if (layer.bundle) {
        const tape = document.createElement('span')
        tape.className = 'shelf-tape'
        cover.classList.add('shelf-bundle')
        cover.append(tape)
      }
      icon.append(cover)
    }
    return icon
  }

  function shelfFolderButton(group: ShelfGroup, sortable: boolean, draggable: boolean, displayOrder: ShelfDisplayOrder) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.groupId = group.id
    const icon = shelfFolderIcon(displayOrder, group)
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
    if (draggable) {
      addShelfDragHandle(icon)
      enableShelfDrag(button)
    }
    return button
  }

  function repaintShelfAfterMove(leaving?: ReadonlySet<string>) {
    const positions = new Map<string, DOMRect>()
    const selector = ':scope > :is(button[data-id], button[data-group-id])'
    if (!reducedMotion.matches) {
      for (const tile of shelfGrid.querySelectorAll<HTMLElement>(selector)) {
        if (tile.dataset.id && leaving?.has(tile.dataset.id)) continue
        positions.set(shelfTileKey(tile), tile.getBoundingClientRect())
      }
    }
    paintLibrary()
    if (!positions.size) return
    for (const tile of shelfGrid.querySelectorAll<HTMLElement>(selector)) {
      const before = positions.get(shelfTileKey(tile))
      if (before) slideShelfTile(tile, before)
    }
  }

  function paintLibrary() {
    finishFolderTransition()
    const group = currentShelfGroup()
    sortMode = readShelfSort(group?.id)
    shelfSort.value = sortMode
    shelfCoverObserver.disconnect()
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
    const childGroups = shelfGroups.filter(item => item.parentId === group?.id)
    element('shelf-group-empty').hidden = visible.length + childGroups.length > 0 || shelfFilter === allShelfGroups
    const sortable = childGroups.length + visible.length > 1
    const groupNames = new Map(shelfGroups.map(item => [item.id, item.name]))
    const bookNames = new Map(library.map(info => [info.id, bookDisplayName(info.name)]))
    const displayOrder: ShelfDisplayOrder = (keys, groupId) => {
      const mode = readShelfSort(groupId)
      if (mode === 'manual') return keys
      return keys.map(key => {
        const folder = key.startsWith('group:')
        const id = key.slice(folder ? 6 : 5)
        const name = (folder ? groupNames : bookNames).get(id) ?? ''
        const position = mode === 'recent' && !folder ? readLocal<Pick<Record, 'positionAt'> | null>('record.' + id, null) : null
        return { key, folder, name, readAt: Date.parse(position?.positionAt ?? '') || 0 }
      }).sort((a, b) => Number(b.folder) - Number(a.folder) || b.readAt - a.readAt || compareNames(a.name, b.name))
        .map(item => item.key)
    }
    const folders = childGroups.map(item => shelfFolderButton(item, sortable, sortable || !!group || childGroups.length > 1, displayOrder))
    const books = visible.map(info => {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.id = info.id
      button.setAttribute('aria-keyshortcuts', sortable ? 'Alt+ArrowLeft Alt+ArrowRight Shift+F10' : 'Shift+F10')
      if (sortable) button.onkeydown = event => moveShelfTileByKey(button, event)
      const displayName = bookDisplayName(info.name)
      const cover = shelfCover(info.id)
      cover.dataset.coverTitle = displayName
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
        addShelfDragHandle(cover)
        enableShelfDrag(button, true)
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
        openShelfLocation.hidden = !onComputer
        openShelfLocation.onclick = async () => {
          bookActions.hidePopover()
          button.focus({ preventScroll: true })
          try {
            const name = await openReadableBookLocation(info)
            showShelfGroupStatus('已打开「' + name + '」所在目录。')
          } catch (error) {
            showShelfGroupStatus(error instanceof Error ? error.message : '无法打开可读副本。')
          }
        }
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
          if (!saveBookPlacement(new Set([info.id]))) {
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
    const manualKeys = orderTiles([...byKey.keys()], order)
    const orderedTiles = displayOrder(manualKeys, group?.id).map(key => byKey.get(key)!)
    if (group) {
      const parent = shelfGroups.find(item => item.id === group.parentId)
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.parentPile = ''
      const title = document.createElement('span')
      title.className = 'shelf-title'
      title.textContent = '↑ ' + (parent?.name ?? '书架')
      button.setAttribute('aria-label', '返回上一级「' + (parent?.name ?? '书架') + '」')
      button.onclick = () => {
        openShelfGroup(parent?.id ?? allShelfGroups)
        focusCurrentShelf()
      }
      button.append(shelfFolderIcon(displayOrder, parent), title)
      orderedTiles.unshift(button)
    }
    shelfGrid.replaceChildren(...orderedTiles)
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

  type ImportBatch = {
    existing: Map<string, ShelfBook>
    pending: Map<string, Book>
  }

  function saveImportedBooks(books: readonly BookInfo[], groupId?: string) {
    const previous = library
    if (groupId !== undefined && !shelfLayout.groups[groupId]?.value) return false
    if (!saveLibrary([...library, ...books])) return false
    if (groupId === undefined || commitShelfLayout((next, at) => {
      for (const { id } of books) next.placements[id] = { at, value: groupId }
    })) return true

    saveLocal('library', previous)
    library = previous
    return false
  }

  async function importBook(file: File, groupId?: string, batch?: ImportBatch) {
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
    if (batch?.pending.has(parsed.id)) {
      return { id: parsed.id, added: false, upgraded: false, pendingDuplicate: true }
    }
    const existing = batch ? batch.existing.get(parsed.id) : library.find(info => info.id === parsed.id)
    if (existing) {
      const stored = !pdf && await loadBook(parsed.id)
      const upgraded = Boolean(imported && (!stored || !stored.epub?.pages || stored.epub.coverKey === undefined))
      if (upgraded) {
        const stored = { ...parsed, name: existing.name, epub: imported?.epub, source: file.slice() }
        await storeBook(stored)
        queueUpload(stored)
      } else if (stored && !stored.source) {
        await storeBook({ ...stored, source: file.slice() })
      }
      return { id: parsed.id, added: false, upgraded }
    }
    if (!pdf && !imported && !parsed.blocks.some(block => block.text.trim())) throw new Error('文档没有可阅读的文字')
    const stored = { ...parsed, name, epub: imported?.epub, ...(pdf ? { pdf } : { source: file.slice() }) }
    await storeBook(stored)
    if (batch) batch.pending.set(parsed.id, stored)
    else {
      if (!saveImportedBooks([{ id: parsed.id, name }], groupId)) throw new Error('无法将文档保存到所选位置。')
      queueUpload(stored)
    }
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
    const files = Array.from(fileInput.files || [])
    fileInput.value = ''
    if (!files.length || fileInput.disabled) return
    const groupId = currentShelfGroup()?.id
    if (files.length > 1) {
      await importBooks(files, groupId)
      return
    }
    status.textContent = '正在导入…'
    setLibraryBusy(true)
    try {
      const { id, added, upgraded } = await importBook(files[0], groupId)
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
    const groupId = currentShelfGroup()?.id
    const documents = files
      .filter(file => /\.(txt|md|markdown|epub|pdf)$/i.test(file.name))
      .sort((a, b) => a.webkitRelativePath.localeCompare(b.webkitRelativePath, 'zh-CN', { numeric: true }))
    if (!documents.length) {
      folderStatus.textContent = '文件夹中没有 TXT、Markdown、EPUB 或 PDF 文档。'
      return
    }
    await importBooks(documents, groupId)
  }

  async function importBooks(documents: File[], groupId?: string) {
    const batchSize = 32
    const batch: ImportBatch = { existing: new Map(library.map(info => [info.id, info])), pending: new Map() }
    let added = 0
    let duplicates = 0
    let pendingDuplicates = 0
    let upgraded = 0
    let failed = 0
    let refresh: string | undefined
    function commitBatch() {
      if (!batch.pending.size) return
      let uploaded: Promise<void> | undefined
      const entries = Array.from(batch.pending.values(), ({ id, name }) => ({ id, name }))
      if (saveImportedBooks(entries, groupId)) {
        for (const entry of entries) batch.existing.set(entry.id, entry)
        for (const book of batch.pending.values()) uploaded = queueUpload(book)
        added += entries.length
        duplicates += pendingDuplicates
      } else {
        failed += entries.length + pendingDuplicates
      }
      batch.pending.clear()
      pendingDuplicates = 0
      return uploaded
    }

    setLibraryBusy(true)
    try {
      for (const [index, file] of documents.entries()) {
        const pdf = /\.pdf$/i.test(file.name)
        if (pdf) await commitBatch()
        folderStatus.textContent = '正在读取文件 ' + (index + 1) + ' / ' + documents.length + '…'
        try {
          const imported = await importBook(file, groupId, batch)
          if (imported.upgraded) {
            upgraded++
            if (imported.id === currentBookId()) refresh = imported.id
          }
          else if (imported.pendingDuplicate) pendingDuplicates++
          else if (!imported.added) duplicates++
        } catch {
          failed++
        }
        if (pdf && batch.pending.size) {
          if (onComputer) folderStatus.textContent = '正在同步文件 ' + (index + 1) + ' / ' + documents.length + '…'
          await commitBatch()
        } else if (batch.pending.size === batchSize) {
          commitBatch()
        }
      }
      commitBatch()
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
    get shelfLayout() { return shelfLayout },
    receiveShelfLayout,
    setLibraryBusy,
    hideImportControls() {
      fileInput.closest('label')!.hidden = true
      addFolder.hidden = true
    },
    useAndroidBook(info: BookInfo) { library = [info] },
    receiveMissingBooks(entries: BookInfo[]) {
      const known = new Set(library.map(info => info.id))
      const missing = entries.filter(entry => !known.has(entry.id))
      if (missing.length && saveLibrary([...library, ...missing])) paintLibrary()
    },
    receiveBook(entry: BookInfo) {
      const updated = library.some(info => info.id === entry.id)
        ? library.map(info => info.id === entry.id ? { ...info, ...entry } : info)
        : [...library, entry]
      return saveLibrary(updated)
    },
    paintLibrary,
    refreshRecentOrder() {
      if (sortMode === 'recent') paintLibrary()
    },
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
    finishFolderTransition,
  }
}
