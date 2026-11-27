const gateway = 'https://i.weread.qq.com/api/agent/gateway'
const version = '1.0.6'

export function createWeReadHandler({ key, fetchGateway = fetch }) {
  async function call(api_name, parameters = {}) {
    const response = await fetchGateway(gateway, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_name, skill_version: version, ...parameters }),
      signal: AbortSignal.timeout(12000),
      redirect: 'error',
    })
    if (!response.ok) throw new Error('微信读书请求失败（HTTP ' + response.status + '）')
    const result = await response.json()
    if (result.errcode && Number(result.errcode) !== 0) {
      throw new Error('微信读书返回错误（' + Number(result.errcode) + '），请检查授权或稍后重试。')
    }
    return result.data ?? result
  }

  async function reviews(bookid) {
    const all = []
    let synckey = 0
    const seen = new Set()
    while (true) {
      const page = await call('/review/list/mine', { bookid, synckey, count: 20 })
      all.push(...(page.reviews ?? []).map(item => item.review).filter(Boolean))
      if (Number(page.hasMore) !== 1) return all
      synckey = Number(page.synckey ?? page.syncKey)
      if (!Number.isFinite(synckey) || synckey <= 0 || seen.has(synckey)) {
        throw new Error('微信读书未提供有效的笔记翻页位置，请稍后重试。')
      }
      seen.add(synckey)
    }
  }

  return async function handle(path, response) {
    const send = (status, data) => {
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      }).end(JSON.stringify(data))
    }
    if (!key) {
      send(503, { error: '尚未配置微信读书。请设置 WEREAD_API_KEY 后重新启动服务。' })
      return
    }
    try {
      if (path === '/api/weread/shelf') {
        const shelf = await call('/shelf/sync')
        send(200, { books: shelf.books ?? [] })
        return
      }
      const match = /^\/api\/weread\/books\/([a-zA-Z0-9_-]{1,128})$/.exec(path)
      if (!match) {
        send(404, { error: '找不到该接口。' })
        return
      }
      const bookId = match[1]
      const [progress, highlights, notes] = await Promise.all([
        call('/book/getprogress', { bookId }),
        call('/book/bookmarklist', { bookId }),
        reviews(bookId),
      ])
      send(200, {
        progress: progress.book ?? {},
        highlights: highlights.updated ?? [],
        notes,
        chapters: highlights.chapters ?? [],
      })
    } catch (error) {
      const message = error.message
      send(502, { error: message.startsWith('微信读书') ? message : '无法连接微信读书，请稍后重试。' })
    }
  }
}
