import { bookFileName } from './bookshelf.js'
import { readerPlatform } from './reader-platform.js'
import { deleteRemoteBook, downloadBook, exchangeLast, exchangeRecord, exchangeShelfLayout, listRemote, listRemoteCatalog, newerLast, normalizeRecord, SyncError, uploadBook, type Book, type BookInfo, type LastBook, type Record, type RemoteBook } from './sync.js'

import type { ShelfLayout } from './shelf-sync.js'

type SyncContext = {
  onComputer: boolean
  trackLastBook: boolean
  bookshelf: {
    readonly books: readonly (BookInfo & { updated?: string })[]
    readonly busy: boolean
    readonly shelfLayout: ShelfLayout
    receiveShelfLayout(layout: ShelfLayout): void
    setLibraryBusy(busy: boolean): void
    receiveBook(entry: BookInfo & { updated: string }): boolean
    paintLibrary(): void
  }
  readLocal: <T>(key: string, fallback: T) => T
  saveLocal: (key: string, value: unknown) => boolean
  readRecord: (id: string) => Record
  applyRemoteRecord: (id: string, remote: Record, fromOpen: boolean) => void
  currentReading: () => { id: string; positionAt: string } | undefined
  restoreReadingPosition: () => void
  loadBook: (id: string) => Promise<Book | undefined>
  storeBook: (book: Book) => Promise<void>
  openBook: (id: string, refresh?: boolean) => Promise<boolean>
  showError: (error: unknown) => void
}

