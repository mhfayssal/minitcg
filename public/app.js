// Classeur — suivi de collection TCG, sans backend. Tout est stocké dans IndexedDB sur l'appareil.
import { scanCard, thumbnail, rankByImage, LiveScanner, readCjkName, imageHashes, scanPage, inCase } from './scan.js';
import { buildIndex, mergeIndex, searchIndex, isSure, MAYBE_D, SURE_GAP } from './phash.js';
import { csSources, csSetsFor, plainName, isOldJp, isCs30, ENERGY, energyOf, energyName } from './cs.js';
import { createSync, publicCard } from './sync.js';
import * as social from './social.js';
import { makeDex, GEN_LABELS, frenchName } from './dex.js';
import { scoreRow } from './importer.js';
import { createRadar } from './radar.js';
import { createOpening, setIndex } from './opening.js';
import { createTrade } from './trade.js';
import { watchImages, bestSrc, biggest } from './images.js';
import { rarityInfo, secretOf, oneInOf, verdictOf, LEGEND } from './rarity.js';
import './alerts.js';
const { ClasseurAlerts } = globalThis;
const { computeAlerts, alertText, localDay } = ClasseurAlerts;

// ---------- Stockage ----------
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open('tcg-collection', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function kv(mode, key, value) {
  const db = await dbp;
  return new Promise((res, rej) => {
    const st = db.transaction('kv', mode).objectStore('kv');
    const req = mode === 'readonly' ? st.get(key) : st.put(value, key);
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}
const load = (k) => kv('readonly', k);
const save = (k, v) => kv('readwrite', k, v);

// ---------- Sources ----------
const TCGDEX = 'https://api.tcgdex.net/v2';
const SOURCES = {
  'pokemon-fr': { label: 'Pokémon FR', game: 'Pokémon', lang: 'FR', kind: 'tcgdex', tcgdexLang: 'fr' },
  'pokemon-en': { label: 'Pokémon EN', game: 'Pokémon', lang: 'EN', kind: 'tcgdex', tcgdexLang: 'en' },
  'pokemon-jp': { label: 'Pokémon JP', game: 'Pokémon', lang: 'JP', kind: 'index' },
  gundam: { label: 'Gundam', game: 'Gundam', lang: 'EN', kind: 'index' },
  'dbs-fw': { label: 'DB Fusion World', game: 'Dragon Ball', lang: 'EN', kind: 'index' },
  'dbs-masters': { label: 'DB Masters', game: 'Dragon Ball', lang: 'EN', kind: 'index' },
  'one-piece': { label: 'One Piece', game: 'One Piece', lang: 'EN', kind: 'index' },
  'pokemon-cn': { label: 'Pokémon CN', game: 'Pokémon', lang: 'CN', kind: 'index' },
  // chinois simplifié (Chine continentale) : extensions connues, cartes rarement ; cote d'après une carte équivalente
  'pokemon-cs': { label: 'Pokémon CN simplifié', game: 'Pokémon', lang: 'CNS', kind: 'cs' },
  sealed: { label: 'Scellé', game: 'Pokémon', lang: 'FR', kind: 'index', sealed: true },
};
const GAMES = ['Pokémon', 'Gundam', 'Dragon Ball', 'One Piece', 'Autre'];
const GAME_COLOR = { 'Pokémon': 'var(--g-pokemon)', Gundam: 'var(--g-gundam)', 'Dragon Ball': 'var(--g-db)', 'One Piece': 'var(--g-op)', Autre: 'var(--g-autre)' };
const LANGS = ['FR', 'JP', 'CN', 'CNS', 'EN', 'KR', 'Autre'];
const LANG_LABEL = { CN: 'CN', CNS: 'CN simplifié' };
const langLabel = (l) => LANG_LABEL[l] ?? l ?? '';
const optsLang = (sel) => LANGS.map((v) => `<option value="${v}" ${v === sel ? 'selected' : ''}>${esc(langLabel(v))}</option>`).join('');
const CONDITIONS = ['NM', 'EX', 'GD', 'LP', 'PL'];
// ---------- Cartes gradées ----------
const GRADERS = ['PSA', 'CGC', 'BGS', 'PCA', 'Collect Aura', 'SGC', 'ACE', 'TAG', 'AGS', 'Autre'];
// nom affiché de la société : celle de la liste, ou le nom libre saisi pour « Autre » (NXR, …)
const coName = (g) => (g?.co === 'Autre' ? g.coName || '' : g?.co || '');
const GRADES = ['10', '9.5', '9', '8.5', '8', '7.5', '7', '6.5', '6', '5.5', '5', '4.5', '4', '3.5', '3', '2.5', '2', '1.5', '1', 'Authentique'];
// ---------- Scellé ----------
const isSealed = (c) => c?.source === 'sealed';
const SEALED_GAME = { pokemon: ['Pokémon', 'FR'], 'pokemon-jp': ['Pokémon', 'JP'], gundam: ['Gundam', 'EN'], 'dbs-fw': ['Dragon Ball', 'EN'], 'dbs-masters': ['Dragon Ball', 'EN'], 'one-piece': ['One Piece', 'EN'] };
const isGraded = (c) => !!c?.grading || c?.condition === 'Gradée';
const gradeText = (c) => {
  const g = c?.grading;
  if (!g) return 'Gradée';
  return [coName(g), g.grade].filter(Boolean).join(' ') || 'Gradée';
};
const CERT_URL = {
  PSA: (n) => `https://www.psacard.com/cert/${encodeURIComponent(n)}`,
  CGC: (n) => `https://www.cgccards.com/certlookup/${encodeURIComponent(n)}/`,
};
function slabLabel(c) {
  const g = c.grading ?? {};
  const top = g.grade === '10';
  return `<span class="slab-label ${top ? 'ten' : ''}"><b>${esc(coName(g) || 'Gradée')}</b><span>${esc(g.grade ?? '')}</span></span>`;
}
const GRIDS = { '3×3': [3, 3], '4×3': [4, 3], '4×4': [4, 4] }; // colonnes × lignes d'une page de classeur
const HOLO_FROM = 20; // une carte cotée au-delà de 20 € reçoit le reflet holo dans le classeur

// ---------- État ----------
let collection = (await load('collection')) ?? [];
let history = (await load('history')) ?? [];
const prefs = { layout: 'grid', period: 30, source: 'all', ...((await load('prefs')) ?? {}) };
let meta = { usdToEur: 0.92 };
let gameFilter = 'Tous';
const indexCache = {};

const $ = (s, root = document) => root.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (n, sign = false) => (sign && n > 0 ? '+' : '') + n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 });
const pct = (n) => `${n > 0 ? '+' : ''}${n.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));
const tcgImg = (id) => `https://tcgplayer-cdn.tcgplayer.com/product/${id}_200w.jpg`;
const today = () => new Date().toISOString().slice(0, 10);
const fmtDay = (d) => new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
const buzz = (ms = 12) => navigator.vibrate?.(ms);
let sync = null;
const persist = () => save('collection', collection).then(() => sync?.schedule());
const savePrefs = () => save('prefs', prefs);

const owned = () => collection.filter((c) => c.list !== 'wish' && c.list !== 'sold');
const solds = () => collection.filter((c) => c.list === 'sold');
// ---------- Ventes ----------
const PLATFORMS = ['Cardmarket', 'Vinted', 'eBay', 'Leboncoin', 'Main propre', 'Échange', 'Autre'];
const saleNet = (c) => (c.sale ? (c.sale.price ?? 0) * (c.qty || 1) - (c.sale.fees ?? 0) : 0);
const saleProfit = (c) => (c.sale && typeof c.buyPrice === 'number' ? saleNet(c) - c.buyPrice * (c.qty || 1) : null);
const fmtDate = (t) => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
function salesSummary() {
  const s = solds();
  const net = s.reduce((a, c) => a + saleNet(c), 0);
  const withBuy = s.filter((c) => saleProfit(c) != null);
  return { n: s.reduce((a, c) => a + (c.qty || 1), 0), net, profit: withBuy.reduce((a, c) => a + saleProfit(c), 0), known: withBuy.length };
}
const wishes = () => collection.filter((c) => c.list === 'wish');

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 2200);
}

// ---------- Prix ----------
function unitEur(c) {
  if (typeof c.manualPrice === 'number') return c.manualPrice;
  if (!c.price || typeof c.price.value !== 'number') return 0;
  return c.price.currency === 'USD' ? c.price.value * meta.usdToEur : c.price.value;
}
const lineEur = (c) => unitEur(c) * (c.qty || 1);
const totalEur = () => owned().reduce((s, c) => s + lineEur(c), 0);
const gainOf = (c) => (typeof c.buyPrice === 'number' ? lineEur(c) - c.buyPrice * (c.qty || 1) : null);

function tcgdexPrice(card, variant) {
  const cm = card?.pricing?.cardmarket;
  if (cm) {
    const pref = variant === 'holo' ? [cm['trend-holo'], cm['avg-holo']] : [cm.trend, cm.avg];
    const val = [...pref, cm.trend, cm.avg, cm['trend-holo'], cm['avg-holo']].find((v) => typeof v === 'number' && v > 0);
    if (val) return { value: val, currency: 'EUR', at: Date.now() };
  }
  const tp = card?.pricing?.tcgplayer;
  if (tp) {
    for (const k of Object.keys(tp)) {
      const v = tp[k]?.marketPrice ?? tp[k]?.midPrice;
      if (typeof v === 'number' && v > 0) return { value: v, currency: 'USD', at: Date.now() };
    }
  }
  return null;
}

const idxLoaded = {};
// Les catalogues TCGplayer sont en dollars, ceux de Cardmarket (Pokémon FR/EN) en euros.
const idxCurrency = (key) => idxLoaded[key]?.currency ?? (SOURCES[key]?.kind === 'tcgdex' ? 'EUR' : 'USD');
function rowEur(key, prices, variant) {
  const v = prices && (prices[variant] ?? Object.values(prices)[0]);
  if (typeof v !== 'number') return 0;
  return idxCurrency(key) === 'USD' ? v * meta.usdToEur : v;
}
async function loadIndex(key) {
  if (!indexCache[key]) {
    indexCache[key] = fetch(`data/${key}.json`).then((r) => {
      if (!r.ok) throw new Error("Les cotes ne sont pas encore disponibles : lance le workflow GitHub « Prix + déploiement ».");
      return r.json();
    }).then((d) => { idxLoaded[key] = d; return d; }).catch((e) => { delete indexCache[key]; throw e; });
  }
  return indexCache[key];
}

async function loadMeta() {
  try {
    const r = await fetch('data/meta.json', { cache: 'no-cache' });
    if (r.ok) meta = { ...meta, ...(await r.json()) };
  } catch {}
}

function recordCardPoint(c) {
  const v = Math.round(unitEur(c) * 100) / 100;
  if (!v) return;
  c.hist = (c.hist ?? []).filter((h) => h.d !== today());
  c.hist.push({ d: today(), v });
  c.hist = c.hist.slice(-180);
}

async function snapshot() {
  history = history.filter((h) => h.day !== today());
  history.push({ day: today(), total: Math.round(totalEur() * 100) / 100 });
  history = history.slice(-730);
  await save('history', history);
  sync?.schedule();
}

let refreshing = false;
async function refreshPrices({ silent = false } = {}) {
  if (refreshing) return;
  refreshing = true;
  const btn = $('#refresh');
  const status = $('#refresh-status');
  btn.disabled = true;
  let ok = 0, ko = 0;
  await loadMeta();
  for (const key of Object.keys(SOURCES).filter((k) => SOURCES[k].kind === 'index')) {
    const items = collection.filter((c) => c.source === key);
    if (!items.length) continue;
    try {
      const idx = await loadIndex(key);
      const byId = new Map(idx.cards.map((r) => [r[0], r[5]]));
      for (const c of items) {
        const pm = byId.get(c.refId);
        const v = pm && (pm[c.variant] ?? Object.values(pm)[0]);
        if (typeof v === 'number') { c.price = { value: v, currency: idxCurrency(key), at: Date.now() }; ok++; } else ko++;
      }
    } catch (e) { ko += items.length; status.textContent = e.message; }
  }
  // chinois simplifié : cote de la carte équivalente choisie (même illustration)
  for (const c of collection.filter((x) => x.est?.key)) {
    try {
      const idx = await loadIndex(c.est.key);
      const pm = catalogOf(idx)?.byRef.get(c.est.refId)?.[5];
      const v = pm && (pm[c.est.variant] ?? pm.normal ?? pm.Normal ?? Object.values(pm)[0]);
      if (typeof v === 'number') { c.price = { value: v, currency: idxCurrency(c.est.key), at: Date.now(), est: true }; ok++; } else ko++;
    } catch { ko++; }
  }
  let dex = collection.filter((c) => SOURCES[c.source]?.kind === 'tcgdex');
  for (const key of ['pokemon-fr', 'pokemon-en']) {
    const items = dex.filter((c) => c.source === key);
    if (!items.length) continue;
    try {
      const byId = new Map((await loadIndex(key)).cards.map((r) => [r[0], r[5]]));
      for (const c of items) {
        const pm = byId.get(c.refId);
        const v = pm && (pm[c.variant] ?? pm.normal ?? pm.holo);
        if (typeof v === 'number') { c.price = { value: v, currency: 'EUR', at: Date.now() }; c._cm = true; ok++; }
      }
    } catch {}
  }
  // cartes absentes du fichier Cardmarket (sorties très récentes…) : on demande à TCGdex
  dex = dex.filter((c) => !c._cm);
  collection.forEach((c) => delete c._cm);
  for (let i = 0; i < dex.length; i += 4) {
    await Promise.all(dex.slice(i, i + 4).map(async (c) => {
      try {
        const card = await (await fetch(`${TCGDEX}/${SOURCES[c.source].tcgdexLang}/cards/${encodeURIComponent(c.refId)}`)).json();
        const p = tcgdexPrice(card, c.variant);
        if (p) { c.price = p; ok++; } else ko++;
      } catch { ko++; }
    }));
    status.textContent = `Pokémon : ${Math.min(i + 4, dex.length)} / ${dex.length}`;
  }
  collection.forEach(recordCardPoint);
  await persist();
  await snapshot();
  await save('lastRefresh', Date.now());
  status.textContent = `${ok} cote${ok > 1 ? 's' : ''} à jour${ko ? `, ${ko} sans cote disponible` : ''}.`;
  btn.disabled = false;
  refreshing = false;
  renderAll();
  if (!silent) toast('Cotes mises à jour');
}

// ---------- Visuel d'une carte ----------
function cardEl(c, { holo = false, cls = '' } = {}) {
  if (isSealed(c) && !c.img) {
    return `<div class="tcg sealed-box ${cls}"><div class="box-art"><span class="box-type">${esc(c.number || 'Scellé')}</span><span class="box-name">${esc(c.name)}</span></div></div>`;
  }
  const inner = c.img
    ? `<img src="${esc(bestSrc(c.img))}" alt="${esc(c.name)}" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'noimg',textContent:this.alt}))">`
    : `<div class="noimg">${esc(c.name)}</div>`;
  return `<div class="tcg ${holo ? 'holo' : ''} ${isGraded(c) ? 'slab' : ''} ${cls}">${inner}${isGraded(c) ? slabLabel(c) : ''}</div>`;
}

// ---------- Courbe ----------
function pathFor(points, w, h, pad = 6) {
  const vals = points.map((p) => p.v);
  const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
  const xy = points.map((p, i) => [
    points.length === 1 ? w / 2 : (i / (points.length - 1)) * w,
    h - pad - ((p.v - min) / span) * (h - pad * 2),
  ]);
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  return { line, area: `${line}L${w},${h}L0,${h}Z`, xy };
}

function drawChart(svg, points, { w = 340, h = 130, id = 'g' } = {}) {
  if (points.length < 2) {
    svg.innerHTML = `<text x="${w / 2}" y="${h / 2}" text-anchor="middle" fill="#9d97b8" font-size="13">La courbe se dessine au fil des mises à jour des cotes</text>`;
    return null;
  }
  const { line, area, xy } = pathFor(points, w, h);
  const up = points.at(-1).v >= points[0].v;
  const col = up ? '#7bdcaa' : '#ff9189';
  svg.innerHTML = `
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${col}" stop-opacity=".32"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
    <path d="${area}" fill="url(#${id})"/>
    <path d="${line}" fill="none" stroke="${col}" stroke-width="2.2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    <line id="${id}-cursor" x1="0" x2="0" y1="0" y2="${h}" stroke="#efeaf8" stroke-opacity=".5" stroke-dasharray="3 3" visibility="hidden" vector-effect="non-scaling-stroke"/>`;
  return xy;
}

function periodPoints() {
  const pts = history.map((h) => ({ d: h.day, v: h.total }));
  if (!prefs.period) return pts;
  const from = new Date(Date.now() - prefs.period * 864e5).toISOString().slice(0, 10);
  const inRange = pts.filter((p) => p.d >= from);
  const before = pts.filter((p) => p.d < from).at(-1);
  return before ? [before, ...inRange] : inRange;
}

// ---------- Alertes de prix ----------
const alertOpts = () => ({ ...globalThis.ClasseurAlerts.DEFAULTS, ...(prefs.alerts ?? {}) });
let alertsDismissed = new Set((await load('alertsDismissed')) ?? []);
function currentAlerts() {
  const o = alertOpts();
  if (!o.wish && !o.moves) return [];
  return computeAlerts(collection, unitEur, o).filter((a) => !alertsDismissed.has(a.key));
}
async function renderAlerts() {
  const box = $('#alerts');
  const list = currentAlerts();
  box.classList.toggle('hidden', !list.length);
  if (!list.length) return;
  box.innerHTML = `<h2>Alertes de prix</h2><ul class="rows">${list.slice(0, 6).map((a) => {
    const c = collection.find((x) => x.uid === a.uid);
    return `<li data-uid="${a.uid}">
      ${c?.img ? `<img class="thumb" src="${esc(c.img)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
      <div class="meta"><div class="name">${esc(a.name)}</div><div class="sub">${a.kind === 'target' ? `Objectif ${eur(a.target)}` : `${eur(a.from)} il y a 7 j`}</div></div>
      <div class="amt">${eur(a.price)}<small class="${a.kind === 'down' ? 'down' : 'up'}">${a.kind === 'target' ? 'atteint' : pct(a.rel)}</small></div>
      <button class="icon-btn alert-x" data-dismiss="${esc(a.key)}" aria-label="Masquer cette alerte">✕</button>
    </li>`;
  }).join('')}</ul>${list.length > 6 ? `<p class="hint">Et ${list.length - 6} autres.</p>` : ''}`;
  // vues dans l'appli : pas de notification pour celles-ci
  const seen = new Set((await load('alertsSeen')) ?? []);
  const before = seen.size;
  list.forEach((a) => seen.add(a.key));
  if (seen.size !== before) save('alertsSeen', [...seen].slice(-500));
}

// ---------- Accueil ----------
function renderHome() {
  const mine = owned();
  const total = totalEur();
  $('#total').textContent = eur(total);

  const top = [...mine].filter((c) => c.img || unitEur(c)).sort((a, b) => unitEur(b) - unitEur(a)).slice(0, 5);
  renderFan(top);

  const pts = periodPoints();
  const svg = $('#chart');
  const xy = drawChart(svg, pts, { id: 'gmain' });
  svg._pts = pts; svg._xy = xy;
  if (pts.length >= 2) {
    const diff = total - pts[0].v;
    const rel = pts[0].v ? (diff / pts[0].v) * 100 : 0;
    const label = prefs.period ? { 7: 'sur 7 jours', 30: 'sur 30 jours', 365: 'sur un an' }[prefs.period] : `depuis le ${fmtDay(pts[0].d)}`;
    $('#delta').innerHTML = `<span class="${diff >= 0 ? 'up' : 'down'}">${eur(diff, true)} (${pct(rel)})</span> ${label}`;
  } else {
    $('#delta').textContent = mine.length ? 'Valeur estimée de ton classeur' : 'Ajoute ta première carte avec le bouton +';
  }
  document.querySelectorAll('#periods button').forEach((b) => b.classList.toggle('on', Number(b.dataset.p) === prefs.period));

  const qty = mine.reduce((s, c) => s + (c.qty || 1), 0);
  const withBuy = mine.filter((c) => typeof c.buyPrice === 'number');
  const paid = withBuy.reduce((s, c) => s + c.buyPrice * (c.qty || 1), 0);
  const gain = withBuy.reduce((s, c) => s + gainOf(c), 0);
  $('#f-cards').textContent = qty;
  $('#f-paid').textContent = withBuy.length ? eur(paid) : '—';
  $('#f-gain').innerHTML = withBuy.length ? `<span class="${gain >= 0 ? 'up' : 'down'}">${eur(gain, true)}</span>` : '—';
  const sales = salesSummary();
  $('#sold-fact').classList.toggle('hidden', !sales.n);
  if (sales.n) {
    $('#sold-fact').innerHTML = `<span>${sales.n} vente${sales.n > 1 ? 's' : ''} · ${eur(sales.net)} encaissés</span>
      ${sales.known ? `<b class="${sales.profit >= 0 ? 'up' : 'down'}">${eur(sales.profit, true)} réalisés</b>` : ''}`;
  }

  renderAlerts();

  const byGame = GAMES.map((g) => ({ g, v: mine.filter((c) => (c.game || 'Autre') === g).reduce((s, c) => s + lineEur(c), 0), n: mine.filter((c) => (c.game || 'Autre') === g).length }))
    .filter((x) => x.n);
  const sum = byGame.reduce((s, x) => s + x.v, 0) || 1;
  $('#alloc-bar').innerHTML = byGame.map((x) => `<i style="flex:${Math.max(x.v / sum, .02)};background:${GAME_COLOR[x.g]}"></i>`).join('');
  $('#alloc-legend').innerHTML = byGame.length
    ? byGame.map((x) => `<li><span class="dot" style="background:${GAME_COLOR[x.g]}"></span>${esc(x.g)} <span class="hint">${x.n} réf.</span><b>${eur(x.v)}</b></li>`).join('')
    : '<li class="hint">Rien pour l’instant.</li>';
  $('#alloc-bar').parentElement.classList.toggle('hidden', !byGame.length);

  const moves = mine.filter((c) => (c.hist?.length ?? 0) >= 2).map((c) => {
    const first = c.hist.find((h) => !prefs.period || h.d >= new Date(Date.now() - prefs.period * 864e5).toISOString().slice(0, 10)) ?? c.hist[0];
    const last = c.hist.at(-1);
    return { c, diff: (last.v - first.v) * (c.qty || 1), rel: first.v ? ((last.v - first.v) / first.v) * 100 : 0 };
  }).filter((m) => Math.abs(m.diff) >= 0.01).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, 5);
  const list = moves.length ? moves : [...mine].sort((a, b) => b.addedAt - a.addedAt).slice(0, 5).map((c) => ({ c }));
  $('#movers').previousElementSibling.textContent = moves.length ? 'Ce qui a bougé' : 'Derniers ajouts';
  $('#movers').innerHTML = list.length ? list.map(({ c, diff, rel }) => `
    <li data-uid="${c.uid}">
      ${c.img ? `<img class="thumb" src="${esc(c.img)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
      <div class="meta"><div class="name">${esc(c.name)}</div><div class="sub">${esc(c.set)}</div></div>
      <div class="amt">${eur(lineEur(c))}${diff != null ? `<small class="${diff >= 0 ? 'up' : 'down'}">${pct(rel)}</small>` : ''}</div>
    </li>`).join('') : '<li class="empty">Scanne ta première carte pour remplir le classeur.</li>';
}

// ---------- Éventail animé de l'accueil ----------
// Les 5 cartes les plus chères tournent toutes les 3,2 s ; glisser change de carte, toucher celle du centre ouvre sa fiche.
const fanState = { cards: [], cur: 0, timer: null, holdUntil: 0 };
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function renderFan(top) {
  const fan = $('#fan');
  const prevUid = fanState.cards[fanState.cur]?.uid;
  fanState.cards = top;
  if (!top.length) {
    fan.innerHTML = `<div class="fan-empty"><div class="sleeve-ghost">Tes plus belles cartes s'afficheront ici</div></div>`;
    $('#fan-caption').textContent = '';
    stopFan();
    return;
  }
  const keep = top.findIndex((c) => c.uid === prevUid);
  fanState.cur = keep >= 0 ? keep : 0;
  fan.innerHTML = top.map((c) => cardEl(c, { holo: true }).replace('class="tcg', `data-uid="${c.uid}" class="tcg`)).join('');
  layoutFan(false);
  startFan();
}

function layoutFan(sweep = true) {
  const { cards, cur } = fanState;
  const n = cards.length;
  [...$('#fan').children].forEach((el, i) => {
    let o = ((i - cur) % n + n) % n;
    if (o > n / 2) o -= n;
    el.classList.toggle('front', o === 0);
    el.classList.toggle('sweep', o === 0 && sweep && !reducedMotion());
    if (o === 0) { el.style.transform = 'translateY(-14px) scale(1.14)'; el.style.zIndex = 5; el.style.opacity = 1; }
    else if (Math.abs(o) === 1) { el.style.transform = `rotate(${o * 14}deg) translateX(${o * 62}px)`; el.style.zIndex = 3; el.style.opacity = 1; }
    // cartes en attente : cachées derrière la carte du centre (sinon elles débordent de l'écran)
    else { el.style.transform = `rotate(${Math.sign(o) * 6}deg) translateX(${Math.sign(o) * 20}px) scale(.8)`; el.style.zIndex = 1; el.style.opacity = 0; }
  });
  const c = cards[cur];
  $('#fan-caption').textContent = c ? `${c.name}${unitEur(c) ? ` · ${eur(unitEur(c))}` : ''}` : '';
}

function stepFan(step) {
  const n = fanState.cards.length;
  if (n < 2) return;
  fanState.cur = ((fanState.cur + step) % n + n) % n;
  layoutFan();
}

function startFan() {
  stopFan();
  if (fanState.cards.length < 2 || reducedMotion()) return;
  fanState.timer = setInterval(() => {
    const visible = !document.hidden && $('#view-home').classList.contains('active') && !$('#sheet').open;
    if (visible && Date.now() > fanState.holdUntil) stepFan(1);
  }, 3200);
}
function stopFan() { clearInterval(fanState.timer); fanState.timer = null; }

function bindFan() {
  const fan = $('#fan');
  let x0 = null, y0 = 0;
  fan.addEventListener('pointerdown', (e) => { x0 = e.clientX; y0 = e.clientY; });
  fan.addEventListener('pointerup', (e) => {
    if (x0 == null) return;
    const dx = e.clientX - x0, dy = e.clientY - y0;
    x0 = null;
    fanState.holdUntil = Date.now() + 10000; // pause du défilement après un geste
    if (Math.abs(dx) > 30 && Math.abs(dx) > Math.abs(dy)) { buzz(6); stepFan(dx < 0 ? 1 : -1); return; }
    const el = e.target.closest('[data-uid]');
    if (!el) return;
    if (el.classList.contains('front')) { const c = collection.find((x) => x.uid === el.dataset.uid); if (c) openSheet(c); }
    else { const i = fanState.cards.findIndex((c) => c.uid === el.dataset.uid); if (i >= 0) { fanState.cur = i; layoutFan(); } }
  });
  fan.addEventListener('pointercancel', () => { x0 = null; });
}

function bindScrub() {
  const wrap = $('.chart-wrap');
  const tip = $('#scrub');
  const move = (e) => {
    const svg = $('#chart');
    if (!svg._xy) return;
    const r = svg.getBoundingClientRect();
    const x = Math.min(Math.max(0, (e.clientX - r.left) / r.width), 1);
    const i = Math.round(x * (svg._pts.length - 1));
    const p = svg._pts[i];
    const cx = svg._xy[i][0];
    const cur = $('#gmain-cursor');
    cur.setAttribute('x1', cx); cur.setAttribute('x2', cx); cur.setAttribute('visibility', 'visible');
    tip.textContent = `${eur(p.v)} · ${fmtDay(p.d)}`;
    tip.style.left = `${(cx / 340) * 100}%`;
    tip.classList.remove('hidden');
    $('#total').textContent = eur(p.v);
  };
  const end = () => {
    tip.classList.add('hidden');
    $('#gmain-cursor')?.setAttribute('visibility', 'hidden');
    $('#total').textContent = eur(totalEur());
  };
  wrap.addEventListener('pointerdown', (e) => { wrap.setPointerCapture(e.pointerId); move(e); });
  wrap.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'mouse') move(e); });
  wrap.addEventListener('pointerup', end);
  wrap.addEventListener('pointerleave', end);
  wrap.addEventListener('pointercancel', end);
}

// ---------- Listes perso (à vendre, à échanger, pour ma fille…) ----------
const DEFAULT_TAGS = ['À vendre', 'À échanger'];
function allTags() {
  const seen = new Set();
  for (const t of [...DEFAULT_TAGS, ...(prefs.tagNames ?? []), ...collection.flatMap((c) => c.tags ?? [])]) if (t && !seen.has(t)) seen.add(t);
  return [...seen];
}
const hasTag = (c, t) => (c.tags ?? []).includes(t);
function setTag(c, t, on) {
  const tags = new Set(c.tags ?? []);
  if (on) tags.add(t); else tags.delete(t);
  c.tags = [...tags];
  if (!c.tags.length) delete c.tags;
  c.updatedAt = Date.now();
}
function rememberTag(t) {
  if (!allTags().includes(t)) { prefs.tagNames = [...(prefs.tagNames ?? []), t]; savePrefs(); }
}
const cleanTag = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);
// Sélection de plusieurs cartes dans le classeur
const selection = { on: false, uids: new Set() };

