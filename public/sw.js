// Cache de l'appli pour un usage hors-ligne. Incrémente VERSION à chaque modif du front.
const VERSION = 'v31';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'scan.js', 'phash.js', 'dex.js', 'pokedex.json', 'sync.js', 'social.js', 'manifest.webmanifest', 'icons/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const isData = url.pathname.includes('/data/') || url.hostname === 'api.tcgdex.net';
  if (isData) {
    // réseau d'abord, cache en secours (prix consultables hors-ligne)
    e.respondWith(fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION + '-data').then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request)));
  } else if (url.origin === location.origin) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
  }
});
