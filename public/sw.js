/* SpendLens Home Screen app: a small offline-friendly cache for the app shell only.
 * Never caches /api (your financial data always comes live from your own server). */
const CACHE = 'spendlens-shell-v3'
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png', '/apple-touch-icon.png', '/bg.jpg', '/bg-dark.jpg', '/favicon.svg']

self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())) })
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()))
})
self.addEventListener('fetch', e => {
  const req = e.request
  const url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api')) return
  // pages: network first so updates show at once; the cached copy is only for when the Mac is unreachable
  if (req.mode === 'navigate') {
    const isApp = !/\.[a-z0-9]+$/i.test(url.pathname)   // only the app shell, never a standalone page like /proto/hero.html
    e.respondWith(fetch(req).then(r => { if (isApp && r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put('/', copy)) } return r }).catch(() => isApp ? caches.match('/') : Response.error()))
    return
  }
  // hashed build files never change, so cache them as they load
  if (url.pathname.startsWith('/assets/') || SHELL.includes(url.pathname)) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => { if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)) } return r })))
  }
})
