// Ma collection TCG — PWA sans backend. Données stockées dans IndexedDB sur l'appareil.
import { scanCard, thumbnail } from './scan.js';

// ---------- Stockage (IndexedDB clé/valeur) ----------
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
  'pokemon-fr': { label: 'Pokémon FR (prix Cardmarket €)', game: 'Pokémon', lang: 'FR', kind: 'tcgdex', tcgdexLang: 'fr' },
  'pokemon-jp': { label: 'Pokémon JP (prix TCGplayer $)', game: 'Pokémon', lang: 'JP', kind: 'index' },
  gundam: { label: 'Gundam Card Game', game: 'Gundam', lang: 'EN', kind: 'index' },
  'dbs-fw': { label: 'Dragon Ball Fusion World', game: 'Dragon Ball', lang: 'EN', kind: 'index' },
  'dbs-masters': { label: 'Dragon Ball Super Masters', game: 'Dragon Ball', lang: 'EN', kind: 'index' },
  manual: { label: 'Saisie manuelle (chinois, autres…)', game: '', lang: '', kind: 'manual' },
};
const GAMES = ['Pokémon', 'Gundam', 'Dragon Ball', 'Autre'];
const LANGS = ['FR', 'JP', 'CN', 'EN', 'KR', 'Autre'];
const CONDITIONS = ['NM', 'EX', 'GD', 'LP', 'PL', 'Gradée'];

// ---------- État ----------
let collection = (await load('collection')) ?? [];
let history = (await load('history')) ?? [];
let meta = { usdToEur: 0.92 };
let gameFilter = 'Tous';
const indexCache = {};

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (n) => n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: n < 100 ? 2 : 0 });
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));
const tcgImg = (id) => `https://tcgplayer-cdn.tcgplayer.com/product/${id}_200w.jpg`;

async function persist() {
  await save('collection', collection);
}

// ---------- Prix ----------
function unitEur(c) {
  if (typeof c.manualPrice === 'number') return c.manualPrice;
  if (!c.price || typeof c.price.value !== 'number') return 0;
  return c.price.currency === 'USD' ? c.price.value * meta.usdToEur : c.price.value;
}
const lineEur = (c) => unitEur(c) * (c.qty || 1);
const totalEur = () => collection.reduce((s, c) => s + lineEur(c), 0);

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

async function loadIndex(key) {
  if (!indexCache[key]) {
    indexCache[key] = fetch(`data/${key}.json`).then((r) => {
      if (!r.ok) throw new Error('Données de prix indisponibles (le workflow GitHub a-t-il tourné ?)');
      return r.json();
    }).catch((e) => { delete indexCache[key]; throw e; });
  }
  return indexCache[key];
}

async function loadMeta() {
  try {
    const r = await fetch('data/meta.json', { cache: 'no-cache' });
    if (r.ok) meta = { ...meta, ...(await r.json()) };
  } catch {}
}

async function refreshPrices() {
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
  const dex = collection.filter((c) => c.source === 'pokemon-fr');
  for (let i = 0; i < dex.length; i += 4) {
    await Promise.all(dex.slice(i, i + 4).map(async (c) => {
      try {
        const card = await (await fetch(`${TCGDEX}/fr/cards/${encodeURIComponent(c.refId)}`)).json();
        const p = tcgdexPrice(card, c.variant);
        if (p) { c.price = p; ok++; } else ko++;
      } catch { ko++; }
    }));
    status.textContent = `TCGdex : ${Math.min(i + 4, dex.length)}/${dex.length}…`;
  }
  await persist();
  await snapshot();
  status.textContent = `${ok} prix mis à jour${ko ? `, ${ko} sans prix` : ''}.`;
  btn.disabled = false;
  render();
}

async function snapshot() {
  const day = new Date().toISOString().slice(0, 10);
  history = history.filter((h) => h.day !== day);
  history.push({ day, total: Math.round(totalEur() * 100) / 100 });
  history = history.slice(-365);
  await save('history', history);
}