// ---------- Classeur ----------
function renderBinder() {
  track();
  if (prefs.binderMode !== 'sets') { setTheme(null); setFocus(false); }
  $('#sort').hidden = prefs.binderMode === 'binders';
  if (prefs.binderMode !== 'cards' && prefs.binderMode) { selection.on = false; selection.uids.clear(); renderSelBar(); }
  $('#select-toggle').hidden = !!prefs.binderMode && prefs.binderMode !== 'cards';
  if (prefs.binderMode === 'binders') return renderBinders();
  if (prefs.binderMode === 'sets') return renderSets();
  if (prefs.binderMode === 'sold') return renderSold();
  const mine = owned();
  const games = ['Tous', ...GAMES.filter((g) => mine.some((c) => (c.game || 'Autre') === g)), ...(mine.some(isGraded) ? ['Gradées'] : []), ...(mine.some(isSealed) ? ['Scellé'] : []),
    ...allTags().filter((t) => mine.some((c) => hasTag(c, t))).map((t) => `tag:${t}`)];
  if (!games.includes(gameFilter)) gameFilter = 'Tous';
  $('#filters').innerHTML = games.map((g) => `<button data-g="${esc(g)}" class="${g === gameFilter ? 'on' : ''} ${g.startsWith('tag:') ? 'tag-chip' : ''}">${esc(g.replace(/^tag:/, ''))}</button>`).join('');

  const q = norm($('#filter-text').value).split(/\s+/).filter(Boolean);
  const items = mine.filter((c) => (gameFilter === 'Tous' || (gameFilter.startsWith('tag:') ? hasTag(c, gameFilter.slice(4)) : gameFilter === 'Gradées' ? isGraded(c) : gameFilter === 'Scellé' ? isSealed(c) : (c.game || 'Autre') === gameFilter))
    && q.every((t) => norm(`${c.name} ${c.set} ${c.number} ${c.lang} ${isGraded(c) ? gradeText(c) : ''} ${(c.tags ?? []).join(' ')}`).includes(t)));
  renderSelBar();
  const sort = $('#sort').value;
  const by = {
    name: (a, b) => a.name.localeCompare(b.name),
    recent: (a, b) => b.addedAt - a.addedAt,
    gain: (a, b) => (gainOf(b) ?? -1e9) - (gainOf(a) ?? -1e9),
    set: (a, b) => `${a.set}`.localeCompare(`${b.set}`) || `${a.number}`.localeCompare(`${b.number}`, 'fr', { numeric: true }),
    value: (a, b) => lineEur(b) - lineEur(a),
  }[sort];
  items.sort(by);

  const binder = $('#binder');
  const list = prefs.layout === 'list';
  binder.classList.toggle('list', list);
  $('#layout-toggle').classList.remove('hidden');
  $('#layout-toggle').textContent = list ? '▦' : '☰';
  if (!items.length) {
    binder.innerHTML = `<p class="empty">${mine.length ? 'Aucune carte ne correspond.' : 'Ton classeur est vide. Le bouton + permet de scanner ou chercher une carte.'}</p>`;
    return;
  }
  if (list) {
    binder.innerHTML = `<div class="binder-page"><ul class="rows">${items.map((c) => `
      <li data-uid="${c.uid}" class="${selection.uids.has(c.uid) ? 'selected' : ''}">
        ${c.img ? `<img class="thumb" src="${esc(c.img)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
        <div class="meta"><div class="name">${esc(c.name)}${c.qty > 1 ? ` <span class="hint">×${c.qty}</span>` : ''}${(c.tags ?? []).map((t) => ` <span class="tag-pill">${esc(t)}</span>`).join('')}</div>
        <div class="sub">${esc(c.set)} ${esc(c.number ?? '')} · ${esc(langLabel(c.lang))} · ${isGraded(c) ? `<b class="grade-chip">${esc(gradeText(c))}</b>` : esc(c.condition)}</div></div>
        <div class="amt">${unitEur(c) ? eur(lineEur(c)) : '—'}${gainOf(c) != null ? `<small class="${gainOf(c) >= 0 ? 'up' : 'down'}">${eur(gainOf(c), true)}</small>` : ''}</div>
      </li>`).join('')}</ul></div>`;
    return;
  }
  const pages = [];
  for (let i = 0; i < items.length; i += 9) pages.push(items.slice(i, i + 9));
  binder.innerHTML = pages.map((page, p) => `
    <div class="binder-page">
      ${pages.length > 1 ? `<p>Page ${p + 1} sur ${pages.length}</p>` : ''}
      <div class="pockets">${page.map((c) => `
        <button class="pocket ${selection.uids.has(c.uid) ? 'selected' : ''}" data-uid="${c.uid}" aria-label="${esc(c.name)}" ${selection.on ? `aria-pressed="${selection.uids.has(c.uid)}"` : ''}>
          ${cardEl(c, { holo: unitEur(c) >= HOLO_FROM })}
          ${c.qty > 1 ? `<span class="qty">×${c.qty}</span>` : c.tags?.length ? `<span class="qty tagged">${esc(c.tags[0])}${c.tags.length > 1 ? ` +${c.tags.length - 1}` : ''}</span>` : ''}
          ${unitEur(c) ? `<span class="tag">${eur(lineEur(c))}</span>` : ''}
        </button>`).join('')}</div>
    </div>`).join('');
}

// ---------- Collections : progression par extension ----------
const setUI = { open: null, filter: 'all', sort: 'progress' };
const catalogCache = new WeakMap(); // index → { byRef, bySet }
function catalogOf(idx) {
  if (!idx) return null;
  let c = catalogCache.get(idx);
  if (!c) {
    const byRef = new Map(), bySet = new Map();
    for (const r of idx.cards) {
      byRef.set(r[0], r);
      if (!bySet.has(r[2])) bySet.set(r[2], []);
      bySet.get(r[2]).push(r);
    }
    c = { byRef, bySet };
    catalogCache.set(idx, c);
  }
  return c;
}
const firstNum = (n) => parseInt(String(n ?? '').match(/\d+/)?.[0] ?? '0', 10);
const rowPrice = (key, r) => rowEur(key, r[5]);

async function buildSets() {
  const mine = owned();
  const sources = [...new Set(mine.map((c) => c.source))].filter((sKey) => SOURCES[sKey] && !SOURCES[sKey].sealed);
  await Promise.all(sources.map((sKey) => loadIndex(sKey).catch(() => null)));
  const groups = new Map();
  for (const c of mine) {
    if (isSealed(c)) continue; // les collections ne concernent que les cartes
    const cat = catalogOf(idxLoaded[c.source]);
    const row = cat?.byRef.get(c.refId);
    const name = row ? row[2] : (c.set || 'Sans extension');
    const key = `${c.source}|${name}`;
    if (!groups.has(key)) groups.set(key, { key, source: c.source, name, game: c.game || 'Autre', lang: c.lang, cards: [], catalog: cat?.bySet.get(name) ?? null });
    groups.get(key).cards.push(c);
  }
  return [...groups.values()].map((g) => {
    const ownedRefs = new Set(g.cards.map((c) => c.refId));
    const have = g.catalog ? g.catalog.filter((r) => ownedRefs.has(r[0])).length : g.cards.length;
    const total = g.catalog?.length ?? null;
    const value = g.cards.reduce((sum, c) => sum + lineEur(c), 0);
    const missingValue = g.catalog ? g.catalog.filter((r) => !ownedRefs.has(r[0])).reduce((sum, r) => sum + rowPrice(g.source, r), 0) : 0;
    const official = g.source === 'pokemon-cs' ? csSetOf(g.name)?.[2] ?? null : null;
    return { ...g, have, total, official, pct: total ? have / total : null, value, missingValue, last: Math.max(...g.cards.map((c) => c.addedAt || 0)) };
  });
}

async function renderSets() {
  track();
  const binder = $('#binder');
  binder.classList.remove('list');
  $('#layout-toggle').classList.add('hidden');
  const sortSel = $('#sort');
  if (sortSel.dataset.mode !== 'sets') {
    sortSel.dataset.mode = 'sets';
    sortSel.innerHTML = '<option value="progress">Les plus complètes</option><option value="recent">Ajout récent</option><option value="value">Les plus chères</option><option value="name">Nom</option>';
    sortSel.value = setUI.sort;
  }
  if (!owned().length) { binder.innerHTML = '<p class="empty">Ajoute des cartes pour voir tes collections se remplir.</p>'; return; }
  if (!binder.querySelector('.set-row, .set-head')) binder.innerHTML = '<p class="hint">Calcul des collections…</p>';
  const [sets, covers] = await Promise.all([buildSets(), loadCovers()]);
  if (prefs.binderMode !== 'sets') return;
  const games = ['Tous', ...GAMES.filter((g) => sets.some((x) => x.game === g))];
  if (!games.includes(gameFilter)) gameFilter = 'Tous';
  $('#filters').innerHTML = games.map((g) => `<button data-g="${esc(g)}" class="${g === gameFilter ? 'on' : ''}">${esc(g)}</button>`).join('');
  if (setUI.open) {
    const set = sets.find((x) => x.key === setUI.open);
    if (set) { setTheme(set.game); setFocus(true); return renderSetDetail(set, coverOf(covers, set)); }
    setUI.open = null;
  }
  setTheme(gameFilter === 'Tous' ? null : gameFilter);
  setFocus(false);
  const q = norm($('#filter-text').value).split(/\s+/).filter(Boolean);
  const list = sets.filter((x) => (gameFilter === 'Tous' || x.game === gameFilter) && q.every((t) => norm(`${x.name} ${x.lang}`).includes(t)));
  setUI.sort = sortSel.value || 'progress';
  const by = {
    progress: (a, b) => (b.pct ?? -1) - (a.pct ?? -1) || b.have - a.have,
    recent: (a, b) => b.last - a.last,
    value: (a, b) => b.value - a.value,
    name: (a, b) => a.name.localeCompare(b.name),
  }[setUI.sort];
  list.sort(by);
  // bandeau du jeu choisi
  let banner = '';
  if (gameFilter !== 'Tous') {
    const mine = sets.filter((x) => x.game === gameFilter);
    const cards = mine.reduce((a, x) => a + x.cards.reduce((n, c) => n + (c.qty || 1), 0), 0);
    const value = mine.reduce((a, x) => a + x.value, 0);
    const complete = mine.filter((x) => x.total && x.have >= x.total).length;
    banner = `<div class="game-banner"><div class="gb-top"><span class="gb-name">${esc(gameFilter)}</span><span>${mine.length} collection${mine.length > 1 ? 's' : ''}</span></div>
      <div class="gb-stats"><div><b>${cards.toLocaleString('fr-FR')}</b><small>carte${cards > 1 ? 's' : ''}</small></div><div><b>${eur(value)}</b><small>valeur</small></div><div><b>${complete}</b><small>complète${complete > 1 ? 's' : ''}</small></div></div></div>`;
  }
  binder.innerHTML = banner + (list.length ? list.map((x) => {
    const done = x.total && x.have >= x.total;
    return `<button class="set-row" data-set="${esc(x.key)}">
      ${coverThumb(coverOf(covers, x), x)}
      <span class="meta"><span class="name">${esc(x.name)}</span>
        <span class="sub">${esc(SOURCES[x.source]?.label ?? x.game)}${x.total ? ` · ${x.have} / ${x.total}` : ` · ${x.have} carte${x.have > 1 ? 's' : ''}${x.official ? ` sur ${x.official}` : ''}`}</span>
        ${x.total ? `<span class="progress ${done ? 'done' : ''}"><i style="width:${Math.max(2, Math.round(x.pct * 100))}%"></i></span>` : ''}</span>
      <span class="amt">${eur(x.value)}${x.total ? `<small>${done ? 'complète' : `${Math.round(x.pct * 100)} %`}</small>` : ''}</span>
    </button>`;
  }).join('') : '<p class="empty">Aucune collection ne correspond.</p>');
}

// ---------- Thème par jeu et couvertures d'extension ----------
const THEME_SLUG = { 'Pokémon': 'pokemon', Gundam: 'gundam', 'Dragon Ball': 'db', 'One Piece': 'op' };
// une collection ouverte : la couverture prend le haut de l'écran, l'en-tête du classeur se cache
const setFocus = (on) => $('#view-binder').classList.toggle('set-open', !!on);
function setTheme(game) {
  const t = THEME_SLUG[game];
  if (t) document.body.dataset.theme = t; else delete document.body.dataset.theme;
}
let coversP = null;
const loadCovers = () => (coversP ??= fetch('data/covers.json').then((r) => (r.ok ? r.json() : {})).catch(() => { coversP = null; return {}; }));
const tcgBig = (id) => `https://tcgplayer-cdn.tcgplayer.com/product/${id}_in_1000x1000.jpg`;
// couverture d'une extension : logo TCGdex, sinon image du booster, sinon tes plus belles cartes
function coverOf(covers, x) {
  let cv = covers?.[`${x.source}|${x.name}`] ?? {};
  // chinois simplifié : la couverture de l'extension japonaise d'où viennent les illustrations (cartes équivalentes)
  if (!cv.logo && !cv.pack) {
    const votes = new Map();
    for (const c of x.cards) if (c.est?.key === 'pokemon-jp' && c.est.set) votes.set(c.est.set, (votes.get(c.est.set) ?? 0) + 1);
    const best = [...votes].sort((a, b) => b[1] - a[1])[0];
    if (best && covers?.[`pokemon-jp|${best[0]}`]) cv = covers[`pokemon-jp|${best[0]}`];
  }
  const top = [...x.cards].sort((a, b) => unitEur(b) - unitEur(a)).filter((c) => c.img).slice(0, 3);
  const [c1, c2, c3] = cv.c ?? [];
  const style = c1 ? `--c1:${c1};--c2:${c2 ?? c1};--c3:${c3 ?? c2 ?? c1}` : '';
  if (cv.logo) return { kind: 'logo', logo: `${cv.logo}.webp`, symbol: cv.symbol ? `${cv.symbol}.webp` : '', style, top };
  if (cv.pack) return { kind: 'pack', pack: tcgImg(cv.pack), packBig: tcgBig(cv.pack), box: cv.box ?? null, style, top };
  return { kind: 'cards', style, top };
}
const setCode = (x) => {
  const r = x.catalog?.[0];
  const code = (r?.[8] || '').toString();
  if (code && code.length <= 8) return code;
  const m = String(x.name).match(/^([A-Z]{1,5}[-\d.]*[A-Z]?\d*[a-z]?)\s*[:\s]/);
  return m ? m[1] : '';
};
// photo de produit TCGplayer (fond blanc) : on n'affiche que le cadre du paquet, mesuré au build
function packHTML(src, box, cls, fallback = '') {
  const onerr = fallback ? ` onerror="this.onerror=null;this.src='${esc(fallback)}'"` : '';
  if (!box) return `<img class="${cls}" src="${esc(src)}" alt="" loading="lazy"${onerr}>`;
  const [x, y, w, h, ar] = box;
  const f = (n) => n.toFixed(2);
  return `<span class="crop ${cls}" style="aspect-ratio:${ar}"><img src="${esc(src)}" alt="" loading="lazy" style="width:${f(100 / w)}%;height:${f(100 / h)}%;left:${f((-x / w) * 100)}%;top:${f((-y / h) * 100)}%"${onerr}></span>`;
}
function coverThumb(cv, x) {
  if (cv.kind === 'logo') return `<span class="cover-thumb" style="${cv.style}"><img src="${esc(cv.logo)}" alt="" loading="lazy" onerror="this.remove()"></span>`;
  if (cv.kind === 'pack') return `<span class="cover-thumb pack" style="${cv.style}">${cv.box ? '' : `<img class="blur" src="${esc(cv.pack)}" alt="" loading="lazy">`}${packHTML(cv.pack, cv.box, 'pack-img')}</span>`;
  const code = setCode(x);
  return `<span class="cover-thumb cards" style="${cv.style}">${cv.top.map((c) => `<img src="${esc(c.img)}" alt="" loading="lazy">`).join('')}${!cv.top.length && code ? `<b>${esc(code)}</b>` : ''}</span>`;
}

function renderSold() {
  const binder = $('#binder');
  binder.classList.remove('list');
  $('#layout-toggle').classList.add('hidden');
  const sortSel = $('#sort');
  if (sortSel.dataset.mode !== 'sold') {
    sortSel.dataset.mode = 'sold';
    sortSel.innerHTML = '<option value="recent">Vente récente</option><option value="profit">Meilleur bénéfice</option><option value="net">Prix de vente</option><option value="name">Nom</option>';
  }
  const all = solds();
  const games = ['Tous', ...GAMES.filter((g) => all.some((c) => (c.game || 'Autre') === g))];
  if (!games.includes(gameFilter)) gameFilter = 'Tous';
  $('#filters').innerHTML = games.length > 2 ? games.map((g) => `<button data-g="${esc(g)}" class="${g === gameFilter ? 'on' : ''}">${esc(g)}</button>`).join('') : '';
  if (!all.length) {
    binder.innerHTML = '<p class="empty">Aucune vente pour l’instant. Dans la fiche d’une carte du classeur, le bouton « Vendre » l’enregistre ici avec ton bénéfice.</p>';
    return;
  }
  const q = norm($('#filter-text').value).split(/\s+/).filter(Boolean);
  const items = all.filter((c) => (gameFilter === 'Tous' || (c.game || 'Autre') === gameFilter)
    && q.every((t) => norm(`${c.name} ${c.set} ${c.number} ${c.sale?.where ?? ''}`).includes(t)));
  const by = {
    recent: (a, b) => b.sale.date - a.sale.date,
    profit: (a, b) => (saleProfit(b) ?? -1e9) - (saleProfit(a) ?? -1e9),
    net: (a, b) => saleNet(b) - saleNet(a),
    name: (a, b) => a.name.localeCompare(b.name),
  }[sortSel.value] ?? ((a, b) => b.sale.date - a.sale.date);
  items.sort(by);
  const sum = salesSummary();
  binder.innerHTML = `
    <div class="set-stats sold-stats">
      <div><span>${sum.n}</span><small>vendue${sum.n > 1 ? 's' : ''}</small></div>
      <div><span>${eur(sum.net)}</span><small>encaissé</small></div>
      <div><span class="${sum.profit >= 0 ? 'up' : 'down'}">${sum.known ? eur(sum.profit, true) : '—'}</span><small>bénéfice réalisé</small></div>
    </div>
    <div class="binder-page"><ul class="rows">${items.map((c) => {
      const p = saleProfit(c);
      return `<li data-uid="${c.uid}">
        ${c.img ? `<img class="thumb" src="${esc(c.img)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
        <div class="meta"><div class="name">${esc(c.name)}${c.qty > 1 ? ` <span class="hint">×${c.qty}</span>` : ''}</div>
        <div class="sub">${fmtDate(c.sale.date)}${c.sale.where ? ` · ${esc(c.sale.where)}` : ''}${isGraded(c) ? ` · <b class="grade-chip">${esc(gradeText(c))}</b>` : ''}</div></div>
        <div class="amt">${eur(saleNet(c))}${p != null ? `<small class="${p >= 0 ? 'up' : 'down'}">${eur(p, true)}</small>` : ''}</div>
      </li>`;
    }).join('') || '<li class="empty">Aucune vente ne correspond.</li>'}</ul></div>`;
}

function renderSetDetail(set, cv = { kind: 'cards', style: '', top: [] }) {
  const binder = $('#binder');
  const ownedBy = new Map(set.cards.map((c) => [c.refId, c]));
  const wished = new Set(wishes().filter((c) => c.source === set.source).map((c) => c.refId));
  let rows = set.catalog ? [...set.catalog].sort((a, b) => firstNum(a[3]) - firstNum(b[3]) || String(a[3]).localeCompare(String(b[3]))) : null;
  const missing = rows ? rows.filter((r) => !ownedBy.has(r[0])).length : 0;
  if (rows && setUI.filter === 'owned') rows = rows.filter((r) => ownedBy.has(r[0]));
  if (rows && setUI.filter === 'missing') rows = rows.filter((r) => !ownedBy.has(r[0]));
  // les 10 cartes les plus chères de l'extension (la cote suit la rareté : secrètes, illustrations spéciales…)
  if (rows && setUI.filter === 'top') rows = rows.filter((r) => rowPrice(set.source, r) > 0).sort((a, b) => rowPrice(set.source, b) - rowPrice(set.source, a)).slice(0, 10);
  const done = set.total && set.have >= set.total;
  const pocketOwned = (c) => `<button class="pocket" data-uid="${c.uid}" aria-label="${esc(c.name)}">
      ${cardEl(c, { holo: unitEur(c) >= HOLO_FROM })}${c.qty > 1 ? `<span class="qty">×${c.qty}</span>` : ''}${unitEur(c) ? `<span class="tag">${eur(lineEur(c))}</span>` : ''}</button>`;
  const grid = rows
    ? rows.map((r, i) => {
      const c = ownedBy.get(r[0]);
      if (c) return pocketOwned(c);
      const row = rowFromIndex(set.source, r);
      return `<button class="pocket missing" data-row="${i}" aria-label="${esc(r[1])}, manquante">
        ${cardEl({ name: r[1], img: row.img })}<span class="num">${esc(String(r[3]).split('/')[0])}</span>
        ${wished.has(r[0]) ? '<span class="wishmark">wishlist</span>' : '<span class="plus">+</span>'}${rowPrice(set.source, r) ? `<span class="tag">${eur(rowPrice(set.source, r))}</span>` : ''}</button>`;
    }).join('')
    : set.cards.map(pocketOwned).join('');
  // couverture
  const code = setCode(set);
  const hero = cv.kind === 'logo'
    ? `<img class="cover-logo" src="${esc(cv.logo)}" alt="${esc(set.name)}" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><b class="cover-code" hidden>${esc(code || set.name)}</b>
       <span class="cover-sub">${cv.symbol ? `<img class="cover-symbol" src="${esc(cv.symbol)}" alt="" onerror="this.remove()">` : ''}${esc(SOURCES[set.source]?.label ?? set.game)}</span>`
    : cv.kind === 'pack'
      ? `<div class="cover-row">${packHTML(cv.packBig, cv.box, 'cover-pack', cv.pack)}<span class="cover-side">${code ? `<b class="cover-code">${esc(code)}</b>` : ''}<span class="cover-sub">${esc(SOURCES[set.source]?.label ?? set.game)}</span></span></div>`
      : `<div class="cover-row"><span class="cover-fan">${cv.top.map((c) => `<img src="${esc(c.img)}" alt="">`).join('')}</span><span class="cover-side">${code ? `<b class="cover-code">${esc(code)}</b>` : ''}<span class="cover-sub">${esc(SOURCES[set.source]?.label ?? set.game)}</span></span></div>`;
  // le flou d'une photo sur fond blanc donnerait un voile gris : seulement sans fond blanc détecté
  const blurSrc = cv.kind === 'pack' ? (cv.box ? '' : cv.pack) : cv.kind === 'cards' ? cv.top[0]?.img : '';
  // Pokémon : les numéros au-delà du total officiel (201/165) sont les secrètes
  let sections = null;
  if (rows && setUI.filter === 'all') {
    const den = (r) => Number(String(r[3]).split('/')[1]) || 0;
    const isSecret = (r) => den(r) && firstNum(r[3]) > den(r);
    if (rows.some(isSecret) && rows.some((r) => !isSecret(r))) sections = [['Set de base', rows.filter((r) => !isSecret(r))], ['Secrètes', rows.filter(isSecret)]];
  }
  const pocketsOf = (list) => list.map((r) => {
    const i = rows.indexOf(r);
    const c = ownedBy.get(r[0]);
    if (c) return pocketOwned(c);
    const row = rowFromIndex(set.source, r);
    return `<button class="pocket missing" data-row="${i}" aria-label="${esc(r[1])}, manquante">
      ${cardEl({ name: r[1], img: row.img })}<span class="num">${esc(String(r[3]).split('/')[0])}</span>
      ${wished.has(r[0]) ? '<span class="wishmark">wishlist</span>' : '<span class="plus">+</span>'}${rowPrice(set.source, r) ? `<span class="tag">${eur(rowPrice(set.source, r))}</span>` : ''}</button>`;
  }).join('');
  const topList = () => {
    const have = rows.filter((r) => ownedBy.has(r[0]));
    const total = rows.reduce((a, r) => a + rowPrice(set.source, r), 0);
    const lack = rows.filter((r) => !ownedBy.has(r[0])).reduce((a, r) => a + rowPrice(set.source, r), 0);
    return `<p class="hint top-sum">Tu en as <b>${have.length} sur ${rows.length}</b>${lack ? ` · il t’en manque pour ${eur(lack)}` : ' · tu les as toutes'} · ensemble ${eur(total)}</p>
      <ol class="top-list">${rows.map((r, i) => {
        const c = ownedBy.get(r[0]);
        const img = c?.img || rowFromIndex(set.source, r).img;
        const rar = r[4] || '';
        return `<li><button class="top-item ${c ? 'owned' : ''}" ${c ? `data-uid="${c.uid}"` : `data-row="${i}"`} aria-label="${esc(r[1])}, ${c ? 'possédée' : 'manquante'}">
          <span class="top-rank">${i + 1}</span>
          ${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : '<span class="top-noimg"></span>'}
          <span class="top-meta"><span class="top-name">${esc(r[1])}</span><span class="top-sub">${esc(String(r[3]))}${rar ? ` · ${esc(rar)}` : ''}</span>
            <span class="top-state">${c ? '✓ dans ton classeur' : wished.has(r[0]) ? 'dans ta wishlist' : 'manquante'}</span></span>
          <span class="top-price">${eur(rowPrice(set.source, r))}</span></button></li>`;
      }).join('')}</ol>`;
  };
  const body = setUI.filter === 'top' && rows ? (rows.length ? topList() : '<p class="empty">Pas de cote pour les cartes de cette extension.</p>') : sections
    ? sections.map(([title, list]) => `<div class="sec-head"><span>${title}</span><span>${list.filter((r) => ownedBy.has(r[0])).length} / ${list.length}</span></div>
        <div class="binder-page"><div class="pockets">${pocketsOf(list)}</div></div>`).join('')
    : `<div class="binder-page"><div class="pockets">${grid || '<p class="empty">Rien à afficher.</p>'}</div></div>`;
  const pct = set.total ? Math.round(set.pct * 100) : null;
  binder.innerHTML = `
    <div class="set-cover kind-${cv.kind}" style="${cv.style}">
      ${blurSrc ? `<img class="cover-blur" src="${esc(blurSrc)}" alt="">` : ''}
      <button class="back-link cover-back" data-back="1">← Collections</button>
      <div class="cover-main">${hero}</div>
    </div>
    <h2 class="set-title">${esc(set.name)}</h2>
    <div class="set-progress">
      ${pct != null ? `<div class="ring ${done ? 'done' : ''}" style="--p:${pct}"><span>${pct} %</span></div>` : ''}
      <div class="sp-stats">
        <div><b>${set.total ? `${set.have} / ${set.total}` : set.have}</b><small>${set.total ? 'cartes' : `carte${set.have > 1 ? 's' : ''}${set.official ? ` sur ${set.official}` : ''}`}</small></div>
        <div><b>${eur(set.value)}</b><small>valeur</small></div>
        ${set.total ? `<div><b>${missing}</b><small>manquante${missing > 1 ? 's' : ''}</small></div>
        <div><b>${set.missingValue ? `≈ ${eur(set.missingValue)}` : '—'}</b><small>pour compléter</small></div>` : ''}
      </div>
    </div>
    ${set.catalog ? `<div class="chips" id="set-filter">
      <button data-f="all" class="${setUI.filter === 'all' ? 'on' : ''}">Toutes</button>
      <button data-f="owned" class="${setUI.filter === 'owned' ? 'on' : ''}">Possédées</button>
      <button data-f="missing" class="${setUI.filter === 'missing' ? 'on' : ''}">Manquantes</button>
      <button data-f="top" class="${setUI.filter === 'top' ? 'on' : ''}">Top 10</button></div>` : '<p class="hint">Pas de liste officielle pour cette extension : seules tes cartes sont affichées.</p>'}
    ${body}`;
  binder._setRows = rows;
  binder._set = set;
}


// ---------- Classeurs modèles : Pokédex, Légendaires, Master Set, vitrine ----------
let binders = (await load('binders')) ?? [];
const liveBinders = () => binders.filter((b) => !b.deleted);
const saveBinders = () => save('binders', binders).then(() => sync?.schedule());
let dexP = null;
const loadDex = () => (dexP ??= fetch('pokedex.json').then((r) => r.json()).then(makeDex).catch((e) => { dexP = null; throw e; }));
const speciesCache = new Map();
const speciesOfName = (dex, name) => {
  let ids = speciesCache.get(name);
  if (!ids) { ids = dex.speciesOf(name); speciesCache.set(name, ids); }
  return ids;
};
const sprite = (id) => `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/${id}.png`;
const dexNo = (id) => `#${String(id).padStart(3, '0')}`;
const TEMPLATES = {
  dex: { label: 'Pokédex', desc: 'Une pochette par Pokémon, dans l’ordre du Pokédex. Tout le Pokédex ou une seule génération.' },
  legend: { label: 'Légendaires et Fabuleux', desc: 'Les 94 Pokémon légendaires et fabuleux, du n°144 au n°1025.' },
  master: { label: 'Master Set d’un Pokémon', desc: 'Toutes les cartes d’un Pokémon dans un catalogue : Dracaufeu, Pikachu, Évoli…' },
  free: { label: 'Vitrine', desc: 'Pages libres : tu ranges les cartes de ton choix, dans l’ordre que tu veux.' },
};
const BINDER_COLORS = ['#d9534f', '#e8a33d', '#3fa37c', '#3f7fd9', '#7d62e8', '#3a3650'];
const MASTER_SOURCES = ['pokemon-fr', 'pokemon-en', 'pokemon-jp', 'pokemon-cn'];
const binderUI = { open: null, filter: 'all' };

function binderSubtitle(b, dex) {
  if (b.kind === 'dex') return `${b.gen ? `Génération ${b.gen} · ${GEN_LABELS[b.gen - 1]}` : 'Pokédex national'}${b.lang && b.lang !== 'all' ? ` · cartes ${b.lang}` : ''}`;
  if (b.kind === 'legend') return `Légendaires et Fabuleux${b.lang && b.lang !== 'all' ? ` · cartes ${b.lang}` : ''}`;
  if (b.kind === 'master') return `Master Set · ${SOURCES[b.source]?.label ?? ''}`;
  return 'Vitrine';
}

// Pochettes d'un classeur : { key, card (possédée) | null, species, row, cands, gen }
async function binderSlots(b) {
  if (b.kind === 'free') {
    const byUid = new Map(owned().map((c) => [c.uid, c]));
    return (b.slots ?? []).map((u, i) => ({ key: `f${i}`, index: i, card: (u && byUid.get(u)) || null }));
  }
  const dex = await loadDex();
  if (b.kind === 'master') {
    const idx = await loadIndex(b.source);
    const mine = new Map(owned().filter((c) => c.source === b.source).map((c) => [c.refId, c]));
    return idx.cards
      .filter((r) => speciesOfName(dex, `${r[1]} ${r[6] ?? ''}`).includes(b.species))
      .map((r, i) => ({ key: `r${r[0]}`, row: r, card: mine.get(r[0]) ?? null, index: i }));
  }
  const list = dex.species.filter((s) => (b.kind === 'legend' ? s.flag > 0 : !b.gen || s.gen === b.gen));
  const want = new Set(list.map((s) => s.id));
  const bySpecies = new Map();
  for (const c of owned()) {
    if (isSealed(c) || (c.game && c.game !== 'Pokémon')) continue;
    if (b.lang && b.lang !== 'all' && c.lang !== b.lang) continue;
    const id = speciesOfName(dex, c.name)[0];
    if (!want.has(id)) continue;
    if (!bySpecies.has(id)) bySpecies.set(id, []);
    bySpecies.get(id).push(c);
  }
  return list.map((s, i) => {
    const cands = (bySpecies.get(s.id) ?? []).sort((x, y) => unitEur(y) - unitEur(x));
    const picked = b.picks?.[s.id] && cands.find((c) => c.uid === b.picks[s.id]);
    return { key: `s${s.id}`, species: s, cands, card: picked || cands[0] || null, index: i, gen: s.gen };
  });
}

function binderStats(b, slots) {
  if (b.kind === 'free') {
    const filled = slots.filter((s) => s.card);
    return { have: filled.length, total: null, value: filled.reduce((a, s) => a + unitEur(s.card), 0), pct: null };
  }
  const have = slots.filter((s) => s.card).length;
  const value = slots.reduce((a, s) => a + (s.card ? unitEur(s.card) : 0), 0);
  return { have, total: slots.length, value, pct: slots.length ? have / slots.length : 0 };
}

async function renderBinders() {
  track();
  const box = $('#binder');
  box.classList.remove('list');
  $('#layout-toggle').classList.add('hidden');
  $('#filters').innerHTML = '';
  if (binderUI.open) {
    const b = liveBinders().find((x) => x.id === binderUI.open);
    if (b) return renderBinderDetail(b);
    binderUI.open = null;
  }
  const list = liveBinders().sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const newBtn = `<button class="page-cta new-binder" data-newbinder="1"><span class="nb-plus" aria-hidden="true">+</span><span><strong>Nouveau classeur</strong><small>Pokédex, Légendaires, Master Set ou vitrine libre</small></span></button>`;
  if (!list.length) {
    box.innerHTML = `${newBtn}<p class="empty">Un classeur modèle a déjà ses pochettes prévues : tu vois d’un coup d’œil ce que tu as et ce qui manque. Les cartes de ton classeur s’y rangent toutes seules.</p>`;
    return;
  }
  if (!box.querySelector('.bdr-row')) box.innerHTML = `${newBtn}<p class="hint">Calcul des classeurs…</p>`;
  let rows;
  try {
    rows = await Promise.all(list.map(async (b) => {
      const slots = await binderSlots(b).catch(() => []);
      return { b, slots, st: binderStats(b, slots) };
    }));
  } catch (e) { box.innerHTML = `${newBtn}<p class="empty">${esc(e.message)}</p>`; return; }
  if (prefs.binderMode !== 'binders' || binderUI.open) return;
  box.innerHTML = newBtn + rows.map(({ b, slots, st }) => {
    const top = slots.filter((s) => s.card).sort((x, y) => unitEur(y.card) - unitEur(x.card)).slice(0, 3).map((s) => s.card);
    const done = st.total && st.have >= st.total;
    return `<button class="bdr-row" data-binder="${esc(b.id)}" style="--cover:${esc(b.color || BINDER_COLORS[3])}">
      <span class="bdr-cover"><span class="thumbs">${top.map((c) => (c.img ? `<img src="${esc(c.img)}" alt="" loading="lazy">` : '<span></span>')).join('')}</span></span>
      <span class="meta"><span class="name">${esc(b.name)}</span>
        <span class="sub">${esc(binderSubtitle(b))} · ${st.total ? `${st.have} / ${st.total}` : `${st.have} carte${st.have > 1 ? 's' : ''}`}</span>
        ${st.total ? `<span class="progress ${done ? 'done' : ''}"><i style="width:${Math.max(2, Math.round(st.pct * 100))}%"></i></span>` : ''}</span>
      <span class="amt">${eur(st.value)}${st.total ? `<small>${done ? 'complet' : `${Math.round(st.pct * 100)} %`}</small>` : ''}</span>
    </button>`;
  }).join('');
}

function pocketHTML(b, s, dex) {
  const c = s.card;
  if (c) {
    const more = s.cands?.length > 1 ? `<span class="qty">${s.cands.length} cartes</span>` : c.qty > 1 ? `<span class="qty">×${c.qty}</span>` : '';
    return `<button class="pocket" data-slot="${s.index}" aria-label="${esc(c.name)}">
      ${cardEl(c, { holo: unitEur(c) >= HOLO_FROM })}${more}${unitEur(c) ? `<span class="tag">${eur(unitEur(c))}</span>` : ''}</button>`;
  }
  if (s.species) {
    const name = dex.label(s.species, b.lang === 'all' ? 'FR' : b.lang);
    return `<button class="pocket missing ghost" data-slot="${s.index}" aria-label="${esc(name)}, manquant">
      <div class="tcg"><img class="sprite" src="${sprite(s.species.id)}" alt="" loading="lazy" onerror="this.remove()"></div>
      <span class="gnum">${dexNo(s.species.id)}</span><span class="gname">${esc(name)}</span></button>`;
  }
  if (s.row) {
    const row = rowFromIndex(b.source, s.row);
    const price = rowPrice(b.source, s.row);
    return `<button class="pocket missing" data-slot="${s.index}" aria-label="${esc(s.row[1])}, manquante">
      ${cardEl({ name: s.row[1], img: row.img })}<span class="num">${esc(String(s.row[3]).split('/')[0])}</span>
      <span class="plus">+</span>${price ? `<span class="tag">${eur(price)}</span>` : ''}</button>`;
  }
  return `<button class="pocket empty-slot" data-slot="${s.index}" aria-label="Pochette vide"><div class="tcg"></div><span class="plus">+</span></button>`;
}

async function renderBinderDetail(b) {
  const box = $('#binder');
  const [cols, rowsN] = GRIDS[b.grid] ?? GRIDS['3×3'];
  const per = cols * rowsN;
  let slots, dex;
  try { [slots, dex] = await Promise.all([binderSlots(b), b.kind === 'free' ? null : loadDex()]); } catch (e) { box.innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
  if (b.kind === 'free') {
    // toujours une page vide au bout pour ranger la suivante
    const filled = slots.reduce((m, s, i) => (s.card ? i + 1 : m), 0);
    const len = Math.max(per, Math.ceil((filled + 1) / per) * per);
    while (slots.length < len) slots.push({ key: `f${slots.length}`, index: slots.length, card: null });
    slots.length = len;
  }
  box._slots = slots; box._b = b;
  const st = binderStats(b, slots);
  const q = norm($('#filter-text').value).split(/\s+/).filter(Boolean);
  const label = (s) => (s.card ? s.card.name : s.species ? `${s.species.fr} ${s.species.en} ${s.species.id}` : s.row ? `${s.row[1]} ${s.row[2]}` : '');
  let shown = slots;
  if (binderUI.filter === 'owned') shown = shown.filter((s) => s.card);
  if (binderUI.filter === 'missing') shown = shown.filter((s) => !s.card);
  if (q.length) shown = shown.filter((s) => q.every((t) => norm(label(s)).includes(t)));
  const flat = shown !== slots;

  // pages : à plat si filtré ; sinon par page du classeur (une nouvelle page à chaque génération pour le Pokédex complet)
  let pagesHTML = '';
  if (flat) {
    pagesHTML = `<div class="binder-page"><div class="pockets" style="--cols:${cols}">${shown.map((s) => pocketHTML(b, s, dex)).join('') || '<p class="empty">Rien à afficher.</p>'}</div></div>`;
  } else {
    const groups = [];
    if (b.kind === 'dex' && !b.gen) {
      for (const s of slots) {
        if (!groups.length || groups.at(-1).gen !== s.gen) groups.push({ gen: s.gen, items: [] });
        groups.at(-1).items.push(s);
      }
    } else groups.push({ items: slots });
    let n = 0;
    const total = groups.reduce((a, g) => a + Math.ceil(g.items.length / per), 0);
    for (const g of groups) {
      if (g.gen) {
        const have = g.items.filter((s) => s.card).length;
        pagesHTML += `<h3 class="gen-head" id="gen-${g.gen}">Génération ${g.gen} · ${GEN_LABELS[g.gen - 1]} <small>${have} / ${g.items.length}</small></h3>`;
      }
      for (let i = 0; i < g.items.length; i += per) {
        n++;
        pagesHTML += `<div class="binder-page">${total > 1 ? `<p>Page ${n} sur ${total}</p>` : ''}
          <div class="pockets" style="--cols:${cols}">${g.items.slice(i, i + per).map((s) => pocketHTML(b, s, dex)).join('')}</div></div>`;
      }
    }
  }
  const done = st.total && st.have >= st.total;
  const missVal = b.kind === 'master' ? slots.filter((s) => !s.card).reduce((a, s) => a + rowPrice(b.source, s.row), 0) : 0;
  box.innerHTML = `
    <div class="set-head bdr-head" style="--cover:${esc(b.color || BINDER_COLORS[3])}">
      <div class="bdr-top"><button class="back-link" data-bback="1">← Classeurs</button><span><button class="back-link" data-bshare="1">Partager</button><button class="back-link" data-bedit="1">Modifier</button></span></div>
      <h2>${esc(b.name)}</h2>
      <span class="hint">${esc(binderSubtitle(b))} · pages ${esc(b.grid || '3×3')}</span>
      ${st.total ? `<div class="progress ${done ? 'done' : ''}"><i style="width:${Math.max(2, Math.round(st.pct * 100))}%"></i></div>` : ''}
    </div>
    <div class="set-stats">
      <div><span>${st.total ? `${st.have} / ${st.total}` : st.have}</span><small>${st.total ? (done ? 'complet' : `${Math.round(st.pct * 100)} % rempli`) : `carte${st.have > 1 ? 's' : ''} rangée${st.have > 1 ? 's' : ''}`}</small></div>
      <div><span>${eur(st.value)}</span><small>valeur</small></div>
      <div><span>${st.total ? st.total - st.have : Math.ceil(slots.length / per)}</span><small>${st.total ? (missVal ? `manquantes ≈ ${eur(missVal)}` : 'manquants') : `page${slots.length > per ? 's' : ''}`}</small></div>
    </div>
    ${b.kind !== 'free' ? `<div class="chips" id="bdr-filter">
      <button data-bf="all" class="${binderUI.filter === 'all' ? 'on' : ''}">Tout</button>
      <button data-bf="owned" class="${binderUI.filter === 'owned' ? 'on' : ''}">Rangés</button>
      <button data-bf="missing" class="${binderUI.filter === 'missing' ? 'on' : ''}">Manquants</button></div>` : '<p class="hint">Touche une pochette vide pour y ranger une carte.</p>'}
    ${b.kind === 'dex' && !b.gen && !flat ? `<div class="chips gen-jump">${GEN_LABELS.map((g, i) => `<button data-gen="${i + 1}">${i + 1}</button>`).join('')}</div>` : ''}
    ${pagesHTML}`;
}


// --- Partager un classeur en image (page au choix) ---
function binderPages(b, slots, per) {
  const groups = [];
  if (b.kind === 'dex' && !b.gen) {
    for (const s of slots) {
      if (!groups.length || groups.at(-1).gen !== s.gen) groups.push({ gen: s.gen, items: [] });
      groups.at(-1).items.push(s);
    }
  } else groups.push({ items: slots });
  const pages = [];
  for (const g of groups) for (let i = 0; i < g.items.length; i += per) pages.push({ gen: g.gen, items: g.items.slice(i, i + per) });
  return pages;
}
// images partagées : la plus grande taille, sinon la vignette
const loadSharp = async (src) => (src && biggest(src) !== src && await loadImg(biggest(src))) || loadImg(src);
const imgCache = new Map();
function loadImg(src) {
  if (!src) return Promise.resolve(null);
  if (!imgCache.has(src)) {
    imgCache.set(src, new Promise((res) => {
      const im = new Image();
      if (!src.startsWith('data:') && !src.startsWith('blob:')) im.crossOrigin = 'anonymous';
      im.onload = () => res(im);
      im.onerror = () => res(null); // pas d'en-tête CORS : la carte sera dessinée sans image
      im.src = src;
    }));
  }
  return imgCache.get(src);
}
function wrapText(ctx, text, x, y, maxW, lineH, maxLines) {
  const words = String(text).split(/\s+/);
  let line = '', n = 0;
  for (let i = 0; i < words.length; i++) {
    const t = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(t).width > maxW && line) {
      if (++n >= maxLines) { ctx.fillText(`${line}…`, x, y); return; }
      ctx.fillText(line, x, y); y += lineH; line = words[i];
    } else line = t;
  }
  ctx.fillText(line, x, y);
}
async function drawBinderImage(b, slots, pageIdx) {
  const [cols, rowsN] = GRIDS[b.grid] ?? GRIDS['3×3'];
  const pages = binderPages(b, slots, cols * rowsN);
  const page = pages[pageIdx] ?? pages[0] ?? { items: [] };
  const dex = b.kind === 'free' ? null : await loadDex();
  const st = binderStats(b, slots);
  const W = 1080, H = 1350, F = '"Bricolage Grotesque", system-ui, sans-serif';
  await Promise.all(['800 60px', '600 32px', '500 28px'].map((f) => document.fonts?.load(`${f} "Bricolage Grotesque"`).catch(() => {})));
  const can = document.createElement('canvas'); can.width = W; can.height = H;
  const ctx = can.getContext('2d');
  // fond
  ctx.fillStyle = '#17152a'; ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W / 2, -120, 40, W / 2, -120, 900);
  glow.addColorStop(0, '#2d2858'); glow.addColorStop(1, 'rgba(23,21,42,0)');
  ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);
  const cover = b.color || BINDER_COLORS[3];
  // en-tête : tranche du classeur + titre
  ctx.fillStyle = cover; ctx.beginPath(); ctx.roundRect(60, 64, 16, 150, 8); ctx.fill();
  ctx.fillStyle = '#efeaf8'; ctx.font = `800 60px ${F}`; ctx.textBaseline = 'alphabetic';
  wrapText(ctx, b.name, 104, 122, W - 164, 64, 1);
  ctx.fillStyle = '#9d97b8'; ctx.font = `500 30px ${F}`;
  ctx.fillText(`${binderSubtitle(b)}${pages.length > 1 ? ` · page ${pageIdx + 1} sur ${pages.length}` : ''}`, 104, 170, W - 164);
  // progression
  const barY = 196;
  if (st.total) {
    ctx.fillStyle = '#2b2747'; ctx.beginPath(); ctx.roundRect(104, barY, W - 164, 16, 8); ctx.fill();
    const g = ctx.createLinearGradient(104, 0, W - 60, 0);
    [['0', '#8ee8dc'], ['.4', '#b9a2ff'], ['.68', '#ffbfdc'], ['1', '#ffe6a3']].forEach(([o, c]) => g.addColorStop(Number(o), c));
    ctx.fillStyle = g; ctx.beginPath(); ctx.roundRect(104, barY, Math.max(16, (W - 164) * st.pct), 16, 8); ctx.fill();
  }
  ctx.fillStyle = '#efeaf8'; ctx.font = `600 34px ${F}`;
  ctx.fillText(st.total ? `${st.have} / ${st.total} · ${Math.round(st.pct * 100)} %` : `${st.have} carte${st.have > 1 ? 's' : ''}`, 104, barY + 64);
  ctx.textAlign = 'right'; ctx.fillText(eur(st.value), W - 60, barY + 64); ctx.textAlign = 'left';
  // la page du classeur
  const top = barY + 100, bottom = H - 90, pad = 26, gap = cols > 3 ? 14 : 18;
  const areaW = W - 120 - pad * 2, areaH = bottom - top - pad * 2;
  const cw = Math.min((areaW - gap * (cols - 1)) / cols, ((areaH - gap * (rowsN - 1)) / rowsN) * 63 / 88);
  const ch = cw * 88 / 63;
  const gridW = cols * cw + (cols - 1) * gap, gridH = rowsN * ch + (rowsN - 1) * gap;
  const px = (W - gridW) / 2 - pad, py = top;
  ctx.fillStyle = '#211e38'; ctx.beginPath(); ctx.roundRect(px, py, gridW + pad * 2, gridH + pad * 2, 28); ctx.fill();
  ctx.strokeStyle = 'rgba(239,234,248,.09)'; ctx.lineWidth = 2; ctx.stroke();
  const imgs = await Promise.all(page.items.map((s) => loadSharp(s.card?.img || (s.species ? sprite(s.species.id) : s.row ? rowFromIndex(b.source, s.row).img : ''))));
  for (let i = 0; i < cols * rowsN; i++) {
    const s = page.items[i];
    const x = px + pad + (i % cols) * (cw + gap), y = py + pad + Math.floor(i / cols) * (ch + gap);
    ctx.save();
    ctx.beginPath(); ctx.roundRect(x, y, cw, ch, cw * 0.06); ctx.clip();
    ctx.fillStyle = '#17152a'; ctx.fillRect(x, y, cw, ch);
    const im = imgs[i];
    if (s?.card) {
      if (im) { const k = Math.max(cw / im.width, ch / im.height); ctx.drawImage(im, x + (cw - im.width * k) / 2, y + (ch - im.height * k) / 2, im.width * k, im.height * k); }
      else { ctx.fillStyle = '#2b2747'; ctx.fillRect(x, y, cw, ch); ctx.fillStyle = '#efeaf8'; ctx.font = `600 ${Math.round(cw * 0.1)}px ${F}`; ctx.textAlign = 'center'; wrapText(ctx, s.card.name, x + cw / 2, y + ch / 2, cw * 0.85, cw * 0.12, 3); ctx.textAlign = 'left'; }
    } else if (s?.species) {
      if (im) { ctx.globalAlpha = 0.16; ctx.filter = 'brightness(0) invert(1)'; ctx.imageSmoothingEnabled = false; const sz = cw * 0.8; ctx.drawImage(im, x + (cw - sz) / 2, y + ch * 0.12, sz, sz); ctx.filter = 'none'; ctx.globalAlpha = 1; ctx.imageSmoothingEnabled = true; }
      ctx.textAlign = 'center'; ctx.fillStyle = '#9d97b8';
      ctx.font = `800 ${Math.round(cw * 0.12)}px ${F}`; ctx.fillText(dexNo(s.species.id), x + cw / 2, y + ch * 0.74);
      ctx.font = `500 ${Math.round(cw * 0.09)}px ${F}`; wrapText(ctx, dex.label(s.species, b.lang === 'all' ? 'FR' : b.lang), x + cw / 2, y + ch * 0.86, cw * 0.88, cw * 0.1, 2);
      ctx.textAlign = 'left';
    } else if (s?.row) {
      if (im) { ctx.globalAlpha = 0.25; ctx.filter = 'grayscale(1)'; const k = Math.max(cw / im.width, ch / im.height); ctx.drawImage(im, x + (cw - im.width * k) / 2, y + (ch - im.height * k) / 2, im.width * k, im.height * k); ctx.filter = 'none'; ctx.globalAlpha = 1; }
      ctx.textAlign = 'center'; ctx.fillStyle = '#efeaf8'; ctx.font = `800 ${Math.round(cw * 0.13)}px ${F}`;
      ctx.fillText(String(s.row[3]).split('/')[0], x + cw / 2, y + ch / 2); ctx.textAlign = 'left';
    } else {
      ctx.setLineDash([10, 8]); ctx.strokeStyle = 'rgba(239,234,248,.16)'; ctx.lineWidth = 3; ctx.strokeRect(x + 2, y + 2, cw - 4, ch - 4); ctx.setLineDash([]);
    }
    ctx.restore();
    ctx.strokeStyle = 'rgba(255,255,255,.06)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.roundRect(x, y, cw, ch, cw * 0.06); ctx.stroke();
  }
  // pied
  ctx.fillStyle = '#9d97b8'; ctx.font = `500 26px ${F}`; ctx.textAlign = 'center';
  ctx.fillText(page.gen ? `Génération ${page.gen} · ${GEN_LABELS[page.gen - 1]} · fait avec Classeur` : 'Fait avec Classeur', W / 2, H - 40);
  return new Promise((res) => can.toBlob(res, 'image/png'));
}
async function openBinderShare(b, slots) {
  const [cols, rowsN] = GRIDS[b.grid] ?? GRIDS['3×3'];
  const pages = binderPages(b, slots, cols * rowsN);
  // par défaut : la page la plus remplie
  let cur = pages.reduce((best, p, i) => (p.items.filter((s) => s.card).length > pages[best].items.filter((s) => s.card).length ? i : best), 0);
  let blob = null, url = null;
  const sheet = $('#sheet');
  const draw = async () => {
    $('#share-prev').classList.add('loading');
    $('#share-page').textContent = pages.length > 1 ? `Page ${cur + 1} sur ${pages.length}` : '';
    blob = await drawBinderImage(b, slots, cur);
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(blob);
    $('#share-prev').src = url;
    $('#share-prev').classList.remove('loading');
  };
  $('#sheet-body').innerHTML = `<div class="sheet-inner bdr-share"><div class="grabber"></div>
    <h2>Partager ce classeur</h2>
    <img id="share-prev" class="share-prev loading" alt="Aperçu de l’image partagée">
    ${pages.length > 1 ? `<div class="share-nav"><button class="icon-btn" data-nav="-1" aria-label="Page précédente">‹</button><span id="share-page"></span><button class="icon-btn" data-nav="1" aria-label="Page suivante">›</button></div>` : '<span id="share-page" hidden></span>'}
    <div class="sheet-actions"><button class="btn foil wide" data-act="send">Partager l’image</button></div></div>`;
  sheet.onclick = async (e) => {
    if (e.target === sheet) return sheet.close();
    const n = e.target.closest('[data-nav]');
    if (n) { cur = (cur + Number(n.dataset.nav) + pages.length) % pages.length; return draw(); }
    if (e.target.closest('[data-act=send]') && blob) {
      const name = `${b.name.replace(/[^\p{L}\p{N} _.-]/gu, '').trim() || 'classeur'} - page ${cur + 1}.png`;
      await deliverFile(blob, name);
    }
  };
  sheet.addEventListener('close', () => { if (url) URL.revokeObjectURL(url); }, { once: true });
  sheet.showModal();
  draw();
}

