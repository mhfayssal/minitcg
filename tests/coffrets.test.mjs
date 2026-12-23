import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildCoffrets } from '../scripts/coffrets.mjs';
const list = JSON.parse(await readFile(new URL('../scripts/coffrets.json', import.meta.url)));

test('la liste des coffrets est bien formée', () => {
  assert.equal(new Set(list.map((c) => c.id)).size, list.length);
  for (const c of list) {
    assert.ok(c.n && c.v && c.en && c.price > 0 && c.promo.length, c.id);
    assert.match(c.d, /^\d{4}-\d{2}-\d{2}$/);
    for (const [s, q] of Object.entries(c.packs)) assert.ok(/^(me|sv)\d\d(\.5)?$/.test(s) && q > 0, `${c.id} ${s}`);
  }
});

test('un coffret dont une extension n’est pas calculée est écarté, une promo inconnue reste sans prix', () => {
  const ev = [{ id: 'me04', name: 'Chaos Ascendant', ev: 2.31, formats: { booster: { perPack: 4.71 } } }, { id: 'me03', name: 'Équilibre Parfait', ev: 2.7, formats: { display: { perPack: 4.9 }, etb: { perPack: 6 } } }];
  const base = { n: 'N', v: 'V', d: '2026-01-01', price: 20, promo: [1], en: 'x' };
  const { coffrets, skipped } = buildCoffrets([{ ...base, id: 'a', packs: { me04: 2, me03: 1 } }, { ...base, id: 'b', packs: { sv99: 1 } }], ev, () => null);
  assert.deepEqual(skipped, ['b']);
  assert.deepEqual(coffrets[0].packs.map((p) => p.unit), [4.71, 4.9]);
  assert.equal(coffrets[0].promos[0].price, null);
});
