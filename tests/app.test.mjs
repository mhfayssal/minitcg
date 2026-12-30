// Parcours de l'appli dans un vrai navigateur, à la taille d'un petit téléphone, avec un catalogue fictif.
// Lancer : npm i --no-save playwright && npx playwright install chromium && node --test
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url)('playwright');

const PUB = new URL('../public/', import.meta.url);
const SHOTS = process.env.SHOTS; // dossier de captures, facultatif
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const day = (n) => { const d = new Date(Date.now() + n * 864e5); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const LONG = 'Méga-Carchacrok Z-ex du Dresseur au nom interminable';
const card = (set, i, lang) => [`${set}-${i}`, i % 7 ? `${lang === 'JP' ? 'Mega Lucario Z ex' : 'Pikachu'} ${i}` : LONG, set, `${String(i).padStart(3, '0')}/080`, i > 80 ? 'Illustration spéciale rare' : 'Commune', { normal: i * 3.37 + 0.12 }, '', '', '', i];
const cards = (set, lang) => Array.from({ length: 95 }, (_, i) => card(set, i + 1, lang));
const fr = [...cards('Extension Alpha', 'FR'), ...cards('Méga-Évolution – Une extension au nom très très long', 'FR')];
const DATA = {
  meta: { updated: new Date().toISOString(), usdToEur: 0.9, games: {} },
  'pokemon-fr': { currency: 'EUR', cards: fr },
  'pokemon-jp': { currency: 'USD', cards: cards('M7: Aura Seeker', 'JP') },
  covers: {},
  sorties: { items: [{ g: 'pokemon', n: 'P', fr: 'Méga-Évolution – Poings Fluides', d: day(-3) }, { g: 'one-piece', n: 'OP19: Come In, World', d: day(1) }, { g: 'pokemon', n: 'Q', fr: 'Extension Future', d: day(12), note: 'Avant-premières en boutique' }, { g: 'pokemon', n: 'Q', fr: 'Extension Future', d: day(26) }] },
  ev: { updated: new Date().toISOString(), sets: [{ id: 'a', name: 'Extension Alpha', ev: 2.83, hit: { 20: 0.0186, 50: 0.009 }, chase: [{ id: 'Extension Alpha-90', name: LONG, rarity: 'SAR', price: 213.4, oneIn: 900 }], byRarity: [{ label: 'Illustration spéciale rare', cards: 10, avg: 90, oneIn: 80 }], formats: { booster: { price: 4.98, packs: 1, perPack: 4.98, name: 'B' }, display: { price: 170.28, packs: 36, perPack: 4.73, name: 'D' }, etb: { price: 58, packs: 9, perPack: 6.44, name: 'E' }, bundle: { price: 35, packs: 6, perPack: 5.83, name: 'F' } } }],
    coffrets: [
      { id: 'lune', name: 'Pokébox Méga Clair de Lune', v: 'Méga-Ectoplasma-ex', price: 25.99, packs: [{ name: 'Chaos Ascendant', q: 2, ev: 2.31, unit: 4.71 }, { name: 'Équilibre Parfait', q: 1, ev: 2.7, unit: 5.06 }, { name: 'Faille Paradoxe', q: 1, ev: 2.09, unit: 5.49 }], promos: [{ id: 'mep-073', name: 'Méga-Ectoplasma-ex', price: 5.16 }], sealed: 'cm-1' },
      { id: 'upc', name: 'Collection Ultra-Premium', v: 'Méga-Dracaufeu X-ex', price: 159.99, packs: [{ name: 'Flammes Fantasmagoriques', q: 18, ev: 4.6, unit: 6.15 }], promos: [{ id: null, name: '', price: null }], sealed: null },
    ] },
  sealed: { currency: 'EUR', cards: [['cm-1', 'Mega Moonlit Tin: Mega Gengar ex', 'Tins', 'Pokébox', 'pokemon', { normal: 27.5 }, '', '', '', [27, 28]]] },
};
const own = [fr, DATA['pokemon-jp'].cards].flatMap((list, k) => list.filter((_, i) => i % 3 === 0).map((r, i) => ({
  uid: `u${k}-${i}`, list: i % 9 === 4 ? 'wish' : 'owned', source: k ? 'pokemon-jp' : 'pokemon-fr', refId: r[0], name: r[1], set: r[2], number: r[3], rarity: r[4], game: 'Pokémon', lang: k ? 'JP' : 'FR',
  qty: 1 + (i % 3), condition: 'NM', variant: 'normal', price: { value: r[5].normal, currency: k ? 'USD' : 'EUR', at: Date.now() }, buyPrice: 2, addedAt: Date.now() - i * 1e6, updatedAt: Date.now(), target: i % 9 === 4 ? 9999 : undefined, tags: i % 5 ? [] : ['Échange'], hist: [{ d: day(-6), v: 1 }],
})));

let server, browser, base, swBump = '';
before(async () => {
  server = http.createServer(async (q, r) => {
    const p = new URL(q.url, 'http://x').pathname.slice(1) || 'index.html';
    const m = p.match(/^data\/(.+)\.json$/);
    if (m) { r.writeHead(DATA[m[1]] ? 200 : 404, { 'content-type': 'application/json' }); return r.end(JSON.stringify(DATA[m[1]] ?? {})); }
    try { const b = await readFile(new URL(p, PUB)); r.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream' }); r.end(p === 'sw.js' ? b + swBump : b); } catch { r.writeHead(404); r.end(); }
  }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

async function open({ width = 360, sw = 'block', scale = 1, images = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 740 }, deviceScaleFactor: scale, serviceWorkers: sw, hasTouch: true, locale: 'fr-FR', timezoneId: 'Europe/Paris' });
  await ctx.route((u) => u.hostname !== 'localhost', (r) => r.abort());
  if (images) await ctx.route('**/product/**', images);
  await ctx.addInitScript(() => { localStorage.setItem('classeur-welcome', '1'); localStorage.setItem('classeur-install-hidden', '1'); });
  const pg = await ctx.newPage();
  pg.errors = [];
  pg.on('pageerror', (e) => pg.errors.push(String(e)));
  await pg.goto(`${base}manifest.webmanifest`);
  await pg.evaluate((col) => new Promise((res) => {
    const r = indexedDB.open('tcg-collection', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => { const t = r.result.transaction('kv', 'readwrite'); t.objectStore('kv').put(col, 'collection'); t.objectStore('kv').put(Date.now(), 'lastRefresh'); t.oncomplete = () => { r.result.close(); res(); }; };
  }), own);
  await pg.goto(base);
  await pg.waitForFunction(() => document.querySelector('#f-cards').textContent !== '0');
  return pg;
}
const click = (pg, sel) => pg.evaluate((s) => document.querySelector(s).click(), sel);
const view = (pg) => pg.evaluate(() => document.querySelector('.view.active').id.slice(5));
const back = async (pg) => { await pg.evaluate(() => history.back()); await pg.waitForTimeout(250); };
// Éléments qui sortent de l'écran, hors zones défilantes et décor
const overflow = (pg) => pg.evaluate(() => {
  const w = document.documentElement.clientWidth, bad = [];
  const root = document.querySelector('dialog[open]') ?? document.querySelector('.view.active');
  for (const el of root.querySelectorAll('*')) {
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height || (b.right <= w + 1 && b.left >= -1)) continue;
    let p = el, skip = false;
    for (; p && p !== document.body; p = p.parentElement) { const c = getComputedStyle(p); if ((p !== el && /auto|scroll|hidden|clip/.test(c.overflowX)) || c.visibility === 'hidden' || p.matches('.fan, svg')) { skip = true; break; } }
    if (!skip) bad.push(`${el.tagName}.${el.className} ${Math.round(b.left)}→${Math.round(b.right)}`);
  }
  return bad.slice(0, 6);
});
// Rangées qui doivent tenir en entier sans défiler
const fits = (pg, sel) => pg.evaluate((q) => { const e = document.querySelector(q), l = e.lastElementChild.getBoundingClientRect(); return e.scrollWidth <= e.clientWidth + 1 && l.right <= innerWidth - 16; }, sel);
const shot = (pg, n) => SHOTS && pg.screenshot({ path: `${SHOTS}/${n}.png` });

test('aucun écran ne déborde', async () => {
  const pg = await open();
  const found = {};
  const check = async (n) => { await pg.waitForTimeout(350); const o = await overflow(pg); if (o.length) found[n] = o; await shot(pg, n); };
  await check('accueil');
  for (const v of ['binder', 'add', 'wish', 'team']) { await click(pg, `.dock [data-view=${v}]`); await check(v); }
  await click(pg, '.dock [data-view=binder]');
  for (const m of ['sets', 'binders', 'sold', 'cards']) { await click(pg, `#binder-mode [data-m=${m}]`); await check(`binder-${m}`); }
  assert.ok(await fits(pg, '#binder-mode'), 'onglets du classeur');
  await click(pg, '#layout-toggle'); await check('binder-liste');
  await click(pg, '#binder [data-uid]'); await check('fiche');
  await pg.evaluate(() => document.querySelector('#sheet').close());
  await click(pg, '#binder-mode [data-m=sets]'); await pg.waitForSelector('#binder [data-set]');
  await click(pg, '#binder [data-set]'); await pg.waitForSelector('#binder [data-f=top]'); await check('extension');
  await click(pg, '#binder [data-f=top]'); await check('extension-top10');
  assert.ok(await fits(pg, '#set-filter'), 'filtres d’une extension');
  assert.equal(await pg.locator('.top-item').count(), 10);
  await click(pg, '.dock [data-view=home]');
  await click(pg, '[data-ev]'); await pg.waitForSelector('.ev-sum'); await click(pg, '.ev-sum'); await check('rentabilite');
  await click(pg, '#ev-format [data-f=coffret]'); assert.ok(await fits(pg, '#ev-format'), 'formats'); await click(pg, '[data-id=lune] .ev-sum'); await check('coffrets');
  await click(pg, '#ev-back'); await click(pg, '[data-sorties]'); await pg.waitForSelector('.sortie'); await check('sorties');
  await click(pg, '#sorties-back'); await click(pg, '#settings-btn'); await check('reglages');
  await click(pg, '#export'); await check('export'); await pg.evaluate(() => document.querySelector('#sheet').close());
  assert.deepEqual(found, {});
  assert.deepEqual(pg.errors, []);
});

test('le geste retour remonte d’un écran au lieu de quitter', async () => {
  const pg = await open();
  const start = await pg.evaluate(() => history.length);
  await click(pg, '.dock [data-view=wish]'); await pg.waitForTimeout(50);
  await click(pg, '.dock [data-view=binder]'); await pg.waitForTimeout(50);
  await click(pg, '#binder-mode [data-m=sets]'); await pg.waitForSelector('#binder [data-set]');
  assert.equal(await pg.evaluate(() => history.length), start + 1); // un onglet en remplace un autre
  await click(pg, '#binder [data-set]'); await pg.waitForSelector('.set-head, [data-f=top]');
  await back(pg);
  assert.equal(await view(pg), 'binder');
  assert.ok(await pg.locator('#binder [data-set]').count());
  await back(pg);
  assert.equal(await view(pg), 'home');

  // flèche de l'appli = même chemin, sans allonger l'historique
  await click(pg, '[data-sorties]'); await pg.waitForTimeout(50);
  await click(pg, '#sorties-back'); await pg.waitForTimeout(250);
  assert.equal(await view(pg), 'home');
  assert.equal(await pg.evaluate(() => history.state.nav.depth), 0);

  // retour à l'accueil par l'onglet depuis un écran profond : l'historique est replié
  await click(pg, '.dock [data-view=binder]'); await pg.waitForTimeout(100);
  await click(pg, '#binder [data-set]'); await pg.waitForTimeout(150);
  await click(pg, '.dock [data-view=home]'); await pg.waitForTimeout(250);
  assert.equal(await view(pg), 'home');
  assert.equal(await pg.evaluate(() => history.state.nav.depth), 0);
  // l'extension était restée ouverte : la flèche doit montrer la liste, pas l'accueil
  await click(pg, '.dock [data-view=binder]'); await pg.waitForSelector('#binder [data-back]');
  await click(pg, '#binder [data-back]'); await pg.waitForSelector('#binder [data-set]');
  assert.equal(await view(pg), 'binder');
  await back(pg);
  assert.equal(await view(pg), 'home');
  assert.deepEqual(pg.errors, []);
});

test('la liste retrouve sa position au retour', async () => {
  const pg = await open();
  await click(pg, '.dock [data-view=binder]'); await click(pg, '#binder-mode [data-m=sets]'); await pg.waitForSelector('#binder [data-set]');
  await pg.evaluate(() => { document.body.style.minHeight = '3000px'; window.scrollTo(0, 420); }); await pg.waitForTimeout(100);
  await click(pg, '#binder [data-set]'); await pg.waitForSelector('[data-f=top]');
  await back(pg);
  assert.equal(await pg.evaluate(() => Math.round(scrollY)), 420);
});

test('le calendrier filtre par jeu et l’accueil annonce la prochaine sortie', async () => {
  const pg = await open();
  await pg.waitForFunction(() => document.querySelector('#next-sortie').textContent.includes('dans'));
  assert.equal(await pg.textContent('#next-sortie'), 'Extension Future (Pokémon) : dans 26 jours');
  await click(pg, '[data-sorties]'); await pg.waitForSelector('.sortie');
  assert.equal(await pg.locator('.sortie').count(), 4);
  await click(pg, '#sorties-game [data-g=one-piece]');
  assert.match(await pg.innerText('#sorties-list'), /OP19[\s\S]*Demain/);
  assert.equal(await pg.locator('.sortie').count(), 1);
});

test('coffrets : le verdict suit le prix en magasin, puis le coffret part dans le scellé', async () => {
  const pg = await open();
  await click(pg, '[data-ev]'); await pg.waitForSelector('.ev-sum');
  await click(pg, '#ev-format [data-f=coffret]');
  const lune = pg.locator('[data-id=lune]');
  const chip = () => lune.locator('.ev-chip').innerText();
  assert.equal(await chip(), 'Prix juste');
  assert.match(await lune.innerText(), /56 % rentabilité[\s\S]*25,13/);
  assert.match(await pg.innerText('[data-id=upc]'), /pas encore cotée/);
  await click(pg, '[data-id=lune] .ev-sum');
  await pg.fill('#cof-price', '22,99'); await pg.press('#cof-price', 'Enter');
  assert.equal(await chip(), 'Bonne affaire');
  for (let i = 0; i < 5; i++) await click(pg, '[data-step="1"]');
  assert.equal(await pg.inputValue('#cof-price'), '27,99');
  assert.equal(await chip(), 'Moins cher à part');
  await pg.fill('#cof-price', 'abc'); await pg.press('#cof-price', 'Enter');
  assert.equal(await pg.inputValue('#cof-price'), '27,99');
  await click(pg, '[data-cofadd]'); await pg.waitForSelector('#dlg[open]');
  assert.match(await pg.innerText('#dlg'), /Moonlit/);
  await pg.evaluate(() => document.querySelector('#dlg').close());
  await click(pg, '#ev-format [data-f=booster]');
  assert.match(await pg.innerText('#ev-intro'), /taux de tirage/);
  assert.deepEqual(pg.errors, []);
});

test('nouvelle version : rechargement seul si rien n’a été touché, bouton sinon ; prix lisibles hors ligne', async () => {
  const pg = await open({ sw: 'allow' });
  await pg.evaluate(() => navigator.serviceWorker.ready);
  await pg.waitForTimeout(500);
  await pg.reload(); await pg.waitForTimeout(800);
  await pg.evaluate(() => { window.__old = true; });
  swBump = '\n// v+1';
  await pg.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update())).catch(() => {});
  await pg.waitForFunction(() => !window.__old, null, { timeout: 8000 });
  await pg.waitForTimeout(800);
  await pg.touchscreen.tap(180, 20);
  swBump = '\n// v+2';
  await pg.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
  await pg.waitForSelector('#update-bar:not(.hidden)', { timeout: 8000 });
  await shot(pg, 'mise-a-jour');
  await pg.context().setOffline(true);
  assert.equal(await pg.evaluate(() => fetch('data/sorties.json').then((r) => r.json()).then((d) => d.items.length)), 4);
  await pg.context().setOffline(false);
});

test('scan en chinois simplifié : le numéro suffit si l’extension suit la numérotation japonaise', async () => {
  const M6A = 'M6a: MEGA Expansion 30th Celebration';
  const jp = DATA['pokemon-jp'];
  DATA['pokemon-jp'] = { currency: 'USD', cards: [['x1', 'Alolan Exeggutor - 104/103', M6A, '104/103', 'Art Rare', { normal: 10 }, '', '', 'M6a'], ['x2', 'Autre carte', 'X1: Autre', '104/103', 'C', { normal: 1 }, '', '', 'X1']] };
  DATA['pokemon-cs'] = { currency: 'EUR', sets: [['30thC', '30th Celebration', 103, '', 'M6a'], ['CSV9.5C', '太晶盛聚', 208, '2026-06-12']], cards: [] };
  try {
    const pg = await open();
    // la lecture de l'image est remplacée par son résultat : on vérifie ce que l'appli en fait
    await pg.route('**/scan.js*', async (r) => {
      const src = await readFile(new URL('scan.js', PUB), 'utf8');
      const cut = 'export async function scanCard(';
      assert.ok(src.includes(cut));
      return r.fulfill({ contentType: 'text/javascript', body: src.replace(cut, `export async function scanCard() {
        const photo = document.createElement('canvas'); photo.width = 63; photo.height = 88;
        return { pokemon: [{ n: 104, total: 103, raw: '104/103' }], codes: [], promos: [], setCodes: [], text: '', thumb: '', slab: null, photo, rect: null };
      }
      async function realScan(`) });
    });
    await pg.reload();
    await pg.waitForTimeout(500);
    await pg.evaluate(() => { document.querySelector('.dock [data-view=add]').click(); });
    await pg.evaluate(() => { [...document.querySelectorAll('#view-add button')].find((b) => /simplifi/i.test(b.textContent)).click(); });
    await pg.setInputFiles('#scan-input', { name: 'c.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
    await pg.waitForSelector('#dlg[open]');
    const v = await pg.evaluate(() => Object.fromEntries([...document.querySelectorAll('#dlg input[name],#dlg select[name]')].map((e) => [e.name, e.value])));
    assert.equal(v.number, '104/103');
    assert.equal(v.set, '30thC 30th Celebration');
    assert.match(await pg.innerText('#dlg'), /Alolan Exeggutor[\s\S]*9,00/);
    assert.deepEqual(pg.errors, []);
    await pg.context().close();
  } finally { DATA['pokemon-jp'] = jp; delete DATA['pokemon-cs']; }
});

test('fiche : rareté expliquée, chance de tirage et numéro secret', async () => {
  const set = DATA.ev.sets[0], keep = { ...set };
  Object.assign(set, { id: 'Extension Alpha', byRarity: [{ label: 'Illustration spéciale', cards: 10, avg: 90, oneIn: 80 }] });
  const row = [716900, 'Alolan Exeggutor - 104/103', 'M6a: MEGA Expansion 30th Celebration', '104/103', 'Art Rare', { Holofoil: 1.86 }, '', '', 'M6A'];
  DATA['pokemon-jp'].cards.push(row);
  own.push({ uid: 'u1-99', source: 'pokemon-jp', refId: '716900', name: row[1], set: row[2], number: row[3], rarity: '', game: 'Pokémon', lang: 'CN', qty: 2, condition: 'NM', variant: 'Holofoil', img: 'https://tcgplayer-cdn.tcgplayer.com/product/716900_200w.jpg', price: { value: 1.86, currency: 'USD', at: Date.now() }, addedAt: Date.now() + 1e6, updatedAt: Date.now(), hist: [] });
  try {
    const pg = await open();
    await pg.route('**/product/**', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="63" height="88"><rect width="63" height="88" fill="#7a5"/></svg>' }));
    await click(pg, '.dock [data-view=binder]'); await click(pg, '#binder-mode [data-m=cards]');
    const openCard = async (id) => { await pg.evaluate((u) => { document.querySelector('#sheet').close(); document.querySelector(`#binder [data-uid="${u}"]`).click(); }, id); await pg.waitForSelector('#sheet-rarity:not([hidden])'); return pg.innerText('#sheet-rarity'); };
    const uids = await pg.evaluate(() => [...document.querySelectorAll('#binder [data-uid]')].map((e) => e.dataset.uid));
    const pick = (f) => own.find((c) => uids.includes(c.uid) && f(c))?.uid;
    const special = await openCard(pick((c) => c.source === 'pokemon-fr' && c.set === 'Extension Alpha' && /spéciale/.test(c.rarity)));
    assert.match(special, /Illustration spéciale rare[\s\S]*1 booster sur 80[\s\S]*carte secrète[\s\S]*Rare et chère/);
    assert.equal(await pg.locator('.rar-grid i').count(), 80);
    await click(pg, '[data-legend]');
    assert.equal(await pg.locator('.rar-legend li').count(), 8);
    assert.deepEqual(await overflow(pg), []);
    await pg.evaluate(() => document.querySelector('#sheet-rarity').scrollIntoView()); await shot(pg, 'rarete');
    // carte japonaise rangée en « CN », comme après un scan : lettres, nom français, image nette
    const jp = await openCard('u1-99');
    assert.match(jp, /AR[\s\S]*Illustration rare[\s\S]*Numéro 104 sur 103/);
    await pg.waitForSelector('.alt-name');
    assert.equal(await pg.innerText('#sheet-name'), 'Noadkoko d’Alola');
    assert.equal(await pg.innerText('.alt-name'), 'Alolan Exeggutor');
    await pg.waitForTimeout(500); await shot(pg, 'fiche-jp');
    const plain = await openCard(pick((c) => c.source === 'pokemon-fr' && c.rarity === 'Commune'));
    assert.match(plain, /Commune/); assert.doesNotMatch(plain, /booster sur/);
    assert.deepEqual(pg.errors ?? [], []);
    await pg.context().close();
  } finally { Object.assign(set, keep); own.pop(); DATA['pokemon-jp'].cards.pop(); }
});

test('images : nettes selon la place et l’écran, repli si une taille manque, vignette gardée hors connexion', async () => {
  const { sharperUrls, biggest } = await import('../public/images.js');
  const T = (s) => `https://tcgplayer-cdn.tcgplayer.com/product/7_${s}.jpg`, D = (s) => `https://assets.tcgdex.net/fr/sv/sv01/001/${s}.webp`;
  assert.deepEqual(sharperUrls(T('200w'), 132), []);
  assert.deepEqual(sharperUrls(T('200w'), 315), [T('400w'), T('in_1000x1000')]);
  assert.deepEqual(sharperUrls(T('200w'), 840), [T('in_1000x1000')]);
  assert.deepEqual(sharperUrls(T('400w'), 400), []);
  assert.deepEqual(sharperUrls(D('low'), 5000), [D('high')]);
  assert.deepEqual(sharperUrls('data:image/png;base64,xx', 900), []);
  assert.equal(biggest(D('low')), D('high'));

  const mine = Array.from({ length: 9 }, (_, i) => ({ uid: `im${i}`, source: 'pokemon-jp', refId: 9000 + i, name: `Image ${i}`, set: 'M6a: Test', number: `00${i}/080`, rarity: '', game: 'Pokémon', lang: 'JP', qty: 1, condition: 'NM', variant: 'Normal', img: `https://tcgplayer-cdn.tcgplayer.com/product/${9000 + i}_200w.jpg`, price: { value: 900 + i, currency: 'EUR', at: Date.now() }, addedAt: Date.now() + 1e7 + i, updatedAt: Date.now(), hist: [] }));
  own.push(...mine);
  try {
    for (const has400 of [true, false]) {
      const asked = [];
      const pg = await open({ scale: 3, images: (r) => {
        const u = r.request().url(); asked.push(u);
        const w = u.includes('_200w') ? 200 : u.includes('_400w') ? 400 : 1000;
        return w === 400 && !has400 ? r.fulfill({ status: 404 }) : r.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${Math.round(w * 88 / 63)}"><rect width="100%" height="100%" fill="#7a5"/></svg>` });
      } });
      await click(pg, '.dock [data-view=binder]'); await click(pg, '#binder-mode [data-m=cards]');
      const want = has400 ? '_400w' : '_in_1000x1000';
      await pg.waitForFunction((w) => { const l = [...document.querySelectorAll('#binder .tcg img[src*="/product/900"]')]; return l.length >= 6 && l.filter((e) => e.src.includes(w)).length >= 6; }, want, { timeout: 8000 });
      await pg.evaluate(() => document.querySelector('#binder [data-uid="im8"]').click());
      await pg.waitForFunction(() => /_in_1000x1000/.test(document.querySelector('#sheet .big-card img')?.src));
      assert.equal(new Set(asked).size, asked.length, 'aucune image demandée deux fois');
      assert.deepEqual(pg.errors, []);
      await pg.context().close();
    }
  } finally { own.splice(-mine.length); }
});
