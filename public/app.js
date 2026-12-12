// Classeur — suivi de collection TCG, sans backend. Tout est stocké dans IndexedDB sur l'appareil.
import { scanCard, thumbnail, rankByImage, LiveScanner } from './scan.js';
import { createSync } from './sync.js';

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
};
const GAMES = ['Pokémon', 'Gundam', 'Dragon Ball', 'Autre'];
const GAME_COLOR = { 'Pokémon': 'var(--g-pokemon)', Gundam: 'var(--g-gundam)', 'Dragon Ball': 'var(--g-db)', Autre: 'var(--g-autre)' };
const LANGS = ['FR', 'JP', 'CN', 'EN', 'KR', 'Autre'];
const CONDITIONS = ['NM', 'EX', 'GD', 'LP', 'PL', 'Gradée'];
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

const owned = () => collection.filter((c) => c.list !== 'wish');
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
        if (typeof v === 'number') { c.price = { value: v, currency: 'USD', at: Date.now() }; ok++; } else ko++;
      }
    } catch (e) { ko += items.length; status.textContent = e.message; }
  }
  const dex = collection.filter((c) => SOURCES[c.source]?.kind === 'tcgdex');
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
  const inner = c.img
    ? `<img src="${esc(c.img)}" alt="${esc(c.name)}" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'noimg',textContent:this.alt}))">`
    : `<div class="noimg">${esc(c.name)}</div>`;
  return `<div class="tcg ${holo ? 'holo' : ''} ${cls}">${inner}</div>`;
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

