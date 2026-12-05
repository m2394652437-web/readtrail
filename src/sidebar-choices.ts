export function paintChoices<T>(
  list: HTMLElement, entries: T[], selection: Set<string> | undefined, key: (item: T) => string,
  select: HTMLButtonElement, remove: HTMLButtonElement, cancel: HTMLButtonElement,
  empty: string, render: (item: T, selecting: boolean) => HTMLElement,
) {
  select.hidden = Boolean(selection)
  select.disabled = !entries.length
  remove.hidden = cancel.hidden = !selection
  let drag: { pointer: number; start: number; initial: Set<string>; moved: boolean } | undefined
  const buttonIndices = new Map<Element, number>()
  const rows = entries.map((item, index) => {
    const row = render(item, Boolean(selection))
    if (!selection) return row
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'history-choice'
    buttonIndices.set(toggle, index)
    toggle.append(...Array.from(row.childNodes))
    toggle.onclick = event => {
      if (event.detail && drag?.moved) return
      if (selection.has(key(item))) selection.delete(key(item))
      else selection.add(key(item))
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
      const end = hit ? buttonIndices.get(hit) : undefined
      if (end === undefined || end === drag.start && !drag.moved) return
      drag.moved = true
      selection.clear()
      for (const entry of drag.initial) selection.add(entry)
      for (const entry of entries.slice(Math.min(drag.start, end), Math.max(drag.start, end) + 1)) {
        selection.add(key(entry))
      }
      updateSelection()
    }
    toggle.onpointercancel = () => { drag = undefined }
    row.append(toggle)
    return row
  })
  function updateSelection() {
    rows.forEach((row, index) => row.firstElementChild?.setAttribute('aria-pressed', String(selection?.has(key(entries[index])))))
    const count = selection?.size || 0
    remove.disabled = !count
    remove.textContent = count ? '删除所选（' + count + '）' : '删除所选'
  }
  list.replaceChildren(...rows)
  if (!rows.length) list.textContent = empty
  updateSelection()
}
