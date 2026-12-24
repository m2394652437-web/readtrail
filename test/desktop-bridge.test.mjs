import test from 'node:test'
import assert from 'node:assert/strict'
import { createReaderPlatform } from '../src/reader-platform.ts'

test('readerPlatform detects desktop bridge and forwards host calls', () => {
  const calls = []
  const store = new Map()
  const platform = createReaderPlatform({
    ReadtrailDesktop: {
      close() { calls.push(['close']) },
      left() { calls.push(['left']) },
      setTheme(mode) { calls.push(['theme', mode]) },
      ready() { calls.push(['ready']) },
      setTitle(title) { calls.push(['title', title]) },
    },
    localStorage: {
      getItem(key) { return store.has(key) ? store.get(key) : null },
      setItem(key, value) { store.set(key, value) },
    },
  })

  assert.equal(platform.desktop, true)
  assert.equal(platform.android, false)

  platform.desktopReady()
  platform.desktopSetTheme('dark')
  platform.desktopTitle('测试书籍')
  platform.desktopClose()
  platform.desktopLeft()

  assert.deepEqual(calls, [
    ['ready'],
    ['theme', 'dark'],
    ['title', '测试书籍'],
    ['close'],
    ['left'],
  ])

  assert.equal(platform.write('theme', 'dark'), true)
  assert.equal(platform.read('theme', ''), 'dark')
})

test('readerPlatform stays web-only when no native bridge is injected', () => {
  const platform = createReaderPlatform({})
  assert.equal(platform.desktop, false)
  assert.equal(platform.android, false)
  assert.doesNotThrow(() => {
    platform.desktopReady()
    platform.desktopSetTheme('light')
    platform.desktopTitle('示例')
    platform.desktopClose()
    platform.desktopLeft()
  })
})
