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
// Composition d'un booster : nombre de communes et peu communes, puis les emplacements « chance »
// (base : ce qu'on tire quand ce n'est pas une carte chance ; hits : les raretés possibles).
const SV_PACK = { c: 4, u: 3, slots: [
  { base: 'r', hits: ['dr', 'ur', 'shinyUr'] },
  { base: 'rev', hits: ['ace'] },
  { base: 'rev', hits: ['ir', 'sir', 'hr', 'shiny'] },
] };
// 30 ans (30th Celebration) : 5 cartes, dont un Pikachu holo garanti. Taux comptés par TCGplayer sur plus de 3 000 boosters.
RATES['30th'] = { dr: 1 / 5, ir: 1 / 5, cc: 1 / 10, sir: 1 / 21, fur: 1 / 120 };
const PACKS = {
  '30th': { c: 2, u: 0, slots: [
    { base: 'c', hits: ['ir', 'cc', 'sir', 'fur'] },
    { base: 'r', hits: ['dr'] },
    { base: 'pika', hits: [] },
  ] },
};
export const packFor = (setId) => PACKS[setId] ?? SV_PACK;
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
  if (x === 'pikachu rare') return 'pika';
  if (x === 'futuristic rare') return 'fur';
  if (x === 'classic collection') return 'cc';
  return null;
}

export const LABELS = {
  c: 'Commune', u: 'Peu commune', r: 'Rare', rev: 'Reverse', dr: 'Double rare', ur: 'Ultra rare',
  ir: 'Illustration rare', sir: 'Illustration spéciale', hr: 'Hyper rare', ace: 'ACE SPEC',
  shiny: 'Chromatique', shinyUr: 'Chromatique ultra rare',
  pika: 'Pikachu holo', cc: 'Classic Collection', fur: 'Futuriste rare',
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
  const pack = packFor(setId);
  const { slots } = pack;
  const odds = {};
  let ev = pack.c * avg('c') + pack.u * avg('u');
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
    const baseAvg = slot.base === 'rev' ? avgRev : avg(slot.base);
    v += Math.max(0, rest) * baseAvg;
    const basePool = slot.base === 'rev' ? rev : (groups[slot.base] ?? []).map((c) => c.normal);
    for (const t of thresholds) {
      if (basePool.length) q[t] += Math.max(0, rest) * basePool.filter((x) => x >= t).length / basePool.length;
      pAtLeast[t] *= 1 - q[t];
    }
    ev += v;
  }
  for (const t of thresholds) pAtLeast[t] = 1 - pAtLeast[t];

  // Les cartes qui font la valeur : chance par booster de tirer CETTE carte
  const chase = Object.entries(groups)
    .flatMap(([g, list]) => list.map((c) => ({ ...c, g, p: (odds[g] ?? (g === 'pika' ? 1 : 0)) / list.length })))
    .filter((c) => c.p > 0 && ['dr', 'ur', 'ir', 'sir', 'hr', 'ace', 'shiny', 'shinyUr', 'pika', 'cc', 'fur'].includes(c.g))
    .sort((a, b) => b.normal - a.normal)
    .slice(0, 5)
    .map((c) => ({ id: c.id, name: c.nameFr || c.name, rarity: LABELS[c.g], price: round(c.normal), oneIn: Math.round(1 / c.p) }));

  const always = ['c', 'u', 'r', 'pika'];
  const byRarity = ['c', 'u', 'r', 'pika', 'dr', 'ur', 'ir', 'cc', 'sir', 'hr', 'fur', 'ace', 'shiny', 'shinyUr']
    .filter((g) => has(g) && (always.includes(g) || odds[g]))
    .map((g) => ({ label: LABELS[g], cards: groups[g].length, avg: round(avg(g)), oneIn: always.includes(g) ? null : round(1 / odds[g], 0) }));
  if (slots.some((x) => x.base === 'rev')) byRarity.splice(3, 0, { label: LABELS.rev, cards: rev.length, avg: round(avgRev), oneIn: null });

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

