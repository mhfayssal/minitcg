// Mode « Ouverture » : la caméra reste ouverte, chaque carte posée est reconnue parmi celles de l'extension choisie,
// son prix s'affiche et le total du booster monte. Rien n'entre dans le classeur avant le bilan.
import { searchIndex, imageThresholds as T } from './phash.js';
import { PackScanner } from './scan.js';

// ---------- Logique, sans écran ----------
// Décide quand une carte est reconnue. On lui donne les lectures une à une ; elle répond { ids, sure } ou null.
// ids[0] est la meilleure ; les suivantes sont celles qu'on ne sait pas distinguer (même illustration).
export class PackReader {
  constructor() { this.reset(); }
  reset() { this.votes = new Map(); this.nums = new Map(); this.top = null; this.reads = 0; }
  // l'image a bougé : le numéro lu ne vaut plus rien ; les votes d'image restent, une autre carte les efface
  moved() { this.nums.clear(); this.top = null; this.reads = 0; }
  // found : [{ id, d }] du plus proche au plus éloigné
  image(found) {
    this.reads++;
    const a = found[0];
    if (!a || a.d > T.maybe) return null;
    const near = found.filter((f) => f.d < a.d + T.gap).map((f) => f.id);
    // une autre carte que tout à l'heure : les votes repartent de zéro
    for (const id of [...this.votes.keys()]) if (!near.includes(id)) this.votes.delete(id);
    for (const id of near) this.votes.set(id, (this.votes.get(id) ?? 0) + 1);
    this.top = near;
    const n = this.votes.get(a.id);
    const read = near.filter((id) => [...this.nums.keys()].some((k) => k.split('|').includes(id)));
    if (read.length && n >= 2) return { ids: read, sure: read.length === 1 };
    if (near.length === 1) return n >= (a.d <= T.sure ? 2 : 4) ? { ids: near, sure: true } : null;
    return n >= 6 ? { ids: near, sure: false } : null;
  }
  // ids : cartes de l'extension qui portent le numéro lu
  number(ids) {
    if (!ids.length) return null;
    const k = ids.join('|');
    this.nums.set(k, (this.nums.get(k) ?? 0) + 1);
    const both = (this.top ?? []).filter((id) => ids.includes(id));
    if (both.length) return { ids: both, sure: both.length === 1 };
    return this.nums.get(k) >= 2 ? { ids, sure: ids.length === 1 } : null;
  }
  // l'illustration ne suffit pas : autant lire le numéro
  get stuck() { return this.reads >= 5 && (!this.votes.size || this.top?.length > 1); }
  get lost() { return this.reads >= 10 && !this.votes.size && !this.nums.size; }
}

const HASH_KEY = { 'pokemon-fr': 'pokemon', 'pokemon-en': 'pokemon', 'pokemon-cn': 'pokemon-jp', 'pokemon-cs': 'pokemon-jp' };
// Empreintes des seules cartes de l'extension. Une carte chinoise porte l'image de son équivalente japonaise.
export function setIndex(index, key, rows) {
  const want = new Map();
  for (const r of rows) {
    const h = key === 'pokemon-cn' ? String(r[7] ?? '').replace(/^tp:/, '') : String(r[0]);
    if (!want.has(h)) want.set(h, []);
    want.get(h).push(String(r[0]));
  }
  const keys = [], ids = [], w = [];
  if (!index?.ids.length) return { keys, ids, w: new Uint32Array(0) };
  const hk = HASH_KEY[key] ?? key, W = index.w.length / index.ids.length;
  index.ids.forEach((id, i) => {
    if (index.keys[i] !== hk) return;
    for (const ref of want.get(String(id)) ?? []) { keys.push(key); ids.push(ref); w.push(...index.w.subarray(i * W, (i + 1) * W)); }
  });
  return { keys, ids, w: Uint32Array.from(w) };
}

