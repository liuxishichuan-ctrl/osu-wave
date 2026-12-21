// Service worker, generated at build time by vite.config.js (precache list and version are injected).
// Cache-first for the app shell; the music itself
// lives in IndexedDB and never goes through the network.
const VERSION = __VERSION__
const CACHE = 'osuwave-shell-' + VERSION
const PRECACHE = __PRECACHE__
const SCOPE = self.registration.scope

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(PRECACHE.map(p => new Request(SCOPE + p, { cache: 'reload' })))))
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('osuwave-shell-') && key !== CACHE) await caches.delete(key)
    await self.clients.claim()
  })())
})

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting()
})

self.addEventListener('fetch', event => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin || !url.href.startsWith(SCOPE)) return
  if (req.mode === 'navigate') {
    // App shell: always answer from cache so the app opens offline.
    event.respondWith((async () => {
      const cache = await caches.open(CACHE)
      return (await cache.match(SCOPE + 'index.html')) || fetch(req)
    })())
    return
  }
  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    const hit = await cache.match(req, { ignoreSearch: true })
    if (hit) return hit
    try {
      const res = await fetch(req)
      if (res.ok && res.type === 'basic') cache.put(req, res.clone())
      return res
    } catch {
      return new Response('', { status: 504, statusText: 'offline' })
    }
  })())
})
