// Comparateur d'échange : le calcul, puis le parcours complet à la taille d'un petit téléphone.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url)('playwright');
const { tradeVerdict, balance, addCash } = await import('../public/trade.js');

test('verdict : équitable jusqu’à 10 %, jamais avec un prix manquant ou un côté vide', () => {
  assert.equal(tradeVerdict(10, 9).state, 'fair');
  assert.equal(tradeVerdict(10, 8.9).state, 'lose');
  assert.equal(tradeVerdict(8.9, 10).state, 'win');
  assert.equal(tradeVerdict(10, 10, 1).state, 'missing');
  assert.equal(tradeVerdict(0, 10).state, 'empty');
  assert.equal(tradeVerdict(22, 11).diff, -11);
});
test('équilibrer : une carte à échanger si elle suffit, sinon des espèces', () => {
  assert.deepEqual(balance(10, 20, [{ uid: 'a', eur: 3 }, { uid: 'b', eur: 9.5 }, { uid: 'c', eur: 11 }]), { side: 'give', uid: 'b', eur: 9.5 });
  assert.deepEqual(balance(10, 20, [{ uid: 'a', eur: 3 }, { uid: 'z', eur: 0 }]), { side: 'give', cash: 10 });
  assert.deepEqual(balance(22.4, 11, [{ uid: 'b', eur: 11 }]), { side: 'get', cash: 11 });
  assert.deepEqual(balance(0.2, 0.6), { side: 'give', cash: 0.4 });
  assert.equal(balance(10, 10), null);
  for (const [a, b] of [[3.3, 17.8], [250, 1.2], [0.31, 0.02], [99.99, 60]]) {
    const h = balance(a, b);
    assert.equal(tradeVerdict(a + (h.side === 'give' ? h.cash : 0), b + (h.side === 'get' ? h.cash : 0)).state, 'fair');
  }
});
test('les espèces des deux côtés se compensent', () => {
  assert.deepEqual(addCash({ give: 5, get: 0 }, 'get', 3), { give: 2, get: 0 });
  assert.deepEqual(addCash({ give: 5, get: 0 }, 'get', 8), { give: 0, get: 3 });
});

const PUB = new URL('../public/', import.meta.url), SHOTS = process.env.SHOTS;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const row = (id, name, n, p) => [id, name, 'Extension Test', n, 'Commune', p, '', '', '', null];
const DATA = {
  meta: { updated: new Date().toISOString(), usdToEur: 0.9, games: {} },
  'pokemon-fr': { currency: 'EUR', cards: [row('t-1', 'Alba', '001/080', { normal: 18 }), row('t-2', 'Brume au nom vraiment très très long', '002/080', { normal: 4 }), row('t-3', 'Cobalt', '003/080', { normal: 11, reverse: 16 }), row('t-4', 'Dune', '004/080', { normal: 7 }), row('t-5', 'Sanscote', '005/080', {})] },
  'pokemon-jp': { currency: 'USD', cards: [row(77, 'Ember', '010/070', { Normal: 10 })] },
};
const mine = (uid, r, over = {}) => ({ uid, source: 'pokemon-fr', refId: r[0], name: r[1], set: r[2], number: r[3], rarity: '', game: 'Pokémon', lang: 'FR', qty: 1, condition: 'NM', variant: 'normal', price: { value: r[5].normal, currency: 'EUR', at: Date.now() }, buyPrice: 2, addedAt: 1, updatedAt: 1, hist: [], ...over });
const C = DATA['pokemon-fr'].cards;
const own = [mine('a', C[0], { qty: 2 }), mine('b', C[1]), mine('d', C[3], { tags: ['À échanger'] }), mine('w', C[2], { list: 'wish' })];
let server, browser, base;
before(async () => {
  server = http.createServer(async (q, r) => {
    const p = new URL(q.url, 'http://x').pathname.slice(1) || 'index.html', m = p.match(/^data\/(.+)\.json$/);
    if (m) { r.writeHead(DATA[m[1]] ? 200 : 404, { 'content-type': 'application/json' }); return r.end(JSON.stringify(DATA[m[1]] ?? {})); }
    try { const b = await readFile(new URL(p, PUB)); r.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream' }); r.end(b); } catch { r.writeHead(404); r.end(); }
  }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });
async function open({ ocr = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, serviceWorkers: 'block', locale: 'fr-FR' });
  await ctx.route((u) => u.hostname !== 'localhost', (r) => r.abort());
  await ctx.addInitScript(() => { localStorage.setItem('classeur-welcome', '1'); localStorage.setItem('classeur-install-hidden', '1'); });
  if (ocr) await ctx.addInitScript(() => { globalThis.Tesseract = { createWorker: async () => ({ setParameters: async () => {}, recognize: async () => ({ data: { text: globalThis.ocrText ?? '' } }) }) }; });
  const pg = await ctx.newPage();
  pg.errors = []; pg.on('pageerror', (e) => pg.errors.push(String(e))); pg.on('dialog', (d) => { pg.asked = d.message(); d.accept(); });
  await pg.goto(`${base}manifest.webmanifest`);
  await pg.evaluate((col) => new Promise((res) => {
    const r = indexedDB.open('tcg-collection', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => { const t = r.result.transaction('kv', 'readwrite'); t.objectStore('kv').put(col, 'collection'); t.objectStore('kv').put(Date.now(), 'lastRefresh'); t.oncomplete = () => { r.result.close(); res(); }; };
  }), own);
  await pg.goto(base);
  await pg.waitForFunction(() => document.querySelector('#f-cards').textContent !== '0');
  await pg.click('.dock [data-view=add]'); await pg.click('#trade-open');
  await pg.waitForSelector('#view-trade.active .tr-verdict');
  return pg;
}
const kv = (pg, key) => pg.evaluate((k) => new Promise((res) => { const r = indexedDB.open('tcg-collection', 1); r.onsuccess = () => { const g = r.result.transaction('kv').objectStore('kv').get(k); g.onsuccess = () => { r.result.close(); res(g.result); }; }; }), key);
const verdict = (pg) => pg.textContent('.tr-verdict b').then((t) => t.replace(/\s/g, ' '));
const wide = (pg) => pg.evaluate(() => { const root = document.querySelector('dialog[open]') ?? document.querySelector('.view.active'); return [...root.querySelectorAll('*')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > innerWidth + 1 || b.left < -1) && !e.closest('.chips'); }).map((e) => e.className || e.tagName); });
const shot = async (pg, n) => { assert.deepEqual(await wide(pg), [], n); if (SHOTS) await pg.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true }); };
const find = async (pg, side, q, ref) => {
  await pg.click(`[data-find=${side}]`);
  await pg.waitForSelector('#view-add.active.picking');
  await pg.click('#sources [data-s=all]');
  await pg.fill('#q', q); await pg.press('#q', 'Enter');
  await pg.click(`#results li:has-text("${ref}")`);
};

