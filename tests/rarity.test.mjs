// Rareté : symboles, taux de tirage, phrases
import test from 'node:test';
import assert from 'node:assert/strict';
import { rarityKey, rarityInfo, secretOf, oneInOf, rateLabel, verdictOf } from '../public/rarity.js';
import { LABELS, BOX_MODELS, rarityGroup } from '../scripts/rentabilite.mjs';

test('anglais et français donnent la même rareté ; « Ultra Rare » dépend du pays', () => {
  for (const [en, fr] of [['Common', 'Commune'], ['Uncommon', 'Peu Commune'], ['Illustration rare', 'Illustration rare'], ['Special illustration rare', 'Illustration spéciale rare'], ['ACE SPEC Rare', 'HIGH-TECH rare'], ['Shiny Ultra Rare', 'Chromatique ultra rare']]) assert.equal(rarityKey(en), rarityKey(fr), en);
  assert.equal(rarityKey('Ultra Rare'), 'ur');
  assert.equal(rarityKey('Ultra Rare', true), 'hr');
  assert.equal(rarityKey('Super Rare', true), 'ur');
  assert.equal(rarityKey('None'), null);
  assert.equal(rarityInfo({ rarity: 'Promo' }), null);
});
test('symboles : en couleur depuis 2023, lettres en Asie, rien dans le doute', () => {
  const s = (o) => { const i = rarityInfo(o); return [i.sym, i.color]; };
  assert.deepEqual(s({ rarity: 'Special illustration rare' }), ['★★', 'gold']);
  assert.deepEqual(s({ rarity: 'Ultra Rare' }), ['★★', 'silver']);
  assert.deepEqual(s({ rarity: 'Art Rare', asia: true }), ['AR', 'black']);
  assert.deepEqual(s({ rarity: 'Rare', modern: false }), ['★', 'black']);
  assert.deepEqual(s({ rarity: 'Ultra Rare', modern: false }), ['', '']);
  assert.deepEqual(s({ rarity: 'Mega Hyper Rare' }), ['', '']);
  assert.match(rarityInfo({ rarity: 'Common', reverse: true }).text, /sauf le dessin/);
});
test('les libellés des taux sont ceux de « Ça vaut le coup ? »', () => {
  const west = new Set(Object.values(LABELS)), jp = new Set(BOX_MODELS['pokemon-jp'].groups.map((g) => g.label));
  for (const k of ['dr', 'ur', 'mar', 'ir', 'sir', 'hr', 'mhr', 'bwr', 'ace', 'shiny', 'shinyUr', 'cc', 'fur']) assert.ok(west.has(rateLabel(k, false)), k);
  for (const k of ['dr', 'ir', 'ur', 'sir', 'hr', 'mhr']) assert.ok(jp.has(rateLabel(k, true)), k);
  // même classement que le calcul de rentabilité
  for (const n of ['Double rare', 'Ultra Rare', 'Mega Attack Rare', 'Illustration rare', 'Special illustration rare', 'Hyper rare', 'Mega Hyper Rare', 'Black White Rare', 'ACE SPEC Rare', 'Shiny rare', 'Shiny Ultra Rare', 'Classic Collection', 'Futuristic Rare']) assert.equal(rateLabel(rarityKey(n), false), LABELS[rarityGroup(n)], n);
  const set = { byRarity: [{ label: 'Illustration spéciale', oneIn: 70 }, { label: 'Commune', oneIn: null }] };
  assert.equal(oneInOf(set, 'sir', false), 70);
  assert.equal(oneInOf(set, 'c', false), null);
  assert.equal(oneInOf(null, 'sir', false), null);
});
test('cartes secrètes et verdicts', () => {
  assert.deepEqual(secretOf('104/103'), [104, 103]);
  assert.equal(secretOf('025/165'), null);
  assert.equal(secretOf('FIG'), null);
  assert.match(verdictOf(3, 84, 5), /Rare et chère/);
  assert.match(verdictOf(3, 3, 5), /moins que le booster/);
  assert.match(verdictOf(0, 12, 5), /recherchée/);
  assert.match(verdictOf(0, 0.1), /Très courante/);
  assert.equal(verdictOf(2, 8, 5), '');
  assert.equal(verdictOf(3, 0, 5), '');
});

test('nom français des cartes japonaises, anglais conservé dans le doute', async () => {
  const { frenchName } = await import('../public/dex.js');
  const dex = { species: [{ en: 'Exeggutor', fr: 'Noadkoko' }, { en: 'Charizard', fr: 'Dracaufeu' }, { en: 'Garchomp', fr: 'Carchacrok' }, { en: 'Porygon-Z', fr: 'Porygon-Z' }] };
  const f = (n) => frenchName(dex, n);
  assert.equal(f('Alolan Exeggutor - 104/103'), 'Noadkoko d’Alola');
  assert.equal(f('Mega Charizard X ex - 110/080'), 'Méga-Dracaufeu X-ex');
  assert.equal(f('Charizard VMAX (Secret)'), 'Dracaufeu VMAX');
  assert.equal(f('Porygon-Z'), 'Porygon-Z');
  assert.equal(f("Cynthia's Garchomp ex"), null);
  assert.equal(f('Rare Candy'), null);
});
