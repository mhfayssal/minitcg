// Mode « Ouverture » : logique de reconnaissance, puis parcours complet avec une fausse caméra qui montre des cartes dessinées.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url)('playwright');
const { PackReader, packSets, setIndex, packTotal, oneEach } = await import('../public/opening.js');
const { buildIndex, mergeIndex } = await import('../public/phash.js');
const { csSources, csSetsFor, plainName, isOldJp } = await import('../public/cs.js');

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

test('chinois simplifié : origine japonaise, extension d’après le total, rééditions fusionnées', async () => {
  const jp = ['SV7: Stellar Miracle', 'SV7a: Paradise Dragona', 'S4a: Shiny Star V', 'SM8b: GX Ultra Shiny', 'M2: Inferno X', 'SVM: Decks'];
  const A = ['CSV9C', 'a', 208, '', '', ['SV7a', 'SV7']], B = ['CSV9.5C', 'b', 208, '', '', ['SVM']], C = ['CS4aC', 'c', 132, ''], D = ['CSM1aC', 'd', 151, ''];
  assert.deepEqual(csSources(A, jp), ['SV7a: Paradise Dragona', 'SV7: Stellar Miracle']);
  assert.deepEqual(csSources(C, jp), ['S4a: Shiny Star V']);
  assert.deepEqual(csSources(D, jp), ['SM8b: GX Ultra Shiny']);
  assert.deepEqual(csSetsFor([B, A, C, D], 'SV7: x', 208), [A]);
  assert.deepEqual(csSetsFor([B, A, C, D], 'SV7: x', 132), []);
  assert.deepEqual(csSetsFor([B, A, C, D], 'S9: x'), [C]);
  const E = ['CSV7C', 'e', 204, '', '', ['SV5K', 'SV: Future Miraidon']];
  assert.deepEqual(csSources(E, ['SV: Future Miraidon ex Starter Deck', 'SV: Autre', 'SV5K: Wild Force']), ['SV5K: Wild Force', 'SV: Future Miraidon ex Starter Deck']);
  assert.deepEqual(csSetsFor([E], 'SV: Autre'), []);
  assert.equal(plainName('Alolan Exeggutor - 104/103'), 'alolan exeggutor');
  assert.equal(plainName('Pikachu (Master Ball Pattern)'), 'pikachu');
  assert.ok(isOldJp('S12a: x') && isOldJp('sm1+: x') && !isOldJp('SV1a: x') && !isOldJp('M2: x'));
  const order = new Map([['p', 0], ['q', 1], ['z', 2]]), names = { p: 'a', q: 'a', z: 'b' };
  assert.deepEqual(oneEach([f('q', 10), f('p', 11), f('z', 30)], order, (id) => names[id]), [f('p', 10), f('z', 30)]);
  const i = mergeIndex(buildIndex({ a: [['1', '1'.repeat(32)]] }), buildIndex({ a: [['2', '2'.repeat(32)]] }));
  assert.deepEqual([i.ids, i.w.length], [['1', '2'], 8]);
  const list = JSON.parse(await readFile(new URL('../scripts/cs-sets.json', import.meta.url), 'utf8'));
  assert.equal(new Set(list.map((x) => x.id)).size, list.length);
  for (const x of list) assert.ok(x.from.length && (!x.name || x.total > 0), x.id);
});

