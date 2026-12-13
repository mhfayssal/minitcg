// Rentabilité des boosters Pokémon : valeur moyenne des cartes tirées comparée au prix payé.
// Calcul exact à partir des taux de tirage par rareté (estimations publiées par les communautés
// de collectionneurs, sur des milliers d'ouvertures) et des cotes Cardmarket du jour.

// Probabilité par booster de tirer une carte de chaque rareté « chance ».
// dr : double rare, ur : ultra rare, ir : illustration rare, sir : illustration spéciale,
// hr : hyper rare (dorée), ace : ACE SPEC, shiny / shinyUr : chromatiques (Destinées de Paldea).
const DEFAULT = { dr: 1 / 6, ur: 1 / 15, ir: 1 / 13, sir: 1 / 86, hr: 1 / 150, ace: 0, shiny: 0, shinyUr: 0 };
const EARLY = { ...DEFAULT, dr: 1 / 7, sir: 1 / 32, hr: 1 / 54 }; // premières extensions Écarlate et Violet
export const RATES = {
  sv01: EARLY, sv02: EARLY, sv03: EARLY, 'sv03.5': EARLY,
  sv04: { ...DEFAULT, sir: 1 / 59, hr: 1 / 80 },
  'sv04.5': { ...DEFAULT, dr: 0.1325, ur: 0.0728, ir: 0.0858, sir: 0.0149, hr: 0, shiny: 0.2425, shinyUr: 0.0933 },
  sv05: { ...DEFAULT, ace: 1 / 20 }, sv06: { ...DEFAULT, ace: 1 / 20 }, 'sv06.5': { ...DEFAULT, ace: 1 / 20 },
  sv07: { ...DEFAULT, sir: 1 / 100, hr: 1 / 137, ace: 1 / 20 },
  sv08: { ...DEFAULT, sir: 1 / 87, hr: 1 / 189, ace: 1 / 20 },
  'sv08.5': { ...DEFAULT, ur: 0.0746, ir: 0, sir: 0.0222, hr: 0.0056, ace: 0.0468 },
  sv10: { ...DEFAULT, dr: 1 / 5, ur: 1 / 16, ir: 1 / 12, sir: 1 / 94, hr: 1 / 149 },
  me: { ...DEFAULT, dr: 1 / 5, ur: 1 / 12, ir: 1 / 9, sir: 1 / 70 }, // Méga-Évolution
};
export const ratesFor = (setId) => RATES[setId] ?? (/^me/.test(setId) ? RATES.me : DEFAULT);

// Rareté TCGdex → groupe utilisé dans le calcul
export function rarityGroup(r) {
  const x = String(r).toLowerCase();
  if (x === 'common') return 'c';
  if (x === 'uncommon') return 'u';
  if (x === 'rare') return 'r';
  if (x === 'double rare') return 'dr';
  if (x === 'ultra rare' || x === 'mega attack rare') return 'ur';
  if (x === 'illustration rare') return 'ir';
  if (x === 'special illustration rare') return 'sir';
  if (x === 'hyper rare' || x === 'mega hyper rare' || x === 'black white rare') return 'hr';
  if (x === 'ace spec rare') return 'ace';
  if (x === 'shiny rare') return 'shiny';
  if (x === 'shiny ultra rare') return 'shinyUr';
  return null;
}

export const LABELS = {
  c: 'Commune', u: 'Peu commune', r: 'Rare', rev: 'Reverse', dr: 'Double rare', ur: 'Ultra rare',
  ir: 'Illustration rare', sir: 'Illustration spéciale', hr: 'Hyper rare', ace: 'ACE SPEC',
  shiny: 'Chromatique', shinyUr: 'Chromatique ultra rare',
};

const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

