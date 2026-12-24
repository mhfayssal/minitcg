// « En magasin » à deux : Firebase, OpenStreetMap et la géolocalisation sont simulés.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { createRequire } from 'node:module';
import { mergeSpots, mergeItems, statusOf, verdict, parseShops, distance, message, TTL } from '../public/radar.js';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM || import.meta.url)('playwright');
const H = 3600e3, SHOTS = process.env.SHOTS;

test('un même magasin vu dans deux teams n’apparaît qu’une fois, les vieux signalements disparaissent', () => {
  const now = Date.now(), s = (id, at, x = {}) => ({ id, at, shop: { n: id }, items: [], ...x });
  const out = mergeSpots([{ team: 'a', spots: [s('m', now - H), s('vieux', now - TTL - 1), s('fini', now, { out: true })] }, { team: 'b', spots: [s('m', now - 60e3, { name: 'récent' }), { id: 'casse', at: now }] }], now);
  assert.deepEqual(out.map((x) => x.id), ['m', 'fini']);
  assert.equal(out[0].name, 'récent');
  assert.deepEqual(out[0].teams, ['a', 'b']);
  assert.equal(statusOf({ at: now - 4 * H }, now), 'old');
});
test('signaler ne perd pas ce que les autres ont vu, sauf si c’était épuisé', () => {
  const now = Date.now(), old = { items: [{ p: 'a', at: now - H }, { p: 'b', at: now - H, e: 5 }] };
  assert.deepEqual(mergeItems(old, [{ p: 'b', at: now, e: 6 }], now).map((i) => [i.p, i.e]), [['b', 6], ['a', undefined]]);
  assert.equal(mergeItems({ ...old, out: true }, [{ p: 'c', at: now }], now).length, 1);
});
test('verdict, distance, magasins et message', () => {
  assert.equal(verdict({ part: 25 }, 23)[1], 'Bonne affaire');
  assert.equal(verdict({ part: 25 }, 30)[1], 'Moins cher à part');
  assert.equal(verdict({ online: 5 }, 7)[1], 'Moins cher en ligne');
  assert.equal(verdict({}, 7), null);
  assert.ok(Math.abs(distance({ lat: 45.76, lng: 4.83 }, { lat: 45.7, lng: 4.88 }) - 7700) < 150);
  assert.deepEqual(parseShops({ elements: [{ type: 'way', id: 1, center: { lat: 1, lon: 2 }, tags: { name: 'X' } }, { type: 'node', id: 2, tags: {} }] }).map((s) => [s.id, s.lng]), [['w1', 2]]);
  assert.match(message({ n: 'X', c: 'Y' }, [{ n: 'P', e: 5, few: true }], (v) => `${v} €`), /X, Y :\n• P, 5 € \(il en reste peu\)/);
});