// --- Création / modification ---
let draft = null;
function openBinderForm(existing) {
  draft = existing
    ? { ...existing }
    : { id: uid(), kind: 'dex', gen: 0, lang: 'all', source: 'pokemon-fr', species: null, speciesText: '', grid: '3×3', color: BINDER_COLORS[liveBinders().length % BINDER_COLORS.length], name: '', nameEdited: false, slots: [], picks: {} };
  draft.isNew = !existing;
  loadDex().then(() => renderBinderForm()).catch(() => renderBinderForm());
  renderBinderForm();
  $('#sheet').showModal();
}
async function autoName(d) {
  if (d.nameEdited) return d.name;
  if (d.kind === 'dex') return d.gen ? `Pokédex de ${GEN_LABELS[d.gen - 1]}` : 'Pokédex national';
  if (d.kind === 'legend') return 'Légendaires et Fabuleux';
  if (d.kind === 'master') {
    const s = d.species && (await loadDex()).byId.get(d.species);
    return s ? `Master Set ${s.fr}` : 'Master Set';
  }
  return 'Ma vitrine';
}
async function renderBinderForm() {
  if (!draft) return;
  const d = draft;
  const dex = dexP ? await loadDex().catch(() => null) : null;
  if (!d.nameEdited) d.name = await autoName(d);
  const chips = (attr, items, cur) => items.map(([v, l]) => `<button type="button" data-${attr}="${esc(v)}" class="${String(v) === String(cur) ? 'on' : ''}" aria-pressed="${String(v) === String(cur)}">${esc(l)}</button>`).join('');
  const sp = d.species && dex?.byId.get(d.species);
  $('#sheet-body').innerHTML = `
    <div class="sheet-inner bdr-form"><div class="grabber"></div>
      <h2>${d.isNew ? 'Nouveau classeur' : 'Modifier le classeur'}</h2>
      ${d.isNew ? `<div class="tpl-list">${Object.entries(TEMPLATES).map(([k, t]) => `
        <button type="button" class="tpl ${d.kind === k ? 'on' : ''}" data-kind="${k}" aria-pressed="${d.kind === k}">
          <span class="tpl-ico tpl-${k}" aria-hidden="true"></span><span><strong>${esc(t.label)}</strong><small>${esc(t.desc)}</small></span></button>`).join('')}</div>` : ''}
      ${d.kind === 'dex' ? `<label class="lbl">Génération</label><div class="chips wrap">${chips('gen', [[0, 'Toutes'], ...GEN_LABELS.map((g, i) => [i + 1, `${i + 1} · ${g}`])], d.gen)}</div>` : ''}
      ${d.kind === 'dex' || d.kind === 'legend' ? `<label class="lbl">Cartes à ranger</label><div class="chips wrap">${chips('lang', [['all', 'Toutes langues'], ['FR', 'FR'], ['EN', 'EN'], ['JP', 'JP'], ['CN', 'CN'], ['CNS', 'CN simplifié']], d.lang)}</div>
        <p class="hint small">Dans chaque pochette, ta carte la plus chère de ce Pokémon. Tu peux en choisir une autre ensuite.</p>` : ''}
      ${d.kind === 'master' ? `
        <label class="lbl" for="bdr-species">Pokémon</label>
        <input id="bdr-species" list="bdr-species-list" placeholder="Dracaufeu, Pikachu, Évoli…" value="${esc(d.speciesText || (sp ? sp.fr : ''))}" autocomplete="off" ${d.isNew ? '' : 'disabled'}>
        <datalist id="bdr-species-list">${dex ? dex.species.map((s) => `<option value="${esc(s.fr)}">`).join('') : ''}</datalist>
        ${sp ? `<p class="hint small">${dexNo(sp.id)} ${esc(sp.fr)} · ${esc(sp.en)} · ${esc(sp.ja)}</p>` : d.speciesText ? '<p class="hint small">Pokémon introuvable : choisis un nom dans la liste.</p>' : ''}
        <label class="lbl">Catalogue</label><div class="chips wrap">${chips('src', MASTER_SOURCES.map((k) => [k, SOURCES[k].label]), d.source)}</div>` : ''}
      <label class="lbl" for="bdr-name">Nom</label>
      <input id="bdr-name" value="${esc(d.name)}" maxlength="60">
      <label class="lbl">Pages</label><div class="chips">${chips('grid', Object.keys(GRIDS).map((g) => [g, `${g} · ${GRIDS[g][0] * GRIDS[g][1]} pochettes`]), d.grid)}</div>
      <label class="lbl">Couverture</label><div class="swatches">${BINDER_COLORS.map((c) => `<button type="button" data-color="${c}" style="--c:${c}" class="${d.color === c ? 'on' : ''}" aria-label="Couleur ${c}" aria-pressed="${d.color === c}"></button>`).join('')}</div>
      <div class="sheet-actions">
        ${d.isNew ? '' : '<button class="btn ghost" data-act="delete">Supprimer</button>'}
        <button class="btn foil" data-act="save" ${d.kind === 'master' && !sp ? 'disabled' : ''}>${d.isNew ? 'Créer le classeur' : 'Enregistrer'}</button>
      </div>
    </div>`;
  const sheet = $('#sheet');
  const spIn = $('#bdr-species');
  if (spIn) spIn.oninput = () => {
    d.speciesText = spIn.value;
    const k = norm(spIn.value.trim());
    const hit = dex?.species.find((s) => norm(s.fr) === k || norm(s.en) === k || s.ja === spIn.value.trim() || String(s.id) === k);
    if ((hit?.id ?? null) !== d.species) { d.species = hit?.id ?? null; renderBinderForm().then(() => { const i = $('#bdr-species'); i?.focus(); i?.setSelectionRange(i.value.length, i.value.length); }); }
  };
  $('#bdr-name').oninput = (e) => { d.name = e.target.value; d.nameEdited = true; };
  sheet.onclick = async (e) => {
    if (e.target === sheet) { draft = null; return sheet.close(); }
    const t = e.target.closest('[data-kind],[data-gen],[data-lang],[data-src],[data-grid],[data-color]');
    if (t) {
      if (t.dataset.kind) { d.kind = t.dataset.kind; }
      if (t.dataset.gen != null) d.gen = Number(t.dataset.gen);
      if (t.dataset.lang) d.lang = t.dataset.lang;
      if (t.dataset.src) d.source = t.dataset.src;
      if (t.dataset.grid) d.grid = t.dataset.grid;
      if (t.dataset.color) d.color = t.dataset.color;
      return renderBinderForm();
    }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'delete') {
      if (!confirm(`Supprimer le classeur « ${d.name} » ? Tes cartes restent dans ton classeur.`)) return;
      binders = binders.map((x) => (x.id === d.id ? { id: x.id, deleted: true, updatedAt: Date.now() } : x));
      await saveBinders(); draft = null; binderUI.open = null; sheet.close(); renderBinder(); toast('Classeur supprimé');
    }
    if (act === 'save') {
      const name = (d.name || '').trim() || await autoName({ ...d, nameEdited: false });
      const { isNew, nameEdited, speciesText, ...rest } = d;
      const b = { ...rest, name, updatedAt: Date.now(), createdAt: d.createdAt ?? Date.now() };
      binders = isNew ? [...binders, b] : binders.map((x) => (x.id === b.id ? b : x));
      await saveBinders(); draft = null; sheet.close();
      binderUI.open = b.id; binderUI.filter = 'all';
      window.scrollTo({ top: 0 });
      renderBinder();
      toast(isNew ? 'Classeur créé' : 'Classeur enregistré');
    }
  };
}

// --- Pochette touchée ---
async function onBinderSlot(i) {
  const box = $('#binder');
  const b = box._b, s = box._slots?.[i];
  if (!b || !s) return;
  const sheet = $('#sheet');
  if (b.kind === 'master') {
    if (s.card) return openSheet(s.card);
    return addFromResult(rowFromIndex(b.source, s.row));
  }
  if (b.kind === 'free') {
    if (s.card) {
      $('#sheet-body').innerHTML = `<div class="sheet-inner"><div class="grabber"></div><h2>Pochette ${i + 1}</h2>
        <div class="slot-card">${cardEl(s.card)}<div><strong>${esc(s.card.name)}</strong><p class="hint">${esc(s.card.set)} ${esc(s.card.number ?? '')}</p></div></div>
        <div class="sheet-actions"><button class="btn ghost" data-act="remove">Vider la pochette</button><button class="btn" data-act="open">Voir la fiche</button></div></div>`;
      sheet.onclick = async (e) => {
        if (e.target === sheet) return sheet.close();
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'open') { sheet.close(); openSheet(s.card); }
        if (act === 'remove') { b.slots[i] = null; b.updatedAt = Date.now(); await saveBinders(); sheet.close(); renderBinder(); }
      };
      return sheet.showModal();
    }
    return openSlotPicker(b, i);
  }
  // Pokédex / Légendaires
  const dex = await loadDex();
  const name = dex.label(s.species, b.lang === 'all' ? 'FR' : b.lang);
  const cands = s.cands ?? [];
  $('#sheet-body').innerHTML = `<div class="sheet-inner"><div class="grabber"></div>
    <h2>${dexNo(s.species.id)} ${esc(name)}</h2>
    ${cands.length ? `<p class="hint">${cands.length > 1 ? `Tu as ${cands.length} cartes de ce Pokémon : choisis celle qui va dans la pochette.` : 'La carte rangée dans cette pochette.'}</p>
      <ul class="rows">${cands.map((c) => `<li data-pick="${c.uid}" class="${s.card?.uid === c.uid ? 'picked' : ''}">
        ${c.img ? `<img class="thumb" src="${esc(c.img)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
        <div class="meta"><div class="name">${esc(c.name)}</div><div class="sub">${esc(c.set)} ${esc(c.number ?? '')} · ${esc(langLabel(c.lang))}</div></div>
        <div class="amt">${unitEur(c) ? eur(unitEur(c)) : '—'}${s.card?.uid === c.uid ? '<small>dans la pochette</small>' : ''}</div></li>`).join('')}</ul>`
      : `<p class="hint">Aucune carte de ${esc(name)} dans ton classeur${b.lang !== 'all' ? ` en ${b.lang}` : ''}.</p>`}
    <div class="sheet-actions">${s.card ? '<button class="btn ghost" data-act="open">Voir la fiche</button>' : ''}<button class="btn ${s.card ? '' : 'foil'}" data-act="find">Chercher ${esc(name)}</button></div></div>`;
  sheet.onclick = async (e) => {
    if (e.target === sheet) return sheet.close();
    const p = e.target.closest('[data-pick]');
    if (p) {
      b.picks = { ...(b.picks ?? {}), [s.species.id]: p.dataset.pick }; b.updatedAt = Date.now();
      await saveBinders(); sheet.close(); renderBinder(); return;
    }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'open') { sheet.close(); openSheet(s.card); }
    if (act === 'find') {
      sheet.close();
      if (['JP', 'CN', 'CNS'].includes(b.lang)) { prefs.source = { JP: 'pokemon-jp', CN: 'pokemon-cn', CNS: 'pokemon-cs' }[b.lang]; savePrefs(); renderSources(); }
      showView('add', { focus: false });
      const qs = b.lang === 'EN' || b.lang === 'JP' ? s.species.en : b.lang === 'CN' ? (s.species.zht || s.species.en) : b.lang === 'CNS' ? (s.species.zhs || s.species.fr) : s.species.fr;
      $('#q').value = qs; search(qs);
    }
  };
  sheet.showModal();
}

function openSlotPicker(b, i) {
  const sheet = $('#sheet');
  const placed = new Set((b.slots ?? []).filter(Boolean));
  const draw = (q = '') => {
    const t = norm(q).split(/\s+/).filter(Boolean);
    const list = owned().filter((c) => !placed.has(c.uid) && t.every((w) => norm(`${c.name} ${c.set} ${c.number}`).includes(w)))
      .sort((x, y) => unitEur(y) - unitEur(x)).slice(0, 60);
    $('#slot-list').innerHTML = list.map((c) => `<li data-place="${c.uid}">
      ${c.img ? `<img class="thumb" src="${esc(c.img)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
      <div class="meta"><div class="name">${esc(c.name)}</div><div class="sub">${esc(c.set)} ${esc(c.number ?? '')} · ${esc(langLabel(c.lang))}</div></div>
      <div class="amt">${unitEur(c) ? eur(unitEur(c)) : '—'}</div></li>`).join('') || '<li class="empty">Aucune carte ne correspond.</li>';
  };
  $('#sheet-body').innerHTML = `<div class="sheet-inner"><div class="grabber"></div><h2>Pochette ${i + 1}</h2>
    <input id="slot-q" type="search" placeholder="Chercher dans ton classeur">
    <ul class="rows" id="slot-list"></ul></div>`;
  draw();
  $('#slot-q').oninput = (e) => draw(e.target.value);
  sheet.onclick = async (e) => {
    if (e.target === sheet) return sheet.close();
    const p = e.target.closest('[data-place]');
    if (!p) return;
    b.slots = [...(b.slots ?? [])];
    while (b.slots.length <= i) b.slots.push(null);
    b.slots[i] = p.dataset.place; b.updatedAt = Date.now();
    await saveBinders(); sheet.close(); renderBinder();
  };
  sheet.showModal();
}

// ---------- Wishlist ----------
function renderWish() {
  const w = wishes().sort((a, b) => unitEur(b) - unitEur(a));
  const total = w.reduce((s, c) => s + unitEur(c), 0);
  $('#wish-total').textContent = w.length ? `${eur(total)} au total` : '';
  $('#wishlist').innerHTML = w.length ? w.map((c) => {
    const target = typeof c.target === 'number' ? c.target : null;
    const reached = target != null && unitEur(c) && unitEur(c) <= target;
    return `<li data-uid="${c.uid}">
      ${c.img ? `<img class="thumb" src="${esc(c.img)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
      <div class="meta"><div class="name">${esc(c.name)}</div><div class="sub">${esc(c.set)} ${target != null ? `· objectif ${eur(target)}` : ''}</div></div>
      <div class="amt">${unitEur(c) ? eur(unitEur(c)) : '—'}${reached ? '<small class="up">sous ton objectif</small>' : ''}</div>
    </li>`;
  }).join('') : '<li class="empty">Quand tu trouves une carte qui te manque, ajoute-la ici depuis le bouton +. Tu verras son prix bouger.</li>';
}

function renderAll() {
  renderHome();
  renderBinder();
  renderWish();
  $('#data-info').textContent = meta.updated
    ? `Pokémon FR et EN : cotes Cardmarket en euros${meta.cardmarketUpdated ? ` du ${new Date(meta.cardmarketUpdated).toLocaleDateString('fr-FR', { dateStyle: 'long' })}` : ''}. Pokémon JP, Gundam, Dragon Ball et One Piece : cotes TCGplayer du ${new Date(meta.updated).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' })}, converties à 1 $ = ${String(meta.usdToEur).replace('.', ',')} €.`
    : 'Les cotes TCGplayer arriveront après le premier passage du workflow GitHub.';
}

// ---------- Fiche carte ----------
function marketLink(c) {
  if (isSealed(c)) {
    const q = encodeURIComponent(c.name);
    return String(c.refId).startsWith('cm-')
      ? `<a href="https://www.cardmarket.com/fr/Pokemon/Products/Search?searchString=${q}" target="_blank" rel="noopener">Voir sur Cardmarket</a>`
      : `<a href="https://www.tcgplayer.com/search/all/product?q=${q}" target="_blank" rel="noopener">Voir sur TCGplayer</a>`;
  }
  const q = encodeURIComponent(`${c.name} ${c.number ?? ''}`.trim());
  if (c.source === 'pokemon-fr' || c.source === 'pokemon-en' || (c.source === 'manual' && c.game === 'Pokémon')) {
    return `<a href="https://www.cardmarket.com/fr/Pokemon/Products/Search?searchString=${encodeURIComponent(c.name)}" target="_blank" rel="noopener">Voir sur Cardmarket</a>`;
  }
  if (c.source in SOURCES) return `<a href="https://www.tcgplayer.com/search/all/product?q=${q}" target="_blank" rel="noopener">Voir sur TCGplayer</a>`;
  return '';
}

function bindTilt(el) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const set = (e) => {
    const r = el.getBoundingClientRect();
    const px = Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1);
    const py = Math.min(Math.max((e.clientY - r.top) / r.height, 0), 1);
    el.classList.add('live');
    el.style.setProperty('--ry', `${(px - .5) * 26}deg`);
    el.style.setProperty('--rx', `${(.5 - py) * 26}deg`);
    el.style.setProperty('--mx', `${px * 100}%`);
    el.style.setProperty('--my', `${py * 100}%`);
    el.style.setProperty('--bx', `${px * 100}%`);
    el.style.setProperty('--by', `${py * 100}%`);
    el.style.setProperty('--o', '.5');
  };
  const reset = () => {
    el.classList.remove('live');
    ['--rx', '--ry', '--mx', '--my', '--bx', '--by'].forEach((p) => el.style.removeProperty(p));
    el.style.setProperty('--o', '.35');
  };
  el.addEventListener('pointerdown', (e) => { el.setPointerCapture(e.pointerId); set(e); });
  el.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'mouse') set(e); });
  el.addEventListener('pointerup', reset);
  el.addEventListener('pointerleave', reset);
  el.addEventListener('pointercancel', reset);
}

