const batchSize = 64
const minimumBatchedBlocks = 256

type Batch = {
  start: number
  end: number
  placeholder?: HTMLElement
}

export class ReadingBlocks {
  private blocks: Array<HTMLElement | undefined> = []
  private batches: Batch[] = []
  private render?: (index: number) => HTMLElement
  private nextBatch = 0
  private frame = 0
  private compensatedTop?: number

  private content: HTMLElement

  constructor(content: HTMLElement) {
    this.content = content
  }

  reset(count = 0, render?: (index: number) => HTMLElement, complete = false) {
    if (this.frame) cancelAnimationFrame(this.frame)
    this.frame = 0
    this.nextBatch = 0
    this.compensatedTop = undefined
    this.render = render
    this.blocks = new Array(count)
    this.batches = []
    const fragment = document.createDocumentFragment()
    if (render && (complete || count < minimumBatchedBlocks)) {
      for (let index = 0; index < count; index++) {
        const block = this.blocks[index] = render(index)
        fragment.append(block)
      }
    } else {
      for (let start = 0; start < count; start += batchSize) {
        const end = Math.min(start + batchSize, count)
        const placeholder = document.createElement('div')
        placeholder.className = 'reading-placeholder'
        placeholder.setAttribute('aria-hidden', 'true')
        placeholder.style.height = (end - start) * 2.35 + 'em'
        this.batches.push({ start, end, placeholder })
        fragment.append(placeholder)
      }
    }
    this.content.toggleAttribute('data-batching', this.batches.length > 0)
    this.content.replaceChildren(fragment)
  }

  block(index: number) {
    return this.blocks[index]
  }

  replace(index: number, render: () => HTMLElement) {
    const previous = this.blocks[index]
    if (!previous) return
    const next = this.blocks[index] = render()
    previous.replaceWith(next)
  }

  bounds(index: number) {
    const block = this.blocks[index]
    if (block) return block.getBoundingClientRect()
    const batch = this.batches[Math.floor(index / batchSize)]
    const bounds = batch?.placeholder?.getBoundingClientRect()
    if (!bounds) return
    const height = bounds.height / (batch.end - batch.start)
    return { top: bounds.top + (index - batch.start) * height, bottom: bounds.top + (index - batch.start + 1) * height }
  }

  indexAt(top: number) {
    let low = 0
    let high = Math.max(0, this.blocks.length - 1)
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if ((this.bounds(middle)?.bottom ?? 0) > top) high = middle
      else low = middle + 1
    }
    return low
  }

  private mount(batch?: Batch) {
    if (!batch?.placeholder || !this.render) return
    const fragment = document.createDocumentFragment()
    for (let index = batch.start; index < batch.end; index++) {
      const block = this.blocks[index] = this.render(index)
      fragment.append(block)
    }
    batch.placeholder.replaceWith(fragment)
    batch.placeholder = undefined
  }

  show(index: number) {
    const batch = Math.floor(index / batchSize)
    this.mount(this.batches[batch - 1])
    this.mount(this.batches[batch])
    this.mount(this.batches[batch + 1])
    this.queue()
  }

  consumeCompensatedScroll() {
    const matched = this.compensatedTop === this.content.scrollTop
    this.compensatedTop = undefined
    return matched
  }

  private compensateScroll(before: number, after: number) {
    if (before === after) return
    const top = this.content.scrollTop
    this.content.scrollTop += after - before
    if (top !== this.content.scrollTop) this.compensatedTop = this.content.scrollTop
  }

  showViewport() {
    if (!this.batches.length || !this.content.clientHeight) return
    const top = this.content.getBoundingClientRect().top + this.content.clientTop
    const index = this.indexAt(top)
    const before = this.bounds(index)?.top ?? top
    this.show(index)
    const after = this.bounds(index)?.top ?? before
    this.compensateScroll(before, after)
  }

  finish() {
    if (!this.batches.length) return
    const top = this.content.getBoundingClientRect().top + this.content.clientTop
    const index = this.indexAt(top)
    const before = this.bounds(index)?.top ?? top
    for (const batch of this.batches) this.mount(batch)
    const after = this.bounds(index)?.top ?? before
    this.compensateScroll(before, after)
    this.batches = []
    this.content.removeAttribute('data-batching')
    cancelAnimationFrame(this.frame)
    this.frame = 0
  }

  private queue() {
    if (this.frame || this.nextBatch >= this.batches.length) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      if (!this.content.clientHeight) return
      while (this.nextBatch < this.batches.length && !this.batches[this.nextBatch].placeholder) this.nextBatch++
      if (this.nextBatch >= this.batches.length) {
        this.batches = []
        this.content.removeAttribute('data-batching')
        return
      }
      const top = this.content.getBoundingClientRect().top + this.content.clientTop
      const index = this.indexAt(top)
      const before = this.bounds(index)?.top ?? top
      this.mount(this.batches[this.nextBatch++])
      const after = this.bounds(index)?.top ?? before
      this.compensateScroll(before, after)
      this.queue()
    })
  }
}
