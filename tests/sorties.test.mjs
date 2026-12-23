import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pickSorties } from '../scripts/sorties.mjs';
import '../public/alerts.js';
const { releaseAlerts } = globalThis.ClasseurAlerts;
const now = Date.parse('2026-12-23T01:28:00Z');
const tp = (g, n, d) => ({ g, n, d, s: 'tcgplayer' });

test('les vieilles séries datées du jour et les événements sont écartés', () => {
  const old = ['Battle Road', 'Gym Challenge', 'World Hobby Fair', 'Vending Machine cards Series 1 (Blue)', 'CoroCoro', 'Champion Road'].map((n) => tp('pokemon-jp', n, '2026-12-22'));
  const out = pickSorties([...old, tp('pokemon-jp', 'M8: Vraie extension', '2026-12-22'), tp('one-piece', 'OP18: Release Event Cards', '2026-11-13'), tp('gundam', 'Blazing Fist', '2027-01-29'), tp('gundam', 'Trop vieux', '2026-01-01')], now);
  assert.deepEqual(out.map((x) => x.n), ['M8: Vraie extension', 'Blazing Fist']);
});

test('une extension connue des deux sources n’apparaît qu’une fois', () => {
  const out = pickSorties([{ g: 'pokemon', n: 'Poings Fluides', fr: 'Méga-Évolution – Poings Fluides', d: '2027-02-06', s: 'officiel' }, { g: 'pokemon', n: 'X', fr: 'Poings Fluides', d: '2027-02-05', s: 'tcgdex' }], now);
  assert.equal(out.length, 1);
  assert.equal(out[0].s, 'officiel');
});

test('la liste française est bien formée', async () => {
  for (const x of JSON.parse(await readFile(new URL('../scripts/sorties-fr.json', import.meta.url)))) {
    assert.match(x.d, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(x.fr);
  }
});

test('rappel la veille et le jour même, pour les jeux collectionnés', () => {
  const items = [{ g: 'pokemon', n: 'A', d: '2027-02-06' }, { g: 'gundam', n: 'B', d: '2027-02-06' }];
  const cards = [{ source: 'pokemon-fr', list: 'owned' }];
  const at = (d) => releaseAlerts(items, cards, new Date(`${d}T10:00:00`).getTime()).map((a) => [a.name, a.today]);
  assert.deepEqual(at('2027-02-04'), []);
  assert.deepEqual(at('2027-02-05'), [['A', false]]);
  assert.deepEqual(at('2027-02-06'), [['A', true]]);
});