// Moyennes Cardmarket sur 7 et 30 jours, comparées à la cote du jour
function marketHtml(c, row) {
  const t = row?.[9];
  if (!t) return '';
  const holo = c.variant === 'holo' && (t[2] || t[3]);
  const [a7, a30] = holo ? [t[2], t[3]] : [t[0], t[1]];
  const now = rowEur(c.source, row[5], c.variant);
  if (!a7 && !a30) return '';
  const delta = now && a30 ? ((now - a30) / a30) * 100 : null;
  const cell = (v, label) => `<div><span>${v ? eur(v) : '—'}</span><small>${label}</small></div>`;
  return `<h3>Marché Cardmarket${isGraded(c) ? ' · carte brute' : ''}</h3>
    <div class="stat-row">${cell(a7, 'moyenne 7 jours')}${cell(a30, 'moyenne 30 jours')}
      <div><span class="${delta == null ? '' : delta >= 0 ? 'up' : 'down'}">${delta == null ? '—' : pct(delta)}</span><small>cote vs 30 jours</small></div></div>`;
}
// le numéro est déjà affiché dessous : « Alolan Exeggutor - 104/103 » → « Alolan Exeggutor »
const shortName = (c) => (c.number ? String(c.name ?? '').replace(` - ${c.number}`, '') : c.name);
// cartes japonaises et chinoises : le catalogue les nomme en anglais, on affiche le nom français et l'original dessous
async function fillName(c) {
  if (!['pokemon-jp', 'pokemon-cn'].includes(c.source)) return;
  const el = $('#sheet-name'), fr = frenchName(await loadDex().catch(() => null), c.name);
  if (fr && el?.isConnected && fr !== shortName(c)) { el.textContent = fr; el.insertAdjacentHTML('afterend', `<p class="alt-name">${esc(shortName(c))}</p>`); }
}
// ---------- Rareté ----------
const ASIAN = ['pokemon-jp', 'pokemon-cn', 'pokemon-cs'];
// Rareté d'une carte du catalogue Pokémon (row : ligne du catalogue src), taux de tirage compris. null si on ne sait pas.
async function rarityFor({ key, src = key, row, rarity, number, variant, value }) {
  const asia = ASIAN.includes(key), id = String(row?.[0] ?? '');
  // énergies de base : classées « Futuristic Rare » dans l'extension des 30 ans, alors qu'elles sont courantes
  if (/^basic .* energy|^[ée]nergie .* de base/i.test(row?.[1] ?? '')) return null;
  const info = rarityInfo({
    rarity: row?.[4] || rarity, asia, modern: /^(sv|me|30th)/.test(id),
    reverse: /reverse/i.test(variant ?? '') || /\((mirror|.*ball pattern)/i.test(row?.[1] ?? ''),
  });
  if (!info) return null;
  let set = null;
  // les boosters chinois n'ont pas la même composition que les japonais : pas de taux pour eux
  if (['pokemon-fr', 'pokemon-en', 'pokemon-jp'].includes(key) && row) {
    const ev = await loadEv().catch(() => null);
    set = ev?.sets?.find((s) => (asia ? s.game === 'pokemon-jp' && s.name === row[2] : (s.game ?? 'pokemon') === 'pokemon' && id.startsWith(`${s.id}-`))) ?? null;
  }
  const secret = secretOf(number);
  return {
    ...info, oneIn: oneInOf(set, info.key, asia), rough: !!set?.rough, est: key === 'pokemon-cs' || src !== key,
    secret: secret && `Numéro ${secret[0]} sur ${secret[1]} : carte secrète, en plus de la liste officielle.`,
    verdict: verdictOf(info.tier, value, set?.formats?.booster?.price),
  };
}
const symHTML = (sym, color) => (sym ? `<span class="rar-sym ${color}" aria-hidden="true">${sym}</span>` : '');
// un booster allumé parmi tous ceux qu'il faut ouvrir en moyenne ; illisible au-delà de 200
const packGrid = (n) => (n > 200 ? '' : `<div class="rar-grid" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<i${i === Math.floor(n * 0.62) ? ' class="on"' : ''}></i>`).join('')}</div>`);
const oddsHTML = (r) => (r?.oneIn ? `<div class="rar-odds"><strong>Environ 1 booster sur ${r.oneIn}</strong><small>pour tirer une carte de cette rareté${r.rough ? ' (estimation grossière)' : ' (estimation)'}</small>${packGrid(r.oneIn)}</div>` : '');
const rarityHTML = (r) => `<div class="rar-head">${symHTML(r.sym, r.color)}<strong>${esc(r.label)}</strong></div>
  <p>${esc(r.text)}${r.est ? ' D’après la version japonaise.' : ''}</p>
  ${oddsHTML(r)}
  ${r.secret ? `<p>${esc(r.secret)}</p>` : ''}
  ${r.verdict ? `<p class="rar-verdict">${esc(r.verdict)}</p>` : ''}
  <button type="button" class="linkish" data-legend="1" aria-expanded="false">Tous les symboles</button><div class="rar-legend" hidden></div>`;
function toggleLegend(btn) {
  const box = btn.nextElementSibling;
  box.hidden = !box.hidden;
  btn.setAttribute('aria-expanded', String(!box.hidden));
  btn.textContent = box.hidden ? 'Tous les symboles' : 'Masquer les symboles';
  box.innerHTML = `<p>Français et anglais depuis 2023, puis japonais et chinois :</p><ul>${LEGEND.map((l) => `<li>${symHTML(l.sym, l.color)}<span>${esc(l.label)}</span><b>${l.asia}</b></li>`).join('')}</ul>`;
}
async function fillRarity(c) {
  const key = c.source, src = key === 'pokemon-cs' ? c.est?.key : key;
  if (!['pokemon-fr', 'pokemon-en', ...ASIAN].includes(key) || !src) return;
  const el = $('#sheet-rarity');
  try {
    const ref = key === 'pokemon-cs' ? c.est.refId : c.refId;
    // hors connexion, la rareté enregistrée avec la carte suffit
    const byRef = catalogOf(await loadIndex(src).catch(() => null))?.byRef;
    const row = byRef?.get(ref) ?? byRef?.get(Number(ref));
    const r = await rarityFor({ key, src, row, rarity: c.rarity, number: c.number, variant: c.variant, value: rawEur(c) });
    if (r && el?.isConnected) { el.innerHTML = rarityHTML(r); el.hidden = false; }
  } catch {}
}

// Image à partager après une ouverture : la plus belle carte, sa rareté, sa chance de sortir
async function drawPull({ img, name, sub, price, r, total, paid }) {
  const W = 1080, H = 1350, F = '"Bricolage Grotesque", system-ui, sans-serif';
  await Promise.all(['800 60px', '600 32px', '500 28px'].map((f) => document.fonts?.load(`${f} "Bricolage Grotesque"`).catch(() => {})));
  const can = document.createElement('canvas'); can.width = W; can.height = H;
  const ctx = can.getContext('2d');
  ctx.fillStyle = '#17152a'; ctx.fillRect(0, 0, W, H);
  const glow = ctx.createRadialGradient(W / 2, 480, 40, W / 2, 480, 760);
  glow.addColorStop(0, '#3a3370'); glow.addColorStop(1, 'rgba(23,21,42,0)');
  ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#efeaf8'; ctx.font = `800 54px ${F}`; ctx.fillText('Ma plus belle carte', W / 2, 100);
  const cw = 470, ch = Math.round(cw * 88 / 63), x = (W - cw) / 2, y = 140;
  const im = await loadSharp(img).catch(() => null);
  ctx.save(); ctx.beginPath(); ctx.roundRect(x, y, cw, ch, 24); ctx.clip();
  ctx.fillStyle = '#2b2747'; ctx.fillRect(x, y, cw, ch);
  if (im) { const k = Math.max(cw / im.width, ch / im.height); ctx.drawImage(im, x + (cw - im.width * k) / 2, y + (ch - im.height * k) / 2, im.width * k, im.height * k); }
  else {
    // image refusée par le site qui l'héberge : un fond aux couleurs de l'appli plutôt qu'un cadre vide
    const g = ctx.createLinearGradient(x, y, x + cw, y + ch);
    [[0, '#8ee8dc'], [0.4, '#b9a2ff'], [0.68, '#ffbfdc'], [1, '#ffe6a3']].forEach(([o, c]) => g.addColorStop(o, c));
    ctx.fillStyle = g; ctx.fillRect(x, y, cw, ch);
    ctx.fillStyle = '#17152a'; ctx.font = `800 120px ${F}`; ctx.fillText(r?.sym || '★', W / 2, y + ch / 2 + 40);
  }
  ctx.restore();
  const line = (text, yy, font, color) => { ctx.fillStyle = color; let size = font; do { ctx.font = `800 ${size}px ${F}`; size -= 2; } while (ctx.measureText(text).width > W - 120 && size > 22); ctx.fillText(text, W / 2, yy); };
  line(name, 870, 52, '#efeaf8');
  ctx.fillStyle = '#9d97b8'; ctx.font = `500 28px ${F}`; ctx.fillText(sub.length > 60 ? `${sub.slice(0, 58)}…` : sub, W / 2, 914);
  line(price, 1010, 84, '#ffe6a3');
  if (r) line(`${r.sym ? `${r.sym}  ` : ''}${r.label}`, 1080, 40, '#efeaf8');
  if (r?.oneIn) line(`Environ 1 booster sur ${r.oneIn}`, 1140, 40, '#8ee8dc');
  ctx.fillStyle = '#9d97b8'; ctx.font = `600 30px ${F}`;
  ctx.fillText(`Booster : ${eur(total)}${paid ? ` tirés pour ${eur(paid)}` : ' tirés'}`, W / 2, 1220);
  ctx.font = `500 26px ${F}`; ctx.fillText('Fait avec Classeur · mhfayssal.github.io/minitcg', W / 2, H - 50);
  return new Promise((res) => can.toBlob(res, 'image/png'));
}

async function fillMarket(c) {
  if (!['pokemon-fr', 'pokemon-en', 'sealed'].includes(c.source)) return;
  try {
    const row = catalogOf(await loadIndex(c.source))?.byRef.get(c.refId);
    const el = $('#sheet-market');
    const html = marketHtml(c, row);
    if (el && html) { el.innerHTML = html; el.hidden = false; }
  } catch {}
}

// Cote de la carte brute (sans gradage), pour comparer avec la cote gradée
const rawEur = (c) => (!c.price || typeof c.price.value !== 'number' ? 0 : c.price.currency === 'USD' ? c.price.value * meta.usdToEur : c.price.value);
function costLabel(c) {
  if (isGraded(c)) return typeof c.manualPrice === 'number' ? `cote ${esc(gradeText(c))}` : 'cote carte brute';
  if (c.source === 'pokemon-cn' && typeof c.manualPrice !== 'number') return 'cote (version JP)';
  if (c.source === 'pokemon-cs' && typeof c.manualPrice !== 'number') return c.est ? `cote estimée (${esc(SOURCES[c.est.key]?.label ?? '')})` : 'pas de cote';
  return `cote${c.price?.currency === 'USD' && typeof c.manualPrice !== 'number' ? ' (convertie)' : ''}`;
}
function gradedNote(c) {
  if (!isGraded(c)) return '';
  const raw = rawEur(c);
  if (typeof c.manualPrice === 'number') {
    return raw ? `<p class="hint graded-note">Carte brute : ${eur(raw)}, soit ×${(c.manualPrice / raw).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} grâce au gradage.</p>` : '';
  }
  return '<p class="hint graded-note">Il n’existe pas de cote gratuite pour les cartes gradées. Regarde les ventes récentes ci-dessous, puis indique la cote gradée avec Modifier.</p>';
}
function gradedLinks(c) {
  if (!isGraded(c)) return '';
  const g = c.grading ?? {};
  const q = encodeURIComponent([c.name, c.number?.split('/')[0], g.co !== 'Autre' ? g.co : '', g.grade !== 'Authentique' ? g.grade : ''].filter(Boolean).join(' '));
  const cert = g.cert && CERT_URL[g.co] ? `<a href="${CERT_URL[g.co](g.cert)}" target="_blank" rel="noopener">Vérifier le certificat</a>` : '';
  return `<a href="https://www.ebay.fr/sch/i.html?_nkw=${q}&LH_Sold=1&LH_Complete=1" target="_blank" rel="noopener">Ventes eBay ${esc(gradeText(c))}</a>${cert}`;
}

const sealedSub = (c) => `${esc(c.number || 'Scellé')} · ${esc(langLabel(c.lang))}${c.set && c.set !== c.number && !/^pok[eé]mon /i.test(c.set) ? ` · ${esc(c.set)}` : ''}${c.qty > 1 ? ` · ${c.qty} exemplaires` : ''}`;
function openSheet(c) {
  if (c.list === 'sold') return openSoldSheet(c);
  const wish = c.list === 'wish';
  const value = unitEur(c);
  const gain = gainOf(c);
  const pts = (c.hist ?? []).map((h) => ({ d: h.d, v: h.v }));
  $('#sheet-body').innerHTML = `
    <div class="sheet-inner">
      <div class="grabber"></div>
      ${cardEl(c, { holo: true, cls: 'big-card' })}
      <div class="sheet-title">
        <h2 id="sheet-name">${esc(shortName(c))}</h2>
        <p>${isSealed(c) ? sealedSub(c) : `${esc(c.set)}${c.number ? ` · n° ${esc(c.number)}` : ''} · ${esc(langLabel(c.lang))} · ${isGraded(c) ? `<b class="grade-chip ${c.grading?.grade === '10' ? 'ten' : ''}">${esc(gradeText(c))}</b>${c.grading?.subs?.length ? ` · ${esc(c.grading.subs.join(' / '))}` : ''}${c.grading?.cert ? ` · certificat ${esc(c.grading.cert)}` : ''}` : esc(c.condition)}${c.qty > 1 ? ` · ${c.qty} exemplaires` : ''}`}</p>
      </div>
      <div class="stat-row">
        <div><span>${value ? eur(value) : '—'}</span><small>${costLabel(c)}</small></div>
        ${wish
          ? `<div><span>${typeof c.target === 'number' ? eur(c.target) : '—'}</span><small>objectif</small></div>`
          : `<div><span>${typeof c.buyPrice === 'number' ? eur(c.buyPrice) : '—'}</span><small>payé l'unité</small></div>`}
        ${wish
          ? `<div><span>${pts.length >= 2 ? pct(((pts.at(-1).v - pts[0].v) / pts[0].v) * 100) : '—'}</span><small>depuis l'ajout</small></div>`
          : `<div><span class="${gain == null ? '' : gain >= 0 ? 'up' : 'down'}">${gain == null ? '—' : eur(gain, true)}</span><small>plus-value</small></div>`}
      </div>
      <div class="rar" id="sheet-rarity" hidden></div>
      ${gradedNote(c)}
      ${!wish ? `<div class="tag-row" id="sheet-tags">${tagChips(c)}</div>` : ''}
      ${pts.length >= 2 ? '<svg class="mini-chart" viewBox="0 0 340 70" preserveAspectRatio="none"></svg>' : ''}
      <div class="market" id="sheet-market" hidden></div>
      <div class="sheet-actions">
        ${wish ? '<button class="btn foil" data-act="got">Je l\'ai eue</button>' : ''}
        <button class="btn ghost" data-act="edit">Modifier</button>
        ${!wish ? '<button class="btn ghost" data-act="more">+1 exemplaire</button>' : ''}
        ${!wish ? '<button class="btn ghost" data-act="sell">Vendre</button>' : ''}
      </div>
      <div class="links">${marketLink(c)}${gradedLinks(c)}</div>
    </div>`;
  const svg = $('#sheet-body .mini-chart');
  if (svg) drawChart(svg, pts, { w: 340, h: 70, id: 'gmini' });
  fillMarket(c);
  fillRarity(c);
  fillName(c);
  bindTilt($('#sheet-body .big-card'));
  const sheet = $('#sheet');
  sheet.onclick = async (e) => {
    if (e.target === sheet) return sheet.close();
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (e.target.closest('[data-legend]')) return toggleLegend(e.target.closest('[data-legend]'));
    const tg = e.target.closest('[data-tag]');
    if (tg) { setTag(c, tg.dataset.tag, !hasTag(c, tg.dataset.tag)); buzz(); await persist(); $('#sheet-tags').innerHTML = tagChips(c); renderBinder(); return; }
    if (e.target.closest('[data-newtag]')) {
      $('#sheet-tags').innerHTML = `<form class="tag-new" id="tag-new"><input name="t" maxlength="30" placeholder="Ex. Pour ma fille" autocomplete="off" aria-label="Nom de la liste"><button class="btn small">Ajouter</button></form>`;
      const f = $('#tag-new'); f.t.focus();
      f.onsubmit = async (ev) => { ev.preventDefault(); const t = cleanTag(f.t.value); if (t) { rememberTag(t); setTag(c, t, true); await persist(); renderBinder(); } $('#sheet-tags').innerHTML = tagChips(c); };
      return;
    }
    if (act === 'edit') { sheet.close(); openForm({ card: c, isNew: false }); }
    if (act === 'sell') { sheet.close(); openSaleForm(c); }
    if (act === 'more') { c.qty = (c.qty || 1) + 1; buzz(); await persist(); await snapshot(); renderAll(); openSheet(c); toast(`${c.qty} exemplaires`); }
    if (act === 'got') {
      sheet.close();
      c.list = undefined;
      if (typeof c.buyPrice !== 'number' && value) c.buyPrice = Math.round(value * 100) / 100;
      await persist(); await snapshot(); renderAll();
      buzz(20);
      toast('Rangée dans le classeur');
      openForm({ card: c, isNew: false, title: 'Combien tu l’as payée ?' });
    }
  };
  if (!sheet.open) sheet.showModal();
}

function tagChips(c) {
  return `<span class="tag-label">Listes</span>${allTags().map((t) => `<button type="button" data-tag="${esc(t)}" class="${hasTag(c, t) ? 'on' : ''}" aria-pressed="${hasTag(c, t)}">${esc(t)}</button>`).join('')}<button type="button" data-newtag="1" class="add">+ Nouvelle</button>`;
}

// --- barre de sélection multiple ---
function renderSelBar() {
  const bar = $('#sel-bar');
  bar.classList.toggle('hidden', !selection.on);
  $('#select-toggle').textContent = selection.on ? 'Terminé' : 'Sélectionner';
  $('#select-toggle').classList.toggle('on', selection.on);
  if (!selection.on) return;
  const n = selection.uids.size;
  bar.innerHTML = `<span>${n ? `${n} carte${n > 1 ? 's' : ''}` : 'Touche des cartes'}</span>
    <button class="btn small" data-sel="add" ${n ? '' : 'disabled'}>Ajouter à une liste</button>
    <button class="btn ghost small" data-sel="remove" ${n && [...selection.uids].some((u) => collection.find((c) => c.uid === u)?.tags?.length) ? '' : 'disabled'}>Retirer</button>`;
}
function openBulkTags(remove) {
  const cards = collection.filter((c) => selection.uids.has(c.uid));
  const tags = remove ? allTags().filter((t) => cards.some((c) => hasTag(c, t))) : allTags();
  $('#sheet-body').innerHTML = `<div class="sheet-inner"><div class="grabber"></div>
    <h2>${remove ? 'Retirer de la liste' : 'Ajouter à une liste'}</h2>
    <p class="hint">${cards.length} carte${cards.length > 1 ? 's' : ''} sélectionnée${cards.length > 1 ? 's' : ''}</p>
    <div class="tag-row big">${tags.map((t) => `<button type="button" data-bt="${esc(t)}">${esc(t)} <small>${cards.filter((c) => hasTag(c, t)).length}/${cards.length}</small></button>`).join('')}</div>
    ${remove ? '' : `<form class="tag-new" id="bulk-new"><input name="t" maxlength="30" placeholder="Nouvelle liste, ex. Pour ma fille" autocomplete="off" aria-label="Nom de la nouvelle liste"><button class="btn small">Créer</button></form>`}
  </div>`;
  const apply = async (t) => {
    t = cleanTag(t); if (!t) return;
    if (!remove) rememberTag(t);
    cards.forEach((c) => setTag(c, t, !remove));
    await persist();
    $('#sheet').close();
    toast(remove ? `Retirées de « ${t} »` : `${cards.length} carte${cards.length > 1 ? 's' : ''} dans « ${t} »`);
    selection.on = false; selection.uids.clear();
    renderBinder();
  };
  const sheet = $('#sheet');
  sheet.onclick = (e) => { if (e.target === sheet) return sheet.close(); const b = e.target.closest('[data-bt]'); if (b) apply(b.dataset.bt); };
  const f = $('#bulk-new');
  if (f) f.onsubmit = (e) => { e.preventDefault(); apply(f.t.value); };
  sheet.showModal();
}

function openSoldSheet(c) {
  const net = saleNet(c);
  const profit = saleProfit(c);
  const q = c.qty || 1;
  $('#sheet-body').innerHTML = `
    <div class="sheet-inner">
      <div class="grabber"></div>
      ${cardEl(c, { cls: 'big-card sold-card' })}
      <div class="sheet-title">
        <h2>${esc(c.name)}</h2>
        <p>${esc(c.set)}${c.number ? ` · n° ${esc(c.number)}` : ''} · ${esc(langLabel(c.lang))}${isGraded(c) ? ` · <b class="grade-chip">${esc(gradeText(c))}</b>` : ''}</p>
        <p class="sold-line">${c.sale.where === 'Échange' ? 'Échangée' : 'Vendue'} le ${fmtDate(c.sale.date)}${c.sale.where && c.sale.where !== 'Échange' ? ` sur ${esc(c.sale.where)}` : ''}${q > 1 ? ` · ${q} exemplaires` : ''}</p>
      </div>
      <div class="stat-row">
        <div><span>${eur(net)}</span><small>encaissé${c.sale.fees ? `, frais déduits (${eur(c.sale.fees)})` : ''}</small></div>
        <div><span>${typeof c.buyPrice === 'number' ? eur(c.buyPrice * q) : '—'}</span><small>payé</small></div>
        <div><span class="${profit == null ? '' : profit >= 0 ? 'up' : 'down'}">${profit == null ? '—' : eur(profit, true)}</span><small>bénéfice</small></div>
      </div>
      ${profit == null ? '<p class="hint graded-note">Indique le prix payé avec « Modifier la vente » pour connaître ton bénéfice.</p>' : ''}
      ${unitEur(c) ? `<p class="hint graded-note">Cote actuelle : ${eur(unitEur(c) * q)}${net ? `, ${unitEur(c) * q > net ? 'au-dessus' : 'en dessous'} de ton prix de vente.` : '.'}</p>` : ''}
      <div class="sheet-actions">
        <button class="btn ghost" data-act="edit-sale">Modifier la vente</button>
        <button class="btn ghost" data-act="unsell">Annuler la vente</button>
      </div>
    </div>`;
  const sheet = $('#sheet');
  sheet.onclick = async (e) => {
    if (e.target === sheet) return sheet.close();
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'edit-sale') { sheet.close(); openSaleForm(c); }
    if (act === 'unsell') {
      if (!confirm(`Remettre « ${c.name} » dans le classeur ?`)) return;
      sheet.close();
      c.list = undefined;
      delete c.sale;
      c.updatedAt = Date.now();
      await persist(); await snapshot(); renderAll();
      toast('Remise dans le classeur');
    }
  };
  if (!sheet.open) sheet.showModal();
}

// Vente : toute la carte, ou une partie des exemplaires (la carte est alors dédoublée)
function openSaleForm(card) {
  const editing = card.list === 'sold';
  const max = card.qty || 1;
  const s = card.sale ?? {};
  const suggest = s.price ?? (unitEur(card) ? Math.round(unitEur(card) * 100) / 100 : null);
  const day = new Date(s.date ?? Date.now());
  const iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  $('#dlg-body').innerHTML = `
    <div class="form-head">${cardEl(card)}
      <div><h2 tabindex="-1" autofocus>${editing ? 'Modifier la vente' : 'Vendre'} ${esc(card.name)}</h2><p class="hint">${unitEur(card) ? `Cote actuelle : ${eur(unitEur(card))} l’unité` : esc(card.set ?? '')}</p></div></div>
    <div class="grid2">
      ${!editing && max > 1 ? `<label class="field">Exemplaires vendus
        <div class="stepper"><button type="button" data-step="-1" aria-label="Moins">−</button><input name="sellQty" inputmode="numeric" value="${max}"><button type="button" data-step="1" aria-label="Plus">+</button></div></label>` : ''}
      <label class="field">Prix de vente l’unité (€)<input name="price" inputmode="decimal" required value="${val(suggest)}"></label>
      <label class="field">Frais et port (€)<input name="fees" inputmode="decimal" value="${val(s.fees)}" placeholder="total, facultatif"></label>
      <label class="field">Date<input name="date" type="date" value="${iso}"></label>
      <label class="field">Vendue sur<select name="where"><option value="">—</option>${opts(PLATFORMS, s.where)}</select></label>
      <label class="field">Payé l’unité (€)<input name="buyPrice" inputmode="decimal" value="${val(card.buyPrice)}" placeholder="pour le bénéfice"></label>
    </div>`;
  $('#dlg-actions').innerHTML = `<button value="cancel" class="btn ghost" formnovalidate>Annuler</button><button value="ok" class="btn foil">${editing ? 'Enregistrer' : 'Confirmer la vente'}</button>`;
  $('#dlg-body').onclick = (e) => {
    const step = e.target.closest('[data-step]');
    if (!step) return;
    const input = $('#dlg-form input[name=sellQty]');
    input.value = Math.min(max, Math.max(1, (parseInt(input.value, 10) || 1) + Number(step.dataset.step)));
    buzz(8);
  };
  const dlg = $('#dlg');
  dlg.returnValue = '';
  dlg.onclick = (e) => { if (e.target === dlg) dlg.close('cancel'); };
  dlg.showModal();
  dlg.onclose = async () => {
    if (dlg.returnValue !== 'ok') return;
    const f = new FormData($('#dlg-form'));
    const price = num(f.get('price'));
    if (price == null) return toast('Indique le prix de vente');
    const date = f.get('date') ? new Date(`${f.get('date')}T12:00:00`).getTime() : Date.now();
    const sale = { price, date, ...(num(f.get('fees')) ? { fees: num(f.get('fees')) } : {}), ...(f.get('where') ? { where: f.get('where') } : {}) };
    card.buyPrice = num(f.get('buyPrice'));
    const n = editing ? max : Math.min(max, Math.max(1, parseInt(f.get('sellQty'), 10) || max));
    let sold = card;
    if (!editing && n < max) {
      sold = { ...structuredClone(card), uid: uid(), qty: n, hist: [] };
      card.qty = max - n;
      card.updatedAt = Date.now();
      collection.push(sold);
    }
    sold.list = 'sold';
    sold.sale = sale;
    sold.updatedAt = Date.now();
    await persist(); await snapshot(); renderAll();
    buzz(20);
    const p = saleProfit(sold);
    toast(editing ? 'Vente modifiée' : `Vendue${p != null ? ` : ${eur(p, true)}` : ''}`);
  };
}

// ---------- Chinois simplifié (Chine continentale) ----------
// Pas de liste de cartes gratuite : on choisit l'extension, et la cote vient d'une carte équivalente
// (même illustration) en japonais ou en chinois traditionnel, affichée comme une estimation.
const csMode = () => prefs.source === 'pokemon-cs';
const csSets = () => (idxLoaded['pokemon-cs']?.sets ?? []).filter((x) => !x[3] || x[3] <= today()); // pas celles à venir
const csSetLabel = (x) => `${x[0]} ${x[1]}`;
const csSetOf = (label) => csSets().find((x) => label === csSetLabel(x) || label === x[0] || String(label).startsWith(`${x[0]} `));
const SUFFIX = /\b(ex|EX|GX|V|VMAX|VSTAR|BREAK)\b/;
const fromScan = () => !!$('#results')._fromScan;

function estOf(r) {
  const variants = Object.keys(r.prices ?? {});
  return { key: r.key, refId: r.refId, variant: variants[0] ?? 'normal', name: r.name, set: r.set, number: r.number, img: r.img };
}
function estPrice(est) {
  if (!est) return null;
  const pm = catalogOf(idxLoaded[est.key])?.byRef.get(est.refId)?.[5];
  const v = pm && (pm[est.variant] ?? Object.values(pm)[0]);
  return typeof v === 'number' ? { value: v, currency: idxCurrency(est.key), at: Date.now(), est: true } : null;
}
// nom affiché : nom français + nom chinois simplifié (« Dracaufeu ex · 喷火龙 »)
async function csName(text) {
  return csNameIn(await loadDex().catch(() => null), text);
}
function csNameIn(dex, text) {
  const energy = energyOf(text);
  if (energy) return energyName(energy);
  const id = dex && speciesOfName(dex, text)[0];
  if (!id) return String(text ?? '').replace(/\s*-\s*\d.*$/, '');
  const sp = dex.byId.get(id);
  const suf = String(text).match(SUFFIX)?.[1];
  return `${sp.fr}${suf ? ` ${suf}` : ''} · ${sp.zhs || sp.zht}`;
}
async function openCsForm({ name = '', set = '', number = '', img = '', est = null, refId = null } = {}) {
  await loadIndex('pokemon-cs').catch(() => null);
  const card = {
    uid: uid(), source: 'pokemon-cs', refId, name, set: set || prefs.lastCsSet || (csSets()[0] ? csSetLabel(csSets()[0]) : ''), number, img,
    game: 'Pokémon', lang: 'CNS', qty: 1, condition: 'NM', variant: 'normal', addedAt: Date.now(), ...(est ? { est } : {}),
  };
  const p = estPrice(est);
  if (p) card.price = p;
  openForm({ card, isNew: true });
}
// extension en chinois simplifié qui reprend une extension japonaise, numéros compris
const csSetForJp = (set) => { const x = csSets().find((s) => s[4] && String(set).startsWith(`${s[4]}:`)); return x ? csSetLabel(x) : ''; };
// une carte d'un autre catalogue choisie en mode chinois simplifié : elle sert d'équivalent pour la cote
async function csFromRow(r) {
  await loadIndex(r.key).catch(() => null);
  const alias = catalogOf(idxLoaded[r.key])?.byRef.get(r.refId)?.[6] ?? '';
  const energy = r.number in ENERGY && r.name.startsWith('Énergie') ? r.number : ''; // énergie de base : son code tient lieu de numéro
  return {
    name: energy ? energyName(energy) : await csName(`${r.name} ${alias}`),
    number: energy || (fromScan() ? lastScanNumber : ''),
    img: fromScan() && lastScanThumb ? lastScanThumb : r.img,
    est: estOf(r),
    set: r.csSet || (r.key === 'pokemon-jp' ? csSetForJp(r.set) : ''),
  };
}
// les cartes JP et CN (traditionnel) d'une espèce, pour trouver la même illustration
async function speciesRows(id) {
  const dex = await loadDex();
  const out = [];
  for (const k of ['pokemon-jp', 'pokemon-cn']) {
    const idx = await loadIndex(k).catch(() => null);
    if (!idx) continue;
    for (const r of idx.cards) if (speciesOfName(dex, `${r[1]} ${r[6] ?? ''}`).includes(id)) out.push(rowFromIndex(k, r));
  }
  return out;
}
async function csSearch(q) {
  const status = $('#search-status');
  const [idx, dex] = await Promise.all([loadIndex('pokemon-cs').catch(() => null), loadDex().catch(() => null)]);
  const rows = [];
  if (idx) { const m = matcher(q); for (const r of idx.cards) if (m(r) >= 0) rows.push(rowFromIndex('pokemon-cs', r)); }
  const t = norm(q.trim());
  if (dex && t) {
    const hits = dex.species.filter((sp) => [sp.fr, sp.en].some((n) => norm(n).startsWith(t)) || [sp.zhs, sp.zht, sp.ja].some((n) => n && n.includes(q.trim())) || String(sp.id) === t);
    for (const sp of hits.slice(0, 8)) rows.push({ key: 'pokemon-cs', cs: 'species', species: sp.id, refId: null, name: `${sp.fr} · ${sp.zhs || sp.zht}`, set: 'Choisis l’extension et la cote', number: dexNo(sp.id), img: sprite(sp.id) });
  }
  rows.push({ key: 'pokemon-cs', cs: 'blank', refId: null, name: 'Autre carte en chinois simplifié', set: 'Saisie à la main', number: '', img: '' });
  status.textContent = rows.length > 1
    ? 'Chinois simplifié : choisis le Pokémon, puis l’extension et la carte équivalente pour la cote. Le scan marche aussi.'
    : 'Aucun Pokémon de ce nom. Essaie le nom français, anglais ou chinois, ou saisis la carte à la main.';
  renderResults(rows, false);
}

function estBoxHTML(card) {
  const e = card.est;
  if (!e) return `<p class="hint small">Pas encore de cote. Choisis la même carte en japonais ou en chinois traditionnel (même illustration) : sa cote servira d’estimation.</p>
    <button type="button" class="btn ghost wide" data-est="pick">Choisir l’équivalent</button>`;
  const p = estPrice(e);
  return `<div class="est-row">${e.img ? `<img class="thumb" src="${esc(e.img)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
      <div class="meta"><div class="name">${esc(e.name)}</div><div class="sub">${esc(SOURCES[e.key]?.label ?? '')} · ${esc(e.set)} · ${esc(e.number)}</div></div>
      <div class="amt">${p ? eur(p.currency === 'USD' ? p.value * meta.usdToEur : p.value) : '—'}<small>estimation</small></div></div>
    <div class="est-actions"><button type="button" class="btn ghost small" data-est="pick">Changer</button><button type="button" class="btn ghost small" data-est="clear">Retirer</button></div>`;
}
async function openEstPicker(card, box) {
  box.innerHTML = '<p class="hint small">Recherche des cartes équivalentes…</p>';
  const dex = await loadDex().catch(() => null);
  const nameNow = $('#dlg-form input[name=name]')?.value || card.name;
  const id = dex && speciesOfName(dex, nameNow)[0];
  let rows = [];
  if (id) rows = await speciesRows(id);
  else {
    const m = matcher(nameNow);
    for (const k of ['pokemon-jp', 'pokemon-cn']) { const idx = await loadIndex(k).catch(() => null); if (idx) for (const r of idx.cards) if (m(r) >= 0) rows.push(rowFromIndex(k, r)); }
  }
  rows.sort((a, b) => rowEur(b.key, b.prices) - rowEur(a.key, a.prices));
  const draw = (f = '') => {
    const terms = norm(f).split(/\s+/).filter(Boolean);
    const list = rows.filter((r) => terms.every((t) => norm(`${r.name} ${r.set} ${r.number} ${SOURCES[r.key].label}`).includes(t))).slice(0, 60);
    box.querySelector('.est-list').innerHTML = list.map((r) => `<li data-er="${rows.indexOf(r)}">
      ${r.img ? `<img class="est-img" src="${esc(r.img)}" alt="" loading="lazy">` : '<div class="est-img"></div>'}
      <span class="est-cap"><b>${esc(String(r.number).split('/')[0])}</b> ${esc(r.set)}<br>${rowEur(r.key, r.prices) ? eur(rowEur(r.key, r.prices)) : '—'} · ${r.key === 'pokemon-jp' ? 'JP' : 'CN'}</span></li>`).join('')
      || '<li class="empty">Aucune carte trouvée. Vérifie le nom du Pokémon, ou mets une cote à la main.</li>';
  };
  box.innerHTML = `<p class="hint small">${id ? `${rows.length} cartes de ce Pokémon en japonais et chinois traditionnel.` : 'Tape le nom du Pokémon dans le champ Nom pour mieux cibler.'} Touche celle qui a la même illustration.</p>
    <input type="search" class="est-filter" placeholder="Filtrer : extension, numéro…" aria-label="Filtrer les cartes équivalentes">
    <ul class="est-list"></ul>
    <button type="button" class="btn ghost small" data-est="cancel">Annuler</button>`;
  draw();
  box.querySelector('.est-filter').oninput = (e) => draw(e.target.value);
  box._rows = rows;
}

// ---------- Formulaire ajout / édition ----------
const opts = (arr, sel) => arr.map((v) => `<option ${v === sel ? 'selected' : ''}>${esc(v)}</option>`).join('');
const num = (v) => (v === '' || v == null || isNaN(Number(String(v).replace(',', '.'))) ? null : Number(String(v).replace(',', '.')));
const val = (v) => (v == null ? '' : String(v).replace('.', ','));