// ---------- Dans le navigateur ----------
const PUB = new URL('../public/', import.meta.url);
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const N = 14, NAMES = ['Alba', 'Brume', 'Cobalt', 'Dune'];
const rows = Array.from({ length: N }, (_, i) => [`me09-${String(i + 1).padStart(3, '0')}`, NAMES[i] ?? `Carte ${i + 1}`, 'Extension Test', `${String(i + 1).padStart(3, '0')}/080`, i === 3 ? 'Special illustration rare' : 'Commune', i === 3 ? { normal: 9.4 } : { normal: 0.1 * (i + 1), reverse: 1 + i }, '', '', '', null]);
const DATA = {
  meta: { updated: new Date().toISOString(), usdToEur: 0.9, games: {} },
  'pokemon-fr': { currency: 'EUR', cards: rows },
  ev: { sets: [{ id: 'me09', name: 'Extension Test', byRarity: [{ label: 'Illustration spéciale', cards: 5, avg: 9, oneIn: 70 }], formats: { booster: { price: 4.98, packs: 1, perPack: 4.98 } } }] },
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
async function open({ ocr = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, serviceWorkers: 'block', locale: 'fr-FR' });
  await ctx.route((u) => u.hostname !== 'localhost', (r) => r.abort()); // pas de lecture de numéro : l'image doit suffire
  await ctx.addInitScript(() => { localStorage.setItem('classeur-welcome', '1'); });
  await ctx.addInitScript(FAKE);
  if (ocr) await ctx.addInitScript(() => { globalThis.Tesseract = { createWorker: async () => ({ setParameters: async () => {}, recognize: async () => ({ data: { text: cam.text ?? '' } }) }) }; });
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
  // les mêmes illustrations, côté japonais : la carte 1 est rééditée dans une seconde extension
  const h = DATA.hashes.sources.pokemon.map((x) => x[1]);
  DATA.hashes.sources['pokemon-jp'] = [...h.map((x, i) => [100 + i, x]), [200, h[0]]];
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
  await pg.waitForSelector('#op-best:not([hidden])');
  assert.match(await pg.innerText('#op-best'), /plus belle carte[\s\S]*Dune[\s\S]*Illustration spéciale rare[\s\S]*1 booster sur 70[\s\S]*Commune/);
  assert.deepEqual(await pg.evaluate(() => [...document.querySelectorAll('.op-recap *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > innerWidth + 1 || b.left < -1); }).map((e) => `${e.tagName}.${e.className} ${Math.round(e.getBoundingClientRect().right)}`).slice(0, 8)), []);
  if (process.env.SHOTS) await pg.screenshot({ path: `${process.env.SHOTS}/bilan.png` });
  const [dl] = await Promise.all([pg.waitForEvent('download'), pg.click('[data-op=share]')]);
  assert.equal(dl.suggestedFilename(), 'mon-tirage.png');
  if (process.env.SHOTS) await dl.saveAs(`${process.env.SHOTS}/tirage.png`);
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

const CS = {
  'pokemon-jp': { currency: 'USD', cards: [...Array.from({ length: 8 }, (_, i) => [100 + i, `${['Pikachu', 'Charizard ex', 'Mew', 'Eevee', 'Snorlax', 'Gengar', 'Ditto', 'Lapras'][i]} - 0${i + 10}/080`, 'SV7: Stellar Miracle', `0${i + 10}/080`, 'C', { Normal: 1 + i }, '', '', 'SV7']), [200, 'Pikachu - 001/050', 'SVM: Decks', '001/050', 'C', { Normal: 0.5 }, '', '', 'SVM'], ...Array.from({ length: 6 }, (_, i) => [108 + i, `Carte ${i}`, 'SV3: Autre', `00${i}/090`, 'C', { Normal: 1 }, '', '', 'SV3'])] },
  'pokemon-cs': { currency: 'EUR', sets: [['CM1C', 'à venir', 189, '2099-01-01', '', ['SV7']], ['CSV9C', '星彩晶璃', 208, '2026-05-15', '', ['SV7', 'SVM']], ['CSV5C', '黑晶炽诚', 129, '2025-09-12', '', ['SV3']]], cards: [] },
};
test('ouverture en chinois simplifié : illustration japonaise, numéro chinois lu sur la carte, cote estimée', async () => {
  Object.assign(DATA, CS);
  const pg = await open({ ocr: true });
  await pg.click('.dock [data-view=add]');
  await pg.click('#pack-open');
  await pg.click('[data-key=pokemon-cs]');
  await pg.waitForFunction(() => /CSV9C/.test(document.querySelector('#op-sets').textContent));
  assert.doesNotMatch(await pg.innerText('#op-sets'), /à venir/);
  await pg.click('.op-set');
  await pg.click('[data-op=start]');
  await pg.evaluate(() => { cam.text = '027/208'; cam.show(0); });
  await pg.waitForFunction(() => /Pikachu · /.test(document.querySelector('#op-tag').textContent));
  await pg.waitForTimeout(1500);
  await pg.evaluate(() => { cam.text = '031/999'; cam.show(1); }); // total d'une autre extension : numéro refusé
  await pg.waitForFunction(() => /Dracaufeu ex · /.test(document.querySelector('#op-tag').textContent));
  await pg.waitForTimeout(1200);
  await pg.evaluate(() => cam.show(10)); // carte d'une autre extension
  await pg.waitForFunction(() => /Pas reconnue/.test(document.querySelector('#op-tag').textContent));
  assert.equal(await pg.textContent('#op-count'), '2 cartes');
  await pg.click('#op-end');
  assert.match(await pg.innerText('.op-recap'), /027\/208[\s\S]*n° à compléter/);
  await pg.click('.op-recap [data-i="1"]');
  await pg.fill('#op-no', '031/208');
  await pg.click('[data-op=add]');
  await pg.waitForFunction(() => !document.querySelector('#sheet').open);
  const col = await saved(pg, 'collection');
  assert.deepEqual(col.map((c) => [c.source, c.lang, c.set, c.number, c.est.refId, c.price.value]), [['pokemon-cs', 'CNS', 'CSV9C 星彩晶璃', '027/208', 100, 1], ['pokemon-cs', 'CNS', 'CSV9C 星彩晶璃', '031/208', 101, 2]]);
  assert.match(col[1].name, /^Dracaufeu ex · 喷火龙/);
  assert.deepEqual(pg.errors, []);
  await pg.context().close();
});

test('photo d’une carte en chinois simplifié : extension trouvée grâce au total, fiche pré-remplie', async () => {
  Object.assign(DATA, CS);
  const pg = await open({ ocr: true });
  const scan = async (i, text) => {
    await pg.evaluate(([n, t]) => { cam.text = t; cam.show(n); }, [i, text]);
    const png = await pg.evaluate((n) => { const c = document.createElement('canvas'); c.width = 700; c.height = 960; const x = c.getContext('2d'); x.fillStyle = '#e6e6ee'; x.fillRect(0, 0, 700, 960); x.drawImage(cam.art(n), 120, 150, 460, 643); return c.toDataURL('image/png').split(',')[1]; }, i);
    await pg.setInputFiles('#scan-input', { name: 'c.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    if (!text) await pg.click('#results li'); // sans numéro, l'appli propose la carte et attend un appui
    await pg.waitForSelector('#dlg[open]');
    const v = await pg.evaluate(() => Object.fromEntries([...document.querySelectorAll('#dlg input[name],#dlg select[name]')].map((e) => [e.name, e.value])));
    await pg.evaluate(() => document.querySelector('#dlg').close());
    return v;
  };
  await pg.click('.dock [data-view=add]');
  await pg.evaluate(() => { [...document.querySelectorAll('#sources button')].find((b) => /simplifi/i.test(b.textContent)).click(); });
  const a = await scan(0, '027/208');
  assert.deepEqual([a.number, a.set], ['027/208', 'CSV9C 星彩晶璃']);
  assert.match(a.name, /Pikachu/);
  const b = await scan(9, '012/129');
  assert.deepEqual([b.number, b.set], ['012/129', 'CSV5C 黑晶炽诚']);
  const c = await scan(2, ''); // numéro illisible : l'illustration seule donne quand même l'extension
  assert.equal(c.set, 'CSV9C 星彩晶璃');
  assert.deepEqual(pg.errors, []);
  await pg.context().close();
});

test('énergies de base : reconnues au code devant l’illustrateur, jamais au copyright', async () => {
  const { energyIn, isCs30, energyOf, energyName } = await import('../public/cs.js');
  // lectures réelles de deux cartes « 30th C »
  assert.equal(energyIn('TTT ® ’ Ba MET Hus. YOSHIROTTEN ©2026 Pokémon/Nintendo'), 'MET');
  assert.equal(energyIn('db 304 C FIG ius. YOSHIROTIEN'), 'FIG');
  assert.equal(energyIn('M6a 104/103 AR Illus. Ayumi Odashima'), null);
  assert.equal(energyIn('FIG ©2026 Pokémon'), null);
  assert.ok(isCs30('db 304 C FIG ius') && isCs30('[30 CI1%3) Hus') && !isCs30('M6a FIG lus. ©2026 Creatures'));
  assert.equal(energyOf('Basic Fighting Energy (Mirror Holo)'), 'FIG');
  assert.equal(energyOf('Nitro Fire Energy'), null);
  assert.equal(energyName('MET'), 'Énergie Métal de base · 基本钢能量');
});

test('photo d’une énergie chinoise en « Tous les jeux » : fiche prête, et pas « Poke-lun TV »', async () => {
  Object.assign(DATA, CS);
  const jp = DATA['pokemon-jp'], cs = DATA['pokemon-cs'];
  DATA['pokemon-jp'] = { ...jp, cards: [...jp.cards, [900, 'Poke-lun TV\'s Pikachu and Friends - S-P', 'S-P: Promo', '', 'Promo', { Normal: 400 }, '', '', 'S-P'], [901, 'Basic Fighting Energy', 'M6a: 30th', 'FIG', 'R', { Normal: 0.2 }, '', '', 'M6a'], [902, 'Basic Fighting Energy', 'MF: Deck', 'FIG', 'None', { Normal: 0.5 }, '', '', 'MF']] };
  DATA['pokemon-cs'] = { ...cs, sets: [['30thC', '30th Celebration', 103, '2026-09-16', 'M6a', ['M6a']], ...cs.sets] };
  try {
    const pg = await open({ ocr: true });
    const png = await pg.evaluate(() => { const c = document.createElement('canvas'); c.width = 700; c.height = 960; const x = c.getContext('2d'); x.fillStyle = '#e6e6ee'; x.fillRect(0, 0, 700, 960); x.drawImage(cam.art(40), 120, 150, 460, 643); return c.toDataURL('image/png').split(',')[1]; });
    const scan = async (text) => { await pg.evaluate((t) => { cam.text = t; }, text); await pg.setInputFiles('#scan-input', { name: 'c.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }); };
    await pg.click('.dock [data-view=add]');
    await scan('304 C FIG ius. YOSHIROTIEN ©2026 Poke mon/Nintendo');
    await pg.waitForSelector('#dlg[open]');
    const v = await pg.evaluate(() => Object.fromEntries([...document.querySelectorAll('#dlg input[name],#dlg select[name]')].map((e) => [e.name, e.value])));
    assert.deepEqual([v.name, v.set, v.number], ['Énergie Combat de base · 基本斗能量', '30thC 30th Celebration', 'FIG']);
    await pg.evaluate(() => document.querySelector('#dlg').close());
    await scan('M6a FIG lus. YOSHIROTTEN'); // version japonaise : plusieurs possibles, on choisit
    await pg.waitForFunction(() => /Touche celle/.test(document.querySelector('#search-status').textContent));
    assert.equal(await pg.locator('#results li').count(), 3); // les deux japonaises, et la version chinoise
    assert.match(await pg.innerText('#results'), /Chinois simplifié · 30thC/);
    await scan('©2026 Poke mon/Nintendo/Creatures');
    await pg.waitForFunction(() => /illisible/.test(document.querySelector('#search-status').textContent));
    assert.doesNotMatch(await pg.innerText('#results'), /Poke-lun/);
    assert.deepEqual(pg.errors, []);
    await pg.context().close();
  } finally { DATA['pokemon-jp'] = jp; DATA['pokemon-cs'] = cs; }
});

test('carte penchée : coins retrouvés et image remise à plat', async () => {
  const { quadOf, skewOf, mapping } = await import('../public/flatten.js');
  // contour d'une carte 63 × 88 aux coins arrondis, tournée, avec un peu de bruit
  const outline = (deg, w = 63, h = 88) => {
    const t = deg * Math.PI / 180, out = [];
    for (let i = 0; i <= 200; i++) for (const [x, y] of [[4 + (w - 8) * i / 200, 0], [4 + (w - 8) * i / 200, h], [0, 4 + (h - 8) * i / 200], [w, 4 + (h - 8) * i / 200]]) out.push([100 + x * Math.cos(t) - y * Math.sin(t) + Math.sin(i * 7) * 0.2, 60 + x * Math.sin(t) + y * Math.cos(t) + Math.cos(i * 5) * 0.2]);
    return out;
  };
  for (const deg of [0, 7, -12, 20]) {
    const q = quadOf(outline(deg)), t = deg * Math.PI / 180;
    assert.ok(q, `${deg}°`);
    const want = [100 + 63 * Math.cos(t) - 88 * Math.sin(t), 60 + 63 * Math.sin(t) + 88 * Math.cos(t)];
    assert.ok(Math.hypot(q[2][0] - want[0], q[2][1] - want[1]) < 1.5, `coin à ${deg}°`);
  }
  assert.ok(skewOf(quadOf(outline(0))) < 0.02 && skewOf(quadOf(outline(7))) > 0.08);
  assert.equal(quadOf(outline(0, 80, 80)), null); // un carré n'est pas une carte
  const m = mapping([[10, 10], [110, 20], [100, 160], [5, 150]], 63, 88);
  for (const [X, Y, x, y] of [[0, 0, 10, 10], [63, 0, 110, 20], [63, 88, 100, 160], [0, 88, 5, 150]]) { const p = m(X, Y); assert.ok(Math.hypot(p[0] - x, p[1] - y) < 1e-6); }

  // dans l'appli : même photo, carte tournée de 9°
  Object.assign(DATA, CS);
  const pg = await open({ ocr: true });
  const r = await pg.evaluate(async () => {
    const S = await import('./scan.js'), F = await import('./flatten.js');
    const c = document.createElement('canvas'); c.width = 900; c.height = 1300; const x = c.getContext('2d');
    x.fillStyle = '#101014'; x.fillRect(0, 0, 900, 1300); x.translate(450, 650); x.rotate(9 * Math.PI / 180); x.fillStyle = '#ddd'; x.fillRect(-250, -349, 500, 698); x.drawImage(cam.art(1), -235, -334, 470, 668);
    const d = S.detectCard(c, true), f = F.flatten(c, 900, 1300, d.quad), P = await import('./phash.js');
    const gap = (src, rect) => P.searchIndex(P.buildIndex({ p: [['ref', globalThis.refHash]] }), S.imageHashes(src, rect), 1, 128)[0].d;
    const k = document.createElement('canvas'); k.width = 500; k.height = 698; const kx = k.getContext('2d'); kx.fillStyle = '#ddd'; kx.fillRect(0, 0, 500, 698); kx.drawImage(cam.art(1), 15, 15, 470, 668);
    const px = kx.getImageData(0, 0, 500, 698).data, g = new Float64Array(500 * 698); for (let j = 0; j < g.length; j++) g[j] = 0.299 * px[j * 4] + 0.587 * px[j * 4 + 1] + 0.114 * px[j * 4 + 2];
    globalThis.refHash = P.hashRegion(g, 500, 698, 0, 0, 500, 698);
    return { before: gap(c, S.detectCard(c)), after: gap(f.canvas, f.rect) };
  });
  assert.ok(r.after <= 12 && r.after < r.before, JSON.stringify(r));
  await pg.context().close();
});
