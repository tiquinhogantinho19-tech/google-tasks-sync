// Lightweight PWA Service Worker: network-first for navigation, stale-while-revalidate for static assets.
// Compatible with both root domains (Cloudflare Pages) and subpaths (GitHub Pages /<repo>/).
// Never intercepts Supabase API or WebSocket traffic.
const CACHE_NAME = 'google-tasks-sync-__APP_VERSION__';
const MAX_CACHE_ENTRIES = 80;

function scopeUrl(rel) {
  return new URL(rel, self.registration.scope).href;
}

async function trimCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_CACHE_ENTRIES) return;
  const overflow = keys.length - MAX_CACHE_ENTRIES;
  await Promise.allSettled(keys.slice(0, overflow).map((k) => cache.delete(k)));
}

self.addEventListener('install', (event) => {
  const shellUrls = ['./', './index.html', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png'].map(
    scopeUrl,
  );
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => Promise.allSettled(shellUrls.map((u) => cache.add(u))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Only cache same-origin static assets; never cache sw.js or external APIs (Supabase / AI).
  if (url.origin !== self.location.origin || url.pathname.endsWith('/sw.js')) return;

  const indexUrl = scopeUrl('./index.html');

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(indexUrl, clone)));
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(indexUrl);
          return cached || new Response('Offline', { status: 503, statusText: 'Service Unavailable' });
        }),
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req).then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          event.waitUntil(
            caches.open(CACHE_NAME).then(async (cache) => {
              await cache.put(req, clone);
              await trimCache(cache);
            }),
          );
        }
        return res;
      });
      if (cached) {
        event.waitUntil(networkFetch.catch(() => {}));
        return cached;
      }
      return networkFetch.catch(() => new Response('', { status: 503, statusText: 'Offline' }));
    }),
  );
});
