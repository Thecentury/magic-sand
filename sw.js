// Network-first with offline cache fallback Service Worker for Sandscape Mobile SPA.
// Online: fetches fresh updates immediately and refreshes local cache.
// Offline: serves full app + shared physics solvers locally from cache.
const CACHE_NAME = 'sandscape-mobile-v5';

const PRECACHE_ASSETS = [
  './mobile/',
  './mobile/index.html',
  './mobile/style.css',
  './mobile/main.js',
  './mobile/sensors.js',
  './mobile/simulation.js',
  './mobile/renderer.js',
  './mobile/manifest.webmanifest',
  './mobile/icon-192.png',
  './mobile/icon-512.png',
  './src/palettes.js',
  './src/fluid.js',
  './src/bubbles.js',
  './src/sand.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