function openForm({ card, isNew, variants = [], title }) {
  if (isNew && scanGrading && !card.grading) { card.grading = scanGrading; card.condition = 'Gradée'; }
  if (isNew) scanGrading = null;
  const forTrade = isNew ? pickSide : null;
  const cs = card.source === 'pokemon-cs';
  const manual = card.source === 'manual' || cs;
  const wish = card.list === 'wish';
  const csOpts = cs ? [...csSets().map((x) => csSetLabel(x)), 'Promo', 'Autre'] : [];
  if (cs && card.set && !csOpts.includes(card.set)) csOpts.unshift(card.set);
  $('#dlg-body').innerHTML = `
    <div class="form-head">${cardEl(card)}
      <div><h2 tabindex="-1" autofocus>${esc(title || card.name || 'Nouvelle carte')}</h2><p class="hint">${esc(card.set ?? '')} ${esc(card.number ?? '')}</p></div></div>
    ${manual ? `
      <label class="field">Nom<input name="name" required value="${esc(card.name)}" placeholder="Ex. Dracaufeu ex"></label>
      ${cs ? `<div class="grid2">
        <label class="field span2">Extension (chinois simplifié)<select name="set">${opts(csOpts, card.set)}</select></label>
        <label class="field">Numéro<input name="number" value="${esc(card.number)}" placeholder="ex. 045/207"></label>
        <label class="field">Langue<input value="CN simplifié" disabled></label>
      </div>
      <div class="est-box"><span class="lbl">Cote estimée</span><div id="est-box">${estBoxHTML(card)}</div></div>` : `<div class="grid2">
        <label class="field">Jeu<select name="game">${opts(GAMES, card.game || 'Pokémon')}</select></label>
        <label class="field">Langue<select name="lang">${optsLang(card.lang || 'CN')}</select></label>
        <label class="field">Set<input name="set" value="${esc(card.set)}"></label>
        <label class="field">Numéro<input name="number" value="${esc(card.number)}"></label>
      </div>`}
      <input type="hidden" name="img" value="${esc(card.img)}">
      <label class="btn ghost wide">${card.img ? 'Reprendre la photo' : 'Ajouter une photo'}<input id="dlg-photo" type="file" accept="image/*" capture="environment" hidden></label>` : ''}
    <div class="grid2">
      <label class="field">Quantité
        <div class="stepper"><button type="button" data-step="-1" aria-label="Moins">−</button><input name="qty" inputmode="numeric" value="${card.qty || 1}"><button type="button" data-step="1" aria-label="Plus">+</button></div></label>
      ${isSealed(card) || card.source === 'pokemon-jp' || card.source === 'pokemon-cn' ? `<label class="field">Langue<select name="lang">${optsLang(card.lang || 'FR')}</select></label>` : ''}
      <label class="field" id="cond-field" ${isGraded(card) || isSealed(card) ? 'hidden' : ''}>État<select name="condition">${opts(CONDITIONS, CONDITIONS.includes(card.condition) ? card.condition : 'NM')}</select></label>
      ${variants.length > 1 ? `<label class="field">Version<select name="variant">${opts(variants, card.variant)}</select></label>` : ''}
      ${forTrade ? '' : `<label class="field">Payé l'unité (€)<input name="buyPrice" inputmode="decimal" value="${val(card.buyPrice)}" placeholder="facultatif"></label>`}
      ${wish || (isNew && !forTrade) ? `<label class="field">Objectif wishlist (€)<input name="target" inputmode="decimal" value="${val(card.target)}" placeholder="prix visé"></label>` : ''}
      <label class="field"><span id="manual-label">${isGraded(card) ? 'Cote gradée (€)' : 'Cote manuelle (€)'}</span><input name="manualPrice" inputmode="decimal" value="${val(card.manualPrice)}" placeholder="${isGraded(card) ? 'prix d’une vente récente' : cs ? 'remplace l’estimation' : manual ? 'ta propre estimation' : 'remplace la cote'}"></label>
    </div>
    <div class="grading ${isGraded(card) ? 'on' : ''}" ${isSealed(card) ? 'hidden' : ''}>
      <label class="switch"><span><strong>Carte gradée</strong><br><span class="hint">PSA, CGC, BGS, PCA…</span></span><input type="checkbox" name="graded" ${isGraded(card) ? 'checked' : ''}></label>
      <div class="grid2 grading-fields">
        <label class="field">Société<select name="gradeCo">${opts(GRADERS, card.grading?.co || 'PSA')}</select></label>
        <label class="field">Note<select name="grade">${opts(GRADES, card.grading?.grade || '10')}</select></label>
        <label class="field span2" id="coname-field" ${card.grading?.co === 'Autre' ? '' : 'hidden'}>Nom de la société<input name="coName" autocomplete="off" value="${esc(card.grading?.coName ?? '')}" placeholder="ex. NXR"></label>
        <label class="field span2">Sous-notes<input name="subs" autocomplete="off" value="${esc((card.grading?.subs ?? []).join(' · '))}" placeholder="facultatif : centrage · coins · bords · surface"></label>
        <label class="field span2">N° de certificat<input name="cert" inputmode="numeric" autocomplete="off" value="${esc(card.grading?.cert ?? '')}" placeholder="facultatif, sur l’étiquette"></label>
      </div>
    </div>`;
  $('#dlg-actions').innerHTML = forTrade ? '<button value="cancel" class="btn ghost" formnovalidate>Annuler</button><button value="ok" class="btn foil">Ajouter à l’échange</button>' : isNew
    ? '<button value="wish" class="btn ghost">Mettre en wishlist</button><button value="ok" class="btn foil">Ranger dans le classeur</button>'
    : '<button value="delete" class="btn danger" formnovalidate>Retirer</button><button value="ok" class="btn">Enregistrer</button>';

  const coSel = $('#dlg-form select[name=gradeCo]');
  coSel.onchange = () => { $('#coname-field').hidden = coSel.value !== 'Autre'; };
  const gradedBox = $('#dlg-form input[name=graded]');
  gradedBox.onchange = () => {
    const on = gradedBox.checked;
    $('#dlg-form .grading').classList.toggle('on', on);
    $('#cond-field').hidden = on;
    $('#manual-label').textContent = on ? 'Cote gradée (€)' : 'Cote manuelle (€)';
    $('#dlg-form input[name=manualPrice]').placeholder = on ? 'prix d’une vente récente' : manual ? 'ta propre estimation' : 'remplace la cote';
  };
  $('#dlg-body').onclick = (e) => {
    const eb = e.target.closest('[data-est],[data-er]');
    if (eb && cs) {
      const box = $('#est-box');
      if (eb.dataset.est === 'pick') return openEstPicker(card, box);
      if (eb.dataset.est === 'clear') { delete card.est; delete card.price; box.innerHTML = estBoxHTML(card); return; }
      if (eb.dataset.est === 'cancel') { box.innerHTML = estBoxHTML(card); return; }
      if (eb.dataset.er != null) {
        const r = box._rows[Number(eb.dataset.er)];
        card.est = estOf(r);
        card.price = estPrice(card.est) ?? undefined;
        if (!card.price) delete card.price;
        const nameIn = $('#dlg-form input[name=name]');
        if (nameIn && !nameIn.value.trim()) csName(r.name).then((n) => { nameIn.value = n; });
        if (!card.img) { card.img = r.img; $('#dlg-form input[name=img]').value = r.img; $('.form-head .tcg').outerHTML = cardEl({ img: r.img, name: '' }); }
        box.innerHTML = estBoxHTML(card);
        buzz(10);
        return;
      }
    }
    const step = e.target.closest('[data-step]');
    if (!step) return;
    const input = $('#dlg-form input[name=qty]');
    input.value = Math.max(1, (parseInt(input.value, 10) || 1) + Number(step.dataset.step));
    buzz(8);
  };
  $('#dlg-photo')?.addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const t = await thumbnail(f);
    $('#dlg-form input[name=img]').value = t;
    $('.form-head .tcg').outerHTML = cardEl({ img: t, name: '' });
  });

  const dlg = $('#dlg');
  dlg.returnValue = '';
  dlg.onclick = (e) => { if (e.target === dlg) dlg.close('cancel'); };
  dlg.showModal();
  dlg.onclose = async () => {
    const action = dlg.returnValue;
    if (action === 'delete') {
      if (!confirm(`Retirer « ${card.name} » ?`)) return;
      collection = collection.filter((c) => c.uid !== card.uid);
      toast('Carte retirée');
    } else if (action === 'ok' || action === 'wish') {
      const f = new FormData($('#dlg-form'));
      for (const k of ['name', 'game', 'lang', 'set', 'number', 'img', 'condition', 'variant']) if (f.has(k)) card[k] = f.get(k);
      if (isSealed(card)) card.condition = 'Scellé';
      if (cs) { card.lang = 'CNS'; card.game = 'Pokémon'; if (card.set) { prefs.lastCsSet = card.set; savePrefs(); } }
      if ((card.source === 'pokemon-jp' || card.source === 'pokemon-cn') && ['JP', 'CN', 'KR'].includes(card.lang) && prefs.asianLang !== card.lang) { prefs.asianLang = card.lang; savePrefs(); }
      if (manual && !card.name) card.name = 'Carte sans nom';
      card.qty = Math.max(1, parseInt(f.get('qty'), 10) || 1);
      card.buyPrice = num(f.get('buyPrice'));
      card.manualPrice = num(f.get('manualPrice'));
      if (f.get('graded')) {
        const subs = String(f.get('subs') ?? '').match(/10|[1-9](?:[.,]5)?/g)?.map((x) => x.replace(',', '.')) ?? [];
        card.grading = {
          co: f.get('gradeCo'), grade: f.get('grade'),
          ...(f.get('gradeCo') === 'Autre' && String(f.get('coName') ?? '').trim() ? { coName: String(f.get('coName')).trim().slice(0, 30) } : {}),
          ...(subs.length ? { subs: subs.slice(0, 4) } : {}),
          ...(String(f.get('cert') ?? '').trim() ? { cert: String(f.get('cert')).trim() } : {}),
        };
        card.condition = 'Gradée';
      } else {
        delete card.grading;
        if (card.condition === 'Gradée') card.condition = 'NM';
      }
      if (f.has('target')) card.target = num(f.get('target'));
      if (isNew) card.list = action === 'wish' ? 'wish' : undefined;
      if (card.prices) {
        const v = card.prices[card.variant] ?? Object.values(card.prices)[0];
        if (typeof v === 'number') card.price = { value: v, currency: idxCurrency(card.source), at: Date.now() };
        delete card.prices;
      }
      if (card._full) { card.price = tcgdexPrice(card._full, card.variant) ?? card.price; delete card._full; }
      if (forTrade) return trade.pick(forTrade, card);
      recordCardPoint(card);
      if (isNew) collection.push(card);
      buzz(18);
      toast(isNew ? (card.list === 'wish' ? 'Ajoutée à la wishlist' : 'Rangée dans le classeur') : 'Modifications enregistrées');
    } else {
      delete card._full;
      return;
    }
    await persist();
    await snapshot();
    renderAll();
  };
}

// ---------- Recherche ----------
// Pokémon FR/EN, Pokémon JP, Gundam et Dragon Ball sont des catalogues complets générés chaque nuit (data/*.json) :
// la recherche se fait dans le téléphone, sans accent ni majuscule, par nom (FR ou EN), set ou numéro.
const ALL = 'all';
function renderSources() {
  const entries = [[ALL, { label: 'Tous les jeux' }], ...Object.entries(SOURCES)];
  $('#sources').innerHTML = entries
    .map(([k, s]) => `<button type="button" role="radio" aria-checked="${k === prefs.source}" data-s="${k}" class="${k === prefs.source ? 'on' : ''}">${esc(s.label)}</button>`).join('');
}

function rowFromIndex(key, r) {
  const img = String(r[7] ?? '').startsWith('tp:') ? tcgImg(r[7].slice(3)) : r[7] ? `${r[7]}/low.webp` : SOURCES[key].kind === 'tcgdex' || SOURCES[key].kind === 'cs' || SOURCES[key].sealed ? '' : tcgImg(r[0]);
  return { key, refId: r[0], name: r[1], set: r[2], number: r[3], rarity: r[4], prices: r[5], img, abbr: r[8] ?? '', trend: r[9] ?? null };
}

function matcher(q) {
  const terms = norm(q).split(/\s+/).filter(Boolean);
  const nameQ = terms.filter((t) => !/^\d+$/.test(t)).join(' ');
  return (r) => {
    const hay = norm(`${r[1]} ${r[6] || ''} ${r[2]} ${r[3]}`);
    const nums = String(r[3]).match(/\d+/g) ?? [];
    for (const t of terms) {
      if (hay.includes(t)) continue;
      if (/^\d+$/.test(t) && nums.some((n) => Number(n) === Number(t))) continue;
      return -1;
    }
    // score : nom exact, puis nom qui commence par la recherche, puis le reste
    const n1 = norm(r[1]), n2 = norm(r[6] || '');
    return nameQ && (n1 === nameQ || n2 === nameQ) ? 0 : nameQ && (n1.startsWith(nameQ) || n2.startsWith(nameQ)) ? 1 : 2;
  };
}

async function apiSearch(key, q) {
  const src = SOURCES[key];
  const r = await fetch(`${TCGDEX}/${src.tcgdexLang}/cards?name=${encodeURIComponent(q.trim())}`);
  const list = r.ok ? await r.json() : [];
  return list.slice(0, 60).map((c) => ({ key, refId: c.id, name: c.name, set: c.id.slice(0, c.id.lastIndexOf('-')), number: c.localId, img: c.image ? `${c.image}/low.webp` : '' }));
}

async function search(q) {
  const sel = prefs.source;
  const keys = sel === ALL ? Object.keys(SOURCES) : [sel];
  const status = $('#search-status');
  $('#results').innerHTML = '';
  $('#scan-preview').classList.add('hidden');
  $('#results')._fromScan = false;
  if (!q.trim()) return;
  if (sel === 'pokemon-cs') return csSearch(q);
  status.textContent = sel === ALL ? 'Recherche dans tous les jeux…' : 'Recherche…';
  const match = matcher(q);
  const found = [];
  let missing = 0;
  await Promise.all(keys.map(async (key) => {
    try {
      const idx = await loadIndex(key);
      for (const r of idx.cards) {
        const score = match(r);
        if (score >= 0) found.push({ score, row: rowFromIndex(key, r) });
      }
    } catch {
      if (SOURCES[key].kind === 'tcgdex') { // catalogue pas encore généré : recherche en ligne
        try { (await apiSearch(key, q)).forEach((row) => found.push({ score: 1, row })); } catch { missing++; }
      } else missing++;
    }
  }));
  const order = Object.keys(SOURCES);
  found.sort((a, b) => a.score - b.score || order.indexOf(a.row.key) - order.indexOf(b.row.key) || a.row.name.localeCompare(b.row.name));
  const rows = found.slice(0, 80).map((f) => f.row);
  const label = sel === ALL ? 'tous les jeux' : SOURCES[sel].label;
  status.textContent = rows.length
    ? `${found.length > 80 ? `${found.length} cartes, les 80 plus proches affichées. Ajoute le set ou le numéro pour affiner.` : `${rows.length} carte${rows.length > 1 ? 's' : ''}.`} Touche la bonne.`
    : missing === keys.length
      ? "Les catalogues ne sont pas encore disponibles : lance le workflow « Prix + déploiement » sur GitHub."
      : `Rien pour « ${q} » dans ${label}. Essaie le nom anglais, le numéro seul (ex. 25) ou un autre jeu.`;
  renderResults(rows, sel === ALL || rows.some((r) => r.key !== sel));
}

function renderResults(rows, withSource = false) {
  const results = $('#results');
  results._rows = rows;
  results.innerHTML = rows.map((r, i) => {
    const p = rowEur(r.key, r.prices);
    const have = owned().some((c) => c.source === r.key && c.refId === r.refId);
    return `<li data-i="${i}" class="${r.best ? 'best' : ''}">
      ${r.img ? `<img class="thumb" loading="lazy" src="${esc(r.img)}" alt="">` : '<div class="thumb"></div>'}
      <div class="meta">${r.best ? '<span class="best-tag">La plus ressemblante</span>' : ''}<div class="name">${esc(r.name)}</div>
      <div class="sub">${SOURCES[r.key].sealed
        ? `Scellé · ${esc(r.number)} · ${esc((SEALED_GAME[r.rarity] ?? ['']).join(' ').replace('Pokémon FR', 'Pokémon'))}${r.set && !/^pok[eé]mon /i.test(r.set) ? ` · ${esc(r.set)}` : ''}`
        : `${withSource ? `${esc(r.asCs ? 'Chinois simplifié' : SOURCES[r.key].label)} · ` : ''}${esc(r.asCs ? r.csSet : r.set)} · ${esc(r.number)}${r.rarity ? ` · ${esc(r.rarity)}` : ''}`}</div></div>
      <div class="amt">${p ? eur(p) : ''}${have ? '<small class="hint">déjà au classeur</small>' : ''}</div>
    </li>`;
  }).join('');
}

async function addFromResult(r) {
  // pour un échange, la cote du catalogue suffit : pas de fiche à remplir (sauf carte gradée, scellée, chinois simplifié ou sans cote)
  if (pickSide && !scanGrading && !csMode() && !r.asCs && r.key !== 'pokemon-cs' && !SOURCES[r.key].sealed && rowEur(r.key, r.prices)) return trade.pick(pickSide, cardFromRow(r));
  if (r.key === 'pokemon-cs') {
    if (r.cs === 'species') return openCsForm({ name: r.name, img: fromScan() ? lastScanThumb : '' });
    if (r.cs === 'blank') return openCsForm({ img: fromScan() ? lastScanThumb : '', number: fromScan() ? lastScanNumber : '' });
    return openCsForm({ name: r.name, set: r.set, number: r.number, img: r.img, refId: r.refId });
  }
  if ((csMode() || r.asCs) && SOURCES[r.key]?.game === 'Pokémon' && !SOURCES[r.key].sealed) return openCsForm(await csFromRow(r));
  const src = SOURCES[r.key];
  const card = {
    uid: uid(), source: r.key, refId: r.refId, name: r.name, set: r.set, number: r.number, img: r.img,
    // une carte chinoise a le même numéro que la japonaise : on retient la dernière langue choisie
    game: src.game, lang: r.key === 'pokemon-jp' ? prefs.asianLang || 'JP' : src.lang, qty: 1, condition: 'NM', variant: 'normal', addedAt: Date.now(),
  };
  let variants = [];
  if (src.kind === 'tcgdex' && rowEur(r.key, r.prices)) card.price = { value: rowEur(r.key, r.prices, 'normal'), currency: 'EUR', at: Date.now() };
  if (src.kind === 'tcgdex') {
    $('#search-status').textContent = 'Chargement de la carte…';
    try {
      const full = await (await fetch(`${TCGDEX}/${src.tcgdexLang}/cards/${encodeURIComponent(r.refId)}`)).json();
      card.set = full.set?.name ?? card.set;
      card.img = full.image ? `${full.image}/high.webp` : card.img;
      card.rarity = full.rarity;
      variants = ['normal', ...(full.variants?.holo || full.variants?.reverse ? ['holo'] : [])];
      card.price = tcgdexPrice(full, 'normal') ?? card.price;
      card._full = full;
    } catch {}
    $('#search-status').textContent = '';
  } else if (src.sealed) {
    const [game, lang] = SEALED_GAME[r.rarity] ?? ['Autre', 'FR'];
    Object.assign(card, { game, lang, condition: 'Scellé', variant: 'normal', prices: r.prices, kindLabel: r.number });
    card.rarity = '';
  } else {
    variants = Object.keys(r.prices ?? {});
    card.variant = variants[0] ?? 'Normal';
    card.prices = r.prices;
    card.rarity = r.rarity;
  }
  openForm({ card, isNew: true, variants });
}

// ---------- Scan ----------
let lastScanThumb = '';
let lastScanNumber = '';
const tcgdexSets = {};

async function findPokemonDex(key, n, total) {
  const lang = SOURCES[key].tcgdexLang;
  tcgdexSets[lang] ??= fetch(`${TCGDEX}/${lang}/sets`).then((r) => r.json()).catch((e) => { delete tcgdexSets[lang]; throw e; });
  const sets = (await tcgdexSets[lang]).filter((s) => s.cardCount?.official === total).slice(0, 8);
  const found = await Promise.all(sets.map(async (s) => {
    try {
      const full = await (await fetch(`${TCGDEX}/${lang}/sets/${encodeURIComponent(s.id)}`)).json();
      return (full.cards ?? []).filter((c) => parseInt(c.localId, 10) === n).map((c) => ({
        key, refId: c.id, name: c.name, set: full.name ?? s.name, number: `${c.localId}/${total}`,
        img: c.image ? `${c.image}/low.webp` : '',
      }));
    } catch { return []; }
  }));
  return found.flat();
}

async function findInIndex(key, match) {
  const idx = await loadIndex(key);
  return idx.cards.filter((r) => match(String(r[3]).toUpperCase().replace(/\s/g, ''))).slice(0, 30).map((r) => rowFromIndex(key, r));
}
const sameNumber = (n, total) => (numStr) => {
  const m = numStr.match(/^0*(\d+)\/0*(\d+)$/);
  return m && Number(m[1]) === n && Number(m[2]) === total;
};

// Énergie de base : les versions de ce type sans numéro, la plus ressemblante d'abord
// type illisible : toutes les énergies, la plus ressemblante d'abord
async function energyRows(res) {
  await loadIndex('pokemon-cs').catch(() => null);
  const idx = await loadIndex('pokemon-jp');
  let rows = idx.cards.filter((r) => (res.energy ? energyOf(r[1]) === res.energy : energyOf(r[1])) && !/\d/.test(r[3])).map((r) => rowFromIndex('pokemon-jp', r));
  rows.forEach((r) => { r.name = energyName(energyOf(r.name), false) + (r.name.match(/\s*\(.*$/)?.[0] ?? ''); });
  // la version en chinois simplifié d'une carte japonaise dont l'extension a son équivalente
  const asCs = (r) => ({ ...r, asCs: true, csSet: csSetForJp(r.set), best: false });
  const cs = rows.filter((r) => csSetForJp(r.set));
  // sigle « 30th C » lu : aucun doute
  if (isCs30(res.text) && res.energy && cs.length) return [asCs(cs[0])];
  if (res.photo) {
    const gaps = await imageGaps(res.photo, res.rect ?? { x: 0, y: 0, w: res.photo.width, h: res.photo.height }, rows).catch(() => new Map());
    rows.forEach((r) => { r.imgD = gaps.get(`${r.key}:${r.refId}`) ?? 200; });
    const near = (p, q) => p.imgD - q.imgD;
    rows.sort(near); cs.sort(near);
    if (rows[0]?.imgD <= MAYBE_D) rows[0].best = true;
  }
  // écrite en chinois (« 能量 », le japonais dit « エネルギー ») : les versions chinoises d'abord
  if (res.chinese || isCs30(res.text) || csMode() || prefs.asianLang === 'CN') rows = [...cs.map(asCs), ...rows];
  else if (cs.length) rows.splice(rows.indexOf(cs[0]) + 1, 0, asCs(cs[0]));
  return rows.slice(0, 20);
}

// Cartes dont le nom apparaît dans le texte lu (repli quand le numéro est illisible).
function findByName(text) {
  const t = ` ${norm(text).replace(/[^a-z0-9]+/g, ' ')} `;
  const hits = [];
  for (const key of Object.keys(SOURCES)) {
    const idx = idxLoaded[key];
    if (!idx || SOURCES[key].sealed) continue;
    for (const r of idx.cards) {
      // le trait d'union fait partie du nom (« Poke-lun », « Porygon-Z ») : coupé, « Poke » était trouvé dans « ©2026 Pokémon »
      const n = norm(String(r[1]).replace(/\s+[-–]\s.*$|\s*[(\[].*$/, '')).replace(/[^a-z0-9]+/g, ' ').trim();
      if (n.length >= 4 && n !== 'poke' && n !== 'pokemon' && t.includes(` ${n} `)) hits.push({ len: n.length, row: rowFromIndex(key, r) });
    }
  }
  hits.sort((a, b) => b.len - a.len);
  const best = hits[0]?.len ?? 0;
  return hits.filter((h) => h.len === best).slice(0, 40).map((h) => h.row);
}

// Nom japonais ou chinois lu par l'OCR (souvent incomplet : « カイ リ ») comparé aux noms des catalogues JP et CN.
// Score = part des paires de caractères du nom retrouvées dans le texte lu.
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uff66-\uff9f]/;
const bigrams = (s) => { const out = []; for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2)); return out; };
function findCjkName(text) {
  const read = String(text ?? '').replace(/[^\u3040-\u30ff\u3400-\u9fff\uff66-\uff9fー]/g, '');
  if (read.length < 2) return [];
  const have = new Set(bigrams(read));
  const hits = [];
  for (const key of ['pokemon-jp', 'pokemon-cn']) {
    const idx = idxLoaded[key];
    if (!idx) continue;
    for (const r of idx.cards) {
      const names = [r[1], ...String(r[6] ?? '').split(' · ')].filter((n) => CJK.test(n ?? ''))
        .map((n) => n.replace(/ex$|V(MAX|STAR)?$|GX$/i, '').replace(/[^\u3040-\u30ff\u3400-\u9fff\uff66-\uff9fー]/g, ''));
      let best = 0;
      for (const n of names) {
        if (n.length < 2) continue;
        if (read.includes(n)) { best = Math.max(best, 1 + n.length / 100); continue; }
        const bg = bigrams(n);
        let score = bg.filter((b) => have.has(b)).length / bg.length;
        // noms chinois : un caractère mal lu casse deux paires ; on compte aussi les caractères retrouvés
        if (!/[\u3040-\u30ff]/.test(n)) score = Math.max(score, 0.9 * [...n].filter((ch) => read.includes(ch)).length / n.length - 0.15);
        if (n.length >= 3 && score > best) best = score;
      }
      if (best >= 0.5) hits.push({ best, row: rowFromIndex(key, r) });
    }
  }
  hits.sort((a, b) => b.best - a.best);
  const top = hits[0]?.best ?? 0;
  return hits.filter((h) => h.best >= top - 0.01).slice(0, 40).map((h) => h.row);
}

// ---------- Reconnaissance par l'illustration ----------
let hashIndexP = null;
const loadHashIndex = () => (hashIndexP ??= fetch('data/hashes.json').then((r) => r.json()).then((d) => buildIndex(d.sources)).catch(() => { hashIndexP = null; return null; }));
// anciennes extensions japonaises (Soleil et Lune, Épée et Bouclier) : utiles au chinois simplifié seulement
let oldHashP = null;
const loadOldHashes = () => (oldHashP ??= fetch('data/hashes-jp-old.json').then((r) => r.json()).then((d) => buildIndex(d.sources)).catch(() => { oldHashP = null; return null; }));
const loadJpHashes = async (old) => mergeIndex(await loadHashIndex(), old ? await loadOldHashes() : null);
// la carte telle que repérée, et la carte au fond d'un toploader
const photoHashes = (src, rect) => [...imageHashes(src, rect), ...(rect ? imageHashes(src, inCase(rect)) : [])];
// Écart entre la photo et l'illustration de quelques cartes précises (255 : pas d'empreinte connue)
async function imageGaps(src, rect, rows) {
  const index = await loadHashIndex();
  const want = new Set(rows.map((r) => `${r.key}:${r.refId}`));
  const at = index ? index.ids.map((id, i) => i).filter((i) => want.has(`${index.keys[i]}:${index.ids[i]}`)) : [];
  if (!at.length) return new Map();
  const W = index.w.length / index.ids.length;
  const sub = { keys: at.map((i) => index.keys[i]), ids: at.map((i) => index.ids[i]), w: Uint32Array.from(at.flatMap((i) => [...index.w.slice(i * W, (i + 1) * W)])) };
  return new Map(searchIndex(sub, photoHashes(src, rect), at.length, 254).map((f) => [`${f.key}:${f.id}`, f.d]));
}
// Chinois simplifié : le numéro ne vaut que si l'extension suit la numérotation japonaise (30thC = M6a), ou si
// l'illustration le confirme. Les autres cartes au même numéro sont gardées de côté, en dernier recours.
async function csByNumber(res) {
  await loadIndex('pokemon-cs').catch(() => null);
  if (!res.pokemon.length) return [];
  // le total imprimé (« /208 ») donne l'extension : on compare l'illustration à ses seules cartes d'origine
  const sameNo = res.pokemon.some((p) => csSets().some((x) => x[4] && x[2] === p.total));
  if (res.photo && !sameNo) {
    const m = await csMatch(res.photo, res.rect ?? { x: 0, y: 0, w: res.photo.width, h: res.photo.height }, res.pokemon.map((p) => p.total)).catch(() => null);
    if (m?.rows.length) return m.confident ? m.rows.slice(0, 1) : m.rows;
  }
  const all = [];
  for (const { n, total } of res.pokemon) for (const k of ['pokemon-jp', 'pokemon-cn']) all.push(...await findInIndex(k, sameNumber(n, total)).catch(() => []));
  if (!all.length) return [];
  const gaps = res.photo ? await imageGaps(res.photo, res.rect ?? { x: 0, y: 0, w: res.photo.width, h: res.photo.height }, all).catch(() => new Map()) : new Map();
  all.forEach((r) => { r.imgD = gaps.get(`${r.key}:${r.refId}`); });
  const good = all.filter((r) => r.imgD <= MAYBE_D);
  if (good.length) return good.sort((a, b) => a.imgD - b.imgD || (b.key === 'pokemon-jp') - (a.key === 'pokemon-jp')).slice(0, isSure([{ d: good[0].imgD }]) ? 1 : 8);
  const same = all.filter((r) => r.key === 'pokemon-jp' && csSetForJp(r.set));
  if (same.length) return same;
  res.csMaybe = all;
  return [];
}
// Chinois simplifié : la carte japonaise de même illustration, parmi celles des extensions possibles.
// La même illustration rééditée ailleurs n'est pas une hésitation : c'est le même Pokémon, on garde la première.
async function csMatch(src, rect, totals = []) {
  const none = { rows: [], confident: false };
  const [idx] = await Promise.all([loadIndex('pokemon-jp'), loadIndex('pokemon-cs')]);
  const { bySet, byRef } = catalogOf(idx);
  const names = [...bySet.keys()];
  const hashes = photoHashes(src, rect);
  const look = async (sets) => {
    const from = new Set(sets.flatMap((x) => csSources(x, names)));
    const cards = [...from].flatMap((n) => bySet.get(n));
    if (!cards.length) return none;
    const index = await loadJpHashes([...from].some(isOldJp));
    const found = searchIndex(setIndex(index, 'pokemon-jp', cards), hashes, 12).filter((f) => f.d <= MAYBE_D);
    if (!found.length) return none;
    const rowOf = new Map(cards.map((r) => [String(r[0]), r]));
    const near = found.filter((f) => f.d < found[0].d + SURE_GAP);
    const same = near.every((f) => plainName(rowOf.get(f.id)[1]) === plainName(rowOf.get(found[0].id)[1]));
    const seen = new Set();
    const rows = found.map((f) => ({ ...rowFromIndex('pokemon-jp', rowOf.get(f.id)), imgD: f.d })).filter((r) => { const k = plainName(r.name); if (same && seen.has(k)) return false; seen.add(k); return true; });
    for (const r of rows) {
      const fit = csSetsFor(sets, r.set, 0).map(csSetLabel);
      r.csSet = fit.includes(prefs.lastCsSet) ? prefs.lastCsSet : fit[0] ?? '';
    }
    const confident = same && isSure([found[0]]);
    rows[0].best = confident;
    return { rows, confident, d: found[0].d, id: `pokemon-jp:${byRef.has(found[0].id) ? found[0].id : Number(found[0].id)}` };
  };
  const fit = totals.length ? csSets().filter((x) => totals.includes(x[2])) : [];
  const a = fit.length ? await look(fit) : none;
  return a.rows.length ? a : look(csSets());
}
// Cartes dont l'illustration ressemble le plus à la photo. « sûre » : très proche et nettement devant la suivante.
async function matchImage(src, rect) {
  if (csMode()) {
    const m = await csMatch(src, rect ?? { x: 0, y: 0, w: src.width, h: src.height }).catch(() => null);
    if (m?.rows.length) return m;
  }
  const index = await loadHashIndex();
  if (!index) return { rows: [], confident: false };
  const found = searchIndex(index, photoHashes(src, rect), 8).filter((f) => f.d <= MAYBE_D);
  const rows = [];
  for (const f of found) {
    const keys = f.key === 'pokemon' ? (prefs.source === 'pokemon-en' ? ['pokemon-en', 'pokemon-fr'] : ['pokemon-fr', 'pokemon-en']) : [f.key];
    for (const k of keys) {
      try {
        const cat = catalogOf(await loadIndex(k));
        const r = cat?.byRef.get(f.id);
        if (r) { rows.push({ ...rowFromIndex(k, r), imgD: f.d }); break; }
      } catch {}
    }
    // carte japonaise : sa version chinoise si c'est la langue choisie
    if (f.key === 'pokemon-jp' && prefs.asianLang === 'CN') {
      try {
        const cn = (await loadIndex('pokemon-cn')).cards.find((r) => r[7] === `tp:${f.id}`);
        if (cn) rows.unshift({ ...rowFromIndex('pokemon-cn', cn), imgD: f.d });
      } catch {}
    }
  }
  const confident = isSure(found);
  if (rows[0]) rows[0].best = confident;
  return { rows, confident, d: found[0]?.d, id: found[0] && `${found[0].key}:${found[0].id}` };
}

async function candidatesFor(res) {
  const rows = [];
  for (const { n, total } of res.pokemon) {
    for (const k of ['pokemon-fr', 'pokemon-en']) {
      rows.push(...await findInIndex(k, sameNumber(n, total)).catch(() => findPokemonDex(k, n, total).catch(() => [])));
    }
    rows.push(...await findInIndex('pokemon-jp', sameNumber(n, total)).catch(() => []));
    rows.push(...await findInIndex('pokemon-cn', sameNumber(n, total)).catch(() => []));
  }
  // promos asiatiques : « 217/M-P », « 001/SV-P »
  for (const p of res.promos ?? []) {
    rows.push(...await findInIndex('pokemon-cn', (numStr) => numStr.toUpperCase() === p.raw.toUpperCase()).catch(() => []));
  }
  for (const code of res.codes) {
    for (const key of ['gundam', 'dbs-fw', 'dbs-masters', 'one-piece']) rows.push(...await findInIndex(key, (numStr) => numStr === code || numStr.startsWith(code)).catch(() => []));
  }
  return rows;
}

// Langue de la carte d'après les petits mots imprimés en bas (faiblesse, résistance, retraite…).
// Une carte japonaise n'en a aucun : si l'appli a reconnu une carte Pokémon sans ces mots, elle est sans doute JP.
function detectLang(text) {
  const t = norm(text);
  if (/faiblesse|resistance\b.*retraite|retraite|talent/.test(t)) return 'pokemon-fr';
  if (/weakness|retreat|ability/.test(t)) return 'pokemon-en';
  if (/pokemon|nintendo|creatures/.test(t)) return 'pokemon-jp';
  return null;
}

// Classe les candidates : code de set lu sur la carte, langue, ressemblance de l'illustration, source choisie.
async function rankCandidates(rows, res) {
  const codes = new Set(res.setCodes ?? []);
  const lang = detectLang(res.text);
  rows.forEach((r) => {
    r.setHit = !!r.abbr && codes.has(r.abbr.toUpperCase());
    // l'OCR ne distingue pas le japonais du chinois : on suit la langue asiatique choisie la dernière fois
    const asian = lang === 'pokemon-jp' && prefs.asianLang === 'CN' ? 'pokemon-cn' : lang;
    r.langHit = !!asian && r.key === asian;
  });
  if (rows.length > 1 && res.live && res.photo) {
    $('#search-status').textContent = 'Comparaison avec les images des cartes…';
    const pool = rows.some((r) => r.setHit) ? rows.filter((r) => r.setHit) : rows;
    await rankByImage(res.photo, res.rect, pool, 12);
  }
  const sel = prefs.source;
  const better = (a, b) => (b.setHit - a.setHit) || (b.langHit - a.langHit) || ((a.dist ?? 999) - (b.dist ?? 999)) || ((b.key === sel) - (a.key === sel));
  rows.sort(better);
  const [first, second] = rows;
  if (first && (!second
      || (first.setHit && !second.setHit)
      || (first.langHit && !second.langHit && (first.dist == null || second.dist == null || second.dist - first.dist > -8))
      || (first.setHit === second.setHit && first.langHit === second.langHit && first.dist != null && (second.dist == null || second.dist - first.dist > 12)))) first.best = true;
  return rows;
}

// Gradage lu sur l'étiquette d'un boîtier : pré-remplit la fiche de la carte qu'on ajoute ensuite
let scanGrading = null;
function gradingFromSlab(sl) {
  const co = GRADERS.includes(sl.co) ? sl.co : 'Autre';
  return {
    co, grade: GRADES.includes(sl.grade) ? sl.grade : '10',
    ...(co === 'Autre' ? { coName: sl.co } : {}),
    ...(sl.subs?.length === 4 ? { subs: sl.subs } : {}),
    ...(sl.cert ? { cert: sl.cert } : {}),
  };
}

async function handleScanResult(res) {
  const status = $('#search-status');
  scanGrading = res.slab ? gradingFromSlab(res.slab) : null;
  if (res.slab) return handleSlab(res);
  const preview = $('#scan-preview');
  lastScanThumb = res.thumb;
  lastScanNumber = res.pokemon?.[0]?.raw ?? res.promos?.[0]?.raw ?? res.energy ?? '';
  $('#results')._fromScan = true;
  preview.src = res.thumb;
  preview.classList.remove('hidden');
  if (res.energy && !res.pokemon.length && !res.codes.length && !res.promos?.length) {
    const found = await energyRows(res).catch(() => []);
    if (found.length) {
      buzz(20);
      status.textContent = found.length === 1 ? `${found[0].name} reconnue.` : `${found[0].name} reconnue. Touche celle qui a la même illustration.`;
      renderResults(found, true);
      return found.length === 1 ? addFromResult(found[0]) : undefined;
    }
  }
  let rows = csMode() ? await csByNumber(res) : await candidatesFor(res);
  const read = [...res.pokemon.map((p) => p.raw), ...res.codes, ...(res.promos ?? []).map((p) => p.raw)].join(', ');
  let byName = false;
  if (!rows.length) {
    await Promise.all(Object.keys(SOURCES).filter((k) => !SOURCES[k].sealed).map((k) => loadIndex(k).catch(() => null)));
    if (res.imageRows) res.byImage = 'sure';
    rows = res.imageRows ?? [];
    // une illustration reconnue à coup sûr vaut mieux qu'un nom deviné dans un texte mal lu
    if (!rows.length && res.photo) {
      const m = await matchImage(res.photo, res.rect ?? (res.live ? { x: 0, y: 0, w: res.photo.width, h: res.photo.height } : undefined)).catch(() => null);
      if (m?.confident) { rows = m.rows; res.byImage = 'sure'; }
    }
    if (!rows.length && !csMode()) rows = findByName(res.text);
    if (!rows.length) rows = findCjkName(res.text);
    // l'illustration : comparée aux empreintes du catalogue (quelques millisecondes)
    if (!rows.length && res.photo) {
      status.textContent = 'Numéro illisible : comparaison de l’illustration…';
      try {
        const m = await matchImage(res.photo, res.rect ?? (res.live ? { x: 0, y: 0, w: res.photo.width, h: res.photo.height } : undefined));
        if (m.rows.length) { rows = m.rows; res.byImage = m.confident ? 'sure' : 'maybe'; }
      } catch {}
    }
    // dernier recours : lire le nom imprimé en japonais ou en chinois (modèle chargé à la demande)
    if (!rows.length && res.photo && (csMode() || !(res.pokemon.length || res.codes.length || res.promos?.length))) {
      status.textContent = 'Numéro illisible : lecture du nom japonais ou chinois…';
      try {
        const dex = csMode() ? await loadDex().catch(() => null) : null;
        const t = await readCjkName(res.photo, res.rect, csMode() ? 'chi_sim' : prefs.asianLang === 'CN' ? 'chi_tra' : 'jpn', dex ? (s) => dex.speciesOf(s).length > 0 : undefined);
        // « 基本…能量 » : une énergie dont le symbole n'est pas un caractère, inutile de chercher ce nom
        const name = t.replace(/\s/g, ''); // la lecture sépare les caractères
        if (/基本.{0,3}(能|エネ)/.test(name)) {
          const e = await energyRows({ ...res, chinese: /能量/.test(name) });
          if (e.length) { buzz(20); status.textContent = 'Énergie de base : touche celle qui a le même symbole.'; return renderResults(e, true); }
        }
        rows = findCjkName(t);
        // chinois simplifié : le nom lu donne le Pokémon, puis ses cartes JP / CN pour retrouver l'illustration
        if (csMode()) {
          const id = dex && dex.speciesOf(t)[0];
          if (id) rows = await speciesRows(id);
        }
        res.text += `\n${t}`;
      } catch {}
    }
    byName = rows.length > 0;
    if (!rows.length && res.csMaybe) rows = res.csMaybe;
  }
  rows = await rankCandidates(rows, res);
  buzz(rows.length ? 20 : [10, 60, 10]);
  if (rows.length === 1 && !byName) { status.textContent = read ? `Numéro ${read} lu.` : `Carte reconnue à son illustration : ${rows[0].name}.`; renderResults(rows, true); return addFromResult(rows[0]); }
  if (!rows.length && csMode() && !res.promos?.length) {
    status.textContent = `Carte en chinois simplifié${lastScanNumber ? ` n° ${lastScanNumber}` : ''} : Pokémon non reconnu, indique son nom puis choisis la carte équivalente pour la cote.`;
    $('#results').innerHTML = '';
    return openCsForm({ number: lastScanNumber, img: lastScanThumb });
  }
  if (!rows.length && res.promos?.length) {
    const p = res.promos[0];
    // le nom : celui d'une carte connue qui ressemble au nom lu en chinois ou japonais, sinon rien
    let name = '';
    if (res.photo) {
      status.textContent = `Carte promo ${p.raw} lue. Lecture du nom…`;
      try {
        await Promise.all(['pokemon-jp', 'pokemon-cn'].map((k) => loadIndex(k).catch(() => null)));
        const read = await readCjkName(res.photo, res.rect, csMode() ? 'chi_sim' : prefs.asianLang === 'JP' ? 'jpn' : 'chi_tra');
        const named = findCjkName(read);
        if (named.length) name = String(named[0].name).replace(/\s*-\s*\d.*$/, '');
        // chinois simplifié : le Pokémon d'après son nom chinois (noms du Pokédex)
        if (csMode()) { const n = await csName(read); if (n.includes(' · ')) name = n; }
      } catch {}
    }
    status.textContent = `Carte promo ${p.raw} lue. Les promos asiatiques ne sont dans aucun catalogue gratuit : la fiche est pré-remplie${name ? '' : ', ajoute le nom'}.`;
    $('#results').innerHTML = '';
    if (csMode()) return openCsForm({ name: name && !name.includes(' · ') ? await csName(name) : name, number: p.raw, img: lastScanThumb, set: 'Promo' });
    return openForm({
      card: { uid: uid(), source: 'manual', name, set: `Promo ${p.set}`, number: p.raw, img: lastScanThumb, game: 'Pokémon', lang: prefs.asianLang || 'CN', qty: 1, condition: 'NM', addedAt: Date.now() },
      isNew: true,
    });
  }
  if (csMode() && rows.length) status.textContent = `Chinois simplifié : touche la carte qui a la même illustration, elle servira pour la cote. ${rows[0].csSet ? 'L’extension est proposée, vérifie-la.' : 'Tu choisiras ensuite l’extension.'}`;
  else if (res.byImage) status.textContent = res.byImage === 'sure'
    ? `Numéro illisible, carte reconnue à son illustration : « ${rows[0].name} ». Vérifie et touche-la.`
    : 'Numéro illisible. Voici les cartes dont l’illustration ressemble le plus : touche la bonne.';
  else if (byName) status.textContent = `Numéro illisible, mais le nom « ${rows[0].name} » a été reconnu. Touche la bonne carte.`;
  else if (!read) {
    status.innerHTML = `Numéro illisible. Rapproche la carte, à plat et sans reflet sur le bas, ou tape le nom.
      <details><summary>Texte lu</summary><small>${esc(res.text.replace(/\s+/g, ' ').trim().slice(0, 300)) || 'rien'}</small></details>`;
  } else if (!rows.length) { status.textContent = `Numéro ${read} lu, mais aucune carte ne correspond dans les catalogues. Tu peux la saisir à la main.`; $('#q').value = res.codes[0] ?? ''; }
  else status.textContent = `Numéro ${read} lu${rows[0].best ? '' : ', plusieurs cartes possibles'}. Touche la bonne carte.`;
  renderResults(rows.slice(0, 60), true);
}

async function handleSlab(res) {
  const sl = res.slab;
  const status = $('#search-status');
  $('#scan-preview').src = res.thumb;
  $('#scan-preview').classList.remove('hidden');
  lastScanThumb = res.thumb;
  await Promise.all(Object.keys(SOURCES).filter((k) => !SOURCES[k].sealed).map((k) => loadIndex(k).catch(() => null)));
  let rows = await candidatesFor(res);
  if (!rows.length && sl.name) {
    rows = findByName(sl.name);
    // le numéro de l'étiquette départage les cartes du même nom
    if (sl.number) {
      const n = Number(sl.number);
      const same = rows.filter((r) => parseInt(String(r.number), 10) === n || String(r.number).replace(/^\D+/, '').startsWith(sl.number));
      if (same.length) rows = same;
    }
  }
  rows = rows.length ? await rankCandidates(rows, res) : [];
  const label = `${gradeText({ grading: scanGrading })}${sl.subs?.length === 4 ? ` (${sl.subs.join(' / ')})` : ''}`;
  buzz(20);
  const manual = () => openForm({
    card: {
      uid: uid(), source: 'manual', name: sl.name || '', set: [sl.year, sl.set].filter(Boolean).join(' '), number: sl.number || '',
      img: lastScanThumb, game: 'Pokémon', lang: sl.lang || 'FR', qty: 1, condition: 'Gradée', grading: scanGrading, addedAt: Date.now(),
    },
    isNew: true,
  });
  if (!rows.length) {
    status.innerHTML = `Carte gradée lue : <b>${esc(sl.name || '?')}</b>${sl.number ? ` n° ${esc(sl.number)}` : ''}, ${esc(label)}. Elle n’est dans aucun catalogue (carte chinoise ou promo rare ?) : la fiche est pré-remplie, vérifie-la.`;
    $('#results').innerHTML = '';
    return manual();
  }
  status.innerHTML = `Carte gradée lue : ${esc(label)}. Touche la bonne carte, le gradage sera pré-rempli. <button type="button" class="linkish" id="slab-manual">Pas dans la liste ? Saisir à la main</button>`;
  $('#slab-manual').onclick = manual;
  renderResults(rows.slice(0, 40), true);
}

async function onScan(file) {
  $('#results').innerHTML = '';
  $('#scan-preview').classList.add('hidden');
  const status = $('#search-status');
  status.textContent = 'Lecture de la photo…';
  try {
    const res = await scanCard(file, (m) => {
      const p = typeof m.progress === 'number' ? ` ${Math.round(m.progress * 100)} %` : '';
      status.textContent = m.status === 'recognizing text' ? `Lecture du numéro…${p}` : `Préparation de la lecture…${p}`;
    });
    await handleScanResult(res);
  } catch (e) {
    status.textContent = e.message;
  }
}

// ---------- Scanner caméra en direct ----------
let live = null;
function frameRectInVideo() {
  const video = $('#scan-video');
  const frame = $('#scan-frame').getBoundingClientRect();
  const box = video.getBoundingClientRect();
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return null;
  const scale = Math.max(box.width / vw, box.height / vh); // object-fit: cover
  const ox = (box.width - vw * scale) / 2, oy = (box.height - vh * scale) / 2;
  const x = (frame.left - box.left - ox) / scale, y = (frame.top - box.top - oy) / scale;
  const w = frame.width / scale, h = frame.height / scale;
  return { x: Math.max(0, x), y: Math.max(0, y), w: Math.min(w, vw - Math.max(0, x)), h: Math.min(h, vh - Math.max(0, y)) };
}

async function openScanner() {
  if (!navigator.mediaDevices?.getUserMedia) return $('#scan-input').click();
  const dlg = $('#scanner');
  const hint = $('#scan-hint');
  dlg.classList.remove('done');
  dlg.showModal();
  // catalogues préchargés pendant que la caméra démarre (recherche instantanée ensuite)
  Object.keys(SOURCES).filter((k) => !SOURCES[k].sealed).forEach((k) => loadIndex(k).catch(() => {}));
  live = new LiveScanner($('#scan-video'), {
    getFrameRect: frameRectInVideo,
    onStatus: (t) => { hint.textContent = t; },
    onResult: async (res) => {
      dlg.classList.add('done');
      await new Promise((r) => setTimeout(r, 350));
      dlg.close();
      showView('add', { focus: false });
      $('#results').innerHTML = '';
      await handleScanResult(res);
    },
  });
  live.onQuality = (st) => { $('#scan-frame').dataset.q = st; };
  // en direct : même illustration reconnue deux fois de suite avec assurance → on valide
  let lastImg = null;
  live.onImage = async (canvas) => {
    const m = await matchImage(canvas, { x: 0, y: 0, w: canvas.width, h: canvas.height });
    globalThis.__scanDebug?.push(['img', m.d, m.id, m.confident]);
    if (!m.confident) { lastImg = null; return null; }
    if (lastImg === m.id) return m.rows;
    lastImg = m.id;
    return null;
  };
  live.onTorch = (on) => { $('#scan-torch').classList.toggle('on', on); toast('Lampe allumée : il fait sombre'); };
  live.onNameText = (text, cjk) => (cjk ? findCjkName(text) : findByName(text)).length > 0;
  live.cjkPrefer = csMode() ? 'chi_sim' : prefs.asianLang === 'CN' ? 'chi_tra' : 'jpn';
  try {
    await live.start();
    $('#scan-torch').classList.toggle('hidden', !live.canTorch);
    $('#scan-switch').classList.toggle('hidden', !live.canSwitch);
  } catch (e) {
    dlg.close();
    toast(e.name === 'NotAllowedError' ? 'Caméra refusée : choisis une photo à la place' : 'Caméra indisponible : choisis une photo');
    $('#scan-input').click();
  }
}
function closeScanner() {
  live?.stop();
  live = null;
  if ($('#scanner').open) $('#scanner').close();
}

// ---------- Réglages des alertes ----------
async function bgSyncState() {
  if (!('serviceWorker' in navigator) || !('Notification' in window)) return 'none';
  const reg = await navigator.serviceWorker.ready.catch(() => null);
  if (!reg || !('periodicSync' in reg)) return 'none';
  if (Notification.permission === 'denied') return 'denied';
  if (!alertOpts().notify || Notification.permission !== 'granted') return 'off';
  const tags = await reg.periodicSync.getTags().catch(() => []);
  return tags.includes('price-alerts') ? 'on' : 'blocked';
}
async function renderAlertSettings() {
  const o = alertOpts();
  const st = await bgSyncState();
  const msg = {
    none: 'Ce navigateur ne vérifie pas en arrière-plan (iPhone notamment) : les alertes s’affichent sur l’accueil quand tu ouvres l’appli.',
    denied: 'Les notifications sont bloquées pour Classeur dans les réglages du téléphone. Les alertes restent visibles sur l’accueil.',
    off: 'Les alertes s’affichent sur l’accueil. Tu peux aussi être prévenu sans ouvrir l’appli.',
    on: 'Activées : une vérification par jour, après la mise à jour des cotes du soir.',
    blocked: 'Chrome n’autorise la vérification en arrière-plan que pour l’appli installée et utilisée régulièrement. Installe-la sur l’écran d’accueil ; en attendant, les alertes s’affichent à l’ouverture.',
  }[st];
  $('#alerts-settings').innerHTML = `
    <label class="switch"><span><strong>Objectif de wishlist atteint</strong><br><span class="hint">Quand une carte passe sous le prix que tu as fixé</span></span>
      <input type="checkbox" data-al="wish" ${o.wish ? 'checked' : ''}></label>
    <label class="switch"><span><strong>Carte qui bouge</strong><br><span class="hint">Hausse ou baisse sur 7 jours, d’au moins 2 €</span></span>
      <input type="checkbox" data-al="moves" ${o.moves ? 'checked' : ''}></label>
    <div class="chips ${o.moves ? '' : 'hidden'}" id="al-threshold">${[10, 20, 30, 50].map((t) => `<button type="button" data-th="${t}" class="${o.threshold === t ? 'on' : ''}">${t} %</button>`).join('')}</div>
    ${st !== 'none' ? `<label class="switch"><span><strong>Sortie d’une extension</strong><br><span class="hint">Notification la veille et le jour même, pour les jeux que tu collectionnes</span></span>
      <input type="checkbox" data-al="sorties" ${o.sorties ? 'checked' : ''}></label>
    <label class="switch"><span><strong>Me prévenir sans ouvrir l’appli</strong><br><span class="hint">Notification sur ce téléphone</span></span>
      <input type="checkbox" data-al="notify" ${o.notify && st !== 'denied' ? 'checked' : ''} ${st === 'denied' ? 'disabled' : ''}></label>` : ''}
    <p class="hint small">${msg}</p>`;
}
async function setAlertOpt(k, v) {
  prefs.alerts = { ...alertOpts(), [k]: v };
  if (k === 'notify' && v) {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { prefs.alerts.notify = false; toast('Notifications refusées'); }
    else {
      const reg = await navigator.serviceWorker.ready;
      try { await reg.periodicSync.register('price-alerts', { minInterval: 12 * 3600e3 }); } catch {}
      toast('Alertes activées');
    }
  }
  if (k === 'notify' && !v) {
    const reg = await navigator.serviceWorker.ready.catch(() => null);
    await reg?.periodicSync?.unregister('price-alerts').catch(() => {});
  }
  savePrefs();
  renderAlertSettings();
  renderAlerts();
}

// ---------- Export / import ----------
async function deliverFile(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  // sur téléphone : feuille de partage (Drive, WhatsApp, mail…) ; sinon téléchargement
  if (navigator.canShare?.({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function exportJson() {
  const blob = new Blob([JSON.stringify({ version: 3, exportedAt: new Date().toISOString(), collection, history, binders }, null, 2)], { type: 'application/json' });
  return deliverFile(blob, `classeur-${today()}.json`);
}
// Tableau lisible par Excel en français et Google Sheets : séparateur « ; », virgule décimale, UTF-8 avec BOM
const LIST_LABEL = { wish: 'Wishlist', sold: 'Vendue' };
function exportCsv() {
  const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n.toFixed(2).replace('.', ',') : '');
  const day = (t) => (t ? new Date(t).toISOString().slice(0, 10) : '');
  const cell = (v) => { const t = String(v ?? ''); return /[";\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const head = ['Nom', 'Jeu', 'Extension', 'Numéro', 'Langue', 'Rareté', 'État', 'Gradation', 'Quantité', 'Liste',
    'Cote unitaire (€)', 'Valeur (€)', 'Prix d’achat unitaire (€)', 'Plus-value (€)', 'Ajoutée le',
    'Vendue le', 'Prix de vente unitaire (€)', 'Frais (€)', 'Encaissé (€)', 'Bénéfice (€)', 'Vendue sur', 'Catalogue', 'Listes'];
  const order = { undefined: 0, wish: 1, sold: 2 };
  const rows = [...collection].sort((a, b) => (order[a.list] ?? 0) - (order[b.list] ?? 0) || lineEur(b) - lineEur(a)).map((c) => {
    const sold = c.list === 'sold';
    return [c.name, c.game || 'Autre', c.set, c.number, c.lang, c.rarity, isGraded(c) ? 'Gradée' : c.condition, isGraded(c) ? gradeText(c) : '',
      c.qty || 1, LIST_LABEL[c.list] ?? 'Classeur',
      num(unitEur(c) || null), num(sold ? null : lineEur(c) || null), num(c.buyPrice), num(sold ? null : gainOf(c)), day(c.addedAt),
      sold ? day(c.sale?.date) : '', sold ? num(c.sale?.price) : '', sold ? num(c.sale?.fees) : '', sold ? num(saleNet(c)) : '', sold ? num(saleProfit(c)) : '', sold ? c.sale?.where ?? '' : '',
      SOURCES[c.source]?.label ?? (c.source === 'manual' ? 'Saisie à la main' : c.source ?? ''), (c.tags ?? []).join(', ')].map(cell).join(';');
  });
  const blob = new Blob(['﻿' + [head.map(cell).join(';'), ...rows].join('\r\n')], { type: 'text/csv;charset=utf-8' });
  return deliverFile(blob, `classeur-${today()}.csv`);
}
function openExportSheet() {
  const n = collection.length;
  $('#sheet-body').innerHTML = `<div class="sheet-inner"><div class="grabber"></div>
    <h2>Exporter</h2>
    <p class="hint">${n} ligne${n > 1 ? 's' : ''} : classeur, wishlist et ventes.</p>
    <button class="page-cta" data-act="csv"><span class="exp-ico" aria-hidden="true">▦</span><span><strong>Tableau pour Excel ou Sheets</strong><small>Fichier .csv : une ligne par carte, avec cote, prix d’achat, plus-value et ventes</small></span></button>
    <button class="page-cta" data-act="json"><span class="exp-ico" aria-hidden="true">⤓</span><span><strong>Sauvegarde complète</strong><small>Fichier .json à réimporter dans Classeur : cartes, historique de valeur et classeurs</small></span></button>
  </div>`;
  const sheet = $('#sheet');
  sheet.onclick = async (e) => {
    if (e.target === sheet) return sheet.close();
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'csv') { sheet.close(); await exportCsv(); }
    if (act === 'json') { sheet.close(); await exportJson(); }
  };
  sheet.showModal();
}

// ---------- Import d'une collection (Collectr, Dragon Shield, PokéCardex, Cardmarket, tableur, liste collée) ----------
const IMPORT_STATE = { sure: 'reconnue', maybe: 'à vérifier', unknown: 'introuvable', skip: 'ignorée' };
let imp = null;
const numKey = (n) => {
  const s = String(n ?? '').toUpperCase().replace(/\s/g, '');
  const code = s.match(/^([A-Z]{1,5}\d{0,2}[A-Z]?)-(\d{2,3}[A-Z]?)$/);
  if (code) return `${code[1]}-${code[2]}`;
  const m = s.match(/(\d+)/);
  return m ? String(Number(m[1])) : '';
};
const impIndex = new Map(); // catalogue → { byNum, byWord }
async function importIndex(k) {
  if (impIndex.has(k)) return impIndex.get(k);
  const idx = await loadIndex(k).catch(() => null);
  const byNum = new Map(), byWord = new Map(), byId = new Map();
  for (const r of idx?.cards ?? []) {
    byId.set(String(r[0]), r);
    const nk = numKey(r[3]);
    if (nk) { if (!byNum.has(nk)) byNum.set(nk, []); byNum.get(nk).push(r); }
    for (const n of [r[1], ...String(r[6] ?? '').split('·')]) {
      const w = norm(n).split(/\s+/)[0];
      if (!w) continue;
      if (!byWord.has(w)) byWord.set(w, []);
      byWord.get(w).push(r);
    }
  }
  const out = { byNum, byWord, byId };
  impIndex.set(k, out);
  return out;
}
function importSources(line, prefer) {
  const g = norm(`${line.game} ${line.set}`);
  if (/one piece|\bop\d/.test(g) || /^OP\d|^ST\d|^EB\d|^PRB/.test(line.number)) return ['one-piece'];
  if (/gundam|\bgd\d/.test(g) || /^GD\d/.test(line.number)) return ['gundam'];
  if (/dragon ball|dbs|fusion world|masters/.test(g) || /^FB\d|^BT\d/.test(line.number)) return ['dbs-fw', 'dbs-masters'];
  // langue non précisée : celle de la majorité des lignes déjà reconnues dans le fichier, sinon FR, EN et JP
  return { FR: ['pokemon-fr'], EN: ['pokemon-en'], JP: ['pokemon-jp'], CN: ['pokemon-cn'], KR: ['pokemon-en'], Autre: ['pokemon-en'] }[line.lang] ?? (prefer ? [prefer] : ['pokemon-fr', 'pokemon-en', 'pokemon-jp']);
}
async function matchImportLine(line, prefer) {
  if (line.lang === 'CNS') return { state: 'unknown', rows: [] };
  // identifiant TCGplayer : la carte exacte (JP, One Piece, Gundam, Dragon Ball)
  if (line.tp) {
    for (const k of ['pokemon-jp', 'one-piece', 'gundam', 'dbs-fw', 'dbs-masters']) {
      const r = (await importIndex(k)).byId.get(String(line.tp));
      if (r) return { state: 'sure', rows: [rowFromIndex(k, r)] };
    }
  }
  const scored = [];
  const nk = numKey(line.number);
  for (const k of importSources(line, prefer)) {
    const ix = await importIndex(k);
    let cands = nk ? ix.byNum.get(nk) ?? [] : [];
    if (!cands.length) cands = ix.byWord.get(norm(line.name).split(/\s+/)[0]) ?? [];
    for (const r of cands.slice(0, 4000)) {
      const s = scoreRow(line, r);
      if (s.score > 2) scored.push({ k, r, ...s });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const rows = scored.slice(0, 6).map((x) => rowFromIndex(x.k, x.r));
  const best = scored[0], second = scored[1];
  if (!best) return { state: 'unknown', rows: [] };
  const clear = !second || best.score - second.score >= 2;
  const state = best.score >= 9 && clear ? 'sure' : best.score >= 5 ? 'maybe' : 'unknown';
  return { state, rows };
}
// variante de la carte d'après « reverse », « holo »… de l'export
function variantFor(r, printing) {
  const keys = Object.keys(r.prices ?? {});
  if (!keys.length) return null;
  const want = { reverse: /reverse/i, holo: /holo|foil/i, '1st': /1st|first/i, normal: /^normal$/i }[printing] ?? /^normal$/i;
  return keys.find((k) => want.test(k) && !(printing === 'holo' && /reverse/i.test(k))) ?? keys.find((k) => /^normal$/i.test(k)) ?? keys[0];
}
function cardFromImport(line, row) {
  let card;
  if (row) {
    card = cardFromRow(row);
    const v = variantFor(row, line.printing);
    if (v) {
      card.variant = v;
      const p = row.prices?.[v];
      if (typeof p === 'number') card.price = { value: p, currency: idxCurrency(row.key), at: Date.now() };
    }
    if (line.lang && row.key === 'pokemon-jp') card.lang = line.lang === 'CN' ? 'CN' : 'JP';
  } else {
    card = { uid: uid(), source: 'manual', refId: null, name: line.name, set: line.set || line.setCode || '', number: line.number, img: '',
      game: GAMES.find((g) => norm(line.game).includes(norm(g))) || 'Pokémon', lang: line.lang || imp.dominantLang || 'FR', condition: 'NM', variant: 'normal', addedAt: Date.now() };
  }
  card.qty = line.qty || 1;
  card.condition = line.cond || 'NM';
  if (typeof line.buy === 'number') card.buyPrice = line.buy;
  if (line.grading) card.grading = { co: line.grading.co, grade: line.grading.grade };
  // dossiers gardés comme listes, sauf le dossier par défaut des applis (« Main », « Default »…)
  if (imp.keepFolders && line.folder && !/^(main|default|defaut|collection|my collection|ma collection|principal|all|tout|inventory|inventaire)$/i.test(line.folder.trim())) card.tags = [cleanTag(line.folder)];
  card.updatedAt = Date.now();
  return card;
}

async function openImport(text, fileName = '') {
  const { readImport } = await import('./importer.js');
  const parsed = readImport(text);
  if (!parsed.rows.length) { toast('Aucune carte trouvée dans ce fichier'); return; }
  imp = { fileName, format: parsed.format, lines: parsed.rows.map((l, i) => ({ ...l, i, state: 'pending', rows: [], pick: 0 })),
    tab: 'maybe', open: null, keepFolders: new Set(parsed.rows.map((l) => l.folder).filter(Boolean)).size > 1, addUnknown: false, done: false };
  renderImport();
  if (!$('#sheet').open) $('#sheet').showModal();
  // les lignes par paquets, pour que l'écran reste fluide
  for (let i = 0; i < imp.lines.length; i++) {
    const l = imp.lines[i];
    try { Object.assign(l, await matchImportLine(l)); } catch { l.state = 'unknown'; }
    if (i % 25 === 24) { renderImport(); await new Promise((r) => setTimeout(r, 0)); }
    if (!imp) return;
  }
  // 2e passage : les lignes sans langue, dans la langue Pokémon dominante du fichier
  const votes = {};
  for (const l of imp.lines) if (l.state === 'sure' && /^pokemon-(fr|en|jp)$/.test(l.rows[0]?.key)) votes[l.rows[0].key] = (votes[l.rows[0].key] ?? 0) + 1;
  const dominant = Object.entries(votes).sort((a, b) => b[1] - a[1])[0]?.[0];
  imp.dominantLang = dominant ? SOURCES[dominant].lang : null;
  if (dominant) {
    for (const l of imp.lines) {
      if (l.lang || l.state === 'sure' || !/^pokemon/.test(importSources(l)[0])) continue;
      try { const r = await matchImportLine(l, dominant); if (r.rows.length) Object.assign(l, r, { pick: 0 }); } catch {}
    }
  }
  imp.done = true;
  const n = (s) => imp.lines.filter((l) => l.state === s).length;
  imp.tab = n('maybe') ? 'maybe' : n('unknown') ? 'unknown' : 'sure';
  renderImport();
}
function importLineText(l) {
  return `${l.qty > 1 ? `${l.qty} × ` : ''}${l.name || '—'}${l.number ? ` · ${l.number}` : ''}${l.set ? ` · ${l.set}` : ''}${l.lang ? ` · ${langLabel(l.lang)}` : ''}`;
}
function renderImport() {
  if (!imp) return;
  const by = (s) => imp.lines.filter((l) => l.state === s);
  const left = by('pending').length;
  const adding = imp.lines.filter((l) => ((l.state === 'sure' || l.state === 'maybe') && l.rows[l.pick]) || (l.state === 'unknown' && imp.addUnknown && l.name));
  const cards = adding.reduce((a, l) => a + (l.qty || 1), 0);
  const list = by(imp.tab).slice(0, 150);
  const tab = (s, label) => `<button data-itab="${s}" class="${imp.tab === s ? 'on' : ''}">${label} <b>${by(s).length}</b></button>`;
  $('#sheet-body').innerHTML = `<div class="sheet-inner import-sheet"><div class="grabber"></div>
    <h2>Importer une collection</h2>
    <p class="hint">${esc(imp.fileName || (imp.format === 'liste' ? 'Liste collée' : 'Fichier'))} · ${imp.lines.length} ligne${imp.lines.length > 1 ? 's' : ''}${left ? ` · recherche… encore ${left}` : ''}</p>
    <div class="chips">${tab('sure', 'Reconnues')}${tab('maybe', 'À vérifier')}${tab('unknown', 'Introuvables')}${by('skip').length ? tab('skip', 'Ignorées') : ''}</div>
    <ul class="imp-list">${list.map((l) => {
      const r = l.rows[l.pick];
      const open = imp.open === l.i;
      return `<li class="imp-line ${l.state} ${open ? 'open' : ''}">
        <button class="imp-head" data-iline="${l.i}">
          ${r?.img && l.state !== 'unknown' && l.state !== 'skip' ? `<img src="${esc(r.img)}" alt="" loading="lazy">` : '<span class="imp-ph"></span>'}
          <span class="imp-meta"><span class="imp-src">${esc(importLineText(l))}</span>
            <span class="imp-to">${r && l.state !== 'unknown' && l.state !== 'skip' ? `→ ${esc(r.name)} · ${esc(SOURCES[r.key]?.label ?? '')} · ${esc(r.set)} ${esc(r.number)}` : l.state === 'unknown' ? (imp.addUnknown && l.name ? 'ajoutée à la main, sans cote' : 'pas trouvée dans les catalogues') : IMPORT_STATE[l.state]}</span></span>
        </button>
        ${open ? `<div class="imp-pick">
          ${l.rows.length ? `<ul class="rows">${l.rows.map((c, j) => `<li data-ipick="${j}" class="${j === l.pick && l.state !== 'skip' && l.state !== 'unknown' ? 'on' : ''}">
            ${c.img ? `<img class="thumb" src="${esc(c.img)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
            <div class="meta"><div class="name">${esc(c.name)}</div><div class="sub">${esc(SOURCES[c.key]?.label ?? '')} · ${esc(c.set)} · ${esc(c.number)}</div></div>
            <div class="amt">${rowPrice(c.key, c) ? eur(rowPrice(c.key, c)) : ''}</div></li>`).join('')}</ul>` : '<p class="hint">Aucune carte proche dans les catalogues.</p>'}
          <div class="sheet-actions"><button class="btn ghost small" data-iact="skip">${l.state === 'skip' ? 'Reprendre' : 'Ignorer cette ligne'}</button></div>
        </div>` : ''}
      </li>`;
    }).join('') || `<li class="empty">${left ? 'Recherche en cours…' : 'Rien ici.'}</li>`}</ul>
    ${by(imp.tab).length > 150 ? `<p class="hint">Et ${by(imp.tab).length - 150} autres.</p>` : ''}
    <label class="switch"><span>Ajouter les introuvables à la main (sans cote)</span><input type="checkbox" data-iopt="addUnknown" ${imp.addUnknown ? 'checked' : ''}></label>
    ${imp.lines.some((l) => l.folder) ? `<label class="switch"><span>Garder les dossiers comme listes</span><input type="checkbox" data-iopt="keepFolders" ${imp.keepFolders ? 'checked' : ''}></label>` : ''}
    <div class="sheet-actions">
      <button class="btn ghost" data-iact="close">Annuler</button>
      <button class="btn foil" data-iact="add" ${cards && !left ? '' : 'disabled'}>Ajouter ${cards || ''} carte${cards > 1 ? 's' : ''}</button>
    </div></div>`;
  const sheet = $('#sheet');
  sheet.onchange = (e) => { const o = e.target.dataset.iopt; if (o) { imp[o] = e.target.checked; renderImport(); } };
  sheet.onclick = async (e) => {
    if (e.target === sheet) return;
    const t = e.target.closest('[data-itab]');
    if (t) { imp.tab = t.dataset.itab; imp.open = null; return renderImport(); }
    const h = e.target.closest('[data-iline]');
    if (h) { const i = Number(h.dataset.iline); imp.open = imp.open === i ? null : i; return renderImport(); }
    const line = imp.open != null ? imp.lines[imp.open] : null;
    const p = e.target.closest('[data-ipick]');
    if (p && line) { line.pick = Number(p.dataset.ipick); line.state = 'sure'; imp.open = null; buzz(8); return renderImport(); }
    const act = e.target.closest('[data-iact]')?.dataset.iact;
    if (act === 'skip' && line) { line.state = line.state === 'skip' ? (line.rows.length ? 'maybe' : 'unknown') : 'skip'; imp.open = null; return renderImport(); }
    if (act === 'close') { sheet.close(); imp = null; return; }
    if (act === 'add') {
      let added = 0, merged = 0;
      for (const l of adding) {
        const r = l.state === 'unknown' ? null : l.rows[l.pick];
        const card = cardFromImport(l, r);
        // même carte, même version, même état déjà dans le classeur : on ajoute à la quantité
        const same = !card.grading && card.source !== 'manual' && collection.find((c) => !c.list && !isGraded(c) && c.source === card.source && String(c.refId) === String(card.refId) && c.variant === card.variant && c.condition === card.condition);
        if (same) { same.qty = (same.qty || 1) + card.qty; same.updatedAt = Date.now(); if (card.tags) same.tags = [...new Set([...(same.tags ?? []), ...card.tags])]; merged++; }
        else { recordCardPoint(card); collection.push(card); added++; }
        if (card.tags) card.tags.forEach(rememberTag);
      }
      await persist(); await snapshot(); renderAll();
      buzz(30);
      toast(`${cards} carte${cards > 1 ? 's' : ''} importée${cards > 1 ? 's' : ''}${merged ? ` (${merged} ajoutée${merged > 1 ? 's' : ''} à des cartes déjà là)` : ''}`);
      sheet.close(); imp = null;
    }
  };
}
// fenêtre d'entrée : un fichier, ou une liste à coller
function openImportStart() {
  $('#sheet-body').innerHTML = `<div class="sheet-inner"><div class="grabber"></div>
    <h2>Importer une collection</h2>
    <p class="hint">Un export d’une autre appli (Collectr, Dragon Shield, PokéCardex, Pokellector…), ton stock Cardmarket ou un tableur en .csv. Les colonnes sont reconnues toutes seules.</p>
    <label class="btn foil wide">Choisir un fichier<input id="imp-file" type="file" accept=".csv,.tsv,.txt,text/csv,text/plain,application/json" hidden></label>
    <div class="or">ou colle une liste</div>
    <textarea id="imp-text" rows="6" placeholder="2 Dracaufeu ex 125/197&#10;Pikachu 025/165&#10;1 OP05-119 Monkey D. Luffy" aria-label="Liste de cartes"></textarea>
    <div class="sheet-actions"><button class="btn" data-iact="paste">Analyser la liste</button></div></div>`;
  const sheet = $('#sheet');
  sheet.onchange = null;
  $('#imp-file').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    if (/\.json$/i.test(f.name)) { sheet.close(); return importJson(f); }
    openImport(await f.text(), f.name);
  };
  sheet.onclick = (e) => {
    if (e.target === sheet) return sheet.close();
    if (e.target.closest('[data-iact=paste]')) { const t = $('#imp-text').value; if (t.trim()) openImport(t, 'Liste collée'); }
  };
  if (!sheet.open) sheet.showModal();
}

async function importJson(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.collection)) throw new Error('ce fichier ne vient pas de Classeur');
    if (!confirm(`Remplacer le classeur actuel par ${data.collection.length} cartes ?`)) return;
    collection = data.collection;
    history = data.history ?? [];
    if (Array.isArray(data.binders)) { binders = data.binders; await saveBinders(); }
    await persist();
    await save('history', history);
    renderAll();
    toast('Classeur importé');
  } catch (e) {
    $('#refresh-status').textContent = `Import impossible : ${e.message}.`;
  }
}

