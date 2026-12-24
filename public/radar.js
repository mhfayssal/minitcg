// « En magasin » : ce que ta team a vu en rayon, sur une carte.
// Données : teams/{id}/spots/{magasin}, un document par magasin, effacé après 48 h.
// Carte et magasins : OpenStreetMap. Adresses saisies à la main : géocodage de l'État (data.geopf.fr).
import { loadFirebase } from './sync.js';

export const TTL = 48 * 3600e3;
const STALE = 3 * 3600e3;
const NEAR = 4000; // rayon de recherche des magasins, en mètres
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
const BRANDS = 'leclerc|carrefour|auchan|intermarch|super u|hyper u|cora|casino|monoprix|fnac|cultura|furet|micromania|king jouet|jou.?club|picwic|smyths|maxi toys|la grande r|gibert|maison de la presse|action|boulanger|gifi';

// ---------- Logique pure (testée seule) ----------
export const round2 = (v) => Math.round(v * 100) / 100;
export function distance(a, b) {
  const r = Math.PI / 180;
  const x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371000;
}
export const kmText = (m) => (m < 950 ? `${Math.max(50, Math.round(m / 50) * 50)} m` : `${(m / 1000).toFixed(m < 9500 ? 1 : 0).replace('.', ',')} km`);
export function agoText(t, now = Date.now()) {
  const m = Math.max(0, Math.round((now - t) / 60000));
  return m < 2 ? 'à l’instant' : m < 60 ? `il y a ${m} min` : `il y a ${Math.round(m / 60)} h`;
}
export const statusOf = (s, now = Date.now()) => (s.out ? 'out' : now - s.at > STALE ? 'old' : 'fresh');
// p.part : prix du contenu acheté à part (coffret) ; p.online : prix du même produit sur Cardmarket
export function verdict(p, price) {
  const ref = p?.part ?? p?.online;
  if (!ref || !(price > 0)) return null;
  if (price < ref * 0.96) return ['good', 'Bonne affaire'];
  if (price <= ref * 1.08) return ['mid', 'Prix juste'];
  return ['bad', p.part ? 'Moins cher à part' : 'Moins cher en ligne'];
}
// Nouveau signalement : ce que les autres ont vu et que je n'ai pas coché reste, avec son heure d'origine
export function mergeItems(old, fresh, now = Date.now()) {
  const kept = old && !old.out ? old.items.filter((i) => now - i.at < TTL && !fresh.some((f) => f.p === i.p)) : [];
  return [...fresh, ...kept].slice(0, 30);
}
// Le même magasin vu dans plusieurs teams : la version la plus récente, avec toutes les teams concernées
export function mergeSpots(lists, now = Date.now()) {
  const by = new Map();
  for (const { team, spots } of lists) {
    for (const s of spots) {
      if (!s?.shop || !Array.isArray(s.items) || !(now - s.at < TTL)) continue;
      const k = by.get(s.id);
      const teams = [...(k?.teams ?? []), team];
      by.set(s.id, { ...(k && k.at >= s.at ? k : s), teams });
    }
  }
  return [...by.values()].sort((a, b) => (a.out ? 1 : 0) - (b.out ? 1 : 0) || b.at - a.at);
}
export function overpassQuery(lat, lng) {
  const at = `(around:${NEAR},${lat},${lng})`;
  return `[out:json][timeout:20];(nwr["shop"~"^(toys|games|collector|video_games|anime)$"]["name"]${at};nwr["shop"]["name"~"${BRANDS}",i]${at};);out tags center 200;`;
}
export function parseShops(json) {
  return (json?.elements ?? []).map((e) => ({
    id: `${e.type[0]}${e.id}`, n: String(e.tags?.name ?? '').slice(0, 60),
    c: String(e.tags?.['addr:city'] ?? e.tags?.['addr:street'] ?? '').slice(0, 60),
    lat: e.lat ?? e.center?.lat, lng: e.lon ?? e.center?.lon,
  })).filter((s) => s.n && Number.isFinite(s.lat) && Number.isFinite(s.lng));
}
export function message(shop, items, eur) {
  return `En rayon chez ${[shop.n, shop.c].filter(Boolean).join(', ')} :\n${items.map((i) => `• ${i.n}${i.e ? `, ${eur(i.e)}` : ''}${i.few ? ' (il en reste peu)' : ''}`).join('\n')}\nVu à l’instant, sur Classeur`;
}

