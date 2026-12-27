// Mode « Ouverture » : logique de reconnaissance, puis parcours complet avec une fausse caméra qui montre des cartes dessinées.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url)('playwright');
const { PackReader, packSets, setIndex, packTotal } = await import('../public/opening.js');
const { buildIndex } = await import('../public/phash.js');

const f = (id, d) => ({ id, d });
test('une carte nette est validée à la deuxième lecture, jamais à la première', () => {
  const r = new PackReader();
  assert.equal(r.image([f('a', 12), f('b', 40)]), null);
  assert.deepEqual(r.image([f('a', 14)]), { ids: ['a'], sure: true });
});
test('deux cartes différentes ne s’additionnent pas ; rien de proche, rien de validé', () => {
  const r = new PackReader();
  r.image([f('a', 12)]);
  assert.equal(r.image([f('b', 12)]), null);
  assert.equal(r.image([f('a', 12)]), null);
  const v = new PackReader();
  for (let i = 0; i < 12; i++) assert.equal(v.image([f('x', 38)]), null);
  assert.ok(v.lost);
});
test('illustration douteuse : quatre lectures ; jumelles : à vérifier, sauf si le numéro tranche', () => {
  const r = new PackReader();
  for (let i = 0; i < 3; i++) assert.equal(r.image([f('a', 30)]), null);
  assert.ok(r.image([f('a', 30)]));
  const t = new PackReader(), twins = [f('a', 10), f('b', 12)];
  for (let i = 0; i < 5; i++) assert.equal(t.image(twins), null);
  assert.deepEqual(t.image(twins), { ids: ['a', 'b'], sure: false });
  const n = new PackReader();
  n.image(twins);
  assert.deepEqual(n.number(['b']), { ids: ['b'], sure: true });
});
test('numéro seul : lu deux fois, et oublié dès que la carte bouge', () => {
  const r = new PackReader();
  assert.equal(r.number(['a']), null);
  r.moved();
  assert.equal(r.number(['a']), null);
  assert.deepEqual(r.number(['a']), { ids: ['a'], sure: true });
  assert.equal(r.number([]), null);
});
test('extensions récentes d’abord, avec le prix du booster', () => {
  const bySet = new Map([['Vieille', [['sv01-001']]], ['Alpha', [['me04-001']]], ['Bêta', [['me04.5-001']]]]);
  const l = packSets(bySet, [{ id: 'me04.5', name: 'x', formats: {} }, { id: 'me04', name: 'y', formats: { booster: { price: 5 } } }, { id: 'zz', game: 'gundam', name: 'Alpha' }], 'pokemon-fr');
  assert.deepEqual(l.map((x) => [x.name, x.price]), [['Bêta', null], ['Alpha', 5], ['Vieille', null]]);
});
test('seules les empreintes de l’extension sont gardées, y compris pour le chinois', () => {
  const h = (c) => c.repeat(32);
  const idx = buildIndex({ pokemon: [['a-1', h('1')], ['b-1', h('2')]], 'pokemon-jp': [[500, h('3')]] });
  assert.deepEqual(setIndex(idx, 'pokemon-fr', [['a-1']]).ids, ['a-1']);
  const cn = setIndex(idx, 'pokemon-cn', [[900, '', '', '', '', {}, '', 'tp:500']]);
  assert.deepEqual(cn.ids, ['900']);
  assert.equal(cn.w.length, 4);
  assert.deepEqual(setIndex(null, 'gundam', [[1]]).ids, []);
  assert.equal(packTotal([{ eur: 2, qty: 2 }, { eur: 0.5, qty: 1 }]), 4.5);
});

