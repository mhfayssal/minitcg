importScripts('alerts.js');

// Cache de l'appli pour un usage hors-ligne. Incrémente VERSION à chaque modif du front.
const VERSION = 'v54';
const DATA = 'classeur-data'; // prix et catalogues : gardés d'une version à l'autre
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'scan.js', 'phash.js', 'dex.js', 'alerts.js', 'importer.js', 'pokedex.json', 'sync.js', 'social.js', 'radar.js', 'opening.js', 'trade.js', 'cs.js', 'images.js', 'flatten.js', 'rarity.js', 'vendor/leaflet.js', 'vendor/leaflet.css', 'manifest.webmanifest', 'icons/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== DATA).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const isData = url.pathname.includes('/data/') || url.hostname === 'api.tcgdex.net';
  if (isData) {
    // réseau d'abord, cache en secours (prix consultables hors-ligne)
    e.respondWith(fromNetwork(e));
  } else if (url.origin === location.origin) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
  }
});

// Réseau trop lent (plus de 4 s sans réponse) ou absent : on sert la dernière copie connue, la nouvelle est rangée pour la fois suivante.
async function fromNetwork(e) {
  const net = fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(DATA).then((c) => c.put(e.request, copy)).catch(() => {})); }
    return res;
  });
  net.catch(() => {});
  const hit = await caches.match(e.request);
  if (!hit) return net;
  const slow = new Promise((r) => setTimeout(() => r(hit), 4000));
  return Promise.race([net.then((res) => (res.ok ? res : hit), () => hit), slow]);
}

// ---------- Alertes de prix en arrière-plan (Android, appli installée) ----------
const idb = () => new Promise((res, rej) => {
  const r = indexedDB.open('tcg-collection', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
const kvGet = (db, k) => new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
const kvPut = (db, k, v) => new Promise((res, rej) => { const q = db.transaction('kv', 'readwrite').objectStore('kv').put(v, k); q.onsuccess = () => res(); q.onerror = () => rej(q.error); });
const EUR_SOURCES = ['pokemon-fr', 'pokemon-en'];

async function checkAlerts() {
  const db = await idb();
  const prefs = (await kvGet(db, 'prefs')) ?? {};
  const opts = { ...ClasseurAlerts.DEFAULTS, ...(prefs.alerts ?? {}) };
  if (!opts.notify) return;
  const cards = ((await kvGet(db, 'collection')) ?? []).filter((c) => c.list !== 'sold');
  let usd = 0.92;
  try { usd = (await (await fetch('data/meta.json', { cache: 'no-cache' })).json()).usdToEur || usd; } catch {}
  const prices = new Map();
  // chinois simplifié : la cote est celle de la carte équivalente (c.est)
  const keyOf = (c) => c.est?.key ?? c.source;
  const refOf = (c) => c.est?.refId ?? c.refId;
  const variantOf = (c) => c.est?.variant ?? c.variant;
  for (const key of [...new Set(cards.map(keyOf))]) {
    if (!key || key === 'manual' || key === 'pokemon-cs') continue;
    try {
      const idx = await (await fetch(`data/${key}.json`)).json();
      const cur = idx.currency ?? (EUR_SOURCES.includes(key) ? 'EUR' : 'USD');
      const byId = new Map(idx.cards.map((r) => [r[0], r[5]]));
      for (const c of cards.filter((x) => keyOf(x) === key)) {
        const pm = byId.get(refOf(c));
        const v = pm && (pm[variantOf(c)] ?? pm.normal ?? pm.holo ?? Object.values(pm)[0]);
        if (typeof v === 'number') prices.set(c.uid, cur === 'USD' ? v * usd : v);
      }
    } catch {}
  }
  const priceOf = (c) => (typeof c.manualPrice === 'number' ? c.manualPrice : prices.get(c.uid) ?? 0);
  const seen = new Set((await kvGet(db, 'alertsSeen')) ?? []);
  const fresh = ClasseurAlerts.computeAlerts(cards, priceOf, opts).filter((a) => !seen.has(a.key));
  const n = ClasseurAlerts.notificationFor(fresh);
  const show = (title, body, tag) => self.registration.showNotification(title, { body, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', tag, data: { url: './#alertes' } });
  let out = [];
  if (opts.sorties) {
    try {
      const { items } = await (await fetch('data/sorties.json', { cache: 'no-cache' })).json();
      out = ClasseurAlerts.releaseAlerts(items, cards).filter((a) => !seen.has(a.key));
    } catch {}
  }
  if (!n && !out.length) return;
  if (n) await show(n.title, n.body, 'price-alerts');
  if (out.length) await show(out.length === 1 ? 'Sortie d’une extension' : `${out.length} extensions sortent`, out.map(ClasseurAlerts.releaseText).join('\n'), 'sorties');
  [...fresh, ...out].forEach((a) => seen.add(a.key));
  await kvPut(db, 'alertsSeen', [...seen].slice(-500));
}

self.addEventListener('periodicsync', (e) => { if (e.tag === 'price-alerts') e.waitUntil(checkAlerts()); });
self.addEventListener('message', (e) => { if (e.data === 'check-alerts') e.waitUntil(checkAlerts()); });
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const w = list.find((c) => c.url.startsWith(self.registration.scope));
    return w ? w.focus() : self.clients.openWindow(e.notification.data?.url || './');
  }));
});
