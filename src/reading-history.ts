import { bookDisplayName } from './bookshelf.js'
import { readingCalendar } from './reading-clock.js'
import { paintChoices } from './sidebar-choices.js'
import type { Position, Session } from './sync.js'

type HistoryOptions = {
  notebookPanel: HTMLDetailsElement
  recordViewSwitch: HTMLButtonElement
  getSessions: () => readonly Session[]
  getCalendarBooks: () => readonly { id: string; name: string; sessions: readonly Session[] }[]
  getLiveSession: () => { bookId: string; start: string } | undefined
  getLiveStart: () => string | undefined
  hasBook: () => boolean
  positionLabel: (position: Position, separator?: string) => string
  deleteSessions: (selected: ReadonlySet<string>, endsSession: boolean) => boolean
  refreshSidebar: () => void
}

export function createReadingHistory({
  notebookPanel, recordViewSwitch, getSessions, getCalendarBooks, getLiveSession, getLiveStart,
  hasBook, positionLabel, deleteSessions, refreshSidebar,
}: HistoryOptions) {
  const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
  const history = element('history')
  const historyView = element('history-view')
  const historyCalendar = element('history-calendar')
  const historyYear = element<HTMLSelectElement>('history-year')
  const historyMonth = element<HTMLSelectElement>('history-month')
  let selectedHistoryDay: string | undefined
  const historySelect = element<HTMLButtonElement>('history-select')
  const historyDelete = element<HTMLButtonElement>('history-delete')
  const historyCancel = element<HTMLButtonElement>('history-cancel')
  const historyTools = element('history-tools')
  let selectedHistory: Set<string> | undefined

  const historyDate = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: 'long', day: 'numeric',
  })
  const historyTime = new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })

  function historyTimeLabel(item: Session) {
    const start = new Date(item.start)
    const date = historyDate.format(start)
    const startLabel = date + ' ' + historyTime.format(start)
    if (!item.end) return startLabel + '　' + (item.start === getLiveStart() ? '阅读中' : '结束时间缺失')

    const end = new Date(item.end)
    const endDate = historyDate.format(end)
    const endTime = historyTime.format(end)
    return startLabel + ' 至 ' + (endDate === date ? endTime : endDate + ' ' + endTime)
  }

  function paintHistory() {
    paintChoices(history, getSessions().slice().reverse(), selectedHistory, item => item.start,
      historySelect, historyDelete, historyCancel, '暂无阅读记录', item => {
        const row = document.createElement('p')
        for (const label of [historyTimeLabel(item), positionLabel(item.from, '　') + ' → ' + positionLabel(item.to, '　')]) {
          const line = document.createElement('span')
          line.className = 'sidebar-preview'
          line.textContent = line.title = label
          row.append(line)
        }
        return row
      })
    if (notebookPanel.open && !historyView.hidden) paintHistoryCalendar()
  }

  function readingDuration(ms: number) {
    if (ms === 0) return '0 分钟'
    const minutes = Math.floor(ms / 60000)
    if (minutes === 0) return '不足 1 分钟'
    const hours = Math.floor(minutes / 60)
    return hours ? hours + ' 小时 ' + minutes % 60 + ' 分钟' : minutes + ' 分钟'
  }

  function paintHistoryCalendar() {
    const now = Date.now()
    const today = new Date(now)
    const monthLabel = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long' })
    const selectedYear = historyYear.value
    const selectedMonth = historyMonth.value || String(today.getMonth())
    const months = Array.from({ length: 13 }, (_, index) =>
      new Date(today.getFullYear(), today.getMonth() - index, 1))
    const years = [...new Set(months.map(month => month.getFullYear()))]
    if (historyYear.options[0]?.value !== String(years[0])) {
      historyYear.replaceChildren(...years.map(year => new Option(year + '年', String(year))))
      if (years.some(year => String(year) === selectedYear)) historyYear.value = selectedYear
    }
    const year = Number(historyYear.value)
    const availableMonths = months.filter(month => month.getFullYear() === year).map(month => month.getMonth())
    if (historyMonth.options[0]?.value !== String(availableMonths[0]) || historyMonth.length !== availableMonths.length) {
      historyMonth.replaceChildren(...availableMonths.map(month => new Option(month + 1 + '月', String(month))))
      if (availableMonths.some(month => String(month) === selectedMonth)) historyMonth.value = selectedMonth
    }
    const { first, days } = readingCalendar(year, Number(historyMonth.value), now, getCalendarBooks(), getLiveSession())
    historyCalendar.setAttribute('aria-label', monthLabel.format(first) + '阅读日历')

    const buttons = new Map<string, HTMLButtonElement>()
    function selectDay(day: typeof days[number]) {
      if (selectedHistoryDay) buttons.get(selectedHistoryDay)?.setAttribute('aria-pressed', 'false')
      selectedHistoryDay = day.key
      buttons.get(day.key)?.setAttribute('aria-pressed', 'true')
      const books = day.booksByDuration()
      element('history-day-title').textContent = historyDate.format(day.date)
      element('history-day-total').textContent = books.length
        ? '总时长 ' + readingDuration(day.ms)
        : '当天没有阅读记录。'
      element('history-day-books').replaceChildren(...books.map(entry => {
        const row = document.createElement('li')
        const title = document.createElement('span')
        title.textContent = bookDisplayName(entry.name)
        const duration = document.createElement('span')
        duration.textContent = readingDuration(entry.ms)
        row.append(title, duration)
        return row
      }))
      element('history-day').hidden = false
    }

    const cells = document.createDocumentFragment()
    let selected: typeof days[number] | undefined
    for (const weekday of '日一二三四五六') {
      const label = document.createElement('span')
      label.textContent = weekday
      cells.append(label)
    }
    for (let blank = 0; blank < first.getDay(); blank++) cells.append(document.createElement('span'))
    for (const day of days) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = String(day.date.getDate())
      button.dataset.level = String(day.level)
      button.title = historyDate.format(day.date) + '　' + readingDuration(day.ms)
      button.setAttribute('aria-label', button.title)
      button.setAttribute('aria-pressed', 'false')
      button.onclick = () => selectDay(day)
      buttons.set(day.key, button)
      if (day.key === selectedHistoryDay) selected = day
      cells.append(button)
    }
    historyCalendar.replaceChildren(cells)
    if (selected) selectDay(selected)
    else element('history-day').hidden = true
  }

  historyYear.onchange = historyMonth.onchange = () => {
    selectedHistoryDay = undefined
    paintHistoryCalendar()
  }

  historySelect.onclick = () => {
    element<HTMLDetailsElement>('history-sessions').open = true
    selectedHistory = new Set()
    paintHistory()
    history.querySelector('button')?.focus()
  }
  historyCancel.onclick = () => {
    selectedHistory = undefined
    paintHistory()
    historySelect.focus()
  }
  historyDelete.onclick = () => {
    const selection = selectedHistory
    if (!hasBook() || !selection?.size) return
    const liveStart = getLiveStart()
    const endsSession = Boolean(liveStart && selection.has(liveStart))
    if (!window.confirm('删除所选的 ' + selection.size + ' 条阅读记录？' +
      (endsSession ? '本次阅读也会结束。' : ''))) return
    if (!deleteSessions(selection, endsSession)) return
    selectedHistory = undefined
    refreshSidebar()
    if (historySelect.disabled) recordViewSwitch.focus()
    else historySelect.focus()
  }

  notebookPanel.addEventListener('toggle', () => {
    if (notebookPanel.open && !historyView.hidden) paintHistoryCalendar()
  })

  return {
    get hidden() { return historyView.hidden },
    show(visible: boolean) {
      historyView.hidden = historyTools.hidden = !visible
      if (visible) paintHistoryCalendar()
    },
    resetSelection() {
      selectedHistory = undefined
    },
    paint() {
      if (selectedHistory) {
        const sessions = getSessions()
        for (const start of selectedHistory) {
          if (!sessions.some(item => item.start === start)) selectedHistory.delete(start)
        }
      }
      paintHistory()
    },
  }
}
