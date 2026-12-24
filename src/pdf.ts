import { readerPlatform } from './reader-platform.js'

const pdfJsPath = '/pdfjs/6.5.438'
const pdfModule = pdfJsPath + '/build/pdf.mjs'

export async function renderPdfCover(pdf: Blob): Promise<Blob | null> {
  const { getDocument, GlobalWorkerOptions } = await import(pdfModule)
  GlobalWorkerOptions.workerSrc = pdfJsPath + '/build/pdf.worker.mjs'
  const url = URL.createObjectURL(pdf)
  try {
    const loading = getDocument({
      url,
      cMapUrl: pdfJsPath + '/web/cmaps/',
      standardFontDataUrl: pdfJsPath + '/web/standard_fonts/',
      iccUrl: pdfJsPath + '/web/iccs/',
      wasmUrl: pdfJsPath + '/web/wasm/',
    })
    try {
      const page = await (await loading.promise).getPage(1)
      const canvas = document.createElement('canvas')
      canvas.width = 240
      canvas.height = 360
      const natural = page.getViewport({ scale: 1 })
      const scale = Math.min(canvas.width / natural.width, canvas.height / natural.height)
      const viewport = page.getViewport({
        scale,
        offsetX: (canvas.width - natural.width * scale) / 2,
        offsetY: (canvas.height - natural.height * scale) / 2,
      })
      await page.render({ canvas, viewport, background: '#fff' }).promise
      return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.86))
    } finally {
      await loading.destroy()
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}

type PdfApplication = {
  initializedPromise: Promise<void>
  initialBookmark: string
  eventBus: { on: (name: string, listener: () => void, options?: { once?: boolean }) => void }
  pdfViewer: {
    currentPageNumber: number
    pagesCount: number
    scrollMode: number
    spreadMode: number
    isHorizontalScrollbarEnabled: boolean
    isInPresentationMode: boolean
    getPageView: (index: number) => { viewport: { width: number; height: number } } | undefined
    _updateSpreadMode: (pageNumber: number) => void
  }
  open: (input: { url: string; originalUrl: string; disableStream: boolean; disableAutoFetch: boolean }) => Promise<void>
}

type ViewerWindow = Window & {
  PDFViewerApplication: PdfApplication
  PDFViewerApplicationConstants: {
    ScrollMode: { VERTICAL: number; HORIZONTAL: number; PAGE: number }
    SpreadMode: { NONE: number; ODD: number; EVEN: number }
  }
  PDFViewerApplicationOptions: { set: (name: string, value: unknown) => void }
}

type PdfLayout = { scrollMode: number; spreadMode: number }

export type PdfAiAction = (action: 'ask' | 'translate', text: string, firstPage: number, lastPage: number) => void