test('parcours : perte, équilibre, versions, brouillon, validation', async () => {
  const pg = await open();
  await shot(pg, 'echange-vide');
  await pg.click('[data-find=give]');
  assert.match(await pg.textContent('#tr-mine li:first-child'), /Dune/, 'la liste « À échanger » passe devant');
  await pg.click('[data-mine=a]');
  await shot(pg, 'echange-classeur');
  await pg.click('#sheet [data-close]');
  await find(pg, 'get', 'ember', 'Ember');
  await pg.waitForSelector('#view-trade.active');
  assert.equal(await verdict(pg), 'Tu perds 9,00 €');
  assert.match(await pg.textContent('#trade-body'), /cote US convertie/);
  await shot(pg, 'echange-perte');
  await pg.click('[data-fix]');
  assert.equal(await verdict(pg), 'Échange équitable');
  await pg.click('[data-nocash=get]');
  // retour du téléphone : de la recherche à l'échange, sans rien perdre
  await pg.click('[data-find=get]'); await pg.waitForSelector('#view-add.active.picking');
  assert.equal(await pg.isVisible('#pack-open'), false);
  await shot(pg, 'echange-chercher');
  await pg.evaluate(() => history.back()); await pg.waitForSelector('#view-trade.active');
  await find(pg, 'get', 'cobalt', 'Cobalt'); await pg.waitForSelector('#view-trade.active');
  await pg.click('[data-edit="get:1"]'); await pg.click('[data-v=reverse]');
  assert.equal(await verdict(pg), 'Tu gagnes 7,00 €');
  await shot(pg, 'echange-version');
  assert.match(await pg.textContent('.tr-hint'), /Dune/);
  await pg.click('[data-fix]');
  assert.equal(await verdict(pg), 'Échange équitable');
  // brouillon gardé après rechargement
  await pg.waitForTimeout(100); await pg.reload();
  await pg.waitForFunction(() => document.querySelector('#f-cards').textContent !== '0');
  await pg.click('.dock [data-view=add]'); assert.equal(await pg.isVisible('#pack-open'), true); await pg.click('#trade-open');
  await pg.waitForSelector('[data-commit]');
  assert.equal(await verdict(pg), 'Échange équitable');
  await pg.click('[data-commit]');
  await pg.waitForSelector('#view-binder.active');
  assert.match(pg.asked, /2 cartes sortent.*2 cartes y entrent/);
  const col = await kv(pg, 'collection'), sold = col.filter((c) => c.list === 'sold'), kept = col.filter((c) => !c.list);
  assert.deepEqual(sold.map((c) => [c.name, c.qty, c.sale.price, c.sale.where]).sort(), [['Alba', 1, 18, 'Échange'], ['Dune', 1, 7, 'Échange']]);
  assert.equal(kept.find((c) => c.uid === 'a').qty, 1);
  assert.deepEqual(kept.filter((c) => /Ember|Cobalt/.test(c.name)).map((c) => [c.name, c.variant, c.buyPrice]).sort(), [['Cobalt', 'reverse', 16], ['Ember', 'Normal', 9]]);
  assert.equal(col.some((c) => c.list === 'wish'), false, 'la carte reçue quitte la wishlist');
  assert.deepEqual((await kv(pg, 'trade')).give, []);
  assert.deepEqual(pg.errors, []);
  await pg.context().close();
});

