function appendInline(parent: Node, text: string) {
  const pattern = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*(.+?)\*\*|__(.+?)__|\*(?!\s)(.+?)\*|(?<!\w)_(?!\s)(.+?)_(?!\w)|\[([^\]]+)\]\(([^)\s]+)\)/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    parent.appendChild(document.createTextNode(text.slice(last, match.index)))
    last = match.index + match[0].length
    const code = match[2], bold = match[3] ?? match[4], italic = match[5] ?? match[6], label = match[7], href = match[8]
    let node: HTMLElement
    if (code !== undefined) {
      node = document.createElement('code')
      node.textContent = code
    } else if (bold !== undefined || italic !== undefined) {
      node = document.createElement(bold !== undefined ? 'strong' : 'em')
      appendInline(node, bold ?? italic)
    } else {
      let protocol = ''
      try { protocol = new URL(href).protocol } catch {}
      if (protocol !== 'http:' && protocol !== 'https:') {
        parent.appendChild(document.createTextNode(match[0]))
        continue
      }
      const link = node = document.createElement('a')
      link.href = href
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      appendInline(node, label)
    }
    parent.appendChild(node)
  }
  parent.appendChild(document.createTextNode(text.slice(last)))
}

// shortcut: 自写的小渲染器，不支持数学、图片和多层嵌套；回答格式更复杂时再换库。
export function renderMarkdown(text: string): DocumentFragment {
  const fragment = document.createDocumentFragment()
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const listItem = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
  const separator = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
  const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
  const isTable = (at: number) => lines[at].includes('|') && separator.test(lines[at + 1] ?? '')
  const startsBlock = (at: number) => /^\s*(#{1,6}\s|>|```)/.test(lines[at]) || listItem.test(lines[at]) || isTable(at)
  const add = <K extends keyof HTMLElementTagNameMap>(parent: Node, tag: K, inline?: string) => {
    const node = document.createElement(tag)
    if (inline !== undefined) appendInline(node, inline)
    parent.appendChild(node)
    return node
  }
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const heading = /^\s*(#{1,6})\s+(.*)$/.exec(line)
    if (!line.trim()) {
      i++
    } else if (/^\s*```/.test(line)) {
      const body = []
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) body.push(lines[i])
      i++
      add(add(fragment, 'pre'), 'code').textContent = body.join('\n')
    } else if (heading) {
      add(fragment, ('h' + heading[1].length) as 'h1', heading[2])
      i++
    } else if (/^\s*>/.test(line)) {
      const body = []
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*> ?/, ''))
      add(fragment, 'blockquote').appendChild(renderMarkdown(body.join('\n')))
    } else if (isTable(i)) {
      const table = add(fragment, 'table')
      const head = add(add(table, 'thead'), 'tr')
      for (const cell of cells(line)) add(head, 'th', cell)
      const body = add(table, 'tbody')
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) {
        const row = add(body, 'tr')
        for (const cell of cells(lines[i])) add(row, 'td', cell)
      }
    } else if (listItem.test(line)) {
      const ordered = (marker: string) => /\d/.test(marker)
      const first = listItem.exec(line)!
      const list = add(fragment, ordered(first[2]) ? 'ol' : 'ul')
      if (ordered(first[2]) && parseInt(first[2]) !== 1) list.setAttribute('start', String(parseInt(first[2])))
      let item: HTMLLIElement | undefined
      let nested: HTMLElement | undefined
      for (; i < lines.length; i++) {
        const match = listItem.exec(lines[i])
        if (match && match[1].length >= 2 && item) {
          nested ??= add(item, ordered(match[2]) ? 'ol' : 'ul')
          add(nested, 'li', match[3])
        } else if (match) {
          if (ordered(match[2]) !== (list.tagName === 'OL')) break
          item = add(list, 'li', match[3])
          nested = undefined
        } else if (lines[i].trim() && /^\s/.test(lines[i])) {
          item!.appendChild(document.createElement('br'))
          appendInline(item!, lines[i].trim())
        } else {
          if (lines[i].trim()) break
          let next = i + 1
          while (next < lines.length && !lines[next].trim()) next++
          if (next === lines.length || !listItem.test(lines[next])) break
          i = next - 1
        }
      }
    } else {
      const paragraph = add(fragment, 'p')
      for (; i < lines.length && lines[i].trim() && (paragraph.firstChild === null || !startsBlock(i)); i++) {
        if (paragraph.firstChild) paragraph.appendChild(document.createElement('br'))
        appendInline(paragraph, lines[i])
      }
    }
  }
  return fragment
}