// ---------- Classeur ----------
function renderBinder() {
  const mine = owned();
  const games = ['Tous', ...GAMES.filter((g) => mine.some((c) => (c.game || 'Autre') === g))];
  if (!games.includes(gameFilter)) gameFilter = 'Tous';
  $('#filters').innerHTML = games.map((g) => `<button data-g="${esc(g)}" class="${g === gameFilter ? 'on' : ''}">${esc(g)}</button>`).join('');

  const q = norm($('#filter-text').value).split(/\s+/).filter(Boolean);
  const items = mine.filter((c) => (gameFilter === 'Tous' || (c.game || 'Autre') === gameFilter)
    && q.every((t) => norm(`${c.name} ${c.set} ${c.number} ${c.lang}`).includes(t)));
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
  $('#layout-toggle').textContent = list ? '▦' : '☰';
  if (!items.length) {
    binder.innerHTML = `<p class="empty">${mine.length ? 'Aucune carte ne correspond.' : 'Ton classeur est vide. Le bouton + permet de scanner ou chercher une carte.'}</p>`;
    return;
  }
  if (list) {
    binder.innerHTML = `<div class="binder-page"><ul class="rows">${items.map((c) => `
      <li data-uid="${c.uid}">
        ${c.img ? `<img class="thumb" src="${esc(c.img)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
        <div class="meta"><div class="name">${esc(c.name)}${c.qty > 1 ? ` <span class="hint">×${c.qty}</span>` : ''}</div>
        <div class="sub">${esc(c.set)} ${esc(c.number ?? '')} · ${esc(c.lang)} · ${esc(c.condition)}</div></div>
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
        <button class="pocket" data-uid="${c.uid}" aria-label="${esc(c.name)}">
          ${cardEl(c, { holo: unitEur(c) >= HOLO_FROM })}
          ${c.qty > 1 ? `<span class="qty">×${c.qty}</span>` : ''}
          ${unitEur(c) ? `<span class="tag">${eur(lineEur(c))}</span>` : ''}
        </button>`).join('')}</div>
    </div>`).join('');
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
    ? `Cotes TCGplayer du ${new Date(meta.updated).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' })}. 1 $ = ${String(meta.usdToEur).replace('.', ',')} €.`
    : 'Les cotes TCGplayer arriveront après le premier passage du workflow GitHub.';
}

// ---------- Fiche carte ----------
function marketLink(c) {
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

function openSheet(c) {
  const wish = c.list === 'wish';
  const value = unitEur(c);
  const gain = gainOf(c);
  const pts = (c.hist ?? []).map((h) => ({ d: h.d, v: h.v }));
  $('#sheet-body').innerHTML = `
    <div class="sheet-inner">
      <div class="grabber"></div>
      ${cardEl(c, { holo: true, cls: 'big-card' })}
      <div class="sheet-title">
        <h2>${esc(c.name)}</h2>
        <p>${esc(c.set)}${c.number ? ` · n° ${esc(c.number)}` : ''} · ${esc(c.lang)} · ${esc(c.condition)}${c.qty > 1 ? ` · ${c.qty} exemplaires` : ''}</p>
      </div>
      <div class="stat-row">
        <div><span>${value ? eur(value) : '—'}</span><small>cote${c.price?.currency === 'USD' && typeof c.manualPrice !== 'number' ? ' (convertie)' : ''}</small></div>
        ${wish
          ? `<div><span>${typeof c.target === 'number' ? eur(c.target) : '—'}</span><small>objectif</small></div>`
          : `<div><span>${typeof c.buyPrice === 'number' ? eur(c.buyPrice) : '—'}</span><small>payé l'unité</small></div>`}
        ${wish
          ? `<div><span>${pts.length >= 2 ? pct(((pts.at(-1).v - pts[0].v) / pts[0].v) * 100) : '—'}</span><small>depuis l'ajout</small></div>`
          : `<div><span class="${gain == null ? '' : gain >= 0 ? 'up' : 'down'}">${gain == null ? '—' : eur(gain, true)}</span><small>plus-value</small></div>`}
      </div>
      ${pts.length >= 2 ? '<svg class="mini-chart" viewBox="0 0 340 70" preserveAspectRatio="none"></svg>' : ''}
      <div class="sheet-actions">
        ${wish ? '<button class="btn foil" data-act="got">Je l\'ai eue</button>' : ''}
        <button class="btn ghost" data-act="edit">Modifier</button>
        ${!wish ? '<button class="btn ghost" data-act="more">+1 exemplaire</button>' : ''}
      </div>
      <div class="links">${marketLink(c)}</div>
    </div>`;
  const svg = $('#sheet-body .mini-chart');
  if (svg) drawChart(svg, pts, { w: 340, h: 70, id: 'gmini' });
  bindTilt($('#sheet-body .big-card'));
  const sheet = $('#sheet');
  sheet.onclick = async (e) => {
    if (e.target === sheet) return sheet.close();
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'edit') { sheet.close(); openForm({ card: c, isNew: false }); }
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

// ---------- Formulaire ajout / édition ----------
const opts = (arr, sel) => arr.map((v) => `<option ${v === sel ? 'selected' : ''}>${esc(v)}</option>`).join('');
const num = (v) => (v === '' || v == null || isNaN(Number(String(v).replace(',', '.'))) ? null : Number(String(v).replace(',', '.')));
const val = (v) => (v == null ? '' : String(v).replace('.', ','));

function openForm({ card, isNew, variants = [], title }) {
  const manual = card.source === 'manual';
  const wish = card.list === 'wish';
  $('#dlg-body').innerHTML = `
    <div class="form-head">${cardEl(card)}
      <div><h2 tabindex="-1" autofocus>${esc(title || card.name || 'Nouvelle carte')}</h2><p class="hint">${esc(card.set ?? '')} ${esc(card.number ?? '')}</p></div></div>
    ${manual ? `
      <label class="field">Nom<input name="name" required value="${esc(card.name)}" placeholder="Ex. Dracaufeu ex"></label>
      <div class="grid2">
        <label class="field">Jeu<select name="game">${opts(GAMES, card.game || 'Pokémon')}</select></label>
        <label class="field">Langue<select name="lang">${opts(LANGS, card.lang || 'CN')}</select></label>
        <label class="field">Set<input name="set" value="${esc(card.set)}"></label>
        <label class="field">Numéro<input name="number" value="${esc(card.number)}"></label>
      </div>
      <input type="hidden" name="img" value="${esc(card.img)}">
      <label class="btn ghost wide">${card.img ? 'Reprendre la photo' : 'Ajouter une photo'}<input id="dlg-photo" type="file" accept="image/*" capture="environment" hidden></label>` : ''}
    <div class="grid2">
      <label class="field">Quantité
        <div class="stepper"><button type="button" data-step="-1" aria-label="Moins">−</button><input name="qty" inputmode="numeric" value="${card.qty || 1}"><button type="button" data-step="1" aria-label="Plus">+</button></div></label>
      <label class="field">État<select name="condition">${opts(CONDITIONS, card.condition || 'NM')}</select></label>
      ${variants.length > 1 ? `<label class="field">Version<select name="variant">${opts(variants, card.variant)}</select></label>` : ''}
      <label class="field">Payé l'unité (€)<input name="buyPrice" inputmode="decimal" value="${val(card.buyPrice)}" placeholder="facultatif"></label>
      ${wish || isNew ? `<label class="field">Objectif wishlist (€)<input name="target" inputmode="decimal" value="${val(card.target)}" placeholder="prix visé"></label>` : ''}
      <label class="field">Cote manuelle (€)<input name="manualPrice" inputmode="decimal" value="${val(card.manualPrice)}" placeholder="${manual ? 'ta propre estimation' : 'remplace la cote'}"></label>
    </div>`;
  $('#dlg-actions').innerHTML = isNew
    ? '<button value="wish" class="btn ghost">Mettre en wishlist</button><button value="ok" class="btn foil">Ranger dans le classeur</button>'
    : '<button value="delete" class="btn danger" formnovalidate>Retirer</button><button value="ok" class="btn">Enregistrer</button>';

  $('#dlg-body').onclick = (e) => {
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
      if (manual && !card.name) card.name = 'Carte sans nom';
      card.qty = Math.max(1, parseInt(f.get('qty'), 10) || 1);
      card.buyPrice = num(f.get('buyPrice'));
      card.manualPrice = num(f.get('manualPrice'));
      if (f.has('target')) card.target = num(f.get('target'));
      if (isNew) card.list = action === 'wish' ? 'wish' : undefined;
      if (card.prices) {
        const v = card.prices[card.variant] ?? Object.values(card.prices)[0];
        if (typeof v === 'number') card.price = { value: v, currency: 'USD', at: Date.now() };
        delete card.prices;
      }
      if (card._full) { card.price = tcgdexPrice(card._full, card.variant) ?? card.price; delete card._full; }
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
  const img = r[7] ? `${r[7]}/low.webp` : SOURCES[key].kind === 'tcgdex' ? '' : tcgImg(r[0]);
  return { key, refId: r[0], name: r[1], set: r[2], number: r[3], rarity: r[4], prices: r[5], img, abbr: r[8] ?? '' };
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
  if (!q.trim()) return;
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
    const p = r.prices && Object.values(r.prices)[0];
    const have = collection.some((c) => c.source === r.key && c.refId === r.refId && c.list !== 'wish');
    return `<li data-i="${i}" class="${r.best ? 'best' : ''}">
      ${r.img ? `<img class="thumb" loading="lazy" src="${esc(r.img)}" alt="">` : '<div class="thumb"></div>'}
      <div class="meta">${r.best ? '<span class="best-tag">La plus ressemblante</span>' : ''}<div class="name">${esc(r.name)}</div>
      <div class="sub">${withSource ? `${esc(SOURCES[r.key].label)} · ` : ''}${esc(r.set)} · ${esc(r.number)}${r.rarity ? ` · ${esc(r.rarity)}` : ''}</div></div>
      <div class="amt">${p ? eur(p * meta.usdToEur) : ''}${have ? '<small class="hint">déjà au classeur</small>' : ''}</div>
    </li>`;
  }).join('');
}

async function addFromResult(r) {
  const src = SOURCES[r.key];
  const card = {
    uid: uid(), source: r.key, refId: r.refId, name: r.name, set: r.set, number: r.number, img: r.img,
    game: src.game, lang: src.lang, qty: 1, condition: 'NM', variant: 'normal', addedAt: Date.now(),
  };
  let variants = [];
  if (src.kind === 'tcgdex') {
    $('#search-status').textContent = 'Chargement de la carte…';
    try {
      const full = await (await fetch(`${TCGDEX}/${src.tcgdexLang}/cards/${encodeURIComponent(r.refId)}`)).json();
      card.set = full.set?.name ?? card.set;
      card.img = full.image ? `${full.image}/high.webp` : card.img;
      card.rarity = full.rarity;
      variants = ['normal', ...(full.variants?.holo || full.variants?.reverse ? ['holo'] : [])];
      card.price = tcgdexPrice(full, 'normal');
      card._full = full;
    } catch {}
    $('#search-status').textContent = '';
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

// Cartes dont le nom apparaît dans le texte lu (repli quand le numéro est illisible).
function findByName(text) {
  const t = ` ${norm(text).replace(/[^a-z0-9]+/g, ' ')} `;
  const hits = [];
  for (const key of Object.keys(SOURCES)) {
    const idx = idxLoaded[key];
    if (!idx) continue;
    for (const r of idx.cards) {
      const n = norm(String(r[1]).replace(/\s*[-–(\[].*$/, '')).replace(/[^a-z0-9]+/g, ' ').trim();
      if (n.length >= 4 && t.includes(` ${n} `)) hits.push({ len: n.length, row: rowFromIndex(key, r) });
    }
  }
  hits.sort((a, b) => b.len - a.len);
  const best = hits[0]?.len ?? 0;
  return hits.filter((h) => h.len === best).slice(0, 40).map((h) => h.row);
}

async function candidatesFor(res) {
  const rows = [];
  for (const { n, total } of res.pokemon) {
    for (const k of ['pokemon-fr', 'pokemon-en']) {
      rows.push(...await findInIndex(k, sameNumber(n, total)).catch(() => findPokemonDex(k, n, total).catch(() => [])));
    }
    rows.push(...await findInIndex('pokemon-jp', sameNumber(n, total)).catch(() => []));
  }
  for (const code of res.codes) {
    for (const key of ['gundam', 'dbs-fw', 'dbs-masters']) rows.push(...await findInIndex(key, (numStr) => numStr === code || numStr.startsWith(code)).catch(() => []));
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
    r.langHit = !!lang && r.key === lang;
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

async function handleScanResult(res) {
  const status = $('#search-status');
  const preview = $('#scan-preview');
  lastScanThumb = res.thumb;
  preview.src = res.thumb;
  preview.classList.remove('hidden');
  let rows = await candidatesFor(res);
  const read = [...res.pokemon.map((p) => p.raw), ...res.codes].join(', ');
  let byName = false;
  if (!rows.length) {
    await Promise.all(Object.keys(SOURCES).map((k) => loadIndex(k).catch(() => null)));
    rows = findByName(res.text);
    byName = rows.length > 0;
  }
  rows = await rankCandidates(rows, res);
  buzz(rows.length ? 20 : [10, 60, 10]);
  if (rows.length === 1 && !byName) { status.textContent = `Numéro ${read} lu.`; renderResults(rows, true); return addFromResult(rows[0]); }
  if (byName) status.textContent = `Numéro illisible, mais le nom « ${rows[0].name} » a été reconnu. Touche la bonne carte.`;
  else if (!read) {
    status.innerHTML = `Numéro illisible. Rapproche la carte, à plat et sans reflet sur le bas, ou tape le nom.
      <details><summary>Texte lu</summary><small>${esc(res.text.replace(/\s+/g, ' ').trim().slice(0, 300)) || 'rien'}</small></details>`;
  } else if (!rows.length) { status.textContent = `Numéro ${read} lu, mais aucune carte ne correspond dans les catalogues. Tu peux la saisir à la main.`; $('#q').value = res.codes[0] ?? ''; }
  else status.textContent = `Numéro ${read} lu${rows[0].best ? '' : ', plusieurs cartes possibles'}. Touche la bonne carte.`;
  renderResults(rows.slice(0, 60), true);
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
  Object.keys(SOURCES).forEach((k) => loadIndex(k).catch(() => {}));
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
  live.onNameText = (text) => findByName(text).length > 0;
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

// ---------- Export / import ----------
function exportJson() {
  const blob = new Blob([JSON.stringify({ version: 2, exportedAt: new Date().toISOString(), collection, history }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `classeur-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function importJson(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.collection)) throw new Error('ce fichier ne vient pas de Classeur');
    if (!confirm(`Remplacer le classeur actuel par ${data.collection.length} cartes ?`)) return;
    collection = data.collection;
    history = data.history ?? [];
    await persist();
    await save('history', history);
    renderAll();
    toast('Classeur importé');
  } catch (e) {
    $('#refresh-status').textContent = `Import impossible : ${e.message}.`;
  }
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

// ---------- Navigation et événements ----------
function showView(v, { focus = true } = {}) {
  document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${v}`));
  document.querySelectorAll('.dock button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  window.scrollTo({ top: 0 });
  if (v === 'add' && focus) setTimeout(() => $('#q').focus({ preventScroll: true }), 0);
}
document.querySelectorAll('.dock button').forEach((b) => (b.onclick = () => { buzz(6); showView(b.dataset.view); }));

const openByUid = (e) => {
  const el = e.target.closest('[data-uid]');
  const c = el && collection.find((x) => x.uid === el.dataset.uid);
  if (c) openSheet(c);
};
$('#movers').onclick = openByUid;
$('#binder').onclick = openByUid;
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
$('#search-form').onsubmit = (e) => { e.preventDefault(); $('#q').blur(); search($('#q').value); };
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
$('#scan-input').onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) onScan(f);
};
$('#refresh').onclick = () => refreshPrices();
$('#export').onclick = exportJson;
$('#import').onchange = (e) => e.target.files[0] && importJson(e.target.files[0]);
$('#import-btn').addEventListener('click', (e) => {
  if (sync.user || $('#import-btn').dataset.asked) return;
  e.preventDefault();
  $('#import-btn').dataset.asked = '1';
  openAccountSheet('import');
});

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

sync = createSync({
  getCollection: () => collection,
  getHistory: () => history,
  applyRemote: async (col, hist, info) => {
    collection = col;
    await save('collection', collection);
    if (hist) { history = hist; await save('history', history); }
    renderAll();
    if (info?.first) toast(info.added > 0 ? `${info.added} carte${info.added > 1 ? 's' : ''} récupérée${info.added > 1 ? 's' : ''} depuis ton compte` : 'Classeur sauvegardé sur ton compte');
  },
  onState: renderAccount,
});
renderAccount();
sync.start();
window.addEventListener('online', () => sync.schedule());

bindScrub();
renderInstall();
$('#install-banner-btn').onclick = installApp;
$('#install-banner-close').onclick = () => { localStorage.setItem('classeur-install-hidden', '1'); renderInstall(); };
bindFan();
renderSources();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
if (navigator.storage?.persist) navigator.storage.persist();

renderAll();
await loadMeta();
renderAll();
// Mise à jour automatique des cotes à l'ouverture, au plus une fois toutes les 12 h
const last = (await load('lastRefresh')) ?? 0;
if (collection.length && Date.now() - last > 12 * 3600e3) refreshPrices({ silent: true });
// Première ouverture : proposer le compte (une seule fois)
if (!localStorage.getItem('classeur-welcome') && !localStorage.getItem('classeur-sync')) setTimeout(() => openAccountSheet('welcome'), 800);