const PUB = new URL('../public/', import.meta.url);
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const pack = (n, q, ev, unit) => ({ name: n, q, ev, unit });
const DATA = {
  meta: { updated: new Date().toISOString(), usdToEur: 0.9, games: {} }, covers: {}, sorties: { items: [] },
  ev: { sets: [{ id: 'me06', name: 'Règne Delta', release: '2026-11-06', ev: 2.5, formats: { booster: { price: 4.52, packs: 1, perPack: 4.52 }, display: { price: 163, packs: 36, perPack: 4.52 } } }],
    coffrets: [{ id: 'heros', name: 'Coffret Héros Transcendants', v: 'Méga-Méganium-ex', price: 31.9, packs: [pack('Héros', 4, 5.5, 9.68)], promos: [{ price: 0.8 }] }, { id: 'lune', name: 'Pokébox Méga Clair de Lune', v: 'Méga-Ectoplasma-ex', price: 25.99, packs: [pack('Chaos', 4, 2.3, 5)], promos: [{ price: 2.66 }] }] },
};
// Firestore minimal, partagé entre les navigateurs par le serveur ; applique l'appartenance à la team
const docs = new Map([['teams/t1', { name: 'Les Dresseurs', owner: 'u1', members: ['u1', 'u2'], memberInfo: {}, inviteCode: 'x' }]]);
let deny = false;
const FAKE = `const rpc=async(m)=>{const r=await fetch('/fs',{method:'POST',body:JSON.stringify({...m,uid:window.TEST_UID})});const j=await r.json();if(j.err)throw Object.assign(new Error(j.err),{code:j.err});return j};
const snap=(p,d)=>({id:p.split('/').pop(),exists:()=>!!d,data:()=>d});
export const getFirestore=()=>({});export const collection=(_,...p)=>({p:p.map(x=>x.p??x).join('/')});export const doc=(a,...p)=>({p:[a.p,...p].filter(Boolean).join('/')});
export const where=(...w)=>w;export const query=(c,...w)=>({...c,w});export const getDocs=async q=>({docs:(await rpc({op:'list',p:q.p,w:q.w})).map(([p,d])=>snap(p,d))});
export const getDoc=async r=>snap(r.p,(await rpc({op:'get',p:r.p})).d);export const setDoc=(r,d)=>rpc({op:'set',p:r.p,d});export const deleteDoc=r=>rpc({op:'del',p:r.p});export const updateDoc=setDoc;
export const onSnapshot=()=>()=>{};export const writeBatch=()=>({set(){},delete(){},commit:async()=>{}});export const deleteField=()=>null;export const arrayUnion=x=>x;export const arrayRemove=x=>x;`;
let server, browser, base;
before(async () => {
  server = http.createServer(async (q, r) => {
    const p = new URL(q.url, 'http://x').pathname.slice(1) || 'index.html';
    const send = (t, b) => { r.writeHead(200, { 'content-type': t }); r.end(b); };
    if (p === 'fs') {
      let b = ''; for await (const c of q) b += c;
      const m = JSON.parse(b), spot = m.p.match(/^teams\/(.+)\/spots/);
      if (spot && (deny || !docs.get(`teams/${spot[1]}`)?.members.includes(m.uid) || (m.op === 'set' && m.d.last !== m.uid))) return send('application/json', '{"err":"permission-denied"}');
      if (m.op === 'set') docs.set(m.p, m.d); else if (m.op === 'del') docs.delete(m.p); else if (m.op === 'get') return send('application/json', JSON.stringify({ d: docs.get(m.p) }));
      else return send('application/json', JSON.stringify([...docs].filter(([k, d]) => k.startsWith(`${m.p}/`) && k.split('/').length === m.p.split('/').length + 1 && (m.w ?? []).every(([f, o, v]) => (o === '>' ? d[f] > v : o === '<' ? d[f] < v : d[f]?.includes(v))))));
      return send('application/json', '{}');
    }
    if (p === 'cdn/firebase-app.js') return send(MIME['.js'], 'export const initializeApp=()=>({});');
    if (p === 'cdn/firebase-auth.js') return send(MIME['.js'], 'export const getAuth=()=>({});export const onAuthStateChanged=(_,f)=>setTimeout(()=>f({uid:window.TEST_UID,displayName:window.TEST_NAME}),0);export const signOut=()=>{};');
    if (p === 'cdn/firebase-firestore.js') return send(MIME['.js'], FAKE);
    const m = p.match(/^data\/(.+)\.json$/);
    if (m) { r.writeHead(DATA[m[1]] ? 200 : 404); return r.end(JSON.stringify(DATA[m[1]] ?? {})); }
    try { send(MIME[extname(p)] ?? 'application/octet-stream', await readFile(new URL(p, PUB))); } catch { r.writeHead(404); r.end(); }
  }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

const sent = [];
async function open(uid, name, { geo = true, signed = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, serviceWorkers: 'block', hasTouch: true, locale: 'fr-FR', geolocation: { latitude: 45.69712, longitude: 4.88634 }, permissions: geo ? ['geolocation'] : [] });
  const cors = { 'access-control-allow-origin': '*' };
  await ctx.route((u) => u.hostname !== 'localhost', (r) => {
    const u = r.request().url();
    if (u.includes('overpass')) { sent.push(decodeURIComponent(r.request().postData())); return r.fulfill({ headers: cors, json: { elements: [{ type: 'node', id: 7, lat: 45.6972, lon: 4.8866, tags: { name: 'Grand Magasin', 'addr:city': 'Vénissieux' } }, { type: 'way', id: 8, center: { lat: 45.71, lon: 4.9 }, tags: { name: 'Jouets & <b>Co</b>' } }] } }); }
    if (u.includes('geopf')) return r.fulfill({ headers: cors, json: { features: [{ geometry: { coordinates: [4.91, 45.73] }, properties: { city: 'Bron' } }] } });
    return r.abort();
  });
  await ctx.addInitScript(([u, n, s, b]) => { window.TEST_UID = u; window.TEST_NAME = n; window.FIREBASE_CDN = `${b}cdn`; localStorage.setItem('classeur-welcome', '1'); localStorage.setItem('classeur-install-hidden', '1'); if (s) localStorage.setItem('classeur-sync', '1'); delete Navigator.prototype.share; }, [uid, name, signed, base]);
  const pg = await ctx.newPage();
  pg.errors = []; pg.on('pageerror', (e) => pg.errors.push(String(e)));
  await pg.goto(base); await pg.waitForTimeout(500);
  return pg;
}
const click = (pg, sel) => pg.evaluate((s) => document.querySelector(s).click(), sel);
const shot = (pg, n) => SHOTS && pg.screenshot({ path: `${SHOTS}/${n}.png` });
const wide = (pg) => pg.evaluate(() => [...document.querySelectorAll('.view.active *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.right > innerWidth + 1 || b.left < -1) && !e.closest('.rd-rail, .rr-shops, #rd-map'); }).map((e) => e.className).slice(0, 5));

test('Yanis signale, Inès le voit, le confirme, puis le marque épuisé', async () => {
  const y = await open('u1', 'Yanis Martin');
  await click(y, '[data-radar]'); await y.waitForSelector('[data-report]');
  assert.match(await y.innerText('#radar-body'), /Rien de signalé/);
  await click(y, '[data-report]'); await y.waitForSelector('[data-shop="n7"].on'); // à 30 m : proposé d'office
  assert.match(sent[0], /45\.7,4\.89/); assert.doesNotMatch(sent[0], /45\.697/); // position arrondie
  assert.match(await y.innerText('#rr-shops'), /Jouets & <b>Co<\/b>/);
  assert.ok(await y.evaluate(() => document.querySelector('[data-send]').disabled));
  await click(y, '[data-tile="c-heros"]'); await click(y, '[data-tile="c-lune"]');
  await y.fill('[data-e="c-lune"]', '20,99');
  assert.match(await y.innerText('[data-v="c-lune"]'), /Bonne affaire/);
  await click(y, '[data-few="c-heros"]');
  await y.fill('#rr-q', 'Tripack mystère'); await click(y, '[data-free]');
  await shot(y, 'radar-signaler'); assert.deepEqual(await wide(y), []);
  await click(y, '[data-send]'); await y.waitForSelector('.rr-done');
  assert.match(await y.innerText('.rr-msg'), /Grand Magasin, Vénissieux[\s\S]*20,99/);
  await y.waitForTimeout(500); await shot(y, 'radar-envoye');
  await click(y, '.rr-done [data-close]'); await y.waitForSelector('[data-card=n7]');
  assert.equal(await y.evaluate(() => history.state.nav.depth), 1);

  const i = await open('u2', 'Inès');
  await i.waitForFunction(() => /1 magasin/.test(document.querySelector('#radar-hint').textContent));
  await click(i, '[data-radar]'); await i.waitForSelector('[data-card=n7]'); await i.waitForSelector('.rd-pin');
  const card = () => i.innerText('[data-card=n7]');
  assert.match(await card(), /Yanis, à l’instant[\s\S]*En rayon/);
  await click(i, '[data-star="c-heros"]'); await click(i, '[data-f=want]');
  assert.equal(await i.locator('.rd-pin.hot').count(), 1);
  await i.waitForTimeout(400); await shot(i, 'radar-carte'); assert.deepEqual(await wide(i), []);
  await click(i, '[data-ok]'); await i.waitForFunction(() => /confirmé par toi/.test(document.querySelector('[data-card]').innerText));
  await click(i, '[data-out]'); await i.waitForFunction(() => /Épuisé/.test(document.querySelector('.rd-tag').textContent));
  assert.equal(docs.get('teams/t1/spots/n7').out, true);
  assert.equal(docs.get('teams/t1/spots/n7').teams, undefined);
  assert.deepEqual([...y.errors, ...i.errors], []);
});

test('sans position : magasin saisi à la main ; règles absentes : message clair ; hors connexion : invitation à se connecter', async () => {
  const pg = await open('u1', 'Yanis', { geo: false });
  await click(pg, '[data-radar]'); await pg.waitForSelector('[data-report]');
  await click(pg, '[data-report]'); await pg.waitForFunction(() => /Position non partagée/.test(document.querySelector('#rr-shops').innerText));
  await click(pg, '[data-manual]'); await pg.fill('#rr-mn', 'Boutique du coin'); await pg.fill('#rr-mc', 'bron'); await pg.press('#rr-mc', 'Enter');
  await pg.waitForSelector('[data-shop^="m-"].on');
  await click(pg, '[data-tile="s-me06-booster"]'); await click(pg, '[data-send]'); await pg.waitForSelector('.rr-done');
  assert.equal(docs.get('teams/t1/spots/m-boutique-du-coin-bron').shop.lat, 45.73);
  deny = true;
  const no = await open('u2', 'Inès'); await click(no, '[data-radar]');
  await no.waitForFunction(() => /règles de sécurité/.test(document.querySelector('#radar-body').innerText));
  deny = false;
  await click(no, '[data-retry]'); await no.waitForSelector('[data-card]');
  const out = await open('u3', 'X', { signed: false }); await click(out, '[data-radar]'); await out.waitForSelector('[data-signin]');
  assert.deepEqual([...pg.errors, ...no.errors, ...out.errors], []);
});
