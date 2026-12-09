/* SwimReader service worker.
 *
 * Deliberately NOT a cache. Everything this site shows is live, and every page is
 * cache-busted by the server (AssetVersion.Stamp), so a cached copy is only ever a
 * wrong copy. The worker exists for two things:
 *   1) the site can be installed (home screen / app drawer, standalone window);
 *   2) a page navigation that fails because the network is gone shows an offline
 *      page instead of the browser's error screen.
 * It never answers /api, WebSocket, tile or asset requests: those go straight to
 * the network as if no worker were installed. Bump VERSION when offline.html or
 * the icons change. */
const VERSION = 'v1';
const CACHE = 'swimreader-offline-' + VERSION;
const OFFLINE = '/offline.html';

self.addEventListener('install', (e) => {
    e.waitUntil(caches.open(CACHE)
        .then((c) => c.addAll([OFFLINE, '/icons/icon-192.png']))
        .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
    e.waitUntil(caches.keys()
        .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
        .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
    if (e.request.mode !== 'navigate') return;   // everything else: plain network
    e.respondWith(fetch(e.request).catch(() =>
        caches.open(CACHE).then((c) => c.match(OFFLINE))));
});