// Extensions d'un catalogue, les plus récentes d'abord : celles de « Ça vaut le coup ? » (triées par date), puis les autres
export function packSets(bySet, evSets = [], key = '') {
  const pk = HASH_KEY[key] === 'pokemon', out = [], seen = new Set();
  const all = [...bySet].map(([name, rows]) => ({ name, rows, price: null }));
  const game = pk ? 'pokemon' : key === 'pokemon-cn' ? '' : key;
  for (const e of evSets) {
    if ((e.game ?? 'pokemon') !== game) continue;
    const s = all.find((x) => !seen.has(x) && (pk ? String(x.rows[0][0]).startsWith(`${e.id}-`) : x.name === e.name));
    if (!s) continue;
    seen.add(s);
    out.push({ ...s, price: e.formats?.booster?.price ?? null });
  }
  return [...out, ...all.filter((x) => !seen.has(x)).reverse()];
}

// Chinois simplifié : la même illustration, rééditée dans plusieurs extensions japonaises, ne compte que pour une.
// On garde la carte de l'extension principale (la première dans order).
export function oneEach(found, order, nameOf) {
  const out = [];
  for (const f of found) {
    const twin = out.find((g) => f.d < g.d + T.gap && nameOf(g.id) === nameOf(f.id));
    if (!twin) out.push({ ...f });
    else if (order.get(f.id) < order.get(twin.id)) twin.id = f.id;
  }
  return out;
}

export const packTotal = (items) => items.reduce((a, i) => a + i.eur * i.qty, 0);

