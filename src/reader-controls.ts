import { enablePanelResize } from './panel-resize.js'
import { readerPlatform } from './reader-platform.js'
import type { Position } from './sync.js'

type ReaderControls = {
  content: HTMLElement
  status: HTMLElement
  readLocal: <T>(key: string, fallback: T) => T
  saveLocal: (key: string, value: unknown) => boolean
  currentPosition: () => Position | undefined
  restorePosition: (position: Position) => void
  layoutMarginNotes: () => void
}

export function setupReaderControls({
  content, status, readLocal, saveLocal, currentPosition, restorePosition, layoutMarginNotes,
}: ReaderControls) {
  const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
  const lineSpacing = element<HTMLSelectElement>('line-spacing')
  const theme = element<HTMLSelectElement>('theme')
  const readingWidth = element<HTMLSelectElement>('reading-width')
  const readingFont = element<HTMLSelectElement>('reading-font')
  const underlineColor = element<HTMLInputElement>('underline-color')

  let fontSize = readLocal('fontSize', 20)

  const sidebarWidth = readLocal('sidebarWidth', readLocal('local-layout.library-width',
    readLocal('weread-layout.library-width', readLocal('notebook.notebook-width', 0))))
  if (Number.isFinite(sidebarWidth) && sidebarWidth > 0) {
    document.body.style.setProperty('--shared-sidebar-width', sidebarWidth + 'px')
  }

  function resizeFont(delta: number) {
    const position = currentPosition()
    fontSize = Math.min(36, Math.max(14, fontSize + delta))
    content.style.setProperty('--reading-size', fontSize + 'px')
    if (delta) saveLocal('fontSize', fontSize)
    if (position) restorePosition(position)
    layoutMarginNotes()
  }

  element('smaller').onclick = () => resizeFont(-2)
  element('larger').onclick = () => resizeFont(2)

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
      () => ({ property: '--notebook-height', vertical: true, direction: 1 }), panelSizeStorage, 'notebook')
  }

  theme.onchange = () => {
    document.documentElement.dataset.theme = theme.value
    saveLocal('theme', theme.value)
    readerPlatform.desktopSetTheme(theme.value)
  }

  lineSpacing.onchange = () => {
    const position = currentPosition()
    content.style.setProperty('--reading-line-height', lineSpacing.value)
    saveLocal('lineSpacing', lineSpacing.value)
    if (position) restorePosition(position)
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
    const position = currentPosition()
    appliedFont = readingFont.value
    document.documentElement.style.setProperty('--reading-font', readingFont.value)
    saveLocal('readingFont', readingFont.value)
    if (position) restorePosition(position)
    layoutMarginNotes()
  }
  readingWidth.onchange = () => {
    const position = currentPosition()
    content.style.setProperty('--reading-width', readingWidth.value)
    saveLocal('readingWidth', readingWidth.value)
    if (position) restorePosition(position)
    layoutMarginNotes()
  }
  underlineColor.oninput = () => {
    content.style.setProperty('--reader-underline-color', underlineColor.value)
  }
  underlineColor.onchange = () => {
    content.style.setProperty('--reader-underline-color', underlineColor.value)
    saveLocal('underlineColor', underlineColor.value)
  }

  return function applyPreferences() {
    resizeFont(0)
    const savedLineSpacing = readLocal('lineSpacing', lineSpacing.value)
    if (Array.from(lineSpacing.options).some(option => option.value === savedLineSpacing)) {
      lineSpacing.value = savedLineSpacing
      content.style.setProperty('--reading-line-height', lineSpacing.value)
    }
    const savedTheme = readLocal('theme', '')
    if (savedTheme === 'light' || savedTheme === 'dark') theme.value = document.documentElement.dataset.theme = savedTheme
    readerPlatform.desktopSetTheme(theme.value)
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
    element('settings').hidden = false
  }
}
