import { createServer } from 'node:http'
import { readdirSync, readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { randomInt } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { execFile } from 'node:child_process'
import { stripTypeScriptTypes } from 'node:module'
import { createWeReadHandler } from './weread.mjs'
import { createAiHandler } from './ai.mjs'
import { createLibraryHandler, authorized, trustedHost, writeAtomic } from './library.mjs'

const routes = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/sw.js': ['sw.js', 'text/javascript'],
}
// Only these names reach src/, so a request cannot climb out of it.
const script = /^\/([a-z0-9-]+)\.js$/

function scripts() {
  return readdirSync(new URL('src/', import.meta.url))
    .filter(file => /^[a-z0-9-]+\.ts$/.test(file))
    .map(file => '/' + file.slice(0, -3) + '.js')
}
const pdfTypes = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.json': 'application/json',
  '.ftl': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
}

function servePdfAsset(request, response, path) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end()
    return
  }
  if (!/^\/pdfjs\/\d+\.\d+\.\d+\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(path)) {
    response.writeHead(404).end()
    return
  }
  let data
  try {
    data = readFileSync(new URL('vendor' + path, import.meta.url))
  } catch (error) {
    response.writeHead(error.code === 'ENOENT' || error.code === 'EISDIR' ? 404 : 500).end()
    return
  }
  response.writeHead(200, {
    'Content-Type': pdfTypes[extname(path)] ?? 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': 'public, max-age=31536000, immutable',
  }).end(request.method === 'HEAD' ? undefined : data)
}
const port = Number(process.env.PORT || 4173)
const keyFile = new URL('.weread-key', import.meta.url)
let key = process.env.WEREAD_API_KEY
try {
  key = readFileSync(keyFile, 'utf8').trim() || key
} catch (error) {
  if (error.code !== 'ENOENT') console.error('无法读取微信读书配置。')
}

const codeFile = new URL('.sync-code', import.meta.url)
let code
try {
  code = readFileSync(codeFile, 'utf8').trim()
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
if (!code) {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789'
  code = Array.from({ length: 8 }, () => letters[randomInt(letters.length)]).join('')
  writeAtomic(codeFile, code + '\n', 0o600)
}
const handleLibrary = createLibraryHandler({ dir: new URL('data/', import.meta.url), code })
const handleAi = createAiHandler({ file: new URL('.ai-config', import.meta.url) })

function phoneAddresses() {
  return Object.values(networkInterfaces()).flat()
    .filter(address => address.family === 'IPv4' && !address.internal)
    .map(address => 'http://' + address.address + ':' + port)
}

function saveKey(value) {
  writeAtomic(keyFile, value + '\n', 0o600)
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
  const path = request.url?.split('?')[0] ?? ''
  if (path.startsWith('/pdfjs/')) {
    servePdfAsset(request, response, path)
    return
  }
  if (path.startsWith('/api/')) {
    const send = (status, data) => response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }).end(JSON.stringify(data))
    if (!trustedHost(request.headers.host)) {
      send(403, { error: '请用 IP 地址访问阅迹。' })
      return
    }
    // Other websites open in the computer's browser must not reach the API through loopback.
    if (request.headers.origin && request.headers.origin !== 'http://' + request.headers.host) {
      send(403, { error: '只能从阅迹页面访问。' })
      return
    }
    if (/^\/api\/(library|last)$|^\/api\/(books|records)\//.test(path)) {
      void handleLibrary(request, response)
      return
    }
    // Passing undefined as the header makes only loopback addresses pass.
    if (!authorized(request.socket.remoteAddress, undefined, code)) {
      send(403, { error: '只能在电脑上使用。' })
      return
    }
    if (path === '/api/phone-connection') {
      if (request.method !== 'GET') {
        response.setHeader('Allow', 'GET')
        send(405, { error: '请求方式无效。' })
        return
      }
      send(200, { addresses: phoneAddresses(), code })
      return
    }
  }
  if (path.startsWith('/api/ai/')) {
    void handleAi(request, response)
    return
  }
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
  const name = request.url?.match(script)?.[1]
  const route = Object.hasOwn(routes, request.url) ? routes[request.url] : name && ['src/' + name + '.ts', 'text/javascript']
  let source
  try {
    source = route && readFileSync(new URL(route[0], import.meta.url), 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (source === undefined) {
    response.writeHead(404).end()
    return
  }
  const [file, type] = route
  if (file === 'sw.js') source = 'const scripts = ' + JSON.stringify(scripts()) + '\n' + source
  response.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
  response.end(file.endsWith('.ts') ? stripTypeScriptTypes(source) : source)
}).listen(port, process.env.HOST || '0.0.0.0', () => {
  console.log('阅读器已启动 · http://127.0.0.1:' + port)
  for (const address of phoneAddresses()) console.log('手机访问 · ' + address)
  console.log('手机配对码：' + code)
})
