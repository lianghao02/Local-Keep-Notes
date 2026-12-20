const CACHE_PREFIX = 'local-keep-notes-';
const CACHE_NAME = CACHE_PREFIX + 'v1.3.2';
const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './css/tokens.css',
  './css/app.css',
  './vendor/jszip.min.js',
  './js/config.js',
  './js/domain.js',
  './js/db.js',
  './js/images.js',
  './js/backup.js',
  './js/folder-sync.js',
  './js/telegram.js',
  './js/lightbox.js',
  './js/app.js'
];
const assetUrls = new Set(ASSETS.map((path) => new URL(path, self.registration.scope).href));

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS.map((path) => new Request(path, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  url.search = '';
  if (!assetUrls.has(url.href)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const response = await fetch(new Request(event.request.url, {
        cache: 'no-cache',
        credentials: 'same-origin'
      }));
      if (response.ok && response.type === 'basic') {
        await cache.put(url.href, response.clone()).catch(() => {});
      }
      return response;
    } catch {
      return (await cache.match(url.href)) || Response.error();
    }
  })());
});