// ---------- Dans le navigateur ----------
const PUB = new URL('../public/', import.meta.url);
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const N = 14, NAMES = ['Alba', 'Brume', 'Cobalt', 'Dune'];
const rows = Array.from({ length: N }, (_, i) => [`me09-${String(i + 1).padStart(3, '0')}`, NAMES[i] ?? `Carte ${i + 1}`, 'Extension Test', `${String(i + 1).padStart(3, '0')}/080`, 'Commune', i === 3 ? { normal: 9.4 } : { normal: 0.1 * (i + 1), reverse: 1 + i }, '', '', '', null]);
const DATA = {
  meta: { updated: new Date().toISOString(), usdToEur: 0.9, games: {} },
  'pokemon-fr': { currency: 'EUR', cards: rows },
  ev: { sets: [{ id: 'me09', name: 'Extension Test', formats: { booster: { price: 4.98, packs: 1, perPack: 4.98 } } }] },
};
let server, browser, base;
before(async () => {
  server = http.createServer(async (q, r) => {
    const p = new URL(q.url, 'http://x').pathname.slice(1) || 'index.html';
    const m = p.match(/^data\/(.+)\.json$/);
    if (m) { r.writeHead(DATA[m[1]] ? 200 : 404, { 'content-type': 'application/json' }); return r.end(JSON.stringify(DATA[m[1]] ?? {})); }
    try { const b = await readFile(new URL(p, PUB)); r.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream' }); r.end(b); } catch { r.writeHead(404); r.end(); }
  }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

// cartes dessinées (formes de couleur propres à chacune) et caméra factice : cam.show(i) pose la carte i, null l'enlève
const FAKE = () => {
  const rnd = (s) => () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const art = (i) => {
    const c = document.createElement('canvas'); c.width = 252; c.height = 352;
    const x = c.getContext('2d'), r = rnd(977 * (i + 3));
    x.fillStyle = `hsl(${i * 47} 60% 55%)`; x.fillRect(0, 0, 252, 352);
    for (let k = 0; k < 16; k++) { x.fillStyle = `hsl(${r() * 360} 70% ${15 + r() * 70}%)`; x.beginPath(); x.ellipse(r() * 252, r() * 352, 15 + r() * 60, 15 + r() * 60, r() * 3, 0, 7); x.fill(); }
    return c;
  };
  const out = document.createElement('canvas'); out.width = 720; out.height = 1280;
  const x = out.getContext('2d');
  const cam = globalThis.cam = { i: null, dx: 0, opened: 0, live: null, art, show(i, dx = 0) { cam.i = i; cam.dx = dx; } };
  setInterval(() => {
    x.fillStyle = '#d9d9e2'; x.fillRect(0, 0, 720, 1280);
    if (cam.i != null) x.drawImage(art(cam.i), 150 + cam.dx, 130, 420, 587);
    x.fillStyle = `rgba(0,0,0,${Math.random() / 60})`; x.fillRect(0, 0, 720, 1280);
  }, 40);
  Object.defineProperty(navigator, 'mediaDevices', { value: {
    enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'a', label: 'back' }],
    getUserMedia: async () => { cam.opened++; await new Promise((r) => setTimeout(r, cam.delay ?? 0)); if (cam.deny) throw new DOMException('non', 'NotAllowedError'); cam.live = out.captureStream(25); return cam.live; },
  } });
};
async function open() {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, serviceWorkers: 'block', locale: 'fr-FR' });
  await ctx.route((u) => u.hostname !== 'localhost', (r) => r.abort()); // pas de lecture de numéro : l'image doit suffire
  await ctx.addInitScript(() => { localStorage.setItem('classeur-welcome', '1'); });
  await ctx.addInitScript(FAKE);
  const pg = await ctx.newPage();
  pg.errors = [];
  pg.on('pageerror', (e) => pg.errors.push(String(e)));
  pg.on('dialog', (d) => d.accept());
  await pg.goto(base);
  DATA.hashes ??= { v: 1, sources: { pokemon: await pg.evaluate(async (n) => {
    const { hashRegion } = await import('./phash.js');
    return Array.from({ length: n }, (_, i) => {
      const c = cam.art(i), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, g = new Float64Array(c.width * c.height);
      for (let j = 0; j < g.length; j++) g[j] = 0.299 * d[j * 4] + 0.587 * d[j * 4 + 1] + 0.114 * d[j * 4 + 2];
      return [`me09-${String(i + 1).padStart(3, '0')}`, hashRegion(g, c.width, c.height, 0, 0, c.width, c.height)];
    });
  }, N) } };
  return pg;
}
const start = async (pg) => {
  await pg.click('.dock [data-view=add]');
  await pg.click('#pack-open');
  await pg.click('.op-set');
  await pg.click('[data-op=start]');
  await pg.waitForFunction(() => /première/.test(document.querySelector('#op-tag').textContent));
};
const tagIs = (pg, t) => pg.waitForFunction((s) => document.querySelector('#op-tag').textContent === s, t, { timeout: 15000 });
const put = async (pg, i, t, dx) => { await pg.evaluate(([n, d]) => cam.show(n, d), [i, dx ?? 0]); await tagIs(pg, t); };
const clear = async (pg) => { await pg.evaluate(() => cam.show(null)); await pg.waitForTimeout(900); };
const saved = (pg, key) => pg.evaluate((k) => new Promise((res) => { const r = indexedDB.open('tcg-collection', 1); r.onsuccess = () => { const g = r.result.transaction('kv').objectStore('kv').get(k); g.onsuccess = () => res(g.result); }; }), key);

