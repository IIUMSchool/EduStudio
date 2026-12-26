/* Edu Studio - service worker.
   Makes the app installable and lets the app shell open offline.
   - Same-origin files: network first (so a new upload shows up straight away), cache as the fallback.
   - The Supabase library from cdn.jsdelivr.net: cache first (the URL is pinned to one version).
   - Database and sign-in traffic is never touched here; data-layer.js keeps its own offline copy.
   Bump CACHE_VERSION if you ever need to force every device to drop its old copy. */

const CACHE_VERSION = 'iism-sb-21';
const SHELL = [
  './', './index.html', './style.css', './app.js', './theme.js', './rules-engine.js', './importer.js', './features.js', './v7.js', './v8.js', './school-year.js', './look.js',
  './supabase-config.js', './data-layer.js', './student.html', './student.js', './marks.html', './marks.js', './marks-engine.js', './marks-charts.js', './marks.css', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    await Promise.all(SHELL.map((url) => cache.add(url).catch(() => null)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

function timeout(ms) { return new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms)); }

async function networkFirst(request) {
  const cache = await caches.open(CACHE_VERSION);
  const url = new URL(request.url);
  try {
    const res = await Promise.race([fetch(request), timeout(6000)]);
    if (res && res.ok) cache.put(url.origin + url.pathname, res.clone());   // without ?code=... from a sign-in return
    return res;
  } catch (e) {
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    if (request.mode === 'navigate') {
      const shell = await cache.match('./index.html');
      if (shell) return shell;
    }
    throw e;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_VERSION);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res && (res.ok || res.type === 'opaque')) cache.put(request, res.clone());
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    event.respondWith(networkFirst(req));
  } else if (url.hostname === 'cdn.jsdelivr.net' && url.pathname.includes('/@supabase/')) {
    event.respondWith(cacheFirst(req));
  }
});