export function createReaderSync({
  onComputer, trackLastBook, bookshelf, readLocal, saveLocal, readRecord, applyRemoteRecord, currentReading,
  restoreReadingPosition, loadBook, storeBook, openBook, showError,
}: SyncContext) {
  const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
  const syncTimers = new Map<string, ReturnType<typeof setTimeout>>()

  function readLast(): LastBook | null {
    const last = readLocal<LastBook | string | null>('lastBook', null)
    return typeof last === 'string' ? { id: last, at: new Date(0).toISOString() } : last
  }

  function saveLast(id: string | null) {
    if (trackLastBook) saveLocal('lastBook', id && { id, at: new Date().toISOString() })
  }

  function cancelScheduledSync(id: string) {
    clearTimeout(syncTimers.get(id))
  }

  function scheduleRecordSync(id: string) {
    cancelScheduledSync(id)
    syncTimers.set(id, setTimeout(() => {
      syncTimers.delete(id)
      if (readerPlatform.android) {
        void syncRecord(id).catch(() => {})
        readerPlatform.syncLast()
      } else {
        void syncRecord(id).catch(showError)
        void syncLast().catch(showError)
      }
    }, 3000))
  }

  async function syncRecord(id: string, fromOpen = false) {
    const local = readRecord(id)
    const remote = readerPlatform.android
      ? normalizeRecord(await readerPlatform.exchangeRecord(local))
      : await exchangeRecord(id, local)
    applyRemoteRecord(id, remote, fromOpen)
  }

  async function syncLast() {
    if (!trackLastBook) return
    const remote = await exchangeLast(readLast())
    saveLocal('lastBook', newerLast(readLast(), remote))
  }

  let shelfExchange = Promise.resolve()
  let shelfTimer: ReturnType<typeof setTimeout> | undefined

  function syncShelf() {
    const exchange = shelfExchange.catch(() => {}).then(async () => {
      bookshelf.receiveShelfLayout(await exchangeShelfLayout(bookshelf.shelfLayout))
    })
    shelfExchange = exchange
    return exchange
  }

  function scheduleShelfSync() {
    if (!onComputer) return
    clearTimeout(shelfTimer)
    shelfTimer = setTimeout(() => void syncShelf().catch(showError), 250)
  }

  async function syncAll() {
    await syncShelf()
    if (onComputer) {
      const { books, deleted = [] } = await listRemoteCatalog()
      const remote = new Set([...books.map(item => item.id), ...deleted])
      for (const info of bookshelf.books) {
        const stored = !remote.has(info.id) && await loadBook(info.id)
        if (stored) await uploadBook(stored)
      }
    }
    for (const info of bookshelf.books) await syncRecord(info.id)
    await syncLast()
  }

  const syncButton = element<HTMLButtonElement>('sync')
  const syncStatus = element('sync-status')
  const phoneConnection = element<HTMLDetailsElement>('phone-connection')
  const phonePairing = element('phone-pairing')

  phoneConnection.addEventListener('toggle', async () => {
    if (!onComputer || !phoneConnection.open) return
    phonePairing.textContent = '正在读取连接信息…'
    try {
      const response = await fetch('/api/phone-connection', { cache: 'no-store' })
      if (!response.ok) throw new Error('无法读取连接信息，请重启 Reader 服务后重试。')
      const { addresses, code, pairing = [] } = await response.json() as {
        addresses: string[]
        code: string
        pairing?: { address: string; qr: string }[]
      }
      element('phone-addresses').replaceChildren(...addresses.map(address => {
        const item = document.createElement('li')
        item.textContent = address
        const qr = pairing.find(entry => entry.address === address)?.qr
        if (qr) {
          const image = document.createElement('img')
          image.src = qr
          image.alt = '扫描二维码连接 ' + address
          image.className = 'phone-pairing-qr'
          item.append(image)
        }
        return item
      }))
      phonePairing.textContent = addresses.length
        ? (pairing.length ? '' : '二维码暂不可用。') + '配对码：' + code
        : '未找到可用的局域网地址。'
    } catch (error) {
      phonePairing.textContent = error instanceof Error ? error.message : String(error)
    }
  })
  const downloadButton = element<HTMLButtonElement>('download-books')
  let remoteBooks: RemoteBook[] = []

  function paintSyncStatus() {
    const last = readLocal<string | null>('lastSync', null)
    syncStatus.textContent = last ? '上次同步：' + new Date(last).toLocaleString() : '还没同步过'
  }

  // Books the phone lacks, or has an older copy of.
  function paintRemoteBooks() {
    const shown = remoteBooks.filter(remote => {
      const local = bookshelf.books.find(info => info.id === remote.id)
      return !local || (local.updated ?? '') < remote.updated
    })
    element('remote-books').replaceChildren(...shown.map(remote => {
      const label = document.createElement('label')
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.value = remote.id
      box.onchange = () => {
        downloadButton.disabled = !element('remote-books').querySelector('input:checked')
      }
      label.append(box, remote.name + (bookshelf.books.some(info => info.id === remote.id) ? '（电脑上有新版本）' : ''))
      return label
    }))
    element('remote-library').hidden = !shown.length
    downloadButton.disabled = true
  }

  async function syncPhone() {
    syncButton.disabled = true
    syncStatus.textContent = '正在同步…'
    try {
      const before = currentReading()?.positionAt
      try {
        await syncAll()
      } catch (error) {
        if (!(error instanceof SyncError) || error.message !== '配对码不对。') throw error
        const code = window.prompt('输入电脑「阅读设置 → 手机连接」里的配对码')?.trim()
        if (!code) throw error
        saveLocal('syncCode', code)
        await syncAll()
      }
      remoteBooks = (await listRemote()).map(info => ({ ...info, name: bookFileName(info.name) }))
      saveLocal('lastSync', new Date().toISOString())
      paintSyncStatus()
      paintRemoteBooks()
      // A manual sync means "take me to where I last read", on whichever device that was.
      const last = readLast()
      const active = currentReading()
      if (last && last.id !== active?.id) await openBook(last.id)
      else if (active && active.positionAt !== before) restoreReadingPosition()
    } catch (error) {
      syncStatus.textContent = error instanceof Error ? error.message : String(error)
    } finally {
      syncButton.disabled = false
    }
  }

  syncButton.onclick = () => void syncPhone()
  downloadButton.onclick = async () => {
    if (bookshelf.busy) return
    const ids = Array.from(element('remote-books').querySelectorAll<HTMLInputElement>('input:checked'), box => box.value)
    downloadButton.disabled = syncButton.disabled = true
    bookshelf.setLibraryBusy(true)
    let failed = 0
    for (const [index, id] of ids.entries()) {
      syncStatus.textContent = '正在下载 ' + (index + 1) + ' / ' + ids.length + '…'
      try {
        const remote = remoteBooks.find(item => item.id === id)!
        const downloaded = await downloadBook(id)
        await storeBook({ ...downloaded, name: bookFileName(downloaded.name) })
        const entry = { id, name: remote.name, updated: remote.updated }
        if (!bookshelf.receiveBook(entry)) throw new Error('无法保存书架')
        await syncRecord(id)
        if (currentReading()?.id === id) await openBook(id, true)
      } catch {
        failed++
      }
    }
    syncStatus.textContent = failed ? '有 ' + failed + ' 本没下载成功。' : '已下载 ' + ids.length + ' 本。'
    syncButton.disabled = false
    bookshelf.setLibraryBusy(false)
    bookshelf.paintLibrary()
    paintRemoteBooks()
    const last = readLast()
    if (last && last.id !== currentReading()?.id) await openBook(last.id).catch(showError)
  }
  // One upload at a time, so importing a folder does not hold every encoded book in memory at once.
  let uploading = Promise.resolve()
  function queueUpload(stored: Book) {
    if (onComputer) uploading = uploading.then(() => uploadBook(stored)).then(() => {}, showError)
    return uploading
  }

  async function removeRemoteCopy(id: string) {
    await uploading
    await deleteRemoteBook(id)
  }

  return { readLast, saveLast, syncRecord, syncLast, syncAll, syncShelf, scheduleShelfSync, paintSyncStatus, queueUpload, removeRemoteCopy, scheduleRecordSync, cancelScheduledSync }
}
