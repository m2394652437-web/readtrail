import { createServer } from 'node:http'
import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { stripTypeScriptTypes } from 'node:module'
import { createWeReadHandler } from './weread.mjs'

const routes = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/main.js': ['src/main.ts', 'text/javascript'],
  '/weread.js': ['src/weread.ts', 'text/javascript'],
  '/epub.js': ['src/epub.ts', 'text/javascript'],
  '/document.js': ['src/document.ts', 'text/javascript'],
}
const port = Number(process.env.PORT || 4173)
const keyFile = new URL('.weread-key', import.meta.url)
let key = process.env.WEREAD_API_KEY
try {
  key = readFileSync(keyFile, 'utf8').trim() || key
} catch (error) {
  if (error.code !== 'ENOENT') console.error('无法读取微信读书配置。')
}

function saveKey(value) {
  const temporary = new URL('.weread-key-' + randomUUID(), import.meta.url)
  try {
    writeFileSync(temporary, value + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(temporary, keyFile)
  } finally {
    try { unlinkSync(temporary) } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  key = value
}

async function configureWeRead(request, response) {
  const send = (status, data) => response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  }).end(JSON.stringify(data))
  if (request.method !== 'PUT') {
    response.setHeader('Allow', 'PUT')
    send(405, { error: '请求方式无效。' })
    return
  }
  if (request.headers.origin !== 'http://127.0.0.1:' + port &&
      request.headers.origin !== 'http://localhost:' + port) {
    send(403, { error: '请从阅迹页面保存设置。' })
    return
  }
  let input = ''
  let bytes = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > 4096) {
      send(413, { error: 'API Key 太长。' })
      request.resume()
      return
    }
    input += chunk.toString('utf8')
  }
  let value
  try {
    value = JSON.parse(input)?.key?.trim()
  } catch {
    // The format check below also handles malformed requests.
  }
  if (!value || !/^wrk-[a-zA-Z0-9_-]{1,512}$/.test(value)) {
    send(400, { error: '请输入以 wrk- 开头的微信读书 API Key。' })
    return
  }
  try {
    saveKey(value)
    send(200, { configured: true })
  } catch {
    send(500, { error: '无法保存 API Key，请检查项目目录的写入权限。' })
  }
}
function listFonts(response) {
  execFile('fc-list', [':', 'family'], { maxBuffer: 16 << 20 }, (error, stdout) => {
    const send = (status, data) => response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }).end(JSON.stringify(data))
    if (error) {
      send(501, { error: '无法读取本机字体。' })
      return
    }
    // Each line lists one font's family names, the first being the base name; fontconfig escapes commas as "\,".
    const fonts = new Map()
    for (const line of stdout.split('\n')) {
      const names = line.split(/(?<!\\),/).map(name => name.replace(/\\(.)/g, '$1').trim()).filter(Boolean)
      if (names.length && !fonts.has(names[0])) {
        fonts.set(names[0], names.find(name => /[\u3400-\u9fff]/u.test(name)) ?? names[0])
      }
    }
    send(200, { fonts: [...fonts].map(([family, label]) => ({ family, label })) })
  })
}

createServer((request, response) => {
  if (request.url === '/api/fonts') {
    listFonts(response)
    return
  }
  if (request.url === '/api/weread/settings') {
    void configureWeRead(request, response).catch(() => { if (!response.destroyed) response.destroy() })
    return
  }
  if (request.url?.startsWith('/api/weread/')) {
    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' }).end()
      return
    }
    void createWeReadHandler({ key })(request.url, response)
    return
  }
  const route = Object.hasOwn(routes, request.url) && routes[request.url]
  if (!route) {
    response.writeHead(404).end()
    return
  }
  const [file, type] = route
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  response.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
  response.end(file.endsWith('.ts') ? stripTypeScriptTypes(source) : source)
}).listen(port, '127.0.0.1', () => {
  console.log('阅读器已启动 · http://127.0.0.1:' + (process.env.PORT || 4173))
})
