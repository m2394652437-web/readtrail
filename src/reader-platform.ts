import type { Book, BookInfo, Record } from './sync.js'

type AndroidReaderBridge = {
  bookId(): string
  readValue(key: string): string | null
  writeValue(key: string, json: string): boolean
  syncRecord(request: number, json: string): void
  syncLast(): void
  close(): void
  ready(): void
  failed(): void
}

type AndroidBook = Omit<Book, 'epub'> & {
  epub?: Omit<NonNullable<Book['epub']>, 'assets'> & {
    assets: [key: string, width: number, height: number, mime: string][]
  }
}

type ReaderWindow = Window & { ReadtrailAndroid?: AndroidReaderBridge }
const android = (window as ReaderWindow).ReadtrailAndroid
const prefix = 'readtrail.v1.'
let sequence = 0
const pending = new Map<number, (record: unknown) => void>()

if (android) window.addEventListener('reader:android-record', event => {
  const { id, record } = (event as CustomEvent<{ id: number; record: unknown }>).detail
  const resolve = pending.get(id)
  pending.delete(id)
  resolve?.(record)
})

export const readerPlatform = {
  android: Boolean(android),
  async openAndroidBook(): Promise<BookInfo> {
    if (!android) throw new Error('原生阅读器不可用。')
    const book = await readAndroidBook()
    return { id: book.id, name: book.name }
  },
  async loadBook(id: string, readWebBook: () => Promise<Book | undefined>) {
    if (!android) return readWebBook()
    return id === android.bookId() ? readAndroidBook() : undefined
  },
  read<T>(key: string, fallback: T): T {
    try {
      const json = android ? android.readValue(key) : localStorage.getItem(prefix + key)
      return json === null ? fallback : JSON.parse(json)
    } catch {
      return fallback
    }
  },
  write(key: string, value: unknown) {
    const json = JSON.stringify(value)
    if (android) return android.writeValue(key, json)
    localStorage.setItem(prefix + key, json)
    return true
  },
  exchangeRecord(record: Record): Promise<unknown> {
    if (!android) throw new Error('原生同步不可用。')
    return new Promise(resolve => {
      const id = ++sequence
      pending.set(id, resolve)
      android.syncRecord(id, JSON.stringify(record))
    })
  },
  syncLast() { android?.syncLast() },
  close() { android?.close() },
  ready() { android?.ready() },
  failed() { android?.failed() },
}

let androidBook: Promise<Book> | undefined
function readAndroidBook(): Promise<Book> {
  return androidBook ??= (async () => {
    const response = await fetch('/reader-data/book')
    if (!response.ok) throw new Error('无法打开手机上的书籍。')
    const book: AndroidBook = await response.json()
    if (book.id !== android?.bookId()) throw new Error('书籍数据与书架记录不一致。')
    if (!book.epub) return { ...book, epub: undefined }
    const { assets, ...epub } = book.epub
    return {
      ...book,
      epub: { ...epub, assets: assets.map(([key, width, height], index) => [
        key, new Blob(), width, height, '/reader-data/image/' + index,
      ]) },
    }
  })()
}