// ---------- Partage et teams ----------
const cardKey = (c) => (c.refId != null && c.source && c.source !== 'manual' ? `${c.source}:${c.refId}` : `${norm(c.name)}|${norm(c.number)}`);
const initials = (n) => esc(String(n || '?').trim().slice(0, 1).toUpperCase());
// ---------- Surnom et icône ----------
// Icônes maison (aucun personnage sous licence), sur une pastille de couleur.
const AVATAR_ICONS = {
  etoile: 'M12 2.5l2.9 6 6.6.8-4.9 4.5 1.3 6.5L12 17l-5.9 3.3 1.3-6.5-4.9-4.5 6.6-.8z',
  eclair: 'M13.5 2 4.5 13.5H11L9.5 22l10-12.5H13z',
  flamme: 'M12 2c1 3.5 5.5 5.5 5.5 11a5.5 5.5 0 0 1-11 0c0-2.6 1.3-4.2 2.6-5.3.1 1.6.8 2.8 2 3.3C10.6 8.6 11 5 12 2z',
  goutte: 'M12 2.5S5.5 10 5.5 14.5a6.5 6.5 0 0 0 13 0C18.5 10 12 2.5 12 2.5z',
  feuille: 'M20 3.5C9 3.5 4 9 4 15c0 1.8.5 3.4 1.3 4.7C7 13 11 10 15 8.5 11.5 11 8.5 15 7.3 20.8 8.6 21.6 10.2 22 12 22c6 0 8.5-6 8-18.5z',
  lune: 'M14.5 2.5a9.5 9.5 0 1 0 7 15.8A8 8 0 0 1 14.5 2.5z',
  couronne: 'M3 7.5l4.5 4 4.5-7 4.5 7 4.5-4-2 11.5H5z',
  diamant: 'M6.5 3h11L22 9l-10 12.5L2 9z',
  bouclier: 'M12 2 4 5v6.5c0 5 3.4 9.3 8 10.5 4.6-1.2 8-5.5 8-10.5V5z',
  coeur: 'M12 21s-8.5-5.3-8.5-11.2A4.8 4.8 0 0 1 12 6.6a4.8 4.8 0 0 1 8.5 3.2C20.5 15.7 12 21 12 21z',
  epee: 'M20.5 2.5 21.5 3.5 10 15l1.5 1.5-1.5 1.5-1.5-1.5L6 19l1 2-2 1-3-3 1-2 2 1 2.5-2.5L6 14l1.5-1.5L9 14z',
  carte: 'M7 2.5h10a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2zm5 5.5a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
};
const AVATAR_COLORS = ['#ffd866', '#ff9f5a', '#ff8fa3', '#b9a2ff', '#8fb8ff', '#8ee8dc', '#7bdcaa', '#efeaf8'];

function avatarOf(p = {}, size = '') {
  const a = p.avatar;
  if (a?.type === 'icon' && AVATAR_ICONS[a.icon]) {
    return `<span class="avatar-img ${size}" style="background:${esc(a.color || AVATAR_COLORS[0])}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${AVATAR_ICONS[a.icon]}"/></svg></span>`;
  }
  if (a?.type === 'card' && a.img) return `<span class="avatar-img card ${size}" style="background-image:url('${esc(a.img)}')"></span>`;
  if (p.photo) return `<img class="avatar-img ${size}" src="${esc(p.photo)}" alt="" referrerpolicy="no-referrer">`;
  return `<span class="avatar-img ${size}" style="background:var(--foil)">${initials(p.name)}</span>`;
}
const avatar = (photo, name) => avatarOf({ photo, name });

// mon identité affichée aux autres : surnom et icône choisis, sinon nom et photo Google
function myIdentity() {
  const u = sync?.user;
  return {
    name: prefs.nickname || u?.displayName || 'Moi',
    photo: u?.photoURL || '',
    avatar: prefs.avatar ?? null,
  };
}

function renderMe() {
  const me = myIdentity();
  $('#me-body').innerHTML = `
    <div class="who">${avatarOf(me)}
      <div><strong>${esc(me.name)}</strong><div class="hint">${prefs.nickname || prefs.avatar ? 'Visible dans tes teams et sur ton lien public' : 'Choisis un surnom et une icône'}</div></div></div>
    <button class="btn ghost wide" id="me-edit">Modifier mon profil</button>`;
  $('#me-edit').onclick = openProfileEditor;
}

function openProfileEditor() {
  const u = sync?.user;
  const draft = { nickname: prefs.nickname ?? '', avatar: prefs.avatar ?? { type: 'icon', icon: 'etoile', color: AVATAR_COLORS[3] } };
  if (!prefs.avatar && u?.photoURL) draft.avatar = { type: 'google' };
  let tab = draft.avatar.type === 'card' ? 'card' : draft.avatar.type === 'google' ? 'google' : 'icon';
  const cards = [...owned()].filter((c) => c.img).sort((a, b) => unitEur(b) - unitEur(a)).slice(0, 12);
  const draw = () => {
    const shown = { name: draft.nickname || u?.displayName || 'Moi', photo: u?.photoURL || '', avatar: draft.avatar.type === 'google' ? null : draft.avatar };
    const iconSel = draft.avatar.type === 'icon' ? draft.avatar : { icon: 'etoile', color: AVATAR_COLORS[3] };
    $('#sheet-body').innerHTML = `
      <div class="sheet-inner">
        <div class="grabber"></div>
        <div class="me-preview">${avatarOf(shown, 'xl')}<strong>${esc(shown.name)}</strong></div>
        <label class="field">Surnom<input id="me-nick" maxlength="20" value="${esc(draft.nickname)}" placeholder="${esc(u?.displayName?.split(' ')[0] || 'Ton surnom')}"></label>
        <div class="seg" id="me-tabs" style="margin-top:14px">
          <button data-t="icon" class="${tab === 'icon' ? 'on' : ''}">Icône</button>
          <button data-t="card" class="${tab === 'card' ? 'on' : ''}">Une de mes cartes</button>
          ${u?.photoURL ? `<button data-t="google" class="${tab === 'google' ? 'on' : ''}">Photo Google</button>` : ''}
        </div>
        ${tab === 'icon' ? `
          <div class="icon-grid">${Object.entries(AVATAR_ICONS).map(([k, d]) => `<button data-icon="${k}" class="${iconSel.icon === k ? 'on' : ''}" aria-label="${k}"><svg viewBox="0 0 24 24"><path d="${d}"/></svg></button>`).join('')}</div>
          <div class="swatches">${AVATAR_COLORS.map((c) => `<button data-color="${c}" class="${iconSel.color === c ? 'on' : ''}" style="background:${c}" aria-label="Couleur ${c}"></button>`).join('')}</div>` : ''}
        ${tab === 'card' ? (cards.length ? `<div class="card-pick">${cards.map((c) => `<button data-img="${esc(c.img)}" class="${draft.avatar.img === c.img ? 'on' : ''}" aria-label="${esc(c.name)}">${avatarOf({ avatar: { type: 'card', img: c.img } })}</button>`).join('')}</div>`
          : '<p class="hint">Ajoute des cartes avec image à ton classeur pour en choisir une.</p>') : ''}
        ${tab === 'google' ? '<p class="hint">Ta photo de compte Google sera affichée.</p>' : ''}
        <div class="form-actions"><button class="btn ghost" data-act="cancel">Annuler</button><button class="btn foil" data-act="save">Enregistrer</button></div>
      </div>`;
    $('#me-nick').oninput = (e) => { draft.nickname = e.target.value; $('.me-preview strong').textContent = draft.nickname || u?.displayName || 'Moi'; };
  };
  draw();
  const sheet = $('#sheet');
  sheet.onclick = async (e) => {
    if (e.target === sheet) return sheet.close();
    const t = e.target.closest('[data-t]');
    if (t) {
      tab = t.dataset.t;
      if (tab === 'google') draft.avatar = { type: 'google' };
      if (tab === 'icon' && draft.avatar.type !== 'icon') draft.avatar = { type: 'icon', icon: 'etoile', color: AVATAR_COLORS[3] };
      if (tab === 'card' && draft.avatar.type !== 'card' && cards[0]) draft.avatar = { type: 'card', img: cards[0].img };
      return draw();
    }
    const ic = e.target.closest('[data-icon]');
    if (ic) { draft.avatar = { type: 'icon', icon: ic.dataset.icon, color: draft.avatar.color || AVATAR_COLORS[3] }; buzz(6); return draw(); }
    const co = e.target.closest('[data-color]');
    if (co) { draft.avatar = { type: 'icon', icon: draft.avatar.icon || 'etoile', color: co.dataset.color }; buzz(6); return draw(); }
    const im = e.target.closest('[data-img]');
    if (im) { draft.avatar = { type: 'card', img: im.dataset.img }; buzz(6); return draw(); }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'cancel') sheet.close();
    if (act === 'save') {
      prefs.nickname = draft.nickname.trim().slice(0, 20) || undefined;
      prefs.avatar = draft.avatar.type === 'google' ? undefined : draft.avatar;
      await savePrefs();
      if (sync?.user) { delete teamState.members[sync.user.uid]; sync.schedule(); }
      renderMe();
      sheet.close();
      toast('Profil enregistré');
    }
  };
  if (!sheet.open) sheet.showModal();
}

function profileStats() {
  const mine = owned();
  const total = Math.round(totalEur() * 100) / 100;
  const from = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const past = history.filter((h) => h.day <= from).at(-1) ?? history[0];
  const games = {};
  mine.forEach((c) => { const g = c.game || 'Autre'; games[g] = (games[g] ?? 0) + (c.qty || 1); });
  const top = [...mine].sort((a, b) => unitEur(b) - unitEur(a)).slice(0, 5)
    .map((c) => ({ name: c.name, img: c.img?.startsWith('data:') ? '' : (c.img ?? ''), value: Math.round(unitEur(c) * 100) / 100 }));
  return {
    total, count: mine.reduce((sum, c) => sum + (c.qty || 1), 0), refs: mine.length,
    delta30: past ? Math.round((total - past.total) * 100) / 100 : 0, games, top,
  };
}

// ---------- Partager mon classeur ----------
// copie dans le presse-papiers, sinon affiche le lien à copier à la main
async function copyText(text, done = 'Lien copié') {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch { prompt('Copie ce lien :', text); }
}

async function openShareSheet() {
  const user = sync.user;
  let prof = null;
  if (user) { try { prof = await social.fetchProfile(user.uid); } catch {} }
  const isPublic = !!prof?.public;
  const url = user ? social.shareUrl(user.uid) : '';
  $('#sheet-body').innerHTML = `
    <div class="sheet-inner">
      <div class="grabber"></div>
      <h2 class="sheet-h">Partager mon classeur</h2>
      <div class="panel">
        ${user ? `
          <label class="switch"><span><strong>Lien public</strong><br><span class="hint">Lecture seule, sans compte. Tes prix payés restent privés.</span></span>
            <input type="checkbox" id="pub-toggle" ${isPublic ? 'checked' : ''} aria-label="Activer le lien public"></label>
          <div class="link-box ${isPublic ? '' : 'hidden'}" id="pub-link">
            <input readonly value="${esc(url)}" aria-label="Lien public"><button class="btn" data-act="send-link">Envoyer</button>
          </div>` : `
          <p class="hint">Le lien public demande un compte : c'est lui qui publie ton classeur en ligne.</p>
          <button class="btn google wide" data-act="google">${G_LOGO}Continuer avec Google</button>`}
      </div>
      <div class="panel">
        <strong>Image récap</strong>
        <p class="hint">Valeur, nombre de cartes et tes 3 plus belles cartes, à envoyer sur WhatsApp ou Instagram.</p>
        <button class="btn ghost wide" data-act="image">Créer l'image</button>
      </div>
    </div>`;
  const sheet = $('#sheet');
  $('#pub-toggle')?.addEventListener('change', async (e) => {
    const on = e.target.checked;
    try {
      await social.setPublic(user.uid, on);
      $('#pub-link').classList.toggle('hidden', !on);
      toast(on ? 'Lien public activé' : 'Lien public désactivé');
    } catch (err) { e.target.checked = !on; toast(`Impossible : ${err.code ?? err.message}`); }
  });
  sheet.onclick = async (e) => {
    if (e.target === sheet) return sheet.close();
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'google') { sheet.close(); await doSignIn(); }
    if (act === 'send-link') {
      if (navigator.share) navigator.share({ title: 'Mon classeur', text: 'Regarde ma collection de cartes', url }).catch(() => {});
      else await copyText(url);
    }
    if (act === 'image') {
      e.target.closest('button').textContent = 'Création…';
      const st = profileStats();
      const blob = await social.shareImage({
        name: prefs.nickname || user?.displayName?.split(' ')[0] || 'moi', total: eur(st.total), count: st.count,
        games: Object.keys(st.games).join(', '),
        top: [...owned()].sort((a, b) => unitEur(b) - unitEur(a)).slice(0, 3).map((c) => ({ name: c.name, img: c.img, value: eur(unitEur(c)) })),
      });
      const file = new File([blob], 'mon-classeur.png', { type: 'image/png' });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: 'Mon classeur' }).catch(() => {});
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file.name; a.click(); }
      e.target.closest('button').textContent = 'Créer l’image';
    }
  };
  if (!sheet.open) sheet.showModal();
}

// ---------- Installer l'appli ----------
// Android (Chrome, Edge, Samsung) : la fenêtre d'installation du système. iPhone : un guide pas à pas,
// car Safari ne permet pas d'installer depuis un bouton.
let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; renderInstall(); });
window.addEventListener('appinstalled', () => { installEvt = null; toast('Classeur est installé'); renderInstall(); });
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function devicePlatform() {
  const ua = navigator.userAgent;
  const ios = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return {
    ios,
    android: /android/i.test(ua),
    inApp: /FBAN|FBAV|Instagram|WhatsApp|Snapchat|musical_ly|TikTok|Line\/|GSA\/|LinkedInApp/i.test(ua),
    iosOther: ios && /CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua),
    samsung: /SamsungBrowser/i.test(ua),
    firefox: /Firefox|FxiOS/i.test(ua),
  };
}

function renderInstall() {
  const installed = isStandalone();
  const box = $('#install-body');
  if (box) {
    box.innerHTML = installed
      ? '<p class="hint">Classeur est installé sur cet appareil.</p>'
      : `<p class="hint">Ajoute Classeur à ton écran d’accueil : il s’ouvre en plein écran comme une vraie appli, et marche hors ligne.</p>
         <button class="btn foil wide" id="install-btn">Installer l’appli</button>`;
    $('#install-btn')?.addEventListener('click', installApp);
  }
  const dismissed = localStorage.getItem('classeur-install-hidden');
  $('#install-banner').classList.toggle('hidden', installed || !!dismissed || location.hash.startsWith('#/c/'));
}

async function installApp() {
  if (installEvt) {
    installEvt.prompt();
    const { outcome } = await installEvt.userChoice.catch(() => ({}));
    installEvt = null;
    if (outcome === 'accepted') localStorage.setItem('classeur-install-hidden', '1');
    renderInstall();
    return;
  }
  openInstallGuide();
}

const ICON_SHARE = '<svg viewBox="0 0 24 24"><path d="M12 15V3M7.5 7.5 12 3l4.5 4.5"/><path d="M5 11v8.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V11"/></svg>';
const ICON_ADD = '<svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M12 8v8M8 12h8"/></svg>';
const ICON_DOTS = '<svg viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="12" cy="19" r="1.3"/></svg>';
const ICON_MENU = '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
const key = (svg) => `<span class="key">${svg}</span>`;

function openInstallGuide() {
  const p = devicePlatform();
  let title = 'Installer Classeur';
  let steps;
  if (p.inApp) {
    title = 'Ouvre d’abord le lien dans ton navigateur';
    steps = [
      `Tu es dans le navigateur d’une autre appli (Instagram, WhatsApp…), qui ne permet pas d’installer.`,
      `Touche ${key(ICON_DOTS)} ou ${key(ICON_SHARE)} en haut ou en bas de l’écran.`,
      `Choisis « Ouvrir dans ${p.ios ? 'Safari' : 'Chrome'} » (ou « Ouvrir dans le navigateur »), puis reviens dans Réglages → Installer l’appli.`,
    ];
  } else if (p.ios) {
    steps = [
      `Touche le bouton Partager ${key(ICON_SHARE)} ${p.iosOther ? 'à côté de la barre d’adresse' : 'en bas de l’écran (en haut sur iPad)'}.`,
      `Fais défiler et touche « Sur l’écran d’accueil » ${key(ICON_ADD)}.`,
      `Touche « Ajouter » en haut à droite. L’icône Classeur apparaît sur ton écran d’accueil.`,
    ];
    if (p.iosOther) steps.push('Si « Sur l’écran d’accueil » n’apparaît pas, ouvre le lien dans Safari et recommence.');
  } else if (p.samsung) {
    steps = [`Touche le menu ${key(ICON_MENU)} en bas à droite.`, '« Ajouter la page à » puis « Écran d’accueil ».', 'Confirme avec « Ajouter ».'];
  } else if (p.android) {
    steps = [
      `Touche le menu ${key(ICON_DOTS)} en haut à droite de ${p.firefox ? 'Firefox' : 'Chrome'}.`,
      `Choisis « Installer l’application » ou « Ajouter à l’écran d’accueil ».`,
      'Confirme avec « Installer ». L’icône Classeur apparaît avec tes autres applis.',
    ];
  } else {
    steps = [
      'Dans Chrome ou Edge, clique sur l’icône d’installation à droite de la barre d’adresse.',
      'Ou ouvre ce lien sur ton téléphone et touche Réglages → Installer l’appli.',
    ];
  }
  $('#sheet-body').innerHTML = `
    <div class="sheet-inner">
      <div class="grabber"></div>
      <h2 class="sheet-h">${esc(title)}</h2>
      <ol class="steps">${steps.map((t) => `<li><span>${t}</span></li>`).join('')}</ol>
      ${p.inApp ? '<button class="btn wide" data-act="copy" style="margin-top:14px">Copier le lien de l’appli</button>' : ''}
      <button class="btn ghost wide" data-act="close" style="margin-top:10px">J’ai compris</button>
    </div>`;
  const sheet = $('#sheet');
  sheet.onclick = (e) => {
    if (e.target === sheet) return sheet.close();
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'close') sheet.close();
    if (act === 'copy') {
      const url = location.origin + location.pathname;
      navigator.clipboard?.writeText(url).then(() => toast('Lien copié : colle-le dans ton navigateur'), () => prompt('Copie ce lien :', url));
    }
  };
  if (!sheet.open) sheet.showModal();
}