// cards : [{ id, name, rarity, normal, holo }] d'une extension (prix en euros)
export function setValue(setId, cards, thresholds = [20, 50]) {
  const rates = ratesFor(setId);
  const groups = {};
  for (const c of cards) {
    const g = rarityGroup(c.rarity);
    if (!g || !(c.normal > 0)) continue;
    (groups[g] ??= []).push(c);
  }
  const avg = (g) => mean((groups[g] ?? []).map((c) => c.normal));
  const has = (g) => (groups[g]?.length ?? 0) > 0;
  // reverse : la version holo des communes, peu communes et rares
  const rev = ['c', 'u', 'r'].flatMap((g) => groups[g] ?? []).map((c) => c.holo || c.normal);
  const avgRev = mean(rev);

  // Trois emplacements « chance » : rare, reverse 1 (ACE SPEC), reverse 2 (illustrations, dorées, chromatiques)
  const slots = [
    { base: 'r', hits: ['dr', 'ur', 'shinyUr'] },
    { base: 'rev', hits: ['ace'] },
    { base: 'rev', hits: ['ir', 'sir', 'hr', 'shiny'] },
  ];
  const odds = {};
  let ev = 4 * avg('c') + 3 * avg('u');
  const pAtLeast = Object.fromEntries(thresholds.map((t) => [t, 1]));
  for (const slot of slots) {
    let rest = 1;
    let v = 0;
    const q = Object.fromEntries(thresholds.map((t) => [t, 0]));
    for (const g of slot.hits) {
      const p = has(g) ? rates[g] ?? 0 : 0;
      if (!p) continue;
      odds[g] = p;
      rest -= p;
      v += p * avg(g);
      for (const t of thresholds) q[t] += p * groups[g].filter((c) => c.normal >= t).length / groups[g].length;
    }
    const baseAvg = slot.base === 'rev' ? avgRev : avg('r');
    v += Math.max(0, rest) * baseAvg;
    const basePool = slot.base === 'rev' ? rev : (groups.r ?? []).map((c) => c.normal);
    for (const t of thresholds) {
      if (basePool.length) q[t] += Math.max(0, rest) * basePool.filter((x) => x >= t).length / basePool.length;
      pAtLeast[t] *= 1 - q[t];
    }
    ev += v;
  }
  for (const t of thresholds) pAtLeast[t] = 1 - pAtLeast[t];

  // Les cartes qui font la valeur : chance par booster de tirer CETTE carte
  const chase = Object.entries(groups)
    .flatMap(([g, list]) => list.map((c) => ({ ...c, g, p: (odds[g] ?? (g === 'r' ? 1 : 0)) / list.length })))
    .filter((c) => c.p > 0 && ['dr', 'ur', 'ir', 'sir', 'hr', 'ace', 'shiny', 'shinyUr'].includes(c.g))
    .sort((a, b) => b.normal - a.normal)
    .slice(0, 5)
    .map((c) => ({ id: c.id, name: c.nameFr || c.name, rarity: LABELS[c.g], price: round(c.normal), oneIn: Math.round(1 / c.p) }));

  const byRarity = ['c', 'u', 'r', 'dr', 'ur', 'ir', 'sir', 'hr', 'ace', 'shiny', 'shinyUr']
    .filter((g) => has(g) && (['c', 'u', 'r'].includes(g) || odds[g]))
    .map((g) => ({ label: LABELS[g], cards: groups[g].length, avg: round(avg(g)), oneIn: ['c', 'u', 'r'].includes(g) ? null : round(1 / odds[g], 0) }));
  byRarity.splice(3, 0, { label: LABELS.rev, cards: rev.length, avg: round(avgRev), oneIn: null });

  return {
    ev: round(ev),
    hit: Object.fromEntries(thresholds.map((t) => [t, round(pAtLeast[t], 4)])),
    chase, byRarity,
    priced: Object.values(groups).reduce((a, l) => a + l.length, 0),
  };
}

// Nombre de boosters dans un produit scellé
export function packsIn(name, type) {
  // « 36 Booster Packs », « Booster Box (18) »… mais pas « 151 Booster » (nom de l'extension)
  const m = String(name).match(/\b(\d{1,2})\s*(?:x\s*)?(?:booster|pack)s?\b/i) ?? String(name).match(/\((\d{1,2})\)/);
  if (m && Number(m[1]) > 1 && Number(m[1]) <= 48) return Number(m[1]);
  return { Booster: 1, Display: 36, ETB: 9, Bundle: 6, Blister: 3 }[type] ?? null;
}