// ---------- Écran ----------
const GOOD = 5; // à partir de 5 €, la carte est mise en valeur
export function createOpening(x) {
  const { $, esc, eur, toast, buzz, prefs, SOURCES } = x;
  const dlg = $('#opening');
  const KEYS = ['pokemon-fr', 'pokemon-en', 'pokemon-jp', 'pokemon-cn', 'pokemon-cs', 'one-piece', 'gundam', 'dbs-fw', 'dbs-masters'];
  let ses = null; // { key, set, price, items: [{ ref, variant, qty, eur, sure, alts, number? }] }
  let csx = null, dex = null; // chinois simplifié : l'extension choisie, et le Pokédex pour les noms
  let cat = null, sub = null, cam = null, reader = null, wake = null, last = null, skip = null, gen = 0, saving = Promise.resolve(), setup = null;
  const num = (v) => { const n = parseFloat(String(v ?? '').replace(/\s/g, '').replace(',', '.')); return n > 0 && n < 10000 ? Math.round(n * 100) / 100 : null; };
  const store = () => { const copy = ses?.items.length ? structuredClone(ses) : null; saving = saving.then(() => x.save('opening', copy)).catch(() => {}); return saving; };
  const rowOf = (ref) => cat.get(String(ref));
  const variants = (r) => Object.keys(r[5] ?? {});
  const plain = (r) => variants(r).find((v) => /^normal$/i.test(v)) ?? variants(r)[0] ?? 'normal';
  const priceOf = (r, v) => x.rowEur(src(), r[5], v);
  // chinois simplifié : les cartes et les cotes sont celles des extensions japonaises d'origine
  const src = (key = ses.key) => (key === 'pokemon-cs' ? 'pokemon-jp' : key);
  const nameOf = (r) => (ses.key === 'pokemon-cs' ? x.csNameIn(dex, `${r[1]} ${r[6] ?? ''}`) : r[1]);
  const numberOf = (i, r) => (ses.key !== 'pokemon-cs' ? r[3] : i.number || 'n° à compléter');
  const count = () => ses.items.reduce((a, i) => a + i.qty, 0);
  const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;

  async function useSet(key, set) {
    const idx = await x.loadIndex(src(key));
    const { bySet } = x.catalogOf(idx);
    let rows = bySet.get(set) ?? [];
    csx = null;
    if (key === 'pokemon-cs') {
      csx = (await x.csSets()).find((s) => x.csSetLabel(s) === set) ?? null;
      rows = csx ? x.csSources(csx, [...bySet.keys()]).flatMap((n) => bySet.get(n)) : [];
      dex = await x.loadDex().catch(() => null);
    }
    cat = new Map(rows.map((r) => [String(r[0]), r]));
    return rows;
  }

  // ----- Avant : extension et prix du booster -----
  async function openSetup() {
    const my = ++gen;
    const draft = ses?.items.length ? ses : await x.load('opening').catch(() => null);
    const key = KEYS.includes(prefs.packKey) ? prefs.packKey : KEYS.includes(prefs.source) ? prefs.source : 'pokemon-fr';
    setup = { key, q: '', set: null, list: null, err: '', draft: draft?.items?.length ? draft : null, price: '' };
    renderSetup();
    if (!$('#sheet').open) $('#sheet').showModal();
    x.loadHashes();
    if (my === gen) loadSets();
  }
  async function loadSets() {
    const s = setup;
    const key = s.key;
    s.list = null; s.err = ''; s.set = null;
    renderSetup();
    try {
      const [idx, ev] = await Promise.all([x.loadIndex(src(key)), x.loadEv().catch(() => null)]);
      const { bySet } = x.catalogOf(idx);
      const cs = key === 'pokemon-cs' ? (await x.csSets()).map((c) => ({ name: x.csSetLabel(c), rows: x.csSources(c, [...bySet.keys()]).flatMap((n) => bySet.get(n)), total: c[2], price: null })).filter((l) => l.rows.length) : null;
      if (setup !== s || s.key !== key) return;
      s.list = cs ?? packSets(bySet, ev?.sets ?? [], key);
      const prev = s.list.find((l) => l.name === prefs.packSet);
      if (prev) pick(prev);
    } catch (e) {
      if (setup !== s || s.key !== key) return;
      s.err = navigator.onLine === false ? 'Hors connexion : ce catalogue n’a pas encore été chargé sur ce téléphone.' : e.message;
    }
    renderSetup();
  }
  function pick(l) { setup.set = l; setup.price = l.price ? l.price.toFixed(2).replace('.', ',') : ''; }
  function listHTML() {
    const s = setup;
    if (s.err) return `<p class="hint">${esc(s.err)}</p>`;
    if (!s.list) return '<p class="hint">Chargement des extensions…</p>';
    const words = x.norm(s.q).split(/\s+/).filter(Boolean);
    const hits = s.list.filter((l) => { const n = x.norm(l.name); return words.every((w) => n.includes(w)); });
    return hits.slice(0, 30).map((l) => `<button type="button" class="op-set ${s.set === l ? 'on' : ''}" data-set="${s.list.indexOf(l)}" aria-pressed="${s.set === l}"><span>${esc(l.name)}</span><small>${plural(l.total ?? l.rows.length, 'carte')}</small></button>`).join('') || '<p class="hint">Aucune extension à ce nom.</p>';
  }
  function renderSetup() {
    const s = setup;
    $('#sheet-body').innerHTML = `<div class="sheet-inner op-setup"><div class="grabber"></div>
      <h2>Ouvrir un booster</h2>
      ${s.draft ? `<div class="op-draft"><span><strong>Ouverture en cours</strong><small>${esc(s.draft.set)}, ${plural(s.draft.items.reduce((a, i) => a + i.qty, 0), 'carte')}</small></span><button type="button" class="btn foil" data-op="resume">Reprendre</button></div>` : ''}
      <p class="hint">Pose le téléphone sur un support, à 20 cm environ, puis passe les cartes dessous une par une.</p>
      <div class="chips" id="op-keys">${KEYS.map((k) => `<button type="button" data-key="${k}" class="${k === s.key ? 'on' : ''}">${esc(SOURCES[k].label)}</button>`).join('')}</div>
      <input id="op-q" type="search" placeholder="Extension du booster" aria-label="Chercher une extension" autocomplete="off" value="${esc(s.q)}">
      <div class="op-sets" id="op-sets">${listHTML()}</div>
      <label class="field">Prix payé pour le booster (facultatif)<input id="op-price" inputmode="decimal" placeholder="Ex. 4,99" value="${esc(s.price)}"></label>
      <div class="sheet-actions"><button type="button" class="btn ghost" data-op="cancel">Annuler</button><button type="button" class="btn foil" data-op="start" ${s.set ? '' : 'disabled'}>Commencer</button></div>
    </div>`;
    $('#op-q').oninput = (e) => { s.q = e.target.value; $('#op-sets').innerHTML = listHTML(); };
    $('#op-price').oninput = (e) => { s.price = e.target.value; };
    $('#op-keys .on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
    $('#sheet').onclick = async (e) => {
      const k = e.target.closest('[data-key]');
      if (k) { if (k.dataset.key !== s.key) { s.key = k.dataset.key; s.q = ''; loadSets(); } return; }
      const l = e.target.closest('[data-set]');
      if (l) { pick(s.list[Number(l.dataset.set)]); return renderSetup(); }
      const op = e.target.closest('[data-op]')?.dataset.op;
      if (op === 'cancel') return $('#sheet').close();
      if (op === 'resume') {
        ses = s.draft;
        try { await useSet(ses.key, ses.set); } catch (err) { return toast(err.message); }
        ses.items = ses.items.filter((i) => rowOf(i.ref));
        return startCamera();
      }
      if (op === 'start' && s.set) {
        if (s.draft && !confirm('Une ouverture est en cours. La remplacer ? Ses cartes ne seront pas ajoutées.')) return;
        ses = { key: s.key, set: s.set.name, price: num(s.price), items: [] };
        prefs.packKey = s.key; prefs.packSet = s.set.name; x.savePrefs();
        try { await useSet(ses.key, ses.set); } catch (err) { return toast(err.message); }
        await store();
        startCamera();
      }
    };
  }

  // ----- Pendant : la caméra -----
  function frameRect() {
    const video = $('#op-video'), f = $('#op-frame').getBoundingClientRect(), b = video.getBoundingClientRect();
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh || !b.width) return null;
    const k = Math.max(b.width / vw, b.height / vh); // object-fit: cover
    const X = (f.left - b.left - (b.width - vw * k) / 2) / k, Y = (f.top - b.top - (b.height - vh * k) / 2) / k;
    const l = Math.max(0, X), t = Math.max(0, Y);
    return { x: l, y: t, w: Math.min(f.width / k, vw - l), h: Math.min(f.height / k, vh - t) };
  }
  const tag = (t, cls = '') => { const el = $('#op-tag'); if (el.textContent !== t) el.textContent = t; el.className = `op-tag ${cls}`; };
  function hidePrice() { $('#op-price-now').textContent = ''; $('#op-more').classList.add('hidden'); $('#op-frame').classList.remove('hit', 'good'); }
  function showCard(item, dup) {
    const r = rowOf(item.ref);
    $('#op-price-now').textContent = item.eur ? eur(item.eur) : 'Pas de cote';
    $('#op-frame').classList.add('hit');
    $('#op-frame').classList.toggle('good', item.eur >= GOOD);
    $('#op-more').classList.toggle('hidden', !dup);
    tag(dup ? `Déjà comptée : ${nameOf(r)}` : nameOf(r), 'ok');
  }
  function renderReel() {
    const n = count(), total = packTotal(ses.items);
    $('#op-reel').innerHTML = ses.items.map((i) => { const r = rowOf(i.ref); return `<span class="op-mini ${i.eur >= GOOD ? 'good' : ''}">${x.imgOf(src(), r) ? `<img src="${esc(x.imgOf(src(), r))}" alt="">` : `<em>${esc(numberOf(i, r))}</em>`}<b>${i.qty > 1 ? `×${i.qty} ` : ''}${i.eur ? eur(i.eur) : '—'}</b></span>`; }).join('');
    $('#op-reel').scrollLeft = 1e6;
    $('#op-count').textContent = plural(n, 'carte');
    $('#op-total').textContent = eur(total);
    const d = ses.price ? total - ses.price : null;
    $('#op-diff').textContent = d == null ? '' : d >= 0 ? `Remboursé, ${eur(d, true)}` : `Booster à ${eur(ses.price)}`;
    $('#op-diff').classList.toggle('up', d != null && d >= 0);
    $('#op-undo').disabled = !n;
    $('#op-end').disabled = !n;
  }
  function accept({ ids, sure }) {
    // plusieurs cartes possibles (reverse, version alternative) : la moins chère, à vérifier dans le bilan
    const rows = ids.map(rowOf).filter(Boolean);
    if (!rows.length) return;
    rows.sort((a, b) => priceOf(a, plain(a)) - priceOf(b, plain(b)));
    reader.reset();
    if (skip === String(rows[0][0])) { last = skip; return tag('Carte retirée : passe à la suivante'); }
    skip = null;
    const known = ses.items.find((i) => i.ref === String(rows[0][0]) || (!sure && i.alts.some((a) => ids.includes(a))));
    if (known) { last = known.ref; showCard(known, true); return; }
    const r = rows[0], v = plain(r);
    const item = { ref: String(r[0]), variant: v, qty: 1, eur: priceOf(r, v), sure, alts: rows.map((q) => String(q[0])) };
    if (csx && /^[A-Z]{3}$/.test(r[3])) item.number = r[3]; // énergie de base : un code, pas de numéro
    ses.items.push(item);
    last = item.ref;
    store();
    showCard(item, false);
    renderReel();
    buzz(item.eur >= GOOD ? [40, 60, 90] : 18);
  }
  async function lockScreen() {
    try { if (!wake && cam && document.visibilityState === 'visible') { const w = await navigator.wakeLock?.request('screen'); if (!cam) return w?.release(); wake = w; w?.addEventListener('release', () => { wake = null; }); } } catch {}
  }
  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) return toast('Ce navigateur ne donne pas accès à la caméra en direct');
    $('#sheet').close();
    const my = ++gen;
    last = skip = null;
    reader = new PackReader();
    dlg.showModal();
    $('#op-set').textContent = ses.set;
    hidePrice(); renderReel(); tag('Ouverture de la caméra…');
    const rows = [...cat.values()], order = new Map([...cat.keys()].map((k, i) => [k, i]));
    sub = null;
    const c = cam = new PackScanner($('#op-video'), { getFrameRect: frameRect });
    const pk = SOURCES[ses.key].game === 'Pokémon';
    c.zones = pk ? [0, 5] : ses.key === 'one-piece' ? [2, 3] : ses.key === 'gundam' ? [1, 4] : [0, 3];
    const nums = new Map(); // numéros lus sur la carte visible (chinois simplifié)
    const current = () => ses.items.find((i) => i.ref === last);
    c.wantNumber = () => !!csx && last !== skip && !!current() && !current().number;
    c.onTorch = (on) => $('#op-torch').classList.toggle('on', on);
    c.onMove = () => { nums.clear(); reader.moved(); last = null; hidePrice(); tag(count() ? 'Pose la carte suivante' : 'Pose la première carte'); };
    c.wantRead = () => last == null;
    // renvoie true quand il faut aussi lire le numéro
    c.onHashes = (hashes) => {
      if (!sub) return true;
      if (sub.ids.length) {
        let found = searchIndex(sub, hashes, 12);
        if (csx) found = oneEach(found, order, (id) => x.plainName(rowOf(id)[1]));
        const ok = reader.image(found);
        if (ok) { accept(ok); return false; }
        if (reader.reads >= 3 && !reader.votes.size) skip = null; // la carte retirée n'est plus là : elle peut revenir
        tag('Lecture…');
        if (reader.lost) tag('Pas reconnue : énergie ou autre extension ? Passe à la suivante', 'warn');
        return reader.stuck && (!csx || !!csx[4]);
      }
      tag('Lecture du numéro : garde la carte immobile');
      return true;
    };
    c.onNumber = (f) => {
      if (csx && last) {
        const p = f.pokemon.find((q) => q.total === csx[2]), item = current();
        if (!p || !item || item.number) return;
        const n = (nums.get(p.n) ?? 0) + 1;
        nums.set(p.n, n);
        if (n >= 2) { item.number = `${String(p.n).padStart(3, '0')}/${String(p.total).padStart(3, '0')}`; store(); renderReel(); }
        return;
      }
      // en chinois simplifié, le numéro n'identifie la carte que si l'extension suit la numérotation japonaise
      if (csx && !csx[4]) return;
      const test = f.pokemon.length ? (s) => f.pokemon.some((p) => x.sameNumber(p.n, p.total)(s)) : (s) => f.codes.some((k) => s === k || s.startsWith(k));
      const ok = reader.number(rows.filter((r) => test(String(r[3]).toUpperCase().replace(/\s/g, ''))).map((r) => String(r[0])));
      if (ok) accept(ok);
    };
    x.loadHashes(!!csx && rows.some((r) => x.isOldJp(r[2]))).then((index) => { if (my === gen) sub = setIndex(index, ses.key, rows); });
    try {
      await c.start();
      if (my !== gen) return;
      if (!count()) tag('Pose la première carte');
      $('#op-torch').classList.toggle('hidden', !c.canTorch);
      $('#op-switch').classList.toggle('hidden', !c.canSwitch);
      lockScreen();
    } catch (e) {
      if (my !== gen) return;
      stopCamera();
      dlg.close();
      toast(e.name === 'NotAllowedError' ? 'Caméra refusée : autorise-la dans les réglages du navigateur' : 'Caméra indisponible');
    }
  }
  function stopCamera() { gen++; cam?.stop(); cam = null; wake?.release().catch(() => {}); wake = null; }
  function undo() {
    const i = ses.items.at(-1);
    if (!i) return;
    if (i.qty > 1) i.qty--; else ses.items.pop();
    store(); hidePrice(); renderReel();
    // la carte retirée est encore sous l'objectif : on attend qu'elle bouge avant de relire
    last = skip = i.ref;
    reader.reset();
    tag('Dernière carte retirée');
  }
  $('#op-undo').onclick = undo;
  $('#op-more').onclick = () => { const i = ses.items.find((k) => k.ref === last); if (!i) return; i.qty++; store(); buzz(18); renderReel(); showCard(i, false); };
  $('#op-end').onclick = () => dlg.close();
  $('#op-close').onclick = () => dlg.close();
  $('#op-torch').onclick = async () => { const on = !$('#op-torch').classList.contains('on'); if (await cam?.torch(on)) $('#op-torch').classList.toggle('on', on); };
  $('#op-switch').onclick = async () => { try { await cam?.switchCamera(); $('#op-torch').classList.toggle('hidden', !cam?.canTorch); } catch { toast('Cet objectif ne répond pas'); } };
  $('#op-video').onclick = () => cam?.refocus();
  // ✕, « Terminer » ou geste retour : le bilan s'affiche, aucune carte n'est perdue
  dlg.addEventListener('close', () => { const had = !!cam; stopCamera(); $('#op-torch').classList.remove('on'); if (had && ses?.items.length) openRecap(); });
  document.addEventListener('visibilitychange', () => { if (!cam) return; if (document.visibilityState === 'visible') { cam.resume().catch(() => {}); lockScreen(); } });

  // ----- Après : le bilan -----
  // la plus belle carte et les raretés du booster ; calculé à part, le bilan s'affiche sans attendre
  const rarityOf = (i) => { const r = rowOf(i.ref); return x.rarityFor({ key: ses.key, src: src(), row: r, number: ses.key === 'pokemon-cs' ? i.number : r[3], variant: i.variant, value: i.eur }); };
  let pull = null;
  async function fillBest() {
    const s = ses, best = s.items.reduce((a, i) => (!a || i.eur > a.eur ? i : a), null);
    pull = null;
    if (!best?.eur || SOURCES[s.key].game !== 'Pokémon') { if ($('#op-best')) { $('#op-best').hidden = true; $('#op-best').innerHTML = ''; } return; }
    const all = await Promise.all(s.items.map((i) => rarityOf(i).catch(() => null)));
    const box = $('#op-best');
    if (ses !== s || !box) return;
    const r = all[s.items.indexOf(best)], row = rowOf(best.ref), img = x.imgOf(src(), row);
    const groups = new Map();
    s.items.forEach((i, k) => { const q = all[k]; if (!q) return; const g = groups.get(q.key) ?? { ...q, n: 0 }; g.n += i.qty; groups.set(q.key, g); });
    pull = { img: String(img).replace(/\/low\.webp$/, '/high.webp'), name: nameOf(row), sub: s.set, price: eur(best.eur), r, total: packTotal(s.items), paid: s.price };
    box.innerHTML = `<div class="op-best-head">${img ? `<img src="${esc(img)}" alt="">` : ''}<div><small>Ta plus belle carte</small><strong>${esc(nameOf(row))}</strong><b>${eur(best.eur)}</b>${r ? `<span class="rar-head">${x.symHTML(r.sym, r.color)}<span>${esc(r.label)}</span></span>` : ''}</div></div>
      ${x.oddsHTML(r)}
      ${groups.size > 1 ? `<ul class="op-rar">${[...groups.values()].sort((a, b) => b.tier - a.tier || b.n - a.n).map((g) => `<li>${x.symHTML(g.sym, g.color)}<span>${esc(g.label.split(',')[0])}</span><b>${g.n}</b></li>`).join('')}</ul>` : ''}
      <button type="button" class="btn ghost wide" data-op="share">Partager ce tirage</button>`;
    box.hidden = false;
  }
  let openItem = null;
  function openRecap() { openItem = null; renderRecap(); if (!$('#sheet').open) $('#sheet').showModal(); }
  function renderRecap() {
    const total = packTotal(ses.items), have = x.ownedRefs(ses.key);
    const best = ses.items.reduce((a, i) => (!a || i.eur > a.eur ? i : a), null);
    const fresh = ses.items.filter((i) => !have.has(i.ref)).length, check = ses.items.filter((i) => !i.sure).length;
    const d = ses.price ? total - ses.price : null;
    const keep = $('#sheet').scrollTop, bestHTML = $('#op-best')?.innerHTML ?? ''; // gardé le temps du recalcul, pour ne pas sauter
    $('#sheet-body').innerHTML = `<div class="sheet-inner op-recap"><div class="grabber"></div>
      <h2>Bilan du booster</h2>
      <p class="op-sum"><b>${eur(total)}</b>${d == null ? '' : `<span class="${d >= 0 ? 'up' : 'down'}">${eur(d, true)} pour un booster à ${eur(ses.price)}</span>`}</p>
      <p class="hint">${plural(count(), 'carte')}, ${fresh ? `dont ${plural(fresh, 'nouvelle')} pour toi` : 'aucune nouvelle pour toi'}${best?.eur && SOURCES[ses.key].game !== 'Pokémon' ? `. La meilleure : ${esc(nameOf(rowOf(best.ref)))}, ${eur(best.eur)}` : ''}.</p>
      <div class="rar" id="op-best" ${bestHTML ? '' : 'hidden'}>${bestHTML}</div>
      <p class="hint">Touche une carte pour corriger la version (normale, reverse…).${check ? ` <b>${check} à vérifier.</b>` : ''}</p>
      <ul class="rows">${ses.items.map((i, k) => {
        const r = rowOf(i.ref), img = x.imgOf(src(), r);
        return `<li data-i="${k}" tabindex="0">${img ? `<img class="thumb" src="${esc(img)}" alt="" loading="lazy">` : '<div class="thumb"></div>'}
          <div class="meta"><div class="name">${esc(nameOf(r))}</div><div class="sub">${esc(numberOf(i, r))} · ${esc(variants(r).length > 1 ? x.variantLabel(i.variant) : r[4] ?? '')}${have.has(i.ref) ? '' : ' · nouvelle'}</div>${i.sure ? '' : '<div class="op-check">À vérifier</div>'}</div>
          <div class="amt">${i.qty > 1 ? `×${i.qty} ` : ''}${i.eur ? eur(i.eur) : '—'}</div></li>${openItem === k ? editHTML(i) : ''}`;
      }).join('')}</ul>
      <div class="sheet-actions"><button type="button" class="btn ghost" data-op="more">Continuer à scanner</button><button type="button" class="btn foil" data-op="add" ${count() ? '' : 'disabled'}>Ajouter ${plural(count(), 'carte')}</button></div>
      <button type="button" class="btn ghost wide" data-op="next" ${count() ? '' : 'disabled'}>Ajouter et ouvrir le suivant</button>
      <button type="button" class="btn danger wide" data-op="drop">Tout jeter</button>
    </div>`;
    $('#sheet').scrollTop = keep;
    $('#sheet').onclick = onRecap;
    fillBest().then(() => { $('#sheet').scrollTop = keep; }).catch(() => {});
    if ($('#op-no')) $('#op-no').oninput = (e) => { ses.items[openItem].number = e.target.value.trim(); store(); };
  }
  function editHTML(i) {
    const r = rowOf(i.ref);
    const vs = variants(r).length > 1 ? `<div class="chips">${variants(r).map((v) => `<button type="button" data-v="${esc(v)}" class="${v === i.variant ? 'on' : ''}">${esc(x.variantLabel(v))} ${eur(priceOf(r, v))}</button>`).join('')}</div>` : '';
    const alts = i.alts.length > 1 ? `<div class="chips">${i.alts.map((a) => rowOf(a)).filter(Boolean).map((q) => `<button type="button" data-alt="${esc(q[0])}" class="${String(q[0]) === i.ref ? 'on' : ''}">${esc(q[1])} ${esc(q[3])}, ${eur(priceOf(q, plain(q)))}</button>`).join('')}</div>` : '';
    const no = ses.key === 'pokemon-cs' ? `<label class="field">Numéro imprimé<input id="op-no" value="${esc(i.number ?? '')}" placeholder="Ex. 045/${csx?.[2] ?? 207}"></label>` : '';
    return `<li class="op-edit">${no}${alts}${vs}<div class="op-qty"><button type="button" class="btn ghost" data-q="-1" aria-label="Une de moins">−</button><span>${i.qty}</span><button type="button" class="btn ghost" data-q="1" aria-label="Une de plus">+</button><button type="button" class="btn danger" data-q="0">Retirer</button></div></li>`;
  }
  let busy = false;
  async function onRecap(e) {
    if (busy) return;
    const it = ses.items[openItem];
    const v = e.target.closest('[data-v]'), a = e.target.closest('[data-alt]'), q = e.target.closest('[data-q]');
    if (it && (v || a || q)) {
      if (a) { it.ref = a.dataset.alt; it.variant = plain(rowOf(it.ref)); it.sure = true; }
      if (v) { it.variant = v.dataset.v; it.sure = true; }
      if (q) { const n = Number(q.dataset.q); it.qty = n ? it.qty + n : 0; if (it.qty < 1) { ses.items.splice(openItem, 1); openItem = null; } }
      if (it.qty > 0) it.eur = priceOf(rowOf(it.ref), it.variant);
      store();
      return renderRecap();
    }
    const li = e.target.closest('[data-i]');
    if (li) { const k = Number(li.dataset.i); openItem = openItem === k ? null : k; return renderRecap(); }
    const op = e.target.closest('[data-op]')?.dataset.op;
    if (op === 'share') {
      if (!pull) return;
      busy = true;
      try { await x.sharePull(pull); } catch { toast('Image impossible à créer'); } finally { busy = false; }
      return;
    }
    if (op === 'more') return startCamera();
    if (op === 'drop') {
      if (count() && !confirm('Jeter ces cartes ? Elles ne seront pas ajoutées au classeur.')) return;
      ses.items = []; await store(); ses = null;
      return $('#sheet').close();
    }
    if (op === 'add' || op === 'next') {
      busy = true; // un double appui ne doit pas ajouter deux fois
      try {
        const n = count();
        await x.addCards(ses.items.map((i) => ({ key: ses.key, row: rowOf(i.ref), variant: i.variant, qty: i.qty, set: ses.set, number: i.number, name: nameOf(rowOf(i.ref)) })));
        ses.items = [];
        await store();
        buzz(30);
        toast(`${plural(n, 'carte')} rangée${n > 1 ? 's' : ''} dans le classeur`);
        if (op === 'next') startCamera(); else { ses = null; $('#sheet').close(); }
      } catch (err) { toast(`Ajout impossible : ${err.message}`); } finally { busy = false; }
    }
  }
  return { open: openSetup };
}
