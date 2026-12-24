import { cp, mkdir, readFile, readdir, writeFile, copyFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { resolve } from 'node:path'

const target = resolve(process.argv[2])
const root = new URL('../', import.meta.url)

await mkdir(target, { recursive: true })
for (const file of ['index.html', 'style.css']) {
  await copyFile(new URL(file, root), resolve(target, file))
}
await cp(new URL('vendor/pdfjs/', root), resolve(target, 'pdfjs'), { recursive: true })
for (const file of await readdir(new URL('src/', root))) {
  if (!/^[a-z0-9-]+\.ts$/.test(file)) continue
  const source = await readFile(new URL('src/' + file, root), 'utf8')
  await writeFile(resolve(target, file.replace(/\.ts$/, '.js')), stripTypeScriptTypes(source))
}