// ---------- Dessins, quand on n'a pas de photo du produit ----------
const hue = (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
const ART = {
  tin: (a, b) => `<rect x="16" y="10" width="68" height="82" rx="14" fill="${b}"/><rect x="22" y="16" width="56" height="70" rx="9" fill="${a}"/><circle cx="50" cy="47" r="18" fill="${b}"/><circle cx="50" cy="47" r="9" fill="#fff" opacity=".85"/><rect x="30" y="73" width="40" height="6" rx="3" fill="#fff" opacity=".8"/>`,
  box: (a, b) => `<path d="M8 24 74 16v70L8 80z" fill="${a}"/><path d="M74 16l18 8v54l-18 8z" fill="${b}"/><rect x="16" y="33" width="21" height="35" rx="3" fill="#fff" opacity=".9"/><rect x="20" y="37" width="13" height="15" rx="2" fill="${b}"/><path d="M45 32l20-2v16l-20 1z" fill="${b}"/><path d="M45 54l20-1M45 62l14-1" stroke="#fff" stroke-width="4" stroke-linecap="round"/>`,
  booster: (a, b) => `<path d="M26 8l4 4 4-4 4 4 4-4 4 4 4-4 4 4 4-4 4 4 4-4 4 4 4-4v84l-4-4-4 4-4-4-4 4-4-4-4 4-4-4-4 4-4-4-4 4-4-4-4 4z" fill="${a}"/><path d="M26 32 74 22v34L26 74z" fill="${b}"/><circle cx="50" cy="48" r="9" fill="#fff" opacity=".85"/>`,
  display: (a, b) => `<path d="M16 16h13v28H16zM33 12h13v32H33zM50 15h13v29H50zM67 12h13v32H67z" fill="${b}"/><path d="M10 40h80v48H10z" fill="${a}"/><path d="M10 40h80v8H10z" opacity=".2"/><rect x="24" y="58" width="52" height="10" rx="5" fill="#fff" opacity=".9"/>`,
};
export function drawing(kind, seed) {
  const h = hue(seed);
  return `<svg viewBox="0 0 100 100" aria-hidden="true">${(ART[kind] ?? ART.box)(`hsl(${h} 62% 52%)`, `hsl(${(h + 25) % 360} 55% 30%)`)}</svg>`;
}

// ---------- Firestore ----------
async function fetchSpots(teams) {
  const { db, F } = await loadFirebase();
  const since = Date.now() - TTL;
  return Promise.all(teams.map(async (t) => {
    const col = F.collection(db, 'teams', t.id, 'spots');
    const snap = await F.getDocs(F.query(col, F.where('at', '>', since)));
    return { team: t.id, spots: snap.docs.map((d) => ({ id: d.id, ...d.data() })) };
  }));
}
async function sweep(teams) { // ménage : au plus une fois par jour et par appareil
  const day = String(Math.floor(Date.now() / 864e5));
  if (localStorage.getItem('radar-sweep') === day) return;
  localStorage.setItem('radar-sweep', day);
  const { db, F } = await loadFirebase();
  for (const t of teams) {
    const snap = await F.getDocs(F.query(F.collection(db, 'teams', t.id, 'spots'), F.where('at', '<', Date.now() - TTL)));
    for (const d of snap.docs) await F.deleteDoc(F.doc(db, 'teams', t.id, 'spots', d.id));
  }
}
async function writeSpot(teamIds, id, data) {
  const { db, F } = await loadFirebase();
  await Promise.all(teamIds.map((t) => F.setDoc(F.doc(db, 'teams', t, 'spots', id), JSON.parse(JSON.stringify(data)))));
}

// ---------- Interface ----------
export function createRadar(x) {
  const { $, esc, toast, eur, prefs, savePrefs, norm } = x;
  const st = { spots: null, teams: [], at: 0, sel: null, filter: 'all', error: '', pos: null, shops: [], shopsState: '', products: [], byId: new Map(), mode: 'report', shop: null, pick: {}, q: '', sendTo: null, manual: false, done: null };
  try { st.pos = JSON.parse(localStorage.getItem('radar-pos')); } catch {}
  let L = null, map = null, layer = null, quiet = 0, fitted = '';
  prefs.follow ??= {};
  const uid = () => x.user()?.uid;
  const first = (n) => String(n || 'Quelqu’un').split(' ')[0];
  const meName = () => first(x.me()).slice(0, 30);
  const follows = (p) => !!prefs.follow[p];
  const wanted = (s) => s.items.some((i) => follows(i.p));
  const prod = (i) => st.byId.get(i.p) ?? { id: i.p, n: i.n, kind: /pok[ée]box/i.test(i.n) ? 'tin' : /display/i.test(i.n) ? 'display' : /booster/i.test(i.n) ? 'booster' : 'box' };
  const art = (p) => p.photo ?? drawing(p.kind, p.seed ?? p.n);
  const num = (v) => { const n = parseFloat(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return n > 0 && n < 10000 ? Math.round(n * 100) / 100 : 0; };
  const vHTML = (p, e) => { const v = verdict(p, e); return v ? `<span class="rd-v ${v[0]}">${v[1]}</span>` : ''; };

  async function loadProducts() {
    if (st.products.length) return;
    const [ev, covers] = await Promise.all([x.loadEv().catch(() => null), x.loadCovers()]);
    if (!ev) return;
    const out = (ev.coffrets ?? []).map((c) => ({ id: `c-${c.id}`, n: `${c.name} ${c.v}`, t: `${c.packs.reduce((a, p) => a + p.q, 0)} boosters, ${c.promos.length} promo${c.promos.length > 1 ? 's' : ''}`, price: c.price, part: x.coffretApart(c), kind: /pok[ée]box/i.test(c.name) ? 'tin' : 'box', seed: c.v, main: true }));
    const LABEL = { booster: 'Booster', display: 'Display', etb: 'ETB', bundle: 'Bundle' };
    const rank = {};
    for (const s of [...ev.sets].sort((a, b) => (b.release ?? '').localeCompare(a.release ?? ''))) {
      const g = s.game ?? 'pokemon';
      const n = (rank[g] = (rank[g] ?? 0) + 1);
      const cv = covers?.[`${g === 'pokemon' ? 'pokemon-fr' : g}|${s.name}`];
      for (const [f, o] of Object.entries(s.formats)) {
        out.push({ id: `s-${s.id}-${f}`, n: `${LABEL[f] ?? f} ${s.name}`, t: f === 'booster' ? 'À l’unité' : `${o.packs} boosters`, online: o.price, kind: f === 'etb' || f === 'bundle' ? 'box' : f, seed: s.name, main: n <= (g === 'pokemon' ? 3 : 1) && f !== 'bundle', photo: f === 'booster' && cv?.pack ? x.packHTML(cv.pack, cv.box, 'rd-photo') : null });
      }
    }
    st.products = out;
    st.byId = new Map(out.map((p) => [p.id, p]));
  }

  async function load(force = false) {
    if (!uid()) { st.spots = null; st.teams = []; return; }
    if (!force && st.spots && Date.now() - st.at < 60e3) return;
    st.teams = await x.loadTeams();
    if (!st.teams.length) { st.spots = []; return; }
    const lists = await fetchSpots(st.teams);
    st.spots = mergeSpots(lists); st.at = Date.now(); st.error = '';
    sweep(st.teams).catch(() => {});
  }

  // ---------- Position et magasins ----------
  function locate() {
    return new Promise((res) => {
      if (!navigator.geolocation) return res(null);
      navigator.geolocation.getCurrentPosition((p) => {
        st.pos = { lat: p.coords.latitude, lng: p.coords.longitude };
        // on ne garde sur l'appareil qu'une position arrondie (environ 1 km)
        localStorage.setItem('radar-pos', JSON.stringify({ lat: round2(st.pos.lat), lng: round2(st.pos.lng) }));
        res(st.pos);
      }, () => res(null), { maximumAge: 120e3, timeout: 12e3, enableHighAccuracy: true });
    });
  }
  async function loadShops() {
    if (!st.pos) return;
    const lat = round2(st.pos.lat), lng = round2(st.pos.lng), key = `${lat},${lng}`;
    const sorted = (list) => list.map((s) => ({ ...s, d: distance(st.pos, s) })).sort((a, b) => a.d - b.d).slice(0, 12);
    try {
      const c = JSON.parse(localStorage.getItem('radar-shops'));
      if (c?.key === key && Date.now() - c.at < 30 * 864e5) { st.shops = sorted(c.list); st.shopsState = ''; return; }
    } catch {}
    st.shopsState = 'load'; drawShops();
    for (const url of OVERPASS) {
      try {
        const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: overpassQuery(lat, lng) }), signal: AbortSignal.timeout?.(20e3) });
        if (!r.ok) continue;
        const list = parseShops(await r.json());
        localStorage.setItem('radar-shops', JSON.stringify({ key, at: Date.now(), list }));
        st.shops = sorted(list); st.shopsState = list.length ? '' : 'none';
        return;
      } catch {}
    }
    st.shopsState = 'error';
  }
  async function geocode(q) {
    try {
      const j = await (await fetch(`https://data.geopf.fr/geocodage/search?limit=1&q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout?.(8e3) })).json();
      const f = j.features?.[0];
      return f ? { lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], c: f.properties.city ?? '' } : null;
    } catch { return null; }
  }

  // ---------- Écran « Autour de toi » ----------
  const visible = () => (st.spots ?? []).filter((s) => st.filter === 'all' || wanted(s));
  function pinHTML(s) {
    const i = s.items.find((k) => follows(k.p)) ?? s.items[0];
    const k = statusOf(s);
    return `<div class="rd-pin ${k} ${k === 'fresh' && follows(i?.p) ? 'hot' : ''} ${s.id === st.sel ? 'sel' : ''}"><span>${i ? art(prod(i)) : ''}</span>${s.items.length > 1 ? `<em>${s.items.length}</em>` : ''}</div>`;
  }
  async function drawMap() {
    const box = $('#rd-map');
    if (!box) return;
    if (!L) {
      try {
        if (!document.querySelector('link[data-lf]')) document.head.insertAdjacentHTML('beforeend', '<link rel="stylesheet" href="vendor/leaflet.css" data-lf="1">');
        await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'vendor/leaflet.js'; s.onload = res; s.onerror = rej; document.head.append(s); });
        L = globalThis.L;
      } catch { box.classList.add('hidden'); return; }
    }
    if (!map || map.getContainer() !== box) {
      map?.remove();
      map = L.map(box, { zoomControl: false, attributionControl: false }).setView(st.pos ?? [46.6, 2.4], st.pos ? 12 : 5);
      L.control.attribution({ prefix: false }).addTo(map);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, referrerPolicy: 'strict-origin-when-cross-origin', attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' }).addTo(map);
      layer = L.layerGroup().addTo(map);
      fitted = '';
    }
    map.invalidateSize();
    layer.clearLayers();
    const pts = [];
    if (st.pos) { L.marker(st.pos, { icon: L.divIcon({ className: '', html: '<div class="rd-me"></div>', iconSize: [0, 0] }), interactive: false, keyboard: false }).addTo(layer); pts.push([st.pos.lat, st.pos.lng]); }
    for (const s of visible()) {
      if (!Number.isFinite(s.shop.lat)) continue;
      pts.push([s.shop.lat, s.shop.lng]);
      L.marker(s.shop, { icon: L.divIcon({ className: '', html: pinHTML(s), iconSize: [52, 60], iconAnchor: [26, 60] }), title: s.shop.n, alt: s.shop.n, zIndexOffset: s.id === st.sel ? 1000 : 0 })
        .on('click', () => { st.sel = s.id; show(s.id); drawMap(); }).addTo(layer);
    }
    const sig = pts.join('|');
    if (pts.length && sig !== fitted) { fitted = sig; map.fitBounds(pts, { paddingTopLeft: [40, 74], paddingBottomRight: [40, 24], maxZoom: 14, animate: false }); }
  }
  function cardHTML(s) {
    const k = statusOf(s);
    const oks = Object.entries(s.ok ?? {}).filter(([u]) => u !== s.by).map(([u, n]) => (u === uid() ? 'toi' : first(n)));
    const who = s.by === uid() ? 'Toi' : first(s.name);
    const where = Number.isFinite(s.shop.lat) ? `${s.shop.lat},${s.shop.lng}` : [s.shop.n, s.shop.c].join(' ');
    const far = st.pos && Number.isFinite(s.shop.lat) ? `${kmText(distance(st.pos, s.shop))} · ` : '';
    return `<article class="rd-card ${k}" data-card="${esc(s.id)}">
      <header><div><h3>${esc([s.shop.n, s.shop.c].filter(Boolean).join(', '))}</h3><p>${far}${esc(who)}, ${agoText(s.at)}${oks.length ? ` · confirmé par ${esc(oks.join(' et '))}` : ''}</p></div>
        <span class="rd-tag">${{ out: 'Épuisé', old: 'À confirmer', fresh: 'En rayon' }[k]}</span></header>
      <div class="rd-items">${s.items.map((i) => { const p = prod(i); return `<div class="rd-item">${art(p)}<div><b>${esc(i.n)}</b>${vHTML(p, i.e)}${i.few && k !== 'out' ? ' <span class="rd-few">Il en reste peu</span>' : ''}</div>
        <div class="rd-price">${i.e ? eur(i.e) : ''}</div>
        <button type="button" class="rd-star ${follows(i.p) ? 'on' : ''}" data-star="${esc(i.p)}" data-n="${esc(i.n)}" aria-pressed="${follows(i.p)}" aria-label="Je cherche ${esc(i.n)}">★</button></div>`; }).join('')}</div>
      <div class="rd-act">${k === 'out' ? `<button type="button" data-again="${esc(s.id)}">C’est revenu</button>`
        : `<button type="button" data-ok="${esc(s.id)}">Toujours là</button><button type="button" data-out="${esc(s.id)}">Épuisé</button>`}
        <a href="https://www.google.com/maps/dir/?api=1&amp;destination=${encodeURIComponent(where)}" target="_blank" rel="noopener">Y aller</a></div>
    </article>`;
  }
  const panel = (h, p, b = '') => `<div class="panel rd-empty"><h2>${h}</h2><p class="hint">${p}</p>${b}</div>`;
  function drawRail() {
    const list = visible();
    if (!list.some((s) => s.id === st.sel)) st.sel = list[0]?.id ?? null;
    const rail = $('#rd-rail');
    rail.innerHTML = list.length ? list.map(cardHTML).join('')
      : st.filter === 'want' ? panel(Object.keys(prefs.follow).length ? 'Pas encore repéré' : 'Que cherches-tu ?', Object.keys(prefs.follow).length ? 'Aucun produit que tu cherches n’a été vu ces dernières 48 heures.' : 'Choisis les produits que tu veux trouver : ils ressortiront sur la carte.', '<button type="button" class="btn ghost wide" data-follow="1">Choisir les produits</button>')
        : panel('Rien de signalé pour l’instant', 'Tu passes devant un rayon cartes ? Touche les produits que tu vois, ta team en profite.');
    rail.classList.toggle('one', list.length < 2);
  }
  function draw() {
    const body = $('#radar-body');
    if (!uid()) { map = null; body.innerHTML = panel('Repérez les arrivages à plusieurs', 'Signale ce que tu vois en rayon et profite de ce que tes amis repèrent. Il faut un compte et une team.', '<button type="button" class="btn google wide" data-signin="1">Continuer avec Google</button>'); return; }
    if (st.error) { map = null; body.innerHTML = panel('Radar indisponible', st.error, '<button type="button" class="btn ghost wide" data-retry="1">Réessayer</button>'); return; }
    if (!st.spots) { if (!$('#rd-rail')) body.innerHTML = '<p class="empty">Chargement…</p>'; return; }
    if (!st.teams.length) { map = null; body.innerHTML = panel('Il te faut une team', 'Les signalements sont partagés entre amis. Crée une team et invite-les, ou rejoins la leur.', '<button type="button" class="btn foil wide" data-team="1">Voir mes teams</button>'); return; }
    if (!$('#rd-rail')) {
      body.innerHTML = `<div class="rd-mapbox"><div id="rd-map" aria-label="Carte des signalements"></div>
        <div class="rd-chips"><button type="button" data-f="all">Tout</button><button type="button" data-f="want">★ Ce que je cherche</button><button type="button" data-loc="1" aria-label="Me localiser" class="rd-loc"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="6"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg></button></div></div>
        <div id="rd-rail" class="rd-rail"></div>
        <div class="rd-foot"><button type="button" class="btn foil wide" data-report="1">Je suis en magasin</button></div>`;
      $('#rd-rail').addEventListener('scroll', onScroll, { passive: true });
    }
    document.querySelectorAll('.rd-chips [data-f]').forEach((b) => b.classList.toggle('on', b.dataset.f === st.filter));
    drawRail();
    drawMap();
  }
  const leftOf = (c) => c.offsetLeft - $('#rd-rail').offsetLeft - 18;
  function show(id) {
    const c = [...document.querySelectorAll('[data-card]')].find((e) => e.dataset.card === id);
    if (!c) return;
    quiet = Date.now() + 600;
    $('#rd-rail').scrollTo({ left: leftOf(c), behavior: 'smooth' });
  }
  function onScroll() {
    if (Date.now() < quiet) return;
    const r = $('#rd-rail');
    const c = [...r.querySelectorAll('[data-card]')].sort((a, b) => Math.abs(leftOf(a) - r.scrollLeft) - Math.abs(leftOf(b) - r.scrollLeft))[0];
    if (c && c.dataset.card !== st.sel) { st.sel = c.dataset.card; drawMap(); }
  }
  function redraw() { const l = $('#rd-rail')?.scrollLeft ?? 0; draw(); if ($('#rd-rail')) $('#rd-rail').scrollLeft = l; }

  async function open() {
    draw();
    const granted = navigator.permissions?.query({ name: 'geolocation' }).then((p) => p.state === 'granted').catch(() => false);
    try { await Promise.all([load(), loadProducts()]); } catch (e) { fail(e); }
    draw();
    if (uid() && st.teams.length && await granted) { await locate(); draw(); }
  }
  function fail(e) {
    st.error = e?.code === 'permission-denied' ? 'La fonction n’est pas encore activée côté serveur : les règles de sécurité Firebase doivent être mises à jour.' : 'Impossible de joindre ta team. Vérifie ta connexion.';
  }
  async function change(id, patch, msg) {
    const s = st.spots.find((k) => k.id === id);
    if (!s) return;
    const { id: _, teams, ...doc } = s;
    const next = { ...doc, ...patch(s), last: uid() };
    try { await writeSpot(teams, id, next); } catch (e) { return toast(e.code === 'permission-denied' ? 'Modification refusée' : 'Pas de réseau, réessaie'); }
    Object.assign(s, next);
    toast(msg); redraw();
  }

  // ---------- Écran « Tu vois quoi ? » ----------
  function openReport(mode = 'report') {
    Object.assign(st, { mode, pick: {}, q: '', manual: false, done: null, sendTo: st.teams.map((t) => t.id) });
    x.showView('radar-report');
    drawReport();
    if (mode === 'report') nearby();
  }
  async function nearby() {
    st.shopsState = 'load'; drawShops();
    const p = await locate();
    if (!p && !st.pos) { st.shopsState = 'nopos'; drawShops(); return; }
    await loadShops();
    // tout près d'un magasin : on le propose d'office
    if (!st.shop || !st.shops.some((s) => s.id === st.shop.id)) st.shop = p && st.shops[0]?.d < 300 ? st.shops[0] : st.shop;
    drawShops(); drawSend();
  }
  function drawReport() {
    const f = st.mode === 'follow';
    $('#rr-title').textContent = f ? 'Tu cherches quoi ?' : 'Tu vois quoi ?';
    $('#rr-sub').textContent = f ? 'Ces produits ressortiront sur la carte' : 'Touche tout ce qui est en rayon';
    $('#rr-body').innerHTML = `<div id="rr-shops"></div><input id="rr-q" class="rr-q" type="search" placeholder="Chercher un produit" autocomplete="off" value="${esc(st.q)}"><div id="rr-grid" class="rr-grid"></div><div id="rr-send" class="rr-send"></div>`;
    $('#rr-q').oninput = (e) => { st.q = e.target.value; drawGrid(); };
    drawShops(); drawGrid(); drawSend();
  }
  function drawShops() {
    const el = $('#rr-shops');
    if (!el || st.mode === 'follow') return;
    const known = (st.spots ?? []).map((s) => ({ id: s.id, ...s.shop })).filter((s) => !st.shops.some((k) => k.id === s.id));
    const list = [...st.shops, ...known.slice(0, 6)];
    if (st.shop && !list.some((s) => s.id === st.shop.id)) list.unshift(st.shop);
    if (st.shop) list.sort((a, b) => (b.id === st.shop.id) - (a.id === st.shop.id));
    st.listed = list;
    const note = { load: 'Recherche des magasins autour de toi…', nopos: 'Position non partagée : choisis ou écris le magasin.', none: 'Aucun magasin connu tout près : écris son nom.', error: 'La recherche de magasins ne répond pas : écris son nom.' }[st.shopsState] ?? '';
    el.innerHTML = `<div class="rr-shops">${list.map((s) => `<button type="button" data-shop="${esc(s.id)}" class="${s.id === st.shop?.id ? 'on' : ''}">${esc([s.n, s.c].filter(Boolean).join(', '))}${s.d != null ? ` <small>${kmText(s.d)}</small>` : ''}</button>`).join('')}<button type="button" data-manual="1">Autre magasin</button></div>
      ${note ? `<p class="hint">${note}</p>` : ''}
      ${st.manual ? `<form class="rr-manual" id="rr-manual"><input id="rr-mn" maxlength="60" placeholder="Nom du magasin" autocomplete="off" required><input id="rr-mc" maxlength="80" placeholder="Adresse ou ville" autocomplete="off" required><button class="btn ghost wide">Utiliser ce magasin</button></form>` : ''}`;
    if (st.manual) $('#rr-manual').onsubmit = async (e) => {
      e.preventDefault();
      const n = $('#rr-mn').value.trim(), q = $('#rr-mc').value.trim();
      if (!n || !q) return;
      const g = await geocode(q);
      st.shop = { id: `m-${norm(`${n} ${g?.c || q}`).replace(/[^a-z0-9]+/g, '-').slice(0, 80)}`, n, c: (g?.c || q).slice(0, 60), ...(g ? { lat: g.lat, lng: g.lng } : {}) };
      st.manual = false; drawShops(); drawSend();
    };
  }
  function drawGrid() {
    const terms = norm(st.q).split(/\s+/).filter(Boolean);
    const on = (p) => (st.mode === 'follow' ? follows(p.id) : !!st.pick[p.id]);
    const extra = Object.keys(st.pick).filter((k) => !st.byId.has(k)).map((k) => ({ id: k, n: st.pick[k].n, t: 'Ajouté par toi', kind: 'box' }));
    const list = [...extra, ...st.products].filter((p) => (terms.length ? terms.every((t) => norm(p.n).includes(t)) : p.main || on(p) || p.t === 'Ajouté par toi')).slice(0, 40);
    const free = st.q.trim().length > 2 && st.mode === 'report' ? `<button type="button" class="rr-free" data-free="1">Ajouter « ${esc(st.q.trim().slice(0, 60))} »</button>` : '';
    $('#rr-grid').innerHTML = list.map((p) => {
      const k = st.pick[p.id];
      return `<div class="rr-tile ${on(p) ? 'on' : ''}"><button type="button" data-tile="${esc(p.id)}" aria-pressed="${on(p)}">${art(p)}<b>${esc(p.n)}</b><small>${esc(p.t ?? '')}</small></button>
        ${on(p) ? '<span class="rr-ok" aria-hidden="true">✓</span>' : ''}
        ${k && st.mode === 'report' ? `<div class="rr-more"><label><span>Prix</span><input data-e="${esc(p.id)}" inputmode="decimal" autocomplete="off" placeholder="facultatif" value="${esc(k.e)}" aria-label="Prix de ${esc(p.n)}"><b>€</b></label><div data-v="${esc(p.id)}">${vHTML(p, num(k.e))}</div><button type="button" data-few="${esc(p.id)}" class="${k.few ? 'on' : ''}" aria-pressed="${!!k.few}">Il en reste peu</button></div>` : ''}</div>`;
    }).join('') + (list.length ? '' : '<p class="empty">Aucun produit de ce nom dans les catalogues.</p>') + free;
  }
  function drawSend() {
    const el = $('#rr-send');
    if (!el) return;
    if (st.mode === 'follow') { el.innerHTML = '<button type="button" class="btn foil wide" data-close="1">Terminé</button>'; return; }
    const n = Object.keys(st.pick).length;
    const label = !n ? 'Touche au moins un produit' : !st.shop ? 'Choisis le magasin' : !st.sendTo.length ? 'Choisis une team' : `Prévenir ma team (${n} produit${n > 1 ? 's' : ''})`;
    el.innerHTML = `${st.teams.length > 1 && n ? `<div class="rr-teams">${st.teams.map((t) => `<button type="button" data-to="${esc(t.id)}" class="${st.sendTo.includes(t.id) ? 'on' : ''}" aria-pressed="${st.sendTo.includes(t.id)}">${esc(t.name)}</button>`).join('')}</div>` : ''}
      <button type="button" class="btn foil wide" data-send="1" ${n && st.shop && st.sendTo.length ? '' : 'disabled'}>${label}</button>`;
  }
  async function send(btn) {
    btn.disabled = true; btn.textContent = 'Envoi…';
    const now = Date.now();
    const fresh = Object.entries(st.pick).map(([p, k]) => ({ p, n: (st.byId.get(p)?.n ?? k.n).slice(0, 90), e: num(k.e), few: !!k.few, at: now }));
    const { id, n, c = '', lat, lng } = st.shop;
    const shop = { n, c, ...(Number.isFinite(lat) ? { lat, lng } : {}) };
    try {
      await load(true); // quelqu'un a pu signaler le même magasin entre-temps
      const old = st.spots.find((s) => s.id === id);
      await writeSpot(st.sendTo, id, { shop, items: mergeItems(old, fresh, now), by: uid(), last: uid(), name: meName(), at: now, ok: {}, out: false });
      await load(true);
    } catch (e) {
      toast(e.code === 'permission-denied' ? 'Refusé : règles Firebase à mettre à jour' : 'Envoi impossible, vérifie ta connexion');
      return drawSend();
    }
    st.sel = id; st.filter = 'all';
    const text = message(shop, fresh, eur);
    $('#rr-title').textContent = 'C’est signalé'; $('#rr-sub').textContent = '';
    $('#rr-body').innerHTML = `<div class="rr-done"><div class="rr-pile">${fresh.slice(0, 3).map((i) => art(prod(i))).join('')}</div>
      <h2>${esc(n)} est sur la carte</h2><p class="hint">Ta team le verra en ouvrant l’appli. Pour la prévenir tout de suite, envoie-lui ce message.</p>
      <div class="rr-msg">${esc(text)}</div><button type="button" class="btn foil wide" data-share="1">${navigator.share ? 'Envoyer le message' : 'Copier le message'}</button><button type="button" class="btn ghost wide" data-close="1">Voir sur la carte</button></div>`;
    st.done = text;
    window.scrollTo({ top: 0 });
  }
  function setFollow(id, n) {
    if (prefs.follow[id]) delete prefs.follow[id]; else prefs.follow[id] = n;
    savePrefs();
  }

  $('#view-radar').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.f) { st.filter = d.f; draw(); show(st.sel); }
    else if (d.star) { setFollow(d.star, d.n); redraw(); toast(follows(d.star) ? 'Ajouté à ce que tu cherches' : 'Retiré'); }
    else if (d.ok) change(d.ok, (s) => ({ at: Date.now(), ok: { ...s.ok, [uid()]: meName() }, items: s.items.map((i) => ({ ...i, at: Date.now() })) }), 'Merci, c’est confirmé');
    else if (d.out) change(d.out, () => ({ at: Date.now(), out: true, by: uid(), name: meName(), ok: {} }), 'Marqué épuisé');
    else if (d.again) change(d.again, (s) => ({ at: Date.now(), out: false, by: uid(), name: meName(), ok: {}, items: s.items.map((i) => ({ ...i, few: false, at: Date.now() })) }), 'De retour en rayon');
    else if (d.report) openReport();
    else if (d.follow) openReport('follow');
    else if (d.loc) { if (await locate()) { fitted = ''; redraw(); } else toast('Position non disponible : autorise-la dans ton navigateur'); }
    else if (d.signin) x.signIn();
    else if (d.team) x.showView('team');
    else if (d.retry) { st.error = ''; st.spots = null; open(); }
  });
  $('#view-radar-report').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.tile) {
      if (st.mode === 'follow') setFollow(d.tile, st.byId.get(d.tile)?.n ?? '');
      else if (st.pick[d.tile]) delete st.pick[d.tile];
      else { const p = st.byId.get(d.tile); st.pick[d.tile] = { e: p?.price ? p.price.toFixed(2).replace('.', ',') : '', few: false }; }
      drawGrid(); drawSend();
    } else if (d.few) { st.pick[d.few].few = !st.pick[d.few].few; drawGrid(); }
    else if (d.free) { const n = st.q.trim().slice(0, 60); st.pick[`l-${norm(n).replace(/[^a-z0-9]+/g, '-')}`] = { n, e: '', few: false }; st.q = ''; $('#rr-q').value = ''; drawGrid(); drawSend(); }
    else if (d.shop) { st.shop = st.listed.find((s) => s.id === d.shop); drawShops(); drawSend(); }
    else if (d.manual) { st.manual = !st.manual; drawShops(); if (st.manual) $('#rr-mn').focus(); }
    else if (d.to) { st.sendTo = st.sendTo.includes(d.to) ? st.sendTo.filter((t) => t !== d.to) : [...st.sendTo, d.to]; drawSend(); }
    else if (d.send) send(b);
    else if (d.share) { if (navigator.share) navigator.share({ text: st.done }).catch(() => {}); else x.copyText(st.done, 'Message copié'); }
    else if (d.close || b.id === 'rr-back') x.back();
  });
  $('#view-radar-report').addEventListener('input', (e) => {
    const k = e.target.dataset.e;
    if (!k) return;
    st.pick[k].e = e.target.value;
    [...document.querySelectorAll('[data-v]')].find((v) => v.dataset.v === k).innerHTML = vHTML(st.byId.get(k), num(e.target.value));
  });

  // Accueil : ce que la team a vu, relu au plus toutes les 10 minutes
  async function homeHint() {
    const el = $('#radar-hint');
    if (!uid()) { st.spots = null; el.textContent = 'Signale les arrivages à ta team, vois ce qu’elle a repéré'; return; }
    try { if (Date.now() - st.at > 600e3) await load(); } catch { return; }
    const on = (st.spots ?? []).filter((s) => !s.out);
    const hit = on.find((s) => statusOf(s) === 'fresh' && wanted(s));
    if (hit) el.textContent = `★ ${hit.items.find((i) => follows(i.p)).n} vu chez ${hit.shop.n}, ${agoText(hit.at)}`;
    else if (on.length) el.textContent = `${on.length} magasin${on.length > 1 ? 's' : ''} signalé${on.length > 1 ? 's' : ''} par ta team`;
  }
  return { open, homeHint };
}