// ---------- Classeur d'un autre (lien public ou membre de team) ----------
const viewState = { uid: null, tab: 'owned', cards: [], prof: null, from: 'home' };
async function openProfile(uid, from = 'home') {
  Object.assign(viewState, { uid, tab: 'owned', cards: [], prof: null, from });
  showView('profile', { focus: false });
  $('#prof-body').innerHTML = '<p class="hint">Chargement du classeur…</p>';
  try {
    const [prof, cards] = await Promise.all([social.fetchProfile(uid), social.fetchCards(uid)]);
    if (!prof) throw new Error('introuvable');
    Object.assign(viewState, { prof, cards });
    renderProfile();
  } catch (e) {
    $('#prof-body').innerHTML = `<p class="empty">Ce classeur n'est pas partagé, ou le lien a été désactivé.</p>`;
  }
}

function renderProfile() {
  const { prof, cards, tab } = viewState;
  const mineKeys = new Set(owned().map(cardKey));
  const myWish = new Set(wishes().map(cardKey));
  const list = cards.filter((c) => (tab === 'wish' ? c.list === 'wish' : tab === 'trade' ? c.list !== 'wish' && c.tags?.length : c.list !== 'wish')).sort((a, b) => b.value - a.value);
  const nTrade = cards.filter((c) => c.list !== 'wish' && c.tags?.length).length;
  const own = cards.filter((c) => c.list !== 'wish');
  const total = own.reduce((s2, c) => s2 + c.value * (c.qty || 1), 0);
  const isMe = sync.user?.uid === viewState.uid;
  $('#prof-body').innerHTML = `
    <div class="prof-head">${avatarOf(prof)}
      <div><h1>${esc(prof.name || 'Collectionneur')}</h1>
      <div class="prof-stats"><span><b>${eur(total)}</b></span><span><b>${own.reduce((s2, c) => s2 + (c.qty || 1), 0)}</b> cartes</span></div></div></div>
    <div class="seg" id="prof-tabs"><button data-t="owned" class="${tab !== 'wish' ? 'on' : ''}">Classeur</button><button data-t="wish" class="${tab === 'wish' ? 'on' : ''}">Wishlist</button>${nTrade ? `<button data-t="trade" class="${tab === 'trade' ? 'on' : ''}">À vendre / échanger</button>` : ''}</div>
    ${list.length ? `<div class="binder-page"><div class="pockets">${list.map((c) => {
      const tag = !isMe && tab !== 'wish' && myWish.has(cardKey(c)) ? '<span class="qty" style="background:var(--foil)">ta wishlist</span>'
        : c.tags?.length ? `<span class="qty tagged">${esc(c.tags.join(' · ').toLowerCase())}</span>`
        : !isMe && tab === 'wish' && mineKeys.has(cardKey(c)) ? '<span class="qty" style="background:var(--foil)">tu l’as</span>'
        : c.qty > 1 ? `<span class="qty">×${c.qty}</span>` : '';
      return `<button class="pocket" data-pc="${esc(c.uid)}" aria-label="${esc(c.name)}">${cardEl(c, { holo: c.value >= HOLO_FROM })}${tag}${c.value ? `<span class="tag">${eur(c.value * (c.qty || 1))}</span>` : ''}</button>`;
    }).join('')}</div></div>` : `<p class="empty">${tab === 'wish' ? 'Wishlist vide.' : 'Classeur vide pour l’instant.'}</p>`}`;
  $('#prof-tabs').onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) { viewState.tab = b.dataset.t; renderProfile(); } };
  $('#prof-body .pockets')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pc]');
    const c = b && viewState.cards.find((x) => x.uid === b.dataset.pc);
    if (c) openForeignCard(c, prof);
  });
}

// fiche en lecture seule d'une carte d'un autre ; on peut l'ajouter à sa wishlist
function openForeignCard(c, prof) {
  const have = owned().some((x) => cardKey(x) === cardKey(c));
  const wished = wishes().some((x) => cardKey(x) === cardKey(c));
  $('#sheet-body').innerHTML = `
    <div class="sheet-inner">
      <div class="grabber"></div>
      ${cardEl(c, { holo: true, cls: 'big-card' })}
      <div class="sheet-title"><h2>${esc(c.name)}</h2>
        <p>${esc(c.set)}${c.number ? ` · n° ${esc(c.number)}` : ''} · ${esc(langLabel(c.lang))}${c.qty > 1 ? ` · ${c.qty} exemplaires` : ''}</p></div>
      <div class="stat-row"><div><span>${c.value ? eur(c.value) : '—'}</span><small>cote</small></div>
        <div><span>${esc(prof?.name?.split(' ')[0] ?? '')}</span><small>${c.list === 'wish' ? 'la cherche' : 'l’a'}</small></div>
        ${!sync.user && !owned().length ? `<div><span>${esc(c.lang || '—')}</span><small>langue</small></div>` : `<div><span>${have ? 'Oui' : 'Non'}</span><small>dans ton classeur</small></div>`}</div>
      ${!have && !wished && c.list !== 'wish' ? '<button class="btn foil wide" data-act="wish">Ajouter à ma wishlist</button>' : ''}
      ${wished ? '<p class="hint" style="text-align:center">Déjà dans ta wishlist</p>' : ''}
    </div>`;
  bindTilt($('#sheet-body .big-card'));
  const sheet = $('#sheet');
  sheet.onclick = async (e) => {
    if (e.target === sheet) return sheet.close();
    if (e.target.closest('[data-act="wish"]')) {
      collection.push({ uid: uid(), source: c.source, refId: c.refId, name: c.name, set: c.set, number: c.number, img: c.img, rarity: c.rarity,
        game: c.game, lang: c.lang, qty: 1, condition: 'NM', variant: c.variant || 'normal', list: 'wish', addedAt: Date.now(),
        price: c.value ? { value: c.value, currency: 'EUR', at: Date.now() } : null });
      await persist(); renderAll(); buzz(18); sheet.close(); toast('Ajoutée à ta wishlist');
    }
  };
  if (!sheet.open) sheet.showModal();
}

// ---------- Teams ----------
const teamState = { teams: null, sel: null, tab: 'rank', members: {}, cards: {}, loading: false, q: '' };

async function loadTeams(force = false) {
  if (!sync.user) return [];
  if (teamState.teams && !force) return teamState.teams;
  teamState.teams = await social.myTeams(sync.user);
  if (!teamState.teams.some((t) => t.id === teamState.sel)) teamState.sel = teamState.teams[0]?.id ?? null;
  return teamState.teams;
}

async function loadTeamData(team) {
  const ids = team.members;
  await Promise.all(ids.map(async (id) => {
    if (!teamState.members[id]) teamState.members[id] = await social.fetchProfile(id).catch(() => null);
    if (!teamState.cards[id]) teamState.cards[id] = await social.fetchCards(id).catch(() => []);
  }));
}

async function renderTeam(force = false) {
  const body = $('#team-body');
  if (!sync.user) {
    body.innerHTML = `<div class="panel" style="text-align:center"><div class="vault" aria-hidden="true"></div>
      <h2>Collectionne à plusieurs</h2><p class="hint">Crée une team avec tes amis : vous voyez vos classeurs, un classement, qui a quelle carte et les échanges possibles. Il faut un compte.</p>
      <button class="btn google wide" id="team-signin">${G_LOGO}Continuer avec Google</button></div>`;
    $('#team-signin').onclick = doSignIn;
    return;
  }
  if (!teamState.teams || force) body.innerHTML = '<p class="hint">Chargement…</p>';
  let teams;
  try { teams = await loadTeams(force); } catch (e) { body.innerHTML = `<p class="empty">Impossible de charger tes teams (${esc(e.code ?? e.message)}).</p>`; return; }
  const team = teams.find((t) => t.id === teamState.sel);
  body.innerHTML = `
    <div class="team-chips" id="team-chips">${teams.map((t) => `<button data-tid="${t.id}" class="${t.id === teamState.sel ? 'on' : ''}">${esc(t.name)}</button>`).join('')}
      ${teams.length < social.MAX_TEAMS ? '<button data-tid="new">+ Créer une team</button>' : ''}</div>
    ${team ? `
      <div class="team-head"><div><h2>${esc(team.name)}</h2><span class="hint">${team.members.length} membre${team.members.length > 1 ? 's' : ''}</span></div>
        <button class="btn" id="team-invite">Inviter</button></div>
      <div class="seg" id="team-tabs">
        <button data-t="rank" class="${teamState.tab === 'rank' ? 'on' : ''}">Classement</button>
        <button data-t="who" class="${teamState.tab === 'who' ? 'on' : ''}">Qui a quoi</button>
        <button data-t="trade" class="${teamState.tab === 'trade' ? 'on' : ''}">Échanges</button></div>
      <div id="team-tab"><p class="hint">Chargement des classeurs…</p></div>
      <button class="btn ghost wide" id="team-leave">${team.owner === sync.user.uid ? 'Supprimer la team' : 'Quitter la team'}</button>
      ${team.owner === sync.user.uid ? '<button class="btn ghost wide" id="team-newcode">Désactiver l’ancien lien d’invitation</button>' : ''}`
    : `<div class="panel" style="text-align:center"><h2>Pas encore de team</h2><p class="hint">Crée-en une et envoie le lien d'invitation à tes amis. Pour en rejoindre une, ouvre le lien qu'on t'a envoyé ou colle-le ici.</p>
      <button class="btn foil wide" data-new="1">Créer une team</button></div>`}
    <button class="btn ghost wide" id="team-paste">Rejoindre avec un lien</button>`;
  $('#team-chips').onclick = (e) => {
    const b = e.target.closest('[data-tid]');
    if (!b) return;
    if (b.dataset.tid === 'new') return createTeamFlow();
    teamState.sel = b.dataset.tid; renderTeam();
  };
  body.querySelector('[data-new]')?.addEventListener('click', createTeamFlow);
  $('#team-paste').onclick = openPasteJoin;
  if (!team) return;
  $('#team-tabs').onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) { teamState.tab = b.dataset.t; renderTeam(); } };
  $('#team-invite').onclick = () => {
    const url = social.inviteUrl(team);
    const text = `Rejoins ma team « ${team.name} » sur Classeur. Ouvre le lien dans Chrome ou Safari (pas dans Snapchat ni Insta) :`;
    if (navigator.share) navigator.share({ title: `Rejoins la team ${team.name}`, text, url }).catch(() => {});
    else copyText(url, 'Lien d’invitation copié');
  };
  $('#team-leave').onclick = async () => {
    const owner = team.owner === sync.user.uid;
    if (!confirm(owner ? `Supprimer la team « ${team.name} » pour tous ses membres ?` : `Quitter la team « ${team.name} » ?`)) return;
    try {
      if (owner) await social.deleteTeam(sync.user, team, teamState.teams);
      else await social.leaveTeam(sync.user, team, teamState.teams);
      toast(owner ? 'Team supprimée' : 'Tu as quitté la team');
      renderTeam(true);
    } catch (err) { toast(`Impossible : ${err.code ?? err.message}`); }
  };
  $('#team-newcode')?.addEventListener('click', async () => {
    if (!confirm('Créer un nouveau lien d’invitation ? L’ancien ne marchera plus.')) return;
    team.inviteCode = await social.newInviteCode(team);
    toast('Nouveau lien prêt : touche Inviter pour l’envoyer');
  });
  await loadTeamData(team);
  if (teamState.sel === team.id) renderTeamTab(team);
}

function renderTeamTab(team) {
  const box = $('#team-tab');
  const me = sync.user.uid;
  const name = (id) => teamState.members[id]?.name ?? team.memberInfo?.[id]?.name ?? 'Membre';
  const first = (id) => esc(name(id).split(' ')[0]);
  if (teamState.tab === 'rank') {
    const rows = team.members.map((id) => ({ id, p: teamState.members[id], st: teamState.members[id]?.stats ?? {} }))
      .sort((a, b) => (b.st.total ?? 0) - (a.st.total ?? 0));
    box.innerHTML = `<ul class="rows">${rows.map((r, i) => `
      <li data-member="${r.id}" class="${r.id === me ? 'me' : ''}"><span class="rank">${i + 1}</span>
        ${avatarOf(r.p ?? { ...team.memberInfo?.[r.id], name: name(r.id) })}
        <div class="meta"><div class="name">${esc(name(r.id))}</div><div class="sub">${r.st.count ?? 0} cartes</div></div>
        <div class="amt">${eur(r.st.total ?? 0)}${r.st.delta30 ? `<small class="${r.st.delta30 >= 0 ? 'up' : 'down'}">${eur(r.st.delta30, true)} sur 30 j</small>` : ''}</div>
      </li>`).join('')}</ul>`;
    box.onclick = (e) => { const li = e.target.closest('[data-member]'); if (li) openProfile(li.dataset.member, 'team'); };
    return;
  }
  if (teamState.tab === 'who') {
    box.innerHTML = `<div class="tools"><input id="who-q" type="search" placeholder="Nom ou numéro de carte" value="${esc(teamState.q)}"></div><ul class="rows" id="who-res"></ul>`;
    const run = () => {
      teamState.q = $('#who-q').value;
      const terms = norm(teamState.q).split(/\s+/).filter(Boolean);
      const groups = new Map();
      for (const id of team.members) {
        for (const c of teamState.cards[id] ?? []) {
          if (c.list === 'wish') continue;
          if (terms.length && !terms.every((t) => norm(`${c.name} ${c.set} ${c.number}`).includes(t))) continue;
          const k = cardKey(c);
          const g = groups.get(k) ?? { c, who: [] };
          g.who.push({ id, qty: c.qty || 1 });
          groups.set(k, g);
        }
      }
      const list = [...groups.values()].sort((a, b) => b.c.value - a.c.value).slice(0, 80);
      $('#who-res').innerHTML = list.length ? list.map(({ c, who }) => `
        <li>${c.img ? `<img class="thumb" src="${esc(c.img)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
          <div class="meta"><div class="name">${esc(c.name)}</div><div class="sub">${esc(c.set)} ${esc(c.number ?? '')}</div>
          <div class="owners">${who.map((w) => `<b>${w.id === me ? 'toi' : first(w.id)}</b>${w.qty > 1 ? ` ×${w.qty}` : ''}`).join(', ')}</div></div>
          <div class="amt">${c.value ? eur(c.value) : ''}</div></li>`).join('')
        : `<li class="empty">${terms.length ? 'Personne dans la team n’a cette carte.' : 'Aucune carte dans la team pour l’instant.'}</li>`;
    };
    $('#who-q').oninput = run;
    run();
    return;
  }
  // Échanges : wishlists croisées
  const myOwn = new Map(owned().map((c) => [cardKey(c), c]));
  const myWish = wishes();
  const forMe = [];
  const forThem = [];
  for (const id of team.members) {
    if (id === me) continue;
    const theirs = teamState.cards[id] ?? [];
    const theirOwn = new Map(theirs.filter((c) => c.list !== 'wish').map((c) => [cardKey(c), c]));
    myWish.forEach((w) => { const c = theirOwn.get(cardKey(w)); if (c) forMe.push({ id, c }); });
    theirs.filter((c) => c.list === 'wish').forEach((w) => { const c = myOwn.get(cardKey(w)); if (c) forThem.push({ id, c }); });
  }
  const row = ({ id, c }, label) => `<li data-member="${id}">${c.img ? `<img class="thumb" src="${esc(c.img)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
    <div class="meta"><div class="name">${esc(c.name)}</div><div class="sub">${esc(c.set)} ${esc(c.number ?? '')}</div><div class="owners">${label} <b>${first(id)}</b></div></div>
    <div class="amt">${unitEur(c) || c.value ? eur(c.value ?? unitEur(c)) : ''}</div></li>`;
  box.innerHTML = `
    <button type="button" class="page-cta tr-team" data-trade="1"><span><strong>Comparer un échange</strong><small>Vois qui y gagne avant d’accepter</small></span></button>
    <div class="panel"><h2>Ta wishlist, chez eux</h2><ul class="rows">${forMe.length ? forMe.map((m) => row(m, 'chez')).join('') : '<li class="empty">Personne n’a encore une carte de ta wishlist.</li>'}</ul></div>
    <div class="panel"><h2>Leur wishlist, chez toi</h2><ul class="rows">${forThem.length ? forThem.map((m) => row(m, 'recherchée par')).join('') : '<li class="empty">Tu n’as aucune carte de leurs wishlists.</li>'}</ul></div>`;
  box.onclick = (e) => { if (e.target.closest('[data-trade]')) return showView('trade'); const li = e.target.closest('[data-member]'); if (li) openProfile(li.dataset.member, 'team'); };
}

async function createTeamFlow() {
  const name = prompt('Nom de la team ?', 'Les collectionneurs');
  if (name == null) return;
  try {
    const t = await social.createTeam(sync.user, name, teamState.teams ?? []);
    teamState.sel = t.id;
    toast('Team créée : invite tes amis');
    renderTeam(true);
  } catch (e) { toast(`Impossible : ${e.code ?? e.message}`); }
}

// ---------- Liens : #/c/{uid} (classeur partagé), #/join/{team}/{code}/{nom} (invitation) ----------
// L'invitation est gardée sur l'appareil : elle survit à la connexion Google (qui recharge la page)
// et à l'ouverture de l'appli installée sur Android (même stockage que Chrome).
const JOIN_KEY = 'classeur-join';
let pendingJoin = (() => {
  try {
    const j = JSON.parse(localStorage.getItem(JOIN_KEY) ?? 'null');
    return j && Date.now() - j.at < 14 * 864e5 ? j : null;
  } catch { return null; }
})();
function setPendingJoin(j) {
  pendingJoin = j ? { ...j, at: Date.now() } : null;
  try { j ? localStorage.setItem(JOIN_KEY, JSON.stringify(pendingJoin)) : localStorage.removeItem(JOIN_KEY); } catch {}
}
function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  if (parts[0] === 'c' && parts[1]) { openProfile(parts[1], 'link'); return; }
  const inv = social.parseInvite(location.href);
  if (inv) {
    setPendingJoin(inv);
    history_replace();
    openJoinSheet();
  } else if (pendingJoin) {
    openJoinSheet();
  }
}
function history_replace() { window.history.replaceState(window.history.state, '', location.pathname); }

const inviteLink = (j) => `${location.origin}${location.pathname}?j=${encodeURIComponent(j.id)}&c=${encodeURIComponent(j.code)}&n=${encodeURIComponent(j.name)}`;

// Snapchat, Instagram, WhatsApp… ouvrent les liens dans leur propre navigateur, où Google refuse la connexion.
function inAppJoinHtml(j) {
  const p = devicePlatform();
  const url = inviteLink(j);
  const chrome = `intent://${location.host}${location.pathname}?j=${encodeURIComponent(j.id)}&c=${encodeURIComponent(j.code)}&n=${encodeURIComponent(j.name)}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(url)};end`;
  return `
    <p class="hint">Tu es dans le navigateur d’une autre appli (Snapchat, Instagram…). Google n’y autorise pas la connexion : ouvre l’invitation dans ${p.ios ? 'Safari' : 'Chrome'}.</p>
    ${p.android ? `<a class="btn foil wide" href="${esc(chrome)}">Ouvrir dans Chrome</a>` : `<ol class="steps-inline"><li>Touche le menu <b>⋯</b> ou <b>⋮</b> en haut de l’écran</li><li>Choisis « Ouvrir dans Safari » ou « Ouvrir dans le navigateur »</li></ol>`}
    <button class="btn ghost wide" data-act="copy">Copier le lien d’invitation</button>
    <p class="hint small">Si Classeur est déjà installé sur ton téléphone, ouvre-le, va dans Team puis « Rejoindre avec un lien » et colle-le.</p>`;
}

function openJoinSheet() {
  const j = pendingJoin;
  if (!j) return;
  const u = sync.user;
  const inApp = devicePlatform().inApp && !u;
  $('#sheet-body').innerHTML = `
    <div class="sheet-inner account-sheet"><div class="grabber"></div><div class="vault" aria-hidden="true"></div>
      <h2>Rejoindre « ${esc(j.name)} »</h2>
      ${inApp ? inAppJoinHtml(j) : `
      <p class="hint">Les membres verront ton classeur et ta wishlist, avec les cotes. Tes prix payés restent privés.</p>
      ${u ? `<div class="join-as">${u.photoURL ? `<img src="${esc(u.photoURL)}" alt="" referrerpolicy="no-referrer">` : '<span class="avatar"></span>'}
          <div><small>Tu vas rejoindre avec</small><strong>${esc(u.displayName || 'ton compte')}</strong><span class="hint">${esc(u.email ?? '')}</span></div></div>
        <button class="btn foil wide" data-act="join">Rejoindre la team</button>
        <button class="btn ghost wide" data-act="switch">Ce n’est pas le bon compte</button>`
      : `<p class="hint">Connecte-toi avec ton compte Google pour rejoindre la team. Tu pourras choisir le compte.</p>
        <button class="btn google wide" data-act="google">${G_LOGO}Continuer avec Google</button>`}`}
      <button class="btn ghost wide" data-act="no">Pas maintenant</button></div>`;
  const sheet = $('#sheet');
  sheet.onclick = async (e) => {
    if (e.target === sheet) return sheet.close();
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'no') { setPendingJoin(null); sheet.close(); }
    if (act === 'copy') copyText(inviteLink(j), 'Lien d’invitation copié');
    if (act === 'google') { sheet.close(); await doSignIn(); }
    if (act === 'switch') {
      if (!confirm('Changer de compte Google ? Ton classeur reste sur cet appareil.')) return;
      sheet.close();
      await sync.signOut();
      await doSignIn(); // Google propose alors de choisir le compte
    }
    if (act === 'join') { sheet.close(); await doJoin(); }
  };
  if (!sheet.open) sheet.showModal();
}

// Rejoindre en collant le lien (utile depuis l'appli installée, qui ne reçoit pas les liens sur iPhone)
async function openPasteJoin() {
  const ask = (pre = '') => {
    const t = prompt('Colle ici le lien d’invitation reçu :', pre);
    if (t == null) return;
    const inv = social.parseInvite(t);
    if (!inv) return toast('Ce n’est pas un lien d’invitation Classeur');
    setPendingJoin(inv);
    openJoinSheet();
  };
  let clip = '';
  try { clip = await navigator.clipboard.readText(); } catch {}
  if (social.parseInvite(clip)) { setPendingJoin(social.parseInvite(clip)); return openJoinSheet(); }
  ask(clip);
}

async function doJoin() {
  const j = pendingJoin;
  if (!j || !sync.user) return;
  setPendingJoin(null);
  try {
    const teams = await loadTeams(true);
    await social.joinTeam(sync.user, j.id, j.code, teams);
    teamState.sel = j.id;
    toast(`Bienvenue dans « ${j.name} »`);
    showView('team');
    renderTeam(true);
  } catch (e) {
    toast(e.code === 'permission-denied' ? 'Ce lien d’invitation n’est plus valable : demande un nouveau lien' : `Impossible : ${e.code ?? e.message}`);
  }
}

function onAccountState({ user, state }) {
  if (user && pendingJoin && state === 'ok') openJoinSheet();
  if (!user) { teamState.teams = null; teamState.members = {}; teamState.cards = {}; }
}

// ---------- Navigation et événements ----------
// ---------- Navigation : le geste « retour » du téléphone ----------
// Un écran = une entrée d'historique : accueil (0) → onglet (1) → extension, classeur, calendrier… (2 et plus).
// Passer d'un onglet à l'autre remplace l'entrée : retour ramène toujours à l'accueil, puis quitte l'appli.
const TABS = ['home', 'binder', 'add', 'wish', 'team'];
const nav = { state: { v: 'home', depth: 0, prev: null }, queued: false, moving: false, y: 0 };
const navId = (s) => (s ? [s.v, s.set, s.bdr, s.pick].filter(Boolean).join('|') : '');
function navHere() {
  const v = document.querySelector('.view.active')?.id.replace('view-', '') || 'home';
  const s = { v };
  if (v === 'add' && pickSide) s.pick = pickSide;
  if (v === 'binder' && prefs.binderMode === 'sets' && setUI.open) s.set = setUI.open;
  if (v === 'binder' && prefs.binderMode === 'binders' && binderUI.open) s.bdr = binderUI.open;
  return s;
}
function navWrite(how, s, depth, prev) {
  nav.state = { ...s, depth, prev };
  window.history[how]({ nav: nav.state }, '');
}
function track() {
  if (nav.queued) return;
  nav.queued = true;
  queueMicrotask(() => { nav.queued = false; if (!nav.moving) navSync(); });
}
function navSync() {
  const s = navHere(), cur = nav.state;
  if (navId(s) === navId(cur)) return;
  const tab = TABS.includes(s.v) && !s.set && !s.bdr && !s.pick;
  const want = s.v === 'home' ? 0 : tab ? 1 : cur.depth + 1;
  if (want < cur.depth) { nav.moving = true; window.history.go(want - cur.depth); return; } // la suite dans popstate
  if (want === cur.depth) return navWrite('replaceState', s, want, cur.prev);
  window.history.replaceState({ nav: { ...cur, y: nav.y } }, '');
  navWrite('pushState', s, want, navId(cur));
}
// Bouton « ← » de l'appli : revient dans l'historique si l'écran visé est juste derrière
function navBack(target) {
  if (nav.moving || nav.state.depth < 1 || (target && nav.state.prev !== target)) return false;
  window.history.back();
  return true;
}
async function navApply(s) {
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  if (s.v === 'binder') {
    if (s.set) prefs.binderMode = 'sets';
    if (s.bdr) prefs.binderMode = 'binders';
    if (setUI.open !== (s.set ?? null)) { setUI.open = s.set ?? null; setUI.filter = 'all'; }
    if (binderUI.open !== (s.bdr ?? null)) { binderUI.open = s.bdr ?? null; binderUI.filter = 'all'; }
    markBinderMode();
  }
  setPick(s.pick ?? null);
  showView(s.v, { focus: false });
  if (s.v === 'binder') await renderBinder();
  if (s.y) requestAnimationFrame(() => window.scrollTo({ top: s.y }));
}
window.history.scrollRestoration = 'manual';
window.history.replaceState({ nav: nav.state }, '');
window.addEventListener('scroll', () => { nav.y = window.scrollY; }, { passive: true });
window.addEventListener('popstate', (e) => {
  const s = e.state?.nav;
  if (!s) return; // lien #/c/… : géré par route()
  nav.state = s;
  if (nav.moving) { nav.moving = false; return navSync(); }
  navApply(s);
});

function markBinderMode() {
  document.querySelectorAll('#binder-mode [data-m]').forEach((x) => x.classList.toggle('on', x.dataset.m === (prefs.binderMode || 'cards')));
}

// Écran « Ajouter » ouvert depuis un échange : la carte choisie va dans l'échange, pas dans le classeur
let pickSide = null; // 'give' | 'get'
function setPick(side) {
  if (pickSide === side) return;
  pickSide = side;
  scanGrading = null;
  $('#view-add').classList.toggle('picking', !!side);
  $('#add-title').textContent = side === 'give' ? 'Carte que tu donnes' : side ? 'Carte que tu reçois' : 'Ajouter une carte';
  $('#results').innerHTML = ''; $('#results')._rows = []; $('#results')._fromScan = false;
  $('#search-status').textContent = ''; $('#q').value = '';
  $('#scan-preview').classList.add('hidden');
}
function showView(v, { focus = true } = {}) {
  if (v !== 'add') setPick(null);
  document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${v}`));
  document.querySelectorAll('.dock button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  window.scrollTo({ top: 0 });
  if (v !== 'binder') setTheme(null);
  else if (prefs.binderMode === 'sets') renderBinder();
  if (v === 'add' && focus) setTimeout(() => $('#q').focus({ preventScroll: true }), 0);
  if (v === 'team') renderTeam();
  if (v === 'radar') radar.open();
  if (v === 'trade') trade.show();
  track();
}
document.querySelectorAll('.dock button').forEach((b) => (b.onclick = () => { buzz(6); setPick(null); showView(b.dataset.view); }));
document.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => showView(b.dataset.go)));
$('#settings-btn').onclick = () => showView('settings');
document.querySelectorAll('[data-ev]').forEach((b) => (b.onclick = () => openEv()));
$('#ev-back').onclick = () => navBack() || showView(evFrom);
document.querySelectorAll('[data-sorties]').forEach((b) => (b.onclick = () => openSorties()));
document.querySelectorAll('[data-radar]').forEach((b) => (b.onclick = () => showView('radar')));
$('#trade-open').onclick = () => { buzz(8); showView('trade'); };
$('#trade-back').onclick = () => navBack() || showView('add');
$('#pick-back').onclick = () => navBack('trade') || showView('trade');
$('#radar-back').onclick = () => navBack() || showView('home');
$('#sorties-back').onclick = () => navBack() || showView('home');
$('#share-btn').onclick = () => openShareSheet();
$('#prof-back').onclick = () => {
  if (location.hash.startsWith('#/c/')) window.history.replaceState(window.history.state, '', location.pathname);
  if (navBack()) return;
  showView(viewState.from === 'team' ? 'team' : 'home');
};
window.addEventListener('hashchange', route);

const openByUid = (e) => {
  const el = e.target.closest('[data-uid]');
  const c = el && collection.find((x) => x.uid === el.dataset.uid);
  if (c) openSheet(c);
};
$('#movers').onclick = openByUid;
$('#binder').onclick = (e) => {
  if (prefs.binderMode === 'binders') {
    if (e.target.closest('[data-newbinder]')) return openBinderForm();
    if (e.target.closest('[data-bback]')) { if (navBack('binder')) return; binderUI.open = null; binderUI.filter = 'all'; return renderBinders(); }
    if (e.target.closest('[data-bedit]')) return openBinderForm($('#binder')._b);
    if (e.target.closest('[data-bshare]')) return openBinderShare($('#binder')._b, $('#binder')._slots);
    const bb = e.target.closest('[data-binder]');
    if (bb) { binderUI.open = bb.dataset.binder; binderUI.filter = 'all'; window.scrollTo({ top: 0 }); return renderBinders(); }
    const bf = e.target.closest('[data-bf]');
    if (bf) { binderUI.filter = bf.dataset.bf; return renderBinders(); }
    const g = e.target.closest('[data-gen]');
    if (g) return $(`#gen-${g.dataset.gen}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const sl = e.target.closest('[data-slot]');
    if (sl) return onBinderSlot(Number(sl.dataset.slot));
    return;
  }
  if (selection.on && (!prefs.binderMode || prefs.binderMode === 'cards')) {
    const el = e.target.closest('[data-uid]');
    if (!el) return;
    const u = el.dataset.uid;
    if (selection.uids.has(u)) selection.uids.delete(u); else selection.uids.add(u);
    buzz(8);
    el.classList.toggle('selected', selection.uids.has(u));
    return renderSelBar();
  }
  if (e.target.closest('[data-back]')) { if (navBack('binder')) return; setUI.open = null; setUI.filter = 'all'; return renderSets(); }
  const setBtn = e.target.closest('[data-set]');
  if (setBtn) { setUI.open = setBtn.dataset.set; setUI.filter = 'all'; window.scrollTo({ top: 0 }); return renderSets(); }
  const f = e.target.closest('[data-f]');
  if (f) { setUI.filter = f.dataset.f; return renderSets(); }
  const miss = e.target.closest('[data-row]');
  if (miss) {
    const b = $('#binder');
    const r = b._setRows?.[Number(miss.dataset.row)];
    if (r) addFromResult(rowFromIndex(b._set.source, r));
    return;
  }
  openByUid(e);
};
$('#sold-fact').onclick = () => {
  prefs.binderMode = 'sold';
  savePrefs();
  document.querySelectorAll('#binder-mode [data-m]').forEach((x) => x.classList.toggle('on', x.dataset.m === 'sold'));
  showView('binder');
  renderBinder();
};
$('#binder-mode').onclick = (e) => {
  const b = e.target.closest('[data-m]');
  if (!b) return;
  prefs.binderMode = b.dataset.m;
  setUI.open = null;
  savePrefs();
  document.querySelectorAll('#binder-mode [data-m]').forEach((x) => x.classList.toggle('on', x === b));
  const sortSel = $('#sort');
  if (prefs.binderMode === 'cards' && sortSel.dataset.mode && sortSel.dataset.mode !== 'cards') {
    sortSel.dataset.mode = 'cards';
    sortSel.innerHTML = '<option value="value">Les plus chères</option><option value="recent">Ajout récent</option><option value="gain">Meilleure plus-value</option><option value="name">Nom</option><option value="set">Set</option>';
  }
  renderBinder();
};
document.querySelectorAll('#binder-mode [data-m]').forEach((x) => x.classList.toggle('on', x.dataset.m === (prefs.binderMode || 'cards')));
$('#wishlist').onclick = openByUid;

$('#periods').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  prefs.period = Number(b.dataset.p);
  savePrefs();
  renderHome();
};
$('#filters').onclick = (e) => { if (e.target.dataset.g) { gameFilter = e.target.dataset.g; renderBinder(); } };
$('#filter-text').oninput = renderBinder;
$('#sort').onchange = renderBinder;
$('#layout-toggle').onclick = () => { prefs.layout = prefs.layout === 'list' ? 'grid' : 'list'; savePrefs(); renderBinder(); };

$('#sources').onclick = (e) => {
  const b = e.target.closest('[data-s]');
  if (!b) return;
  prefs.source = b.dataset.s;
  buzz(6);
  savePrefs();
  renderSources();
  if ($('#q').value.trim()) search($('#q').value);
};
$('#search-form').onsubmit = (e) => { e.preventDefault(); scanGrading = null; $('#q').blur(); search($('#q').value); };
$('#results').onclick = (e) => {
  const li = e.target.closest('li[data-i]');
  if (li) addFromResult($('#results')._rows[li.dataset.i]);
};
$('#manual-btn').onclick = () => openForm({
  card: { uid: uid(), source: 'manual', name: '', set: '', number: '', img: lastScanThumb, game: 'Pokémon', lang: 'CN', qty: 1, condition: 'NM', addedAt: Date.now() },
  isNew: true,
});
$('#scan-open').onclick = () => { buzz(8); openScanner(); };
$('#scan-close').onclick = closeScanner;
$('#scanner').addEventListener('close', () => { live?.stop(); live = null; });
$('#scan-switch').onclick = async () => {
  torchOn = false;
  $('#scan-torch').classList.remove('on');
  const label = await live?.switchCamera();
  if (label != null) toast('Objectif changé');
  $('#scan-torch').classList.toggle('hidden', !live?.canTorch);
};
// toucher l'image relance la mise au point à cet endroit
$('#scan-video').addEventListener('click', (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  live?.refocus((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
  buzz(6);
});
let torchOn = false;
$('#scan-torch').onclick = async () => { torchOn = !torchOn; if (await live?.torch(torchOn)) $('#scan-torch').classList.toggle('on', torchOn); };
$('#scan-file').onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  closeScanner();
  showView('add', { focus: false });
  onScan(f);
};
// ---------- Page de classeur ----------
$('#page-open').onclick = () => {
  const cur = prefs.pageGrid in GRIDS ? prefs.pageGrid : '3×3';
  $('#sheet-body').innerHTML = `
    <div class="sheet-inner"><div class="grabber"></div>
      <h2>Scanner une page de classeur</h2>
      <p class="hint">Pose la page à plat, sans reflet, et cadre-la en entier : l'appli découpe les pochettes et reconnaît chaque carte. Tu vérifies avant d'ajouter.</p>
      <div class="seg grid-seg" role="radiogroup" aria-label="Format de la page">${Object.keys(GRIDS).map((g) => `<button data-grid="${g}" class="${g === cur ? 'on' : ''}" role="radio" aria-checked="${g === cur}">${g}</button>`).join('')}</div>
      <p class="hint small">Colonnes × lignes : 3×3 pour 9 pochettes, 4×3 pour 12, 4×4 pour 16.</p>
      <button class="btn foil wide" data-act="shoot">Prendre la photo</button>
    </div>`;
  const sheet = $('#sheet');
  sheet.onclick = (e) => {
    if (e.target === sheet) return sheet.close();
    const g = e.target.closest('[data-grid]');
    if (g) {
      prefs.pageGrid = g.dataset.grid; savePrefs();
      sheet.querySelectorAll('[data-grid]').forEach((b) => { b.classList.toggle('on', b === g); b.setAttribute('aria-checked', b === g); });
    }
    if (e.target.closest('[data-act=shoot]')) { sheet.close(); $('#page-input').click(); }
  };
  sheet.showModal();
};
$('#page-input').onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) onPageScan(f);
};

// Une carte prête à ranger, sans passer par la fiche (cote du catalogue, version normale)
function cardFromRow(r) {
  const src = SOURCES[r.key];
  const card = {
    uid: uid(), source: r.key, refId: r.refId, name: r.name, set: r.set, number: r.number,
    img: String(r.img ?? '').replace(/\/low\.webp$/, '/high.webp'), rarity: r.rarity ?? '',
    game: src.game, lang: r.key === 'pokemon-jp' ? prefs.asianLang || 'JP' : src.lang,
    qty: 1, condition: 'NM', variant: src.kind === 'tcgdex' ? 'normal' : Object.keys(r.prices ?? {})[0] ?? 'Normal', addedAt: Date.now(), updatedAt: Date.now(),
  };
  const v = r.prices && (r.prices[card.variant] ?? Object.values(r.prices)[0]);
  if (typeof v === 'number') card.price = { value: v, currency: idxCurrency(r.key), at: Date.now() };
  return card;
}