function installPdfAiActions(source: ViewerWindow, onAction: PdfAiAction, signal: AbortSignal) {
  const doc = source.document
  const viewer = doc.getElementById('viewer')!
  const controls = doc.createElement('div')
  controls.id = 'readtrailPdfAiActions'
  controls.setAttribute('role', 'group')
  controls.setAttribute('aria-label', 'PDF 选中文字的 AI 操作')
  controls.hidden = true
  doc.body.append(controls)

  function selectedText() {
    const selection = doc.getSelection()
    if (!selection || selection.isCollapsed || !selection.rangeCount) return
    const range = selection.getRangeAt(0)
    function textPage(node: Node) {
      const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
      const page = element?.closest('.textLayer')?.closest<HTMLElement>('.page[data-page-number]')
      return page && viewer.contains(page) ? Number(page.dataset.pageNumber) : 0
    }
    const firstPage = textPage(range.startContainer)
    const lastPage = textPage(range.endContainer)
    const text = selection.toString().trim()
    if (firstPage && lastPage && text) return { text, firstPage, lastPage, range }
  }

  for (const [action, label] of [['translate', '翻译'], ['ask', '询问']] as const) {
    const button = doc.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.addEventListener('mousedown', event => event.preventDefault(), { signal })
    button.addEventListener('click', () => {
      const selected = selectedText()
      if (!selected) return
      controls.hidden = true
      onAction(action, selected.text, selected.firstPage, selected.lastPage)
    }, { signal })
    controls.append(button)
  }

  function placeControls() {
    const selected = selectedText()
    if (!selected) {
      controls.hidden = true
      return
    }
    const viewport = viewer.parentElement!.getBoundingClientRect()
    const rect = Array.from(selected.range.getClientRects()).find(rect =>
      rect.width > 0 && rect.height > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom &&
      rect.right > viewport.left && rect.left < viewport.right)
    controls.hidden = !rect
    if (!rect) return
    const x = Math.min(Math.max(4, rect.left), Math.max(4, source.innerWidth - controls.offsetWidth - 4))
    const above = rect.top - controls.offsetHeight - 6
    const y = above >= viewport.top ? above : Math.min(rect.bottom + 6, viewport.bottom - controls.offsetHeight - 4)
    controls.style.left = x + 'px'
    controls.style.top = y + 'px'
  }

  doc.addEventListener('selectionchange', placeControls, { signal })
  viewer.parentElement!.addEventListener('scroll', placeControls, { signal, passive: true })
  source.addEventListener('resize', placeControls, { signal })
}

