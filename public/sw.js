// Do not share a cache with other applications on the same Pages origin.
const SCOPE = self.registration.scope;
const PREFIX = `google-tasks-sync:${SCOPE}:`;
const CACHE_NAME = `${PREFIX}__APP_VERSION__`;
const MAX_CACHE_ENTRIES = 80;
const BUNDLED = /* __APP_SHELL__ */ [];
const INDEX = new URL('index.html', SCOPE).href;
const SHELL = new Set([
  'index.html', 'manifest.webmanifest', 'favicon.png', 'icon.svg',
  'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', ...BUNDLED,
].map(path => new URL(path, SCOPE).href));

async function trimCache(cache) {
  const keys = await cache.keys();
  const overflow = keys.length - MAX_CACHE_ENTRIES;
  if (overflow <= 0) return;
  const disposable = keys.filter(key => !SHELL.has(key.url)).slice(0, overflow);
  await Promise.all(disposable.map(key => cache.delete(key)));
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // A partial installation must not replace a working offline shell.
    await cache.addAll([...SHELL].map(url => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key === CACHE_NAME) continue;
      if (key.startsWith(PREFIX)) {
        await caches.delete(key);
      } else if (/^google-tasks-sync-v\d+\.\d+\.\d+$/.test(key)) {
        // Legacy names lacked a scope. Remove only this deployment's entries.
        const old = await caches.open(key);
        if (!await old.match(INDEX)) continue;
        const keys = await old.keys();
        if (keys.every(req => req.url.startsWith(SCOPE))) await caches.delete(key);
      }
    }
    await self.clients.claim();
  })());
});

async function navigate(request) {
  try {
    return await fetch(request);
  } catch {
    const cache = await caches.open(CACHE_NAME);
    return (await cache.match(INDEX)) || new Response('离线，请联网后重试。', { status: 503 });
  }
}

async function staticAsset(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.status === 200 && response.type === 'basic' && !response.redirected) {
    try {
      await cache.put(request, response.clone());
      await trimCache(cache);
    } catch {
      // An exhausted cache quota must not break the online response.
    }
  }
  return response;
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || !req.url.startsWith(SCOPE)) return;
  if (req.mode === 'navigate') {
    event.respondWith(navigate(req));
    return;
  }
  const path = req.url.slice(SCOPE.length);
  if (SHELL.has(req.url) || /^(?:assets|app-icons|pdfjs)\//.test(path)) {
    event.respondWith(staticAsset(req));
  }
});