// ---------- Autres jeux (cotes TCGplayer) : moyennes par display ----------
// Les éditeurs ne publient pas les taux. Ce sont les moyennes relevées par les communautés sur des
// ouvertures de displays : un ordre de grandeur, d'où l'étiquette « estimation grossière » dans l'appli.
// Chaque groupe : nombre moyen de cartes par display, et la règle qui range une carte dedans (la première qui convient).
const has = (re) => (c) => re.test(c.name);
const rar = (...r) => (c) => r.includes(c.rarity);
export const BOX_MODELS = {
  'one-piece': { packs: 24, groups: [
    { key: 'manga', label: 'Manga rare', perBox: 0.04, test: has(/\(Manga\)/i) },
    { key: 'sp', label: 'SP', perBox: 0.17, test: has(/\(SP\)/) },
    { key: 'tr', label: 'Treasure rare', perBox: 0.08, test: rar('TR') },
    { key: 'super', label: 'Super alt art / dorée', perBox: 0.08, test: has(/super (leader )?alternate art|\(gold\)|red super/i) },
    { key: 'secaa', label: 'Secrète alt art', perBox: 0.1, test: (c) => c.rarity === 'SEC' && /\((Alternate Art|Parallel)\)/i.test(c.name) },
    { key: 'sec', label: 'Secrète', perBox: 0.6, test: rar('SEC') },
    { key: 'aa', label: 'Alt art', perBox: 1.5, test: has(/\((Alternate Art|Parallel|Full Art)\)/i) },
    { key: 'sr', label: 'Super rare', perBox: 5, test: rar('SR') },
    { key: 'l', label: 'Leader', perBox: 4, test: rar('L') },
    { key: 'r', label: 'Rare', perBox: 20, test: rar('R') },
    { key: 'uc', label: 'Peu commune', perBox: 72, test: rar('UC') },
    { key: 'c', label: 'Commune', perBox: 168, test: rar('C') },
  ] },
  gundam: { packs: 24, groups: [
    { key: 'lrpp', label: 'LR++', perBox: 0.08, test: rar('LR++') },
    { key: 'sp', label: 'SP', perBox: 0.17, test: has(/\(SP\)/) },
    { key: 'link', label: 'Link rare', perBox: 4, test: has(/\(Link Rare\)/i) },
    { key: 'plus', label: 'Alt art (+)', perBox: 2, test: (c) => /\+$/.test(c.rarity) },
    { key: 'lr', label: 'Legend rare', perBox: 7, test: rar('Legend Rare') },
    { key: 'r', label: 'Rare', perBox: 48, test: rar('Rare') },
    { key: 'u', label: 'Peu commune', perBox: 72, test: rar('Uncommon') },
    { key: 'c', label: 'Commune', perBox: 168, test: rar('Common') },
  ] },
  'dbs-fw': { packs: 24, groups: [
    { key: 'god', label: 'Super alt art / dorée', perBox: 0.08, test: has(/super alternate art|\(gold\)/i) },
    { key: 'scr', label: 'Secrète', perBox: 0.8, test: rar('SCR') },
    { key: 'aa', label: 'Alt art', perBox: 2, test: has(/\(Alternate Art\)/i) },
    { key: 'sr', label: 'Super rare', perBox: 6, test: rar('SR') },
    { key: 'l', label: 'Leader', perBox: 2, test: rar('L') },
    { key: 'r', label: 'Rare', perBox: 24, test: rar('R') },
    { key: 'uc', label: 'Peu commune', perBox: 72, test: rar('UC') },
    { key: 'c', label: 'Commune', perBox: 168, test: rar('C') },
  ] },
  'pokemon-jp': { packs: 30, groups: [
    { key: 'mur', label: 'Mega ultra rare', perBox: 0.05, test: rar('Mega Ultra Rare', 'Mega Hyper Rare') },
    { key: 'ur', label: 'Ultra rare (dorée)', perBox: 0.15, test: rar('Ultra Rare', 'Hyper Rare') },
    { key: 'sar', label: 'Special art rare', perBox: 1, test: rar('Special Art Rare') },
    { key: 'sr', label: 'Super rare', perBox: 1, test: rar('Super Rare') },
    { key: 'ar', label: 'Art rare', perBox: 2, test: rar('Art Rare') },
    { key: 'mirror', label: 'Reverse (mirror)', perBox: 30, test: has(/\((Mirror|.*Ball Pattern)/i) },
    { key: 'rr', label: 'Double rare', perBox: 5, test: rar('Double Rare') },
    { key: 'r', label: 'Rare', perBox: 24, test: rar('Rare') },
    { key: 'u', label: 'Peu commune', perBox: 24, test: rar('Uncommon') },
    { key: 'c', label: 'Commune', perBox: 90, test: rar('Common') },
  ] },
};

const NOT_IN_PACKS = /serial|numbered|prize|championship|judge|winner|finalist|top \d|pre-?release|release event|store|treasure cup|regional|stamped|promo|event|tournament|celebration|anniversary|pirate foil|jolly roger|textured|reprint|1 of \d|bonus pack/i;

// cards : [{ id, name, rarity, price }] d'un set (prix en euros)
export function boxValue(game, cards, thresholds = [20, 50]) {
  const model = BOX_MODELS[game];
  const pools = new Map(model.groups.map((g) => [g.key, []]));
  for (const c of cards) {
    // cartes qui ne sortent pas des boosters (tournois, juges, numérotées, tampons…) ou prix aberrants
    if (!(c.price > 0) || c.price > 2500 || NOT_IN_PACKS.test(c.name)) continue;
    const g = model.groups.find((x) => x.test(c));
    if (g) pools.get(g.key).push(c);
  }
  let box = 0;
  const per = Object.fromEntries(thresholds.map((t) => [t, 0]));
  const chase = [];
  const byRarity = [];
  for (const g of model.groups) {
    const list = pools.get(g.key);
    if (!list.length) continue;
    const avg = mean(list.map((c) => c.price));
    box += g.perBox * avg;
    for (const t of thresholds) per[t] += g.perBox * list.filter((c) => c.price >= t).length / list.length;
    // une carte précise : g.perBox / taille du groupe par display
    for (const c of list) chase.push({ ...c, label: g.label, oneIn: Math.round(model.packs / (g.perBox / list.length)) });
    byRarity.push({ label: g.label, cards: list.length, avg: round(avg), oneIn: g.perBox >= model.packs ? null : Math.max(1, Math.round(model.packs / g.perBox)) });
  }
  byRarity.reverse();
  return {
    ev: round(box / model.packs),
    // chance d'au moins une carte au-dessus du seuil dans un booster (loi de Poisson)
    hit: Object.fromEntries(thresholds.map((t) => [t, round(1 - Math.exp(-per[t] / model.packs), 4)])),
    chase: chase.sort((a, b) => b.price - a.price).slice(0, 5).map((c) => ({ id: c.id, name: c.name, rarity: c.label, price: round(c.price), oneIn: c.oneIn })),
    byRarity,
    priced: [...pools.values()].reduce((a, l) => a + l.length, 0),
    packs: model.packs,
    rough: true,
  };
}

// Format d'un produit scellé TCGplayer d'après son nom
export function tpFormatOf(name) {
  const n = String(name);
  if (/\b(case|bundle|sleeved|blister|tin|collection|gift|premium|starter|deck|double pack|tournament|half|mini|set)\b/i.test(n)) return null;
  if (/booster box|booster display|\bdisplay\b/i.test(n)) return 'display';
  if (/booster pack$|booster$/i.test(n.trim())) return 'booster';
  return null;
}