// ---------- Rendu collection ----------
function renderSpark() {
  const svg = $('#spark');
  const pts = history.slice(-60);
  if (pts.length < 2) { svg.innerHTML = ''; return; }
  const vals = pts.map((p) => p.total);
  const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
  const d = vals.map((v, i) => `${(i / (vals.length - 1)) * 120},${38 - ((v - min) / span) * 36}`).join(' ');
  const up = vals.at(-1) >= vals[0];
  svg.innerHTML = `<polyline points="${d}" fill="none" stroke="${up ? '#4cc38a' : '#e5604d'}" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
}

function render() {
  const total = totalEur();
  $('#total').textContent = eur(total);
  const prev = history.length > 1 ? history.at(-2).total : null;
  if (prev) {
    const diff = total - prev;
    $('#delta').innerHTML = `<span class="${diff >= 0 ? 'up' : 'down'}">${diff >= 0 ? '+' : ''}${eur(diff)}</span> depuis le ${new Date(history.at(-2).day).toLocaleDateString('fr-FR')}`;
  } else $('#delta').textContent = '';
  renderSpark();

  const nb = collection.reduce((s, c) => s + (c.qty || 1), 0);
  $('#count').textContent = `${nb} carte${nb > 1 ? 's' : ''} · ${collection.length} référence${collection.length > 1 ? 's' : ''}`;

  const games = ['Tous', ...GAMES.filter((g) => collection.some((c) => c.game === g))];
  $('#filters').innerHTML = games.map((g) => `<button data-g="${esc(g)}" class="${g === gameFilter ? 'active' : ''}">${esc(g)}</button>`).join('');

  const q = norm($('#filter-text').value).split(/\s+/).filter(Boolean);
  let items = collection.filter((c) => (gameFilter === 'Tous' || c.game === gameFilter)
    && q.every((t) => norm(`${c.name} ${c.set} ${c.number} ${c.lang}`).includes(t)));
  const sort = $('#sort').value;
  items.sort(sort === 'name' ? (a, b) => a.name.localeCompare(b.name)
    : sort === 'recent' ? (a, b) => b.addedAt - a.addedAt
    : (a, b) => lineEur(b) - lineEur(a));

  $('#list').innerHTML = items.length ? items.map((c) => `
    <li data-uid="${c.uid}">
      ${c.img ? `<img loading="lazy" src="${esc(c.img)}" alt="">` : '<div class="noimg"></div>'}
      <div class="info">
        <div class="name">${esc(c.name)}</div>
        <div class="muted small">${esc(c.set)}${c.number ? ` · ${esc(c.number)}` : ''}</div>
        <div><span class="badge">${esc(c.lang)}</span><span class="badge">${esc(c.condition)}</span>${c.qty > 1 ? `<span class="badge">×${c.qty}</span>` : ''}</div>
      </div>
      <div class="price">${unitEur(c) ? eur(lineEur(c)) : '<span class="muted">—</span>'}</div>
    </li>`).join('') : '<p class="muted">Aucune carte. Va dans « Ajouter ».</p>';
}

// ---------- Recherche ----------
async function search(q) {
  const key = $('#source').value;
  const src = SOURCES[key];
  const status = $('#search-status');
  const results = $('#results');
  results.innerHTML = '';
  if (!q.trim()) return;
  status.textContent = 'Recherche…';
  try {
    let rows = [];
    if (src.kind === 'tcgdex') {
      const r = await fetch(`${TCGDEX}/${src.tcgdexLang}/cards?name=${encodeURIComponent(q.trim())}`);
      const list = r.ok ? await r.json() : [];
      rows = list.slice(0, 60).map((c) => ({ key, refId: c.id, name: c.name, set: c.id.split('-')[0], number: c.localId, img: c.image ? `${c.image}/low.webp` : '' }));
    } else {
      const idx = await loadIndex(key);
      const terms = norm(q).split(/\s+/).filter(Boolean);
      rows = idx.cards.filter((r) => { const h = norm(`${r[1]} ${r[2]} ${r[3]}`); return terms.every((t) => h.includes(t)); })
        .slice(0, 60)
        .map((r) => ({ key, refId: r[0], name: r[1], set: r[2], number: r[3], rarity: r[4], prices: r[5], img: tcgImg(r[0]) }));
    }
    status.textContent = rows.length ? `${rows.length} résultat${rows.length > 1 ? 's' : ''}${rows.length === 60 ? ' (affine la recherche)' : ''}` : 'Aucun résultat.';
    renderResults(rows);
  } catch (e) {
    status.textContent = `Erreur : ${e.message}`;
  }
}

const SHORT = { 'pokemon-fr': 'Pokémon FR', 'pokemon-jp': 'Pokémon JP', gundam: 'Gundam', 'dbs-fw': 'DB Fusion World', 'dbs-masters': 'DB Masters' };
function renderResults(rows, withSource = false) {
  const results = $('#results');
  results._rows = rows;
  results.innerHTML = rows.map((r, i) => `
    <li data-i="${i}">
      ${r.img ? `<img loading="lazy" src="${esc(r.img)}" alt="">` : '<div class="noimg"></div>'}
      <div class="info"><div class="name">${esc(r.name)}</div>
      <div class="muted small">${esc(r.set)} · ${esc(r.number)}${r.rarity ? ` · ${esc(r.rarity)}` : ''}</div>
      ${withSource ? `<span class="badge">${esc(SHORT[r.key])}</span>` : ''}</div>
      <div class="price">${r.prices && Object.values(r.prices)[0] ? eur(Object.values(r.prices)[0] * meta.usdToEur) : ''}</div>
    </li>`).join('');
}

// ---------- Scan photo → numéro → cartes candidates ----------
let lastScanThumb = '';
let tcgdexSets = null;

async function findPokemonFr(n, total) {
  tcgdexSets ??= fetch(`${TCGDEX}/fr/sets`).then((r) => r.json()).catch((e) => { tcgdexSets = null; throw e; });
  const sets = (await tcgdexSets).filter((s) => s.cardCount?.official === total).slice(0, 8);
  const found = await Promise.all(sets.map(async (s) => {
    try {
      const full = await (await fetch(`${TCGDEX}/fr/sets/${encodeURIComponent(s.id)}`)).json();
      return (full.cards ?? []).filter((c) => parseInt(c.localId, 10) === n).map((c) => ({
        key: 'pokemon-fr', refId: c.id, name: c.name, set: full.name ?? s.name, number: `${c.localId}/${total}`,
        img: c.image ? `${c.image}/low.webp` : '',
      }));
    } catch { return []; }
  }));
  return found.flat();
}

async function findInIndex(key, match) {
  try {
    const idx = await loadIndex(key);
    return idx.cards.filter((r) => match(String(r[3]).toUpperCase().replace(/\s/g, ''))).slice(0, 30)
      .map((r) => ({ key, refId: r[0], name: r[1], set: r[2], number: r[3], rarity: r[4], prices: r[5], img: tcgImg(r[0]) }));
  } catch { return []; }
}

async function onScan(file) {
  const status = $('#search-status');
  const preview = $('#scan-preview');
  $('#results').innerHTML = '';
  $('#scan-manual').classList.add('hidden');
  preview.classList.add('hidden');
  status.textContent = 'Lecture de la photo…';
  try {
    const res = await scanCard(file, (m) => {
      const pct = typeof m.progress === 'number' ? ` ${Math.round(m.progress * 100)} %` : '';
      status.textContent = m.status === 'recognizing text' ? `Lecture du numéro…${pct}` : `Préparation du moteur de lecture…${pct}`;
    });
    lastScanThumb = res.thumb;
    preview.src = res.thumb;
    preview.classList.remove('hidden');
    $('#scan-manual').classList.remove('hidden');

    const selected = $('#source').value;
    let rows = [];
    for (const { n, total } of res.pokemon) {
      if (selected !== 'pokemon-jp') rows.push(...await findPokemonFr(n, total));
      if (selected !== 'pokemon-fr') {
        rows.push(...await findInIndex('pokemon-jp', (num) => {
          const m = num.match(/^0*(\d+)\/0*(\d+)$/);
          return m && Number(m[1]) === n && Number(m[2]) === total;
        }));
      }
    }
    for (const code of res.codes) {
      for (const key of ['gundam', 'dbs-fw', 'dbs-masters']) {
        rows.push(...await findInIndex(key, (num) => num === code || num.startsWith(`${code}`)));
      }
    }
    const read = [...res.pokemon.map((p) => p.raw), ...res.codes].join(', ');
    if (!read) {
      status.textContent = "Aucun numéro lisible. Reprends la photo plus près du bas de la carte, sans reflet, ou tape le numéro.";
    } else if (!rows.length) {
      status.textContent = `Numéro lu : ${read}, mais aucune carte trouvée. Vérifie la source choisie ou saisis-la à la main.`;
      $('#q').value = res.codes[0] ?? '';
    } else {
      status.textContent = `Numéro lu : ${read} · touche la bonne carte`;
    }
    renderResults(rows.slice(0, 60), true);
  } catch (e) {
    status.textContent = `Scan impossible : ${e.message}`;
  }
}

// ---------- Dialogue ajout / édition ----------
const opts = (arr, sel) => arr.map((v) => `<option ${v === sel ? 'selected' : ''}>${esc(v)}</option>`).join('');
const num = (v) => (v === '' || v == null || isNaN(Number(String(v).replace(',', '.'))) ? null : Number(String(v).replace(',', '.')));

function openDialog({ card, isNew, variants = [] }) {
  const manual = card.source === 'manual';
  $('#dlg-body').innerHTML = `
    <div class="dlg-head">${card.img ? `<img src="${esc(card.img)}" alt="">` : ''}
      <div><strong>${esc(card.name || 'Nouvelle carte')}</strong><div class="muted small">${esc(card.set ?? '')} ${esc(card.number ?? '')}</div></div></div>
    ${manual ? `
      <label class="field">Nom<input name="name" required value="${esc(card.name)}"></label>
      <div class="grid2">
        <label class="field">Jeu<select name="game">${opts(GAMES, card.game || 'Pokémon')}</select></label>
        <label class="field">Langue<select name="lang">${opts(LANGS, card.lang || 'CN')}</select></label>
        <label class="field">Set<input name="set" value="${esc(card.set)}"></label>
        <label class="field">Numéro<input name="number" value="${esc(card.number)}"></label>
      </div>
      <input type="hidden" name="img" value="${esc(card.img)}">
      <label class="ghost button photo-btn">📷 ${card.img ? 'Changer la photo' : 'Prendre une photo'}<input id="dlg-photo" type="file" accept="image/*" capture="environment" hidden></label>` : ''}
    <div class="grid2">
      <label class="field">Quantité<input name="qty" type="number" min="1" value="${card.qty || 1}"></label>
      <label class="field">État<select name="condition">${opts(CONDITIONS, card.condition || 'NM')}</select></label>
      ${variants.length > 1 ? `<label class="field">Variante<select name="variant">${opts(variants, card.variant)}</select></label>` : ''}
      <label class="field">Prix d'achat (€)<input name="buyPrice" inputmode="decimal" value="${card.buyPrice ?? ''}"></label>
      <label class="field">Prix manuel (€)<input name="manualPrice" inputmode="decimal" value="${card.manualPrice ?? ''}" placeholder="${manual ? 'obligatoire pour la valeur' : 'remplace la cote'}"></label>
    </div>`;
  $('#dlg-delete').classList.toggle('hidden', isNew);
  $('#dlg-photo')?.addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const t = await thumbnail(f);
    $('#dlg-form input[name=img]').value = t;
    const head = $('.dlg-head');
    head.querySelector('img')?.remove();
    head.insertAdjacentHTML('afterbegin', `<img src="${t}" alt="">`);
  });
  const dlg = $('#dlg');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.onclose = async () => {
    const action = dlg.returnValue;
    if (action === 'delete') {
      collection = collection.filter((c) => c.uid !== card.uid);
    } else if (action === 'ok') {
      const f = new FormData($('#dlg-form'));
      for (const k of ['name', 'game', 'lang', 'set', 'number', 'img', 'condition', 'variant']) if (f.has(k)) card[k] = f.get(k);
      card.qty = Math.max(1, parseInt(f.get('qty'), 10) || 1);
      card.buyPrice = num(f.get('buyPrice'));
      card.manualPrice = num(f.get('manualPrice'));
      if (card.prices) { // carte issue de l'index TCGplayer : prix immédiat
        const v = card.prices[card.variant] ?? Object.values(card.prices)[0];
        if (typeof v === 'number') card.price = { value: v, currency: 'USD', at: Date.now() };
        delete card.prices;
      }
      if (isNew) collection.push(card);
    } else return;
    await persist();
    await snapshot();
    render();
  };
}

async function addFromResult(r) {
  const src = SOURCES[r.key];
  const card = {
    uid: uid(), source: r.key, refId: r.refId, name: r.name, set: r.set, number: r.number, img: r.img,
    game: src.game, lang: src.lang, qty: 1, condition: 'NM', variant: 'normal', addedAt: Date.now(),
  };
  let variants = [];
  if (src.kind === 'tcgdex') {
    try {
      const full = await (await fetch(`${TCGDEX}/${src.tcgdexLang}/cards/${encodeURIComponent(r.refId)}`)).json();
      card.set = full.set?.name ?? card.set;
      card.img = full.image ? `${full.image}/low.webp` : card.img;
      card.rarity = full.rarity;
      variants = ['normal', ...(full.variants?.holo || full.variants?.reverse ? ['holo'] : [])];
      card.price = tcgdexPrice(full, 'normal');
      card._full = full;
    } catch {}
  } else {
    variants = Object.keys(r.prices ?? {});
    card.variant = variants[0] ?? 'Normal';
    card.prices = r.prices;
    card.rarity = r.rarity;
  }
  openDialog({ card, isNew: true, variants });
  // le prix TCGdex dépend de la variante choisie : on le recalcule à la fermeture
  if (card._full) {
    const full = card._full; delete card._full;
    $('#dlg').addEventListener('close', () => {
      if (collection.includes(card)) { card.price = tcgdexPrice(full, card.variant) ?? card.price; persist().then(render); }
    }, { once: true });
  }
}

// ---------- Export / import ----------
function exportJson() {
  const blob = new Blob([JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), collection, history }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `collection-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function importJson(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.collection)) throw new Error('format inattendu');
    if (!confirm(`Remplacer la collection actuelle par ${data.collection.length} références ?`)) return;
    collection = data.collection;
    history = data.history ?? [];
    await persist();
    await save('history', history);
    render();
    $('#refresh-status').textContent = 'Import terminé.';
  } catch (e) {
    $('#refresh-status').textContent = `Import impossible : ${e.message}`;
  }
}