async function resolvePocket(item) {
  if (item.empty) return { rows: [], state: 'empty' };
  let rows = await candidatesFor(item);
  let state = rows.length === 1 ? 'sure' : rows.length ? 'maybe' : '';
  if (!rows.length) { rows = findByName(item.text); if (rows.length) state = 'maybe'; }
  if (!rows.length) {
    const m = await matchImage(item.photo, item.rect);
    rows = m.rows;
    state = m.confident ? 'sure' : rows.length ? 'maybe' : 'unknown';
  }
  if (rows.length > 1) rows = await rankCandidates(rows, item);
  return { rows: rows.slice(0, 8), state: state || 'unknown', promo: !rows.length && item.promos?.[0] ? item.promos[0] : null, thumbFull: item.thumb };
}

let page = null;
async function onPageScan(file) {
  const [cols, rows] = GRIDS[prefs.pageGrid] ?? GRIDS['3×3'];
  page = { cols, cells: Array.from({ length: cols * rows }, (_, i) => ({ index: i, state: 'pending', rows: [], pick: 0 })), open: null };
  renderPage();
  $('#sheet').showModal();
  await Promise.all(Object.keys(SOURCES).filter((k) => !SOURCES[k].sealed).map((k) => loadIndex(k).catch(() => null)));
  loadHashIndex();
  const pending = [];
  try {
    await scanPage(file, { cols, rows }, (item) => {
      const cell = page.cells[item.index];
      Object.assign(cell, { thumb: item.thumb, state: 'reading' });
      renderPage();
      pending.push(resolvePocket(item).then((r) => { Object.assign(cell, r, { pick: 0 }); renderPage(); }).catch(() => { cell.state = 'unknown'; renderPage(); }));
    });
    await Promise.all(pending);
  } catch (e) {
    toast(`Lecture impossible : ${e.message}`);
  }
  page.done = true;
  renderPage();
}

const POCKET_LABEL = { pending: 'en attente', reading: 'lecture…', sure: 'reconnue', maybe: 'à vérifier', unknown: 'inconnue', empty: 'vide', skip: 'ignorée' };
function renderPage() {
  if (!page) return;
  const chosen = page.cells.filter((c) => (c.state === 'sure' || c.state === 'maybe') && c.rows[c.pick]);
  const left = page.cells.filter((c) => c.state === 'pending' || c.state === 'reading').length;
  const open = page.open != null ? page.cells[page.open] : null;
  $('#sheet-body').innerHTML = `
    <div class="sheet-inner page-scan"><div class="grabber"></div>
      <h2>Page de classeur</h2>
      <p class="hint">${left ? `Lecture des pochettes… encore ${left}` : `${chosen.length} carte${chosen.length > 1 ? 's' : ''} à ajouter. Touche une pochette pour corriger.`}</p>
      <div class="page-grid" style="--cols:${page.cols}">
        ${page.cells.map((c) => {
          const r = c.rows[c.pick];
          return `<button class="pocket-scan ${c.state} ${page.open === c.index ? 'sel' : ''}" data-cell="${c.index}">
            ${c.thumb ? `<img src="${c.thumb}" alt="">` : '<span class="ph"></span>'}
            <span class="ps-state">${POCKET_LABEL[c.state]}</span>
            ${r && c.state !== 'skip' ? `<span class="ps-name">${esc(r.name)}</span>` : ''}
          </button>`;
        }).join('')}
      </div>
      ${open && !open.rows.length && !open.promo && open.state !== 'empty' ? '' : ''}
      ${open ? `<div class="page-pick">
        <h3>Pochette ${open.index + 1}</h3>
        ${open.promo ? `<p class="hint">Carte promo ${esc(open.promo.raw)} lue : elle n'est dans aucun catalogue gratuit.</p><button class="btn ghost wide" data-act="promo">L'ajouter à la main</button>` : ''}
        ${open.rows.length ? `<ul class="rows">${open.rows.map((r, i) => `<li data-pick="${i}" class="${i === open.pick && open.state !== 'skip' ? 'on' : ''}">
            ${r.img ? `<img class="thumb" src="${esc(r.img)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
            <div class="meta"><div class="name">${esc(r.name)}</div><div class="sub">${esc(SOURCES[r.key]?.label ?? '')} · ${esc(r.set)} · ${esc(r.number)}</div></div>
            <div class="amt">${rowPrice(r.key, r) ? eur(rowPrice(r.key, r)) : ''}</div></li>`).join('')}</ul>` : '<p class="hint">Aucune carte trouvée pour cette pochette.</p>'}
        <div class="sheet-actions"><button class="btn ghost" data-act="skip">${open.state === 'skip' ? 'Reprendre' : 'Ignorer cette pochette'}</button><button class="btn ghost" data-act="search">Chercher à la main</button></div>
      </div>` : ''}
      <div class="sheet-actions">
        <button class="btn ghost" data-act="close">Annuler</button>
        <button class="btn foil" data-act="addall" ${chosen.length && !left ? '' : 'disabled'}>Ajouter ${chosen.length || ''} carte${chosen.length > 1 ? 's' : ''}</button>
      </div>
    </div>`;
  const sheet = $('#sheet');
  sheet.onclick = async (e) => {
    const cellBtn = e.target.closest('[data-cell]');
    if (cellBtn) { const i = Number(cellBtn.dataset.cell); page.open = page.open === i ? null : i; return renderPage(); }
    const pick = e.target.closest('[data-pick]');
    if (pick && open) { open.pick = Number(pick.dataset.pick); if (open.state === 'skip' || open.state === 'unknown') open.state = 'maybe'; return renderPage(); }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'skip' && open) { open.state = open.state === 'skip' ? (open.rows.length ? 'maybe' : 'unknown') : 'skip'; return renderPage(); }
    if (act === 'promo' && open?.promo) {
      const p = open.promo;
      open.state = 'skip';
      sheet.close();
      openForm({ card: { uid: uid(), source: 'manual', name: '', set: `Promo ${p.set}`, number: p.raw, img: open.thumbFull, game: 'Pokémon', lang: prefs.asianLang || 'CN', qty: 1, condition: 'NM', addedAt: Date.now() }, isNew: true });
      return;
    }
    if (act === 'search' && open) { sheet.close(); page = null; showView('add'); $('#q').focus(); return; }
    if (act === 'close') { sheet.close(); page = null; }
    if (act === 'addall') {
      for (const c of chosen) { const card = cardFromRow(c.rows[c.pick]); recordCardPoint(card); collection.push(card); }
      await persist(); await snapshot(); renderAll();
      buzz(30);
      toast(`${chosen.length} carte${chosen.length > 1 ? 's' : ''} rangée${chosen.length > 1 ? 's' : ''} dans le classeur`);
      sheet.close(); page = null;
    }
  };
}

$('#scan-input').onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) onScan(f);
};
$('#refresh').onclick = () => refreshPrices();
$('#export').onclick = openExportSheet;
$('#select-toggle').onclick = () => { selection.on = !selection.on; selection.uids.clear(); renderBinder(); renderSelBar(); };
$('#sel-bar').onclick = (e) => { const a = e.target.closest('[data-sel]')?.dataset.sel; if (a) openBulkTags(a === 'remove'); };
$('#alerts-settings').onchange = (e) => { const k = e.target.dataset.al; if (k) setAlertOpt(k, e.target.checked); };
$('#alerts-settings').onclick = (e) => { const t = e.target.closest('[data-th]'); if (t) setAlertOpt('threshold', Number(t.dataset.th)); };
$('#alerts').onclick = async (e) => {
  const x = e.target.closest('[data-dismiss]');
  if (x) { alertsDismissed.add(x.dataset.dismiss); await save('alertsDismissed', [...alertsDismissed].slice(-500)); return renderAlerts(); }
  openByUid(e);
};
renderAlertSettings();
$('#import').onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (/\.json$/i.test(f.name) || f.type === 'application/json') return importJson(f);
  openImport(await f.text(), f.name);
};
$('#import-open').onclick = openImportStart;
$('#import-btn').addEventListener('click', (e) => {
  if (sync.user || $('#import-btn').dataset.asked) return;
  e.preventDefault();
  $('#import-btn').dataset.asked = '1';
  openAccountSheet('import');
});

// ---------- Rentabilité des boosters ----------
let evData = null;
let evFrom = 'add';
let evOpen = null;
const EV_FORMATS = { booster: 'Booster', display: 'Display', etb: 'ETB', bundle: 'Bundle' };
const coffretPaid = new Map(); // prix vu en magasin, le temps de la visite
const loadEv = async () => (evData ??= await (await fetch('data/ev.json', { cache: 'no-cache' })).json());
async function openEv() {
  evFrom = document.querySelector('.view.active')?.id.replace('view-', '') || 'add';
  if (evFrom === 'ev') evFrom = 'add';
  showView('ev');
  if (!evData) {
    $('#ev-list').innerHTML = '<p class="empty">Chargement…</p>';
    try { await loadEv(); } catch {
      $('#ev-list').innerHTML = '<p class="empty">Le calcul n’est pas encore disponible. Il est mis à jour chaque nuit, reviens demain.</p>';
      return;
    }
  }
  renderEv();
}
// ---------- Calendrier des sorties ----------
let sortiesData = null;
const SORTIE_GAMES = { pokemon: 'Pokémon', 'pokemon-jp': 'Pokémon JP', 'one-piece': 'One Piece', gundam: 'Gundam', 'dbs-fw': 'Dragon Ball Fusion World', 'dbs-masters': 'Dragon Ball Masters' };
const dayOf = (d) => new Date(`${d}T00:00:00`);
const sortieName = (x) => x.fr || x.n;
function sortieWhen(d) {
  const days = Math.round((dayOf(d) - dayOf(localDay())) / 864e5);
  if (days === 0) return 'Aujourd’hui';
  if (days === 1) return 'Demain';
  return days > 1 ? `Dans ${days} jours` : '';
}
async function loadSorties() {
  sortiesData ??= await (await fetch('data/sorties.json', { cache: 'no-cache' })).json();
  return sortiesData;
}
// jeux du calendrier que l'utilisateur collectionne (tous s'il n'a encore rien)
const mySortieGames = () => ClasseurAlerts.gamesOf(collection);
async function openSorties() {
  showView('sorties');
  if (!sortiesData) {
    $('#sorties-list').innerHTML = '<p class="empty">Chargement…</p>';
    try { await loadSorties(); } catch {
      $('#sorties-list').innerHTML = '<p class="empty">Le calendrier n’est pas encore disponible. Il est mis à jour chaque nuit.</p>';
      return;
    }
  }
  renderSorties();
}
function renderSorties() {
  const today = localDay();
  const all = sortiesData.items ?? [];
  const games = Object.keys(SORTIE_GAMES).filter((g) => all.some((x) => x.g === g));
  if (prefs.sortieGame && !games.includes(prefs.sortieGame)) prefs.sortieGame = '';
  $('#sorties-game').innerHTML = games.length > 1 ? [['', 'Tous'], ...games.map((g) => [g, SORTIE_GAMES[g]])].map(([g, l]) => `<button data-g="${g}" class="${g === (prefs.sortieGame ?? '') ? 'on' : ''}">${l}</button>`).join('') : '';
  const items = all.filter((x) => !prefs.sortieGame || x.g === prefs.sortieGame);
  if (!items.length) { $('#sorties-list').innerHTML = '<p class="empty">Aucune sortie annoncée pour le moment.</p>'; return; }
  const row = (x) => {
    const date = dayOf(x.d).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'long', ...(x.d.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });
    const when = sortieWhen(x.d);
    return `<li class="sortie${x.d < today ? ' past' : ''}"><div><strong>${esc(sortieName(x))}</strong><small>${esc([SORTIE_GAMES[x.g] ?? x.g, x.note].filter(Boolean).join(' · '))}</small></div><span>${esc(date)}${when ? `<small>${esc(when)}</small>` : ''}</span></li>`;
  };
  const upcoming = items.filter((x) => x.d >= today);
  const past = items.filter((x) => x.d < today).reverse();
  $('#sorties-list').innerHTML =
    `<h2 class="sortie-h">À venir</h2>${upcoming.length ? `<ul class="sorties">${upcoming.map(row).join('')}</ul>` : '<p class="hint">Rien d’annoncé pour ce jeu.</p>'}` +
    (past.length ? `<h2 class="sortie-h">Récemment sorties</h2><ul class="sorties">${past.map(row).join('')}</ul>` : '');
}
$('#sorties-game').onclick = (e) => {
  const b = e.target.closest('[data-g]');
  if (!b) return;
  prefs.sortieGame = b.dataset.g; savePrefs(); renderSorties();
};
// Accueil : la prochaine sortie parmi les jeux collectionnés
async function renderNextSortie() {
  const el = $('#next-sortie');
  try {
    const mine = mySortieGames();
    const today = localDay();
    const next = (await loadSorties()).items.find((x) => x.d >= today && !x.note && (!mine.size || mine.has(x.g)));
    if (next) el.textContent = `${sortieName(next)} (${SORTIE_GAMES[next.g]}) : ${sortieWhen(next.d).toLowerCase()}`;
  } catch {}
}

const evVerdict = (pct) => (pct >= 100 ? ['good', 'Vaut le coup'] : pct >= 70 ? ['mid', 'Correct'] : ['bad', 'À éviter']);
const oneIn = (p) => (p > 0 ? `1 sur ${Math.max(1, Math.round(1 / p)).toLocaleString('fr-FR')}` : 'quasi jamais');
const EV_GAMES = { pokemon: 'Pokémon', 'pokemon-jp': 'Pokémon JP', 'one-piece': 'One Piece', gundam: 'Gundam', 'dbs-fw': 'Dragon Ball' };
function renderEv() {
  const games = Object.keys(EV_GAMES).filter((g) => evData.sets.some((x) => (x.game ?? 'pokemon') === g));
  if (!games.includes(prefs.evGame)) prefs.evGame = games[0] ?? 'pokemon';
  const sets = evData.sets.filter((x) => (x.game ?? 'pokemon') === prefs.evGame);
  $('#ev-game').innerHTML = games.length > 1 ? games.map((g) => `<button data-g="${g}" class="${g === prefs.evGame ? 'on' : ''}">${EV_GAMES[g]}</button>`).join('') : '';
  $('#ev-game').onclick = (e) => {
    const b = e.target.closest('[data-g]');
    if (!b) return;
    prefs.evGame = b.dataset.g; evOpen = null; savePrefs(); renderEv();
  };
  const fmts = Object.keys(EV_FORMATS).filter((f) => sets.some((x) => x.formats[f]));
  if (prefs.evGame === 'pokemon' && evData.coffrets?.length) fmts.push('coffret');
  if (!fmts.includes(prefs.evFormat)) prefs.evFormat = fmts[0] ?? 'booster';
  const f = prefs.evFormat;
  $('#ev-format').innerHTML = fmts.map((k) => `<button data-f="${k}" class="${k === f ? 'on' : ''}" role="tab" aria-selected="${k === f}">${EV_FORMATS[k] ?? 'Coffrets'}</button>`).join('');
  $('#ev-format').onclick = (e) => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    prefs.evFormat = b.dataset.f; savePrefs(); renderEv();
  };
  $('#ev-intro').textContent = f === 'coffret' ? 'La promo et la valeur moyenne des boosters, comparées au prix du coffret.' : EV_INTRO;
  if (f === 'coffret') return renderCoffrets();
  const rows = sets.filter((x) => x.formats[f]).map((x) => ({ ...x, fm: x.formats[f], pct: Math.round((x.ev / x.formats[f].perPack) * 100) }))
    .sort((a, b) => b.pct - a.pct);
  const upd = evData.updated ? new Date(evData.updated).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' }) : '';
  $('#ev-list').innerHTML = rows.map((x) => {
    const [cls, word] = evVerdict(x.pct);
    const big = x.chase[0];
    const open = evOpen === x.id;
    return `<article class="ev-item ${open ? 'open' : ''}" data-id="${esc(x.id)}">
      <button class="ev-sum" aria-expanded="${open}">
        <span class="ev-name">${esc(x.name)}</span><span class="ev-chip ${cls}">${word}</span>
        <span class="ev-sub">${eur(x.fm.perPack)} le booster${f === 'booster' ? '' : ` (${esc(EV_FORMATS[f])} à ${eur(x.fm.price)}, ${x.fm.packs} boosters)`} · ${eur(x.ev)} de cartes en moyenne${x.rough ? ' · estimation grossière' : ''}</span>
        <span class="ev-meter"><span class="${cls}" style="width:${Math.min(100, x.pct / 2)}%"></span><i></i></span>
        <span class="ev-facts"><span><b>${x.pct} %</b> rentabilité</span><span>Carte à 20 € et plus : <b>${oneIn(x.hit['20'])}</b></span></span>
        ${big ? `<span class="ev-sub">Le gros lot : ${esc(big.name)}, ${eur(big.price)}</span>` : ''}
      </button>
      ${open ? evDetail(x) : ''}
    </article>`;
  }).join('') + `<p class="hint ev-foot">${prefs.evGame === 'pokemon' ? `Cotes Cardmarket${upd ? ` du ${upd}` : ''}` : 'Cotes TCGplayer converties en euros, version anglaise'}. Les taux de tirage ne sont pas publiés par Pokémon : ce sont des estimations faites sur des milliers d’ouvertures, donc des moyennes. La valeur des cartes est celle de la revente : revendre des communes demande du temps.</p>`;
}
const EV_INTRO = $('#ev-intro').textContent;
// Coffret : value = cartes obtenues en moyenne, apart = mêmes boosters et promo achetés séparément
function coffretCalc(x) {
  const promo = x.promos.reduce((a, p) => a + (p.price ?? 0), 0);
  const sum = (k) => x.packs.reduce((a, p) => a + p.q * p[k], promo);
  const value = sum('ev'), apart = sum('unit');
  const paid = coffretPaid.get(x.id) ?? x.price;
  const good = apart * 0.96, max = apart * 1.08;
  return { value, apart, paid, good, max, pct: Math.round((value / paid) * 100), verdict: paid < good ? ['good', 'Bonne affaire'] : paid <= max ? ['mid', 'Prix juste'] : ['bad', 'Moins cher à part'] };
}
function renderCoffrets() {
  // l'ordre suit le prix public : il ne bouge pas pendant qu'on règle le prix en magasin
  const list = evData.coffrets.map((x) => ({ x, r: x.price / coffretCalc(x).apart })).sort((a, b) => a.r - b.r).map((o) => o.x);
  const cents = (v) => v.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
  $('#ev-list').innerHTML = list.map((x) => {
    const k = coffretCalc(x);
    const open = evOpen === x.id;
    const nb = x.packs.reduce((a, p) => a + p.q, 0);
    const uncoted = x.promos.some((p) => !p.price);
    const line = (n, a, b) => `<tr><td>${n}</td><td>${cents(a)}</td><td>${cents(b)}</td></tr>`;
    return `<article class="ev-item ${open ? 'open' : ''}" data-id="${esc(x.id)}">
      <button class="ev-sum" aria-expanded="${open}">
        <span class="ev-name">${esc(x.name)}<small>${esc(x.v)}</small></span><span class="ev-chip ${k.verdict[0]}">${k.verdict[1]}</span>
        <span class="ev-sub">${cents(k.paid)}${coffretPaid.has(x.id) ? ' en magasin' : x.seen ? ' constatés en boutique' : ' au prix public'} · ${nb} boosters et ${x.promos.length} promo${x.promos.length > 1 ? 's' : ''}</span>
        <span class="ev-meter"><span class="${evVerdict(k.pct)[0]}" style="width:${Math.min(100, k.pct / 2)}%"></span><i></i></span>
        <span class="ev-facts"><span><b>${k.pct} %</b> rentabilité</span><span>Acheté à part : <b>${cents(k.apart)}</b></span></span>
        ${uncoted ? '<span class="ev-sub">Promo pas encore cotée : comptée à 0 €</span>' : ''}
      </button>
      ${open ? `<div class="ev-detail">
        <div class="cof-pay"><label for="cof-price">Prix en magasin</label><span><button type="button" data-step="-1" aria-label="Un euro de moins">−</button><input id="cof-price" inputmode="decimal" enterkeyhint="done" autocomplete="off" value="${k.paid.toFixed(2).replace('.', ',')}"><b>€</b><button type="button" data-step="1" aria-label="Un euro de plus">+</button></span></div>
        <p class="hint">Bonne affaire en dessous de <b>${Math.floor(k.good)} €</b>. Au-dessus de ${Math.ceil(k.max)} €, mieux vaut acheter les boosters et la promo séparément.</p>
        <h3>Ce qu’il y a dedans</h3>
        <table class="ev-table cof-table"><thead><tr><th></th><th>Valeur</th><th>À part</th></tr></thead><tbody>
          ${x.promos.map((p) => (p.price ? line(`Promo ${esc(p.name || x.v)}`, p.price, p.price) : `<tr><td>Promo ${esc(p.name || x.v)}</td><td>—</td><td>—</td></tr>`)).join('')}
          ${x.packs.map((p) => line(`${p.q} × ${esc(p.name)}`, p.q * p.ev, p.q * p.unit)).join('')}
          <tr class="tot"><td>Total</td><td>${cents(k.value)}</td><td>${cents(k.apart)}</td></tr></tbody></table>
        ${x.sealed ? '<button type="button" class="btn ghost wide" data-cofadd="1">Ajouter à mon scellé</button>' : ''}
      </div>` : ''}
    </article>`;
  }).join('') + '<p class="hint ev-foot">« Valeur » : ce que tu récupères en cartes, en moyenne. « À part » : le prix des mêmes boosters et de la promo sur Cardmarket, hors frais de port. Accessoires, carte géante et code en ligne ne sont pas comptés.</p>';
}
function setCoffretPrice(id, v) {
  if (v > 0 && v < 10000) coffretPaid.set(id, Math.round(v * 100) / 100);
  renderCoffrets();
}
$('#ev-list').addEventListener('change', (e) => {
  if (e.target.id === 'cof-price') setCoffretPrice(e.target.closest('[data-id]').dataset.id, parseFloat(e.target.value.replace(/\s/g, '').replace(',', '.')));
});
$('#ev-list').addEventListener('keydown', (e) => { if (e.target.id === 'cof-price' && e.key === 'Enter') e.target.blur(); });
function evDetail(x) {
  return `<div class="ev-detail">
    <h3>Les cartes qui font la valeur</h3>
    <ul class="ev-chase">${x.chase.map((c) => `<li><button data-card="${esc(c.id)}"><span>${esc(c.name)}<small>${esc(c.rarity)}</small></span><span><b>${eur(c.price)}</b><small>1 booster sur ${c.oneIn.toLocaleString('fr-FR')}</small></span></button></li>`).join('')}</ul>
    <h3>Par rareté</h3>
    <table class="ev-table"><thead><tr><th>Rareté</th><th>Cartes</th><th>Cote moy.</th><th>Par booster</th></tr></thead>
      <tbody>${x.byRarity.map((r) => `<tr><td>${esc(r.label)}</td><td>${r.cards}</td><td>${eur(r.avg)}</td><td>${r.oneIn ? `1 sur ${r.oneIn}` : '—'}</td></tr>`).join('')}</tbody></table>
    <p class="hint">Chance d’une carte à 50 € et plus : ${oneIn(x.hit['50'])} booster${x.hit['50'] > 0 ? 's' : ''}.</p>
  </div>`;
}
$('#ev-list').onclick = async (e) => {
  const card = e.target.closest('[data-card]');
  if (card) {
    // ouvre la fiche d'ajout (classeur ou wishlist) de la carte française
    try {
      const src = (prefs.evGame ?? 'pokemon') === 'pokemon' ? 'pokemon-fr' : prefs.evGame;
      const idx = await loadIndex(src);
      const ref = src === 'pokemon-fr' ? card.dataset.card : Number(card.dataset.card);
      const row = catalogOf(idx)?.byRef.get(ref);
      if (row) return addFromResult(rowFromIndex(src, row));
    } catch {}
    return toast('Carte introuvable dans le catalogue');
  }
  const cof = e.target.closest('[data-step], [data-cofadd]');
  if (cof) {
    const x = evData.coffrets.find((c) => c.id === cof.closest('[data-id]').dataset.id);
    if (cof.dataset.step) { const s = Number(cof.dataset.step); setCoffretPrice(x.id, coffretCalc(x).paid + s); $(`#ev-list [data-step="${s}"]`)?.focus({ preventScroll: true }); return; }
    try {
      const row = (await loadIndex('sealed')).cards.find((r) => r[0] === x.sealed);
      if (row) return addFromResult(rowFromIndex('sealed', row));
    } catch {}
    return toast('Produit introuvable dans le catalogue');
  }
  const item = e.target.closest('.ev-sum');
  if (!item) return;
  const id = item.closest('[data-id]').dataset.id;
  evOpen = evOpen === id ? null : id;
  renderEv();
};

// ---------- Compte et synchronisation ----------
const G_LOGO = '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.5l6.7-6.7C35.6 2.4 30.2 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.8 6C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 7l7.4 5.7c4.3-4 6.9-9.9 6.9-17.2z"/><path fill="#FBBC05" d="M10.5 28.7c-.5-1.4-.8-3-.8-4.7s.3-3.2.8-4.7l-7.8-6C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.8-6z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.8 6C6.6 42.6 14.6 48 24 48z"/></svg>';

async function doSignIn() {
  try {
    await sync.signIn();
  } catch (e) {
    if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') toast(`Connexion impossible : ${e.code ?? e.message}`);
  }
}

function openAccountSheet(reason = 'welcome') {
  localStorage.setItem('classeur-welcome', '1');
  $('#sheet-body').innerHTML = `
    <div class="sheet-inner account-sheet">
      <div class="grabber"></div>
      <div class="vault" aria-hidden="true"></div>
      <h2>${reason === 'import' ? 'Connecte-toi avant d’importer' : 'Garde ton classeur à l’abri'}</h2>
      <p class="hint">${reason === 'import'
        ? 'Avec un compte, le classeur importé est sauvegardé en ligne et tu le retrouves sur tous tes appareils.'
        : 'Avec un compte Google, ton classeur est sauvegardé en ligne et synchronisé entre ton téléphone et ton ordinateur. Sans compte, il reste seulement sur cet appareil.'}</p>
      <button class="btn google wide" data-act="google">${G_LOGO}Continuer avec Google</button>
      <button class="btn ghost wide" data-act="skip">${reason === 'import' ? 'Importer sans compte' : 'Plus tard'}</button>
      <p class="hint small-print">Seul ton classeur est enregistré. Personne d’autre que toi ne peut le lire.</p>
    </div>`;
  const sheet = $('#sheet');
  sheet.onclick = async (e) => {
    if (e.target === sheet) return sheet.close();
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'skip') { sheet.close(); if (reason === 'import') $('#import').click(); }
    if (act === 'google') {
      sheet.close();
      await doSignIn();
      if (reason === 'import' && sync.user) toast('Connecté. Touche Importer pour choisir ton fichier.');
    }
  };
  if (!sheet.open) sheet.showModal();
}

function renderAccount({ state, user, at, message } = {}) {
  const box = $('#account-body');
  if (!user) {
    box.innerHTML = `
      <p class="hint">${state === 'offline' ? 'Pas de réseau pour l’instant.' : 'Sans compte, le classeur vit uniquement sur cet appareil.'}</p>
      <button class="btn google wide" id="signin">${G_LOGO}Continuer avec Google</button>`;
    $('#signin').onclick = doSignIn;
    return;
  }
  const label = {
    syncing: 'Synchronisation…',
    ok: `Sauvegardé${at ? ` à ${new Date(at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : ''}`,
    offline: 'Hors ligne : la synchro reprendra au retour du réseau',
    error: `Synchro en échec${message ? ` (${message})` : ''}`,
  }[state] ?? '';
  box.innerHTML = `
    <div class="who">
      ${user.photoURL ? `<img src="${esc(user.photoURL)}" alt="" referrerpolicy="no-referrer">` : '<span class="avatar"></span>'}
      <div><strong>${esc(user.displayName || 'Mon compte')}</strong><div class="hint">${esc(user.email ?? '')}</div></div>
    </div>
    <p class="sync-state ${state}">${esc(label)}</p>
    <button class="btn ghost wide" id="signout">Se déconnecter</button>`;
  $('#signout').onclick = async () => {
    if (!confirm('Se déconnecter ? Le classeur reste sur cet appareil, il ne sera plus synchronisé.')) return;
    await sync.signOut();
    toast('Déconnecté');
  };
}

const radar = createRadar({
  $, esc, toast, eur, prefs, savePrefs, norm, loadTeams, loadEv, loadCovers, packHTML, copyText,
  user: () => sync?.user, me: () => myIdentity().name, signIn: doSignIn, showView,
  coffretApart: (c) => coffretCalc(c).apart,
  back: () => navBack('radar') || showView('radar'),
});
// ---------- Ouverture de booster ----------
const VARIANT_LABEL = { normal: 'Normale', holo: 'Holo', reverse: 'Reverse', holofoil: 'Holo', reverseholofoil: 'Reverse', foil: 'Foil' };
const variantLabel = (v) => VARIANT_LABEL[String(v).toLowerCase().replace(/[^a-z]/g, '')] ?? v;
const opening = createOpening({
  $, esc, eur, toast, buzz, prefs, savePrefs, norm, SOURCES, load, save, loadIndex, catalogOf, rowEur, loadEv, sameNumber,
  loadHashes: loadJpHashes, loadDex, csNameIn, csSources, isOldJp, plainName,
  csSets: async () => { await loadIndex('pokemon-cs'); return csSets(); }, csSetLabel,
  rarityFor, oddsHTML, symHTML,
  sharePull: async (d) => deliverFile(await drawPull(d), 'mon-tirage.png'),
  imgOf: (key, r) => rowFromIndex(key, r).img,
  variantLabel,
  ownedRefs: (key) => new Set(owned().filter((c) => c.source === key).map((c) => String(key === 'pokemon-cs' ? c.est?.refId : c.refId))),
  addCards: async (list) => {
    for (const { key, row, variant, qty, set, number, name } of list) {
      if (key === 'pokemon-cs') {
        const r = rowFromIndex('pokemon-jp', row);
        const card = { uid: uid(), source: key, refId: null, name, set, number: number ?? '', img: r.img, rarity: r.rarity ?? '', game: 'Pokémon', lang: 'CNS', qty, condition: 'NM', variant: 'normal', addedAt: Date.now(), updatedAt: Date.now(), est: { ...estOf(r), variant } };
        const p = estPrice(card.est);
        if (p) card.price = p;
        recordCardPoint(card);
        collection.push(card);
        prefs.lastCsSet = set;
        continue;
      }
      const card = cardFromRow(rowFromIndex(key, row));
      Object.assign(card, { variant, qty, lang: SOURCES[key].lang });
      const v = row[5]?.[variant];
      if (typeof v === 'number') card.price = { value: v, currency: idxCurrency(key), at: Date.now() };
      recordCardPoint(card);
      collection.push(card);
    }
    await persist(); await snapshot(); renderAll();
  },
});
// ---------- Comparateur d'échange ----------
const variantRow = (c) => catalogOf(idxLoaded[c.source])?.byRef.get(c.refId);
const trade = createTrade({
  $, esc, eur, toast, buzz, norm, load, save, num, track, owned, unitEur, shortName, langLabel,
  ownedCard: (u) => owned().find((c) => c.uid === u),
  tradeable: () => owned().filter((c) => hasTag(c, 'À échanger')),
  // même carte dans le classeur : celles de la liste « À échanger » d'abord
  matchOwned: (k) => owned().filter((c) => c.source === k.source && isGraded(c) === isGraded(k) && (k.refId != null ? String(c.refId) === String(k.refId) : k.est ? String(c.est?.refId) === String(k.est.refId) : k.source === 'manual' && k.name && cardKey(c) === cardKey(k)))
    .sort((a, b) => hasTag(b, 'À échanger') - hasTag(a, 'À échanger')),
  priceNote: (c) => { const n = costLabel(c); return typeof c.manualPrice === 'number' && !isGraded(c) ? 'ta cote' : n === 'cote' ? '' : n === 'cote (convertie)' ? 'cote US convertie' : n; },
  conditions: (c) => (isGraded(c) || isSealed(c) ? [] : CONDITIONS),
  loadVariants: async (c) => { if (idxLoaded[c.source] || !SOURCES[c.source] || c.source === 'pokemon-cs') return false; await loadIndex(c.source).catch(() => null); return !!idxLoaded[c.source]; },
  variantsOf: (c) => (isGraded(c) || typeof c.manualPrice === 'number' ? [] : Object.entries(variantRow(c)?.[5] ?? {}).map(([id, v]) => ({ id, label: variantLabel(id), eur: idxCurrency(c.source) === 'USD' ? v * meta.usdToEur : v }))),
  setVariant: (c, v) => { const p = variantRow(c)?.[5]?.[v]; c.variant = v; if (typeof p === 'number') c.price = { value: p, currency: idxCurrency(c.source), at: Date.now() }; },
  scan: (side) => { setPick(side); showView('add', { focus: false }); openScanner(); },
  find: (side) => { setPick(side); showView('add'); },
  back: () => { if ($('#view-add').classList.contains('active')) navBack('trade') || showView('trade'); },
  done: () => { showView('binder'); renderBinder(); },
  commit: async (out, inn) => {
    const now = Date.now();
    for (const { uid: u, qty, eur: price } of out) {
      const c = owned().find((k) => k.uid === u);
      if (!c) continue;
      let gone = c;
      if (qty < (c.qty || 1)) { // une partie des exemplaires : la carte est dédoublée, comme pour une vente
        gone = { ...structuredClone(c), uid: uid(), qty, hist: [] };
        c.qty -= qty; c.updatedAt = now;
        collection.push(gone);
      }
      Object.assign(gone, { list: 'sold', sale: { price, date: now, where: 'Échange' }, updatedAt: now });
    }
    for (const { card, qty, eur: price } of inn) {
      const c = { ...structuredClone(card), uid: uid(), qty, buyPrice: price, list: undefined, addedAt: now, updatedAt: now };
      if (!unitEur(c) && price) c.manualPrice = price; // sans cote connue, le prix convenu en tient lieu
      const k = cardKey(c);
      collection = collection.filter((w) => w.list !== 'wish' || cardKey(w) !== k); // reçue : elle quitte la wishlist
      recordCardPoint(c);
      collection.push(c);
    }
    await persist(); await snapshot(); renderAll();
  },
});
$('#pack-open').onclick = () => { buzz(8); opening.open(); };
let radarUid;
function radarState(st) { // connexion, déconnexion : on recharge ce que voit la team
  const u = st.user?.uid ?? null;
  if (u === radarUid) return;
  radarUid = u;
  if ($('#view-radar').classList.contains('active')) radar.open();
  radar.homeHint();
}
sync = createSync({
  getCollection: () => collection,
  getHistory: () => history,
  getBinders: () => binders,
  applyBinders: async (list) => { binders = list; await save('binders', binders); if (prefs.binderMode === 'binders') renderBinder(); },
  applyRemote: async (col, hist, info) => {
    collection = col;
    await save('collection', collection);
    if (hist) { history = hist; await save('history', history); }
    renderAll();
    if (info?.first) toast(info.added > 0 ? `${info.added} carte${info.added > 1 ? 's' : ''} récupérée${info.added > 1 ? 's' : ''} depuis ton compte` : 'Classeur sauvegardé sur ton compte');
  },
  onState: (st) => { renderAccount(st); onAccountState(st); renderMe(); radarState(st); },
  project: (c) => (c.list === 'sold' ? null : publicCard(c, unitEur(c))), // les ventes restent privées
  getProfile: () => { const me = myIdentity(); return { stats: profileStats(), name: me.name, avatar: me.avatar }; },
});
renderAccount();
renderMe();
social.setIdentity(() => { const me = myIdentity(); return { name: me.name, photo: me.photo, avatar: me.avatar }; });
sync.start();
window.addEventListener('online', () => sync.schedule());

watchImages();
bindScrub();
renderInstall();
$('#install-banner-btn').onclick = installApp;
$('#install-banner-close').onclick = () => { localStorage.setItem('classeur-install-hidden', '1'); renderInstall(); };
bindFan();
renderSources();
if ('serviceWorker' in navigator) {
  // Nouvelle version : on recharge tout de suite si l'utilisateur n'a encore rien touché, sinon on lui propose.
  const had = !!navigator.serviceWorker.controller;
  let touched = false;
  window.addEventListener('pointerdown', () => { touched = true; }, { once: true, capture: true });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!had) return; // première installation
    if (!touched && !document.querySelector('dialog[open]')) return location.reload();
    $('#update-bar').classList.remove('hidden');
  });
  $('#update-bar').onclick = () => location.reload();
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    // appli laissée ouverte en arrière-plan : on cherche une mise à jour au retour, au plus une fois par heure
    let checked = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || Date.now() - checked < 3600e3) return;
      checked = Date.now();
      reg.update().catch(() => {});
    });
  }).catch(() => {});
}
// les alertes en arrière-plan : on renouvelle l'inscription à chaque ouverture
if (alertOpts().notify && window.Notification?.permission === 'granted') navigator.serviceWorker?.ready.then((r) => r.periodicSync?.register('price-alerts', { minInterval: 12 * 3600e3 })).catch(() => {});
if (navigator.storage?.persist) navigator.storage.persist();

renderAll();
await loadMeta();
renderAll();
renderNextSortie();
// Mise à jour automatique des cotes à l'ouverture, au plus une fois toutes les 12 h
const last = (await load('lastRefresh')) ?? 0;
if (collection.length && Date.now() - last > 12 * 3600e3) refreshPrices({ silent: true });
// Première ouverture : proposer le compte (une seule fois)
if (!location.hash.startsWith('#/') && !pendingJoin && !social.parseInvite(location.href) && !localStorage.getItem('classeur-welcome') && !localStorage.getItem('classeur-sync')) setTimeout(() => openAccountSheet('welcome'), 800);
route();