test('carte sans cote : pas de verdict ni de validation sans prix ; hors échange, l’ajout reste normal', async () => {
  const pg = await open();
  await pg.click('[data-find=give]'); await pg.click('[data-mine=b]');
  await pg.click('[data-mine=b]'); // un seul exemplaire
  assert.match(await pg.textContent('#toast'), /que 1/);
  await pg.click('#sheet [data-close]');
  await find(pg, 'get', 'sanscote', 'Sanscote');
  await pg.waitForSelector('#dlg[open]');
  await shot(pg, 'echange-fiche');
  await pg.click('#dlg-actions [value=ok]');
  await pg.waitForSelector('#view-trade.active .op-check');
  assert.equal(await verdict(pg), 'Il manque un prix');
  await pg.click('[data-commit]');
  assert.equal((await kv(pg, 'collection')).length, own.length);
  await pg.fill('#tr-price', '4,2'); assert.equal(await verdict(pg), 'Échange équitable');
  await pg.click('[data-done]'); // le bouton touché juste après la frappe répond du premier coup
  assert.equal(await pg.locator('.tr-edit').count(), 0);
  // espèces illisibles refusées
  await pg.click('[data-cash=give]'); await pg.fill('#tr-cash input', 'abc'); await pg.click('#tr-cash button');
  assert.equal(await pg.evaluate(() => document.querySelector('#sheet').open), true);
  await pg.fill('#tr-cash input', '3'); await pg.click('#tr-cash button');
  assert.equal(await verdict(pg), 'Tu perds 2,80 €');
  // quitter la recherche par la barre du bas : l'écran d'ajout redevient normal
  await pg.click('[data-find=get]'); await pg.waitForSelector('#view-add.active.picking');
  await pg.click('.dock [data-view=add]');
  await pg.waitForFunction(() => !document.querySelector('#view-add').classList.contains('picking'));
  await pg.fill('#q', 'cobalt'); await pg.press('#q', 'Enter'); await pg.click('#results li');
  await pg.waitForSelector('#dlg[open]');
  assert.match(await pg.textContent('#dlg-actions'), /Ranger dans le classeur/);
  assert.deepEqual(pg.errors, []);
  await pg.context().close();
});

test('scan : la carte lue va du bon côté ; la mienne est retrouvée dans le classeur, une inconnue n’y touche pas', async () => {
  const pg = await open({ ocr: true });
  const png = await pg.evaluate(() => { const c = document.createElement('canvas'); c.width = 600; c.height = 840; const x = c.getContext('2d'); x.fillStyle = '#7a5'; x.fillRect(0, 0, 600, 840); return c.toDataURL('image/png').split(',')[1]; });
  await pg.evaluate(() => { Object.defineProperty(navigator, 'mediaDevices', { value: undefined }); });
  for (const [side, text] of [['give', '001/080'], ['give', '003/080'], ['get', '004/080']]) {
    await pg.evaluate((t) => { globalThis.ocrText = t; }, text);
    const [fc] = await Promise.all([pg.waitForEvent('filechooser'), pg.click(`[data-scan=${side}]`)]);
    await fc.setFiles({ name: 'c.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await pg.waitForSelector('#view-trade.active');
  }
  await pg.waitForSelector('[data-edit="get:0"]');
  const lines = await pg.locator('[data-edit]').allInnerTexts();
  assert.match(lines[0], /Alba/); assert.doesNotMatch(lines[0], /pas dans/);
  assert.match(lines[1], /Cobalt[^]*pas dans ton classeur/);
  assert.match(lines[2], /Dune/);
  await pg.click('[data-commit]'); await pg.waitForSelector('#view-binder.active');
  const col = await kv(pg, 'collection');
  assert.deepEqual(col.filter((c) => c.list === 'sold').map((c) => c.name), ['Alba']);
  assert.equal(col.filter((c) => c.name === 'Dune').length, 2);
  assert.deepEqual(pg.errors, []);
  await pg.context().close();
});