function installMangaMode(source: ViewerWindow, bookId: string, onActivity: () => void, signal: AbortSignal) {
  const doc = source.document
  const { pdfViewer: viewer, eventBus } = source.PDFViewerApplication
  const { ScrollMode, SpreadMode } = source.PDFViewerApplicationConstants
  const preferenceKey = 'pdfMangaMode.' + bookId
  const pagedKey = 'pdfMangaPagedMode.' + bookId
  const tiledKey = 'pdfMangaTiledMode.' + bookId
  const coverPairingKey = 'pdfMangaCoverPairing.' + bookId
  const stored = readerPlatform.read<PdfLayout | number | null>(preferenceKey, null)
  let previousLayout = typeof stored === 'number' ? null : stored
  let paged = readerPlatform.read<boolean>(pagedKey, false)
  let tiled = readerPlatform.read<boolean>(tiledKey, false)
  // Volume 1 has a confirmed exception to the original page pairing.
  let pairAfterCover = readerPlatform.read<boolean>(coverPairingKey,
    bookId === 'pdf-caa799cde7f8409f705638bd2258dd1bcd4b840095de747487f46db03746ce6a')
  let singleCover = false
  // Apply the spread geometry before PDF.js scrolls to the saved page.
  doc.documentElement.classList.toggle('mangaReadingMode', stored !== null)
  const container = doc.getElementById('viewerContainer')!
  const toolbar = doc.getElementById('secondaryToolbarButtonContainer')!
  const toolbarToggle = doc.getElementById('secondaryToolbarToggleButton')!
  const button = doc.createElement('button')
  const label = doc.createElement('span')
  button.id = 'mangaReadingMode'
  button.type = 'button'
  button.className = 'toolbarButton labeled'
  button.disabled = true
  label.textContent = '漫画模式'
  button.append(label)
  const pagedButton = button.cloneNode(true) as HTMLButtonElement
  pagedButton.id = 'mangaPagedMode'
  pagedButton.firstElementChild!.textContent = '仅显示当前双页'
  pagedButton.hidden = true
  const tiledButton = pagedButton.cloneNode(true) as HTMLButtonElement
  tiledButton.id = 'mangaTiledMode'
  tiledButton.firstElementChild!.textContent = '从右向左平铺'
  const coverPairingButton = pagedButton.cloneNode(true) as HTMLButtonElement
  coverPairingButton.id = 'mangaCoverPairing'
  coverPairingButton.firstElementChild!.textContent = '从封套后的第一页配对'
  toolbar.prepend(button, pagedButton, tiledButton, coverPairingButton)

  const previous = doc.getElementById('previous') as HTMLButtonElement
  const next = doc.getElementById('next') as HTMLButtonElement
  const isTiled = () => previousLayout !== null && tiled
  const isPaged = () => previousLayout !== null && paged && !tiled
  const keepsPairs = () => singleCover && !pairAfterCover
  const spreadIndex = (page: number) => {
    if (keepsPairs()) return page === 1 ? 0 : 1 + Math.floor((page - 1) / 2)
    return Math.floor((page - 1 + Number(singleCover)) / 2)
  }
  const firstPageOfSpread = (index: number) => {
    if (keepsPairs()) return index < 2 ? index + 1 : index * 2 - 1
    return Math.max(1, index * 2 + 1 - Number(singleCover))
  }

  function updateTurnButtons() {
    const page = viewer.currentPageNumber
    previous.disabled = page <= 1
    next.disabled = isPaged() ? spreadIndex(page) >= spreadIndex(viewer.pagesCount) : page >= viewer.pagesCount
    if (isPaged()) previous.disabled = spreadIndex(page) === 0
  }

  function savePreference(key = preferenceKey, value: PdfLayout | boolean | null = previousLayout) {
    try {
      readerPlatform.write(key, value)
    } catch {
      // The mode still works when storage is unavailable.
    }
  }

  function applyMode(layout: PdfLayout) {
    const page = viewer.currentPageNumber
    const enabled = previousLayout !== null
    const wasPaged = doc.documentElement.classList.contains('mangaPagedMode')
    doc.documentElement.classList.toggle('mangaReadingMode', enabled)
    doc.documentElement.classList.toggle('mangaSingleCover', enabled && singleCover)
    const keptPairs = doc.documentElement.classList.contains('mangaCoverKeepsPairs')
    const keepPairs = doc.documentElement.classList.toggle('mangaCoverKeepsPairs', enabled && !tiled && keepsPairs())
    doc.documentElement.classList.toggle('mangaPagedMode', isPaged())
    doc.documentElement.classList.toggle('mangaTiledMode', isTiled())
    button.classList.toggle('toggled', enabled)
    button.setAttribute('aria-pressed', String(enabled))
    pagedButton.hidden = !enabled
    pagedButton.classList.toggle('toggled', isPaged())
    pagedButton.setAttribute('aria-pressed', String(isPaged()))
    tiledButton.hidden = !enabled
    tiledButton.classList.toggle('toggled', isTiled())
    tiledButton.setAttribute('aria-pressed', String(isTiled()))
    coverPairingButton.hidden = !enabled || !singleCover || tiled
    coverPairingButton.classList.toggle('toggled', pairAfterCover)
    coverPairingButton.setAttribute('aria-pressed', String(pairAfterCover))
    if (keptPairs !== keepPairs && viewer.scrollMode === layout.scrollMode && viewer.spreadMode === layout.spreadMode) {
      viewer._updateSpreadMode(page)
    } else {
      viewer.scrollMode = layout.scrollMode
      viewer.spreadMode = layout.spreadMode
    }
    if (viewer.currentPageNumber !== page) viewer.currentPageNumber = page
    if (wasPaged || isPaged()) updateTurnButtons()
  }

  function applyMangaLayout() {
    applyMode({
      scrollMode: tiled ? ScrollMode.HORIZONTAL : paged ? ScrollMode.PAGE : ScrollMode.VERTICAL,
      spreadMode: tiled ? SpreadMode.NONE : singleCover && pairAfterCover ? SpreadMode.EVEN : SpreadMode.ODD,
    })
  }
  eventBus.on('pagesinit', () => {
    if (signal.aborted) return
    const cover = viewer.getPageView(0)?.viewport
    singleCover = !!cover && cover.width > cover.height
    doc.documentElement.classList.toggle('mangaSingleCover', singleCover && stored !== null)
  }, { once: true })
  eventBus.on('documentinit', () => {
    if (signal.aborted) return
    if (typeof stored === 'number') {
      // The earlier mode saved only the scroll mode and left spread selection to PDF.js.
      previousLayout = { scrollMode: stored, spreadMode: viewer.spreadMode }
      savePreference()
    }
    button.disabled = false
    pagedButton.disabled = false
    tiledButton.disabled = false
    coverPairingButton.disabled = false
    if (previousLayout) applyMangaLayout()
    else button.setAttribute('aria-pressed', 'false')
  }, { once: true })

  button.addEventListener('click', () => {
    if (previousLayout) {
      const layout = previousLayout
      previousLayout = null
      applyMode(layout)
    } else {
      previousLayout = { scrollMode: viewer.scrollMode, spreadMode: viewer.spreadMode }
      applyMangaLayout()
    }
    savePreference()
    toolbarToggle.click()
    container.focus({ preventScroll: true })
  }, { signal })

  pagedButton.addEventListener('click', () => {
    paged = !isPaged()
    tiled = false
    applyMangaLayout()
    savePreference(pagedKey, paged)
    savePreference(tiledKey, tiled)
    toolbarToggle.click()
    container.focus({ preventScroll: true })
  }, { signal })

  tiledButton.addEventListener('click', () => {
    tiled = !tiled
    applyMangaLayout()
    savePreference(tiledKey, tiled)
    toolbarToggle.click()
    container.focus({ preventScroll: true })
  }, { signal })

  coverPairingButton.addEventListener('click', () => {
    pairAfterCover = !pairAfterCover
    applyMangaLayout()
    savePreference(coverPairingKey, pairAfterCover)
    toolbarToggle.click()
    container.focus({ preventScroll: true })
  }, { signal })

  function turnSpread(step: number) {
    if (!viewer.pagesCount) return
    const current = spreadIndex(viewer.currentPageNumber)
    const target = Math.max(0, Math.min(spreadIndex(viewer.pagesCount), current + step))
    if (target === current) return
    viewer.currentPageNumber = firstPageOfSpread(target)
    onActivity()
  }

  eventBus.on('pagechanging', () => {
    if (!signal.aborted && isPaged()) updateTurnButtons()
  })
  for (const [control, step] of [[previous, -1], [next, 1]] as const) {
    control.addEventListener('click', event => {
      if (!isPaged()) return
      event.stopImmediatePropagation()
      turnSpread(step)
    }, { capture: true, signal })
  }
  doc.addEventListener('keydown', event => {
    if (!isPaged() || viewer.isHorizontalScrollbarEnabled || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    const target = event.target as Element | null
    if (!target || (!container.contains(target) && target !== previous && target !== next) ||
        target.closest('input, textarea, select, [contenteditable]')) return
    event.preventDefault()
    event.stopPropagation()
    turnSpread(event.key === 'ArrowLeft' ? 1 : -1)
  }, { signal })

  let wheelDistance = 0
  let lastWheelAt = -Infinity
  let wheelDirection = 0
  container.addEventListener('wheel', event => {
    if ((!isPaged() && !isTiled()) || viewer.isInPresentationMode || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        Math.abs(event.deltaY) <= Math.abs(event.deltaX) || (event.target as Element | null)?.closest('.mediaAnnotation')) return

    if (isTiled()) {
      if (container.scrollWidth <= container.clientWidth) return
      event.preventDefault()
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? container.clientWidth : 1
      container.scrollLeft -= event.deltaY * unit
      return
    }

    const direction = Math.sign(event.deltaY)
    const remaining = direction > 0 ? container.scrollHeight - container.clientHeight - container.scrollTop : container.scrollTop
    if (remaining > 1) {
      wheelDistance = 0
      return
    }

    event.preventDefault()
    const now = event.timeStamp
    if (wheelDirection !== direction || now - lastWheelAt > 200) wheelDistance = 0
    wheelDirection = direction
    lastWheelAt = now
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? container.clientHeight : 1
    wheelDistance += Math.abs(event.deltaY) * unit
    if (wheelDistance < 40) return
    const spreads = Math.max(1, Math.round(wheelDistance / 120))
    wheelDistance = 0
    turnSpread(direction * spreads)
  }, { passive: false, signal })
}

export class PdfView {
  pageCount = 0
  #frame = document.createElement('iframe')
  #url: string
  #page: number
  #openPage = 0
  #viewer?: PdfApplication['pdfViewer']
  #events = new AbortController()

  constructor(host: HTMLElement, pdf: Blob | string, bookId: string, name: string, page: number, onChange: () => void, onActivity: () => void, onError: (error: unknown) => void, onAiAction?: PdfAiAction) {
    this.#page = page
    const localFile = typeof pdf === 'string'
    this.#url = typeof pdf === 'string' ? pdf : URL.createObjectURL(pdf)
    const { signal } = this.#events
    document.addEventListener('webviewerloaded', event => {
      const { source } = (event as CustomEvent<{ source: ViewerWindow }>).detail
      if (source !== this.#frame.contentWindow) return
      const options = source.PDFViewerApplicationOptions
      options.set('disablePreferences', true)
      options.set('enableScripting', false)
      options.set('defaultUrl', '')
      options.set('disableHistory', true)
      options.set('externalLinkTarget', 2)
      if (localFile) options.set('maxCanvasPixels', 5_242_880)

      const app = source.PDFViewerApplication
      void app.initializedPromise.then(async () => {
        if (signal.aborted) return
        const viewer = app.pdfViewer
        installMangaMode(source, bookId, onActivity, signal)
        if (onAiAction) installPdfAiActions(source, onAiAction, signal)
        app.eventBus.on('documentinit', () => {
          if (signal.aborted) return
          this.#viewer = viewer
          this.pageCount = viewer.pagesCount
          if (this.#page !== this.#openPage) this.goTo(this.#page)
          onChange()
          app.eventBus.on('pagechanging', () => {
            if (!signal.aborted) onChange()
          })
          source.document.getElementById('viewerContainer')?.addEventListener('scroll', onActivity, { signal, passive: true })
        }, { once: true })

        const style = source.document.createElement('link')
        style.rel = 'stylesheet'
        style.href = pdfJsPath + '/web/readtrail-reader-v3.css?reader=7'
        source.document.head.append(style)

        // Keep the open document and its saved position tied to the shelf item.
        source.document.getElementById('secondaryOpenFile')?.setAttribute('hidden', '')
        source.document.addEventListener('drop', event => {
          event.preventDefault()
          event.stopImmediatePropagation()
        }, { capture: true, signal })
        source.document.addEventListener('keydown', event => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o') {
            event.preventDefault()
            event.stopImmediatePropagation()
          }
        }, { capture: true, signal })

        this.#openPage = this.#page
        app.initialBookmark = 'page=' + this.#openPage + '&zoom=Fit'
        await app.open({ url: this.#url, originalUrl: encodeURIComponent(name),
          disableStream: localFile, disableAutoFetch: localFile })
      }).catch(error => {
        if (!signal.aborted) onError(error)
      })
    }, { signal })
    this.#frame.title = 'PDF 阅读器'
    this.#frame.src = pdfJsPath + '/web/viewer.html?reader=6&file='
    this.#frame.allowFullscreen = true
    host.replaceChildren(this.#frame)
    host.hidden = false
  }

  get page() {
    return this.#viewer?.currentPageNumber ?? this.#page
  }

  goTo(page: number) {
    this.#page = page
    if (this.#viewer) this.#viewer.currentPageNumber = Math.min(page, this.pageCount)
  }

  close() {
    this.#events.abort()
    this.#frame.remove()
    if (this.#url.startsWith('blob:')) URL.revokeObjectURL(this.#url)
  }
}
