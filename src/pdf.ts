type PdfApplication = {
  initializedPromise: Promise<void>
  initialBookmark: string
  eventBus: { on: (name: string, listener: () => void, options?: { once?: boolean }) => void }
  pdfViewer: { currentPageNumber: number; pagesCount: number }
  open: (input: { url: string; originalUrl: string }) => Promise<void>
}

type ViewerWindow = Window & {
  PDFViewerApplication: PdfApplication
  PDFViewerApplicationOptions: { set: (name: string, value: unknown) => void }
}

export class PdfView {
  pageCount = 0
  #frame = document.createElement('iframe')
  #url: string
  #page: number
  #openPage = 0
  #viewer?: PdfApplication['pdfViewer']
  #events = new AbortController()

  constructor(host: HTMLElement, pdf: Blob, name: string, page: number, onChange: () => void, onActivity: () => void, onError: (error: unknown) => void) {
    this.#page = page
    this.#url = URL.createObjectURL(pdf)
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

      const app = source.PDFViewerApplication
      void app.initializedPromise.then(async () => {
        if (signal.aborted) return
        const viewer = app.pdfViewer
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
        app.initialBookmark = 'page=' + this.#openPage
        await app.open({ url: this.#url, originalUrl: encodeURIComponent(name) })
      }).catch(error => {
        if (!signal.aborted) onError(error)
      })
    }, { signal })
    this.#frame.title = 'PDF 阅读器'
    this.#frame.src = '/pdfjs/6.5.438/web/viewer.html?file='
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
    URL.revokeObjectURL(this.#url)
  }
}
