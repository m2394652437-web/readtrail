// Network first so code changes show up on refresh; the cache lets the phone open the reader offline.
const cacheName = 'readtrail-v1'
const files = ['/', '/style.css', '/main.js', '/reader-platform.js', '/weread.js', '/epub.js', '/pdf.js', '/document.js', '/reading-blocks.js', '/sync.js']

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(files)))
  self.skipWaiting()
})

self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== location.origin ||
      !files.includes(url.pathname) && !url.pathname.startsWith('/pdfjs/')) return
  event.respondWith(fetch(event.request).then(response => {
    if (response.ok) {
      const copy = response.clone()
      event.waitUntil(caches.open(cacheName).then(cache => cache.put(url.pathname, copy)))
    }
    return response
  }).catch(() => caches.match(url.pathname).then(cached => cached ?? Promise.reject(new Error('offline')))))
})
