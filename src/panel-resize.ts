export function enablePanelResize(
  handle: HTMLButtonElement | null,
  panel: HTMLElement | null,
  container: HTMLElement,
  properties: string[],
  size: () => { property: string; vertical: boolean; direction: number },
  storage: { read: (key: string) => number; write: (key: string, value: number) => void },
  storageScope = container.id,
) {
  if (!handle || !panel) return
  const storageKey = (property: string) => storageScope + '.' + property.slice(2)
  for (const property of properties) {
    const saved = storage.read(storageKey(property))
    if (Number.isFinite(saved) && saved > 0) container.style.setProperty(property, saved + 'px')
  }

  function measure() {
    const { property, vertical, direction } = size()
    const axis = vertical ? 'height' : 'width'
    const initial = panel.getBoundingClientRect()[axis]
    const maximum = property === '--shared-sidebar-width' ? document.documentElement.clientWidth * .65 :
      vertical ? document.documentElement.clientHeight * .85 : document.documentElement.clientWidth
    const minimum = vertical ? 72 : 144
    const sharedWidth = property === '--shared-sidebar-width'
    const style = (sharedWidth ? document.body : container).style
    const previous = style.getPropertyValue(property)
    const apply = (value: string) => style.setProperty(property, value)
    const pixels = (delta: number) => Math.round(Math.min(maximum, Math.max(minimum, initial + delta * direction)))
    return {
      vertical,
      preview(delta: number) {
        apply(delta ? pixels(delta) + 'px' : previous)
      },
      commit(delta: number) {
        const value = pixels(delta)
        apply(value + 'px')
        storage.write(sharedWidth ? 'sidebarWidth' : storageKey(property), value)
      },
    }
  }

  handle.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return
    event.preventDefault()
    handle.focus({ preventScroll: true })
    const { vertical, preview, commit } = measure()
    const axis = vertical ? 'clientY' : 'clientX'
    const start = event[axis]
    const pointer = event.pointerId
    let delta = 0
    let frame = 0
    let released = false
    handle.classList.add('resizing')
    handle.setPointerCapture(pointer)
    handle.onpointermove = move => {
      if (move.pointerId !== pointer) return
      delta = move[axis] - start
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        preview(delta)
      })
    }
    handle.onpointerup = up => {
      if (up.pointerId !== pointer) return
      delta = up[axis] - start
      released = true
    }
    handle.onlostpointercapture = () => {
      cancelAnimationFrame(frame)
      handle.onpointermove = null
      handle.onpointerup = null
      handle.classList.remove('resizing')
      if (released && delta) commit(delta)
      else preview(0)
    }
  }
  handle.onkeydown = event => {
    const { vertical, commit } = measure()
    const [back, forward] = vertical ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
    if (event.key !== back && event.key !== forward) return
    event.preventDefault()
    commit(event.key === forward ? 16 : -16)
  }
}