test('ouverture : cartes comptées une fois, +1, annuler, correction de version, ajout au classeur', async () => {
  const pg = await open();
  await start(pg);
  assert.equal(await pg.isDisabled('#op-end'), true);
  await put(pg, 0, 'Alba');
  await put(pg, 1, 'Brume', 55); // mal centrée, posée par-dessus la première
  await pg.waitForTimeout(1500);
  assert.equal(await pg.textContent('#op-count'), '2 cartes', 'une carte immobile n’est comptée qu’une fois');
  await clear(pg);
  await put(pg, 0, 'Déjà comptée : Alba');
  assert.equal(await pg.textContent('#op-count'), '2 cartes');
  await pg.click('#op-more');
  assert.equal(await pg.textContent('#op-count'), '3 cartes');
  await put(pg, 2, 'Cobalt');
  await pg.click('#op-undo');
  assert.equal(await pg.textContent('#op-count'), '3 cartes');
  await pg.evaluate(() => cam.show(2, 60)); // la carte annulée bouge encore : elle ne revient pas
  await pg.waitForTimeout(2000);
  assert.equal(await pg.textContent('#op-count'), '3 cartes');
  await put(pg, 3, 'Dune');
  assert.match(await pg.textContent('#op-diff'), /Remboursé/);
  assert.equal(await pg.evaluate(() => document.querySelector('#opening').scrollWidth <= innerWidth), true);
  await pg.click('#op-end');
  assert.match(await pg.innerText('.op-recap'), /Bilan du booster[\s\S]*4 cartes, dont 3 nouvelles/);
  assert.equal(await pg.evaluate(() => cam.live.getTracks().every((t) => t.readyState === 'ended')), true, 'caméra éteinte');
  await pg.click('.op-recap [data-i="1"]');
  await pg.click('.op-recap [data-v=reverse]');
  await pg.evaluate(() => { const b = document.querySelector('[data-op=add]'); b.click(); b.click(); }); // double appui
  await pg.waitForFunction(() => !document.querySelector('#sheet').open);
  const col = await saved(pg, 'collection');
  assert.deepEqual(col.map((c) => [c.name, c.qty, c.variant, c.price.value]), [['Alba', 2, 'normal', 0.1], ['Brume', 1, 'reverse', 2], ['Dune', 1, 'normal', 9.4]]);
  assert.equal(await saved(pg, 'opening'), null);
  assert.deepEqual(pg.errors, []);
  await pg.context().close();
});

test('ouverture : carte étrangère ignorée, reprise après fermeture brutale, caméra refusée ou fermée trop tôt', async () => {
  const pg = await open();
  await start(pg);
  await pg.evaluate(() => cam.show(60));
  await pg.waitForFunction(() => /Pas reconnue/.test(document.querySelector('#op-tag').textContent));
  await put(pg, 1, 'Brume');
  await pg.reload();
  await pg.click('.dock [data-view=add]');
  await pg.click('#pack-open');
  await pg.click('[data-op=resume]');
  await put(pg, 2, 'Cobalt');
  assert.equal(await pg.textContent('#op-count'), '2 cartes');
  await pg.keyboard.press('Escape'); // comme le geste retour sur Android
  await pg.waitForSelector('.op-recap');
  await pg.click('[data-op=drop]');
  assert.equal(await saved(pg, 'opening'), null);
  assert.equal(await saved(pg, 'collection') ?? undefined, undefined);
  // fermée pendant que la caméra s'ouvre
  await pg.evaluate(() => { cam.show(null); cam.delay = 700; });
  await pg.click('#pack-open'); await pg.click('.op-set'); await pg.click('[data-op=start]');
  await pg.click('#op-close');
  await pg.waitForTimeout(1200);
  assert.equal(await pg.evaluate(() => cam.live.getTracks().every((t) => t.readyState === 'ended')), true);
  await pg.evaluate(() => { cam.delay = 0; cam.deny = true; });
  await pg.click('#pack-open'); await pg.click('.op-set'); await pg.click('[data-op=start]');
  await pg.waitForFunction(() => /Caméra refusée/.test(document.querySelector('#toast').textContent));
  assert.equal(await pg.evaluate(() => document.querySelector('#opening').open), false);
  assert.deepEqual(pg.errors, []);
  await pg.context().close();
});
