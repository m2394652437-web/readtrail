import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

const routes = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/main.js': ['src/main.ts', 'text/javascript'],
  '/document.js': ['src/document.ts', 'text/javascript'],
}
createServer((request, response) => {
  const route = Object.hasOwn(routes, request.url) && routes[request.url]
  if (!route) {
    response.writeHead(404).end()
    return
  }
  const [file, type] = route
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  response.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
  response.end(file.endsWith('.ts') ? stripTypeScriptTypes(source) : source)
}).listen(Number(process.env.PORT || 4173), '127.0.0.1', () => {
  console.log('阅读器已启动 · http://127.0.0.1:' + (process.env.PORT || 4173))
})