// ---------- Câblage ----------
function showView(v) {
  document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${v}`));
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  $('#title').textContent = { collection: 'Collection', add: 'Ajouter', settings: 'Réglages' }[v];
}
document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => showView(b.dataset.view)));

$('#source').innerHTML = Object.entries(SOURCES).map(([k, s]) => `<option value="${k}">${esc(s.label)}</option>`).join('');
$('#source').onchange = () => {
  const manual = SOURCES[$('#source').value].kind === 'manual';
  $('#search-form').classList.toggle('hidden', manual);
  $('#manual-btn').classList.toggle('hidden', !manual);
  $('#results').innerHTML = '';
  $('#search-status').textContent = '';
};
$('#search-form').onsubmit = (e) => { e.preventDefault(); search($('#q').value); };
$('#results').onclick = (e) => {
  const li = e.target.closest('li');
  if (li) addFromResult($('#results')._rows[li.dataset.i]);
};
const openManual = (img = '') => openDialog({
  card: { uid: uid(), source: 'manual', name: '', set: '', number: '', img, game: 'Pokémon', lang: 'CN', qty: 1, condition: 'NM', addedAt: Date.now() },
  isNew: true,
});
$('#manual-btn').onclick = () => openManual();
$('#scan-manual').onclick = () => openManual(lastScanThumb);
$('#scan-input').onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) onScan(f);
};
$('#list').onclick = (e) => {
  const li = e.target.closest('li[data-uid]');
  const card = li && collection.find((c) => c.uid === li.dataset.uid);
  if (card) openDialog({ card, isNew: false });
};
$('#filters').onclick = (e) => { if (e.target.dataset.g) { gameFilter = e.target.dataset.g; render(); } };
$('#filter-text').oninput = render;
$('#sort').onchange = render;
$('#refresh').onclick = refreshPrices;
$('#export').onclick = exportJson;
$('#import').onchange = (e) => e.target.files[0] && importJson(e.target.files[0]);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
if (navigator.storage?.persist) navigator.storage.persist();

render();
await loadMeta();
$('#data-info').textContent = meta.updated
  ? `Prix TCGplayer du ${new Date(meta.updated).toLocaleString('fr-FR')} · 1 $ = ${meta.usdToEur} €`
  : 'Pas encore de données TCGplayer (lance le workflow GitHub).';
render();
