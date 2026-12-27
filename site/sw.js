// Network first so prices are fresh, saved copy when offline. Pinned library files: saved copy first.
const CACHE = 'binder-1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const { request } = e, url = new URL(request.url);
  if (request.method !== 'GET') return;
  const own = url.origin === location.origin;
  const lib = url.hostname === 'cdn.jsdelivr.net' || url.hostname.startsWith('fonts.');
  if (!own && !lib) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE), saved = await cache.match(request, { ignoreSearch: own });
    if (lib && saved) return saved;
    try {
      const res = await fetch(request);
      if (res.ok) e.waitUntil(cache.put(request, res.clone()));
      return res;
    } catch (err) {
      if (saved) return saved;
      throw err;
    }
  })());
});
