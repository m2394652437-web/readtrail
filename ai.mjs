import { readJson, writeAtomic, send, HttpError, readBody, parse } from './library.mjs'

const defaults = {
  ask: '你是读书助手。用户会给出书中的一段原文和一个问题。结合原文回答，说清楚，不绕弯。',
  translate: '把用户给出的原文翻译成简体中文；原文是中文时，翻译成英文。只输出译文。',
}

const text = (value, limit) => typeof value === 'string' && value.length <= limit

export function createAiHandler({ file }) {
  // Read on every request so a saved change applies at once.
  function load() {
    const saved = readJson(file, {})
    return { url: saved.url ?? '', key: saved.key ?? '', model: saved.model ?? '', prompts: { ...defaults, ...saved.prompts } }
  }

  function settings({ url, key, model, prompts }) {
    return { url, model, prompts, configured: !!(url && model), hasKey: !!key }
  }

  async function route(request, response) {
    const path = request.url.split('?')[0]
    const method = request.method
    if (path === '/api/ai/settings') {
      if (method === 'GET') {
        send(response, 200, settings(load()))
        return
      }
      if (method === 'PUT') {
        const input = parse(await readBody(request, 1 << 20))
        let protocol
        try { protocol = new URL(input?.url).protocol } catch {}
        if (!['http:', 'https:'].includes(protocol) || !text(input.key, 500) || !text(input.model, 500) ||
          !text(input.prompts?.ask, 20000) || !text(input.prompts.translate, 20000)) {
          throw new HttpError(400, 'AI 设置不对。')
        }
        const config = {
          url: input.url, key: input.key || load().key, model: input.model,
          prompts: { ask: input.prompts.ask, translate: input.prompts.translate },
        }
        writeAtomic(file, JSON.stringify(config), 0o600)
        send(response, 200, settings(config))
        return
      }
      send(response, 405, { error: '请求方式无效。' })
      return
    }
    if (path === '/api/ai/chat') {
      if (method !== 'POST') {
        send(response, 405, { error: '请求方式无效。' })
        return
      }
      await chat(request, response)
      return
    }
    send(response, 404, { error: '没有这个接口。' })
  }

  async function chat(request, response) {
    const input = parse(await readBody(request, 1 << 20))
    const { action, book, chapter, excerpt, messages } = input ?? {}
    if (!Object.hasOwn(defaults, action) || typeof book !== 'string' || typeof chapter !== 'string' ||
      typeof excerpt !== 'string' || !Array.isArray(messages) || !messages.length || messages[0]?.role !== 'user' ||
      !messages.every(m => ['user', 'assistant'].includes(m?.role) && typeof m.content === 'string')) {
      throw new HttpError(400, '对话内容不对。')
    }
    const config = load()
    if (!config.url || !config.model) throw new HttpError(400, '先填好 AI 地址和模型名。')
    const head = '书名：' + book + (chapter ? '\n章节：' + chapter : '') + '\n\n原文：\n' + excerpt
    const first = action === 'ask' ? head + '\n\n问题：' + messages[0].content : head
    const controller = new AbortController()
    response.on('close', () => controller.abort())
    let upstream
    try {
      upstream = await fetch(config.url.replace(/\/+$/, '') + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...config.key && { Authorization: 'Bearer ' + config.key } },
        body: JSON.stringify({
          model: config.model,
          stream: true,
          messages: [
            { role: 'system', content: config.prompts[action] },
            { role: 'user', content: first },
            ...messages.slice(1).map(({ role, content }) => ({ role, content })),
          ],
        }),
        signal: controller.signal,
      })
    } catch {
      if (!controller.signal.aborted) send(response, 502, { error: '连不上 AI 接口。' })
      return
    }
    if (!upstream.ok) {
      send(response, 502, { error: 'AI 接口返回 ' + upstream.status + '：' + (await upstream.text().catch(() => '')).slice(0, 300) })
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' })
    try {
      for await (const chunk of upstream.body) response.write(chunk)
    } catch {
      // The reader left or the AI service dropped the stream; either way there is no one to tell.
    }
    response.end()
  }

  return async function handle(request, response) {
    try {
      await route(request, response)
    } catch (error) {
      if (response.headersSent) return
      if (error instanceof HttpError) send(response, error.status, { error: error.message })
      else send(response, 500, { error: '电脑上出错了。' })
    }
  }
}
