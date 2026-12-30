// Rareté d'une carte Pokémon : symbole imprimé, explication simple, chance de la tirer.
// Français et anglais : des symboles (●, ◆, ★), en couleur depuis 2023. Japonais et chinois : des lettres (AR, SAR…).
// Dans le doute, pas de symbole : seulement le nom de la rareté.
const GOLD = 'gold', SILVER = 'silver', BLACK = 'black';
// tier : 0 courante, 1 rare, 2 belle carte, 3 parmi les plus dures à trouver
const R = {
  c: { label: 'Commune', tier: 0, west: ['●', BLACK], asia: 'C', text: 'Le rond : la plus courante, il y en a plusieurs dans chaque booster.' },
  u: { label: 'Peu commune', tier: 0, west: ['◆', BLACK], asia: 'U', text: 'Le losange : un cran au-dessus de la commune, mais facile à trouver.' },
  r: { label: 'Rare', tier: 1, west: ['★', BLACK], asia: 'R', text: 'Malgré son nom, elle est facile à trouver : il y en a une dans presque chaque booster.' },
  dr: { label: 'Double rare', tier: 2, west: ['★★', BLACK], asia: 'RR', text: 'La version de base des Pokémon-ex.' },
  ir: { label: 'Illustration rare', tier: 2, west: ['★', GOLD], asia: 'AR', text: 'Un Pokémon dessiné sur toute la carte.' },
  ur: { label: 'Ultra rare', tier: 2, west: ['★★', SILVER], asia: 'SR', text: 'Une version pleine carte, en relief.' },
  sir: { label: 'Illustration spéciale rare', tier: 3, west: ['★★', GOLD], asia: 'SAR', text: 'Une grande illustration, parmi les cartes les plus dures à trouver.' },
  hr: { label: 'Hyper rare', tier: 3, west: ['★★★', GOLD], asia: 'UR', text: 'La version dorée, très difficile à tirer.' },
  mhr: { label: 'Méga hyper rare', tier: 3, text: 'La version dorée des extensions Méga-Évolution, très difficile à tirer.' },
  bwr: { label: 'Rare noir et blanc', tier: 3, text: 'Une carte tout en noir ou tout en blanc, très difficile à tirer.' },
  mar: { label: 'Méga attaque rare', tier: 2, text: 'Un Méga-Pokémon en pleine attaque.' },
  ace: { label: 'ACE SPEC', tier: 2, text: 'Une carte très puissante : une seule autorisée par deck.' },
  shiny: { label: 'Chromatique', tier: 2, text: 'Le Pokémon dans ses couleurs rares.' },
  shinyUr: { label: 'Chromatique ultra rare', tier: 3, text: 'Un Pokémon-ex dans ses couleurs rares.' },
  pika: { label: 'Pikachu holo', tier: 1, text: 'Un Pikachu garanti dans chaque booster des 30 ans.' },
  cc: { label: 'Classic Collection', tier: 2, text: 'La réédition d’une carte marquante.' },
  fur: { label: 'Futuriste rare', tier: 3, text: 'Parmi les cartes les plus dures à trouver de l’extension des 30 ans.' },
};
// anglais (catalogue) et français (fiche TCGdex)
const NAMES = [
  ['c', /^(common|commune)$/], ['u', /^(uncommon|peu commune)$/], ['r', /^(rare|holo rare|rare holo)$/],
  ['dr', /^(double rare|double-rare)$/], ['sir', /^(special (illustration|art) rare|illustration sp[ée]ciale( rare)?)$/],
  ['ir', /^(illustration rare|art rare)$/], ['mhr', /^(mega|m[ée]ga)[ -](hyper|ultra) rare$/], ['mar', /^(mega attack rare|m[ée]ga[ -]attaque rare)$/],
  ['bwr', /^(black white rare|rare noir (et )?blanc)$/], ['ace', /^(ace spec rare|ace rare|high-tech rare)$/],
  ['shinyUr', /^(shiny ultra rare|shiny secret rare|chromatique ultra rare)$/], ['shiny', /^(shiny rare|chromatique( rare)?)$/],
  ['pika', /^pikachu rare$/], ['cc', /^classic collection$/], ['fur', /^futuristic rare$/],
];
export function rarityKey(name, asia = false) {
  const n = String(name ?? '').trim().toLowerCase();
  // « Ultra Rare » ne désigne pas la même carte : pleine carte en français, dorée au Japon
  if (n === 'super rare') return asia ? 'ur' : null;
  if (n === 'ultra rare') return asia ? 'hr' : 'ur';
  if (n === 'hyper rare') return 'hr';
  return NAMES.find(([, re]) => re.test(n))?.[0] ?? null;
}

// { rarity, asia, modern, reverse } → ce qu'il faut afficher, ou null si la rareté est inconnue
export function rarityInfo({ rarity, asia = false, modern = true, reverse = false }) {
  const key = rarityKey(rarity, asia);
  if (!key) return null;
  const r = R[key];
  // avant 2023, les symboles étaient tous noirs et les raretés au-dessus de l'étoile n'avaient pas le leur
  const sym = asia ? (r.asia && !(key === 'hr' && /hyper/i.test(rarity)) ? [r.asia, BLACK] : null)
    : modern || ['c', 'u', 'r'].includes(key) ? r.west ?? null : null;
  return {
    key, tier: r.tier, sym: sym?.[0] ?? '', color: sym?.[1] ?? '',
    label: reverse ? `${r.label}, en version reverse` : r.label,
    text: reverse && r.tier < 2 ? 'Tout brille sauf le dessin, mais le symbole en bas ne change pas : la rareté reste la même.'
      : asia && r.tier < 2 ? ({ c: 'La plus courante.', u: 'Un cran au-dessus de la commune, mais facile à trouver.', r: 'Malgré son nom, elle est facile à trouver.' }[key] ?? r.text)
        : r.text,
  };
}

// « 104/103 » : numéro au-dessus du total, la carte ne figure pas dans la liste officielle
export function secretOf(number) {
  const m = String(number ?? '').match(/^\s*(\d{1,3})\s*\/\s*(\d{2,3})\s*$/);
  return m && Number(m[1]) > Number(m[2]) ? [Number(m[1]), Number(m[2])] : null;
}

// Libellés de « Ça vaut le coup ? » (scripts/rentabilite.mjs) pour retrouver le taux de tirage
const RATE_LABEL = {
  west: { dr: 'Double rare', ur: 'Ultra rare', mar: 'Ultra rare', ir: 'Illustration rare', sir: 'Illustration spéciale', hr: 'Hyper rare', mhr: 'Hyper rare', bwr: 'Hyper rare', ace: 'ACE SPEC', shiny: 'Chromatique', shinyUr: 'Chromatique ultra rare', cc: 'Classic Collection', fur: 'Futuriste rare' },
  asia: { dr: 'Double rare', ir: 'Art rare', ur: 'Super rare', sir: 'Special art rare', hr: 'Ultra rare (dorée)', mhr: 'Mega ultra rare' },
};
export const rateLabel = (key, asia) => RATE_LABEL[asia ? 'asia' : 'west'][key] ?? null;
// un booster sur combien contient une carte de cette rareté ; null si on ne sait pas
export function oneInOf(evSet, key, asia) {
  const label = rateLabel(key, asia);
  const n = label && evSet?.byRarity?.find((x) => x.label === label)?.oneIn;
  return n > 1 ? n : null;
}

// Rareté et cote, en une phrase. booster : prix d'un booster de l'extension, s'il est connu
export function verdictOf(tier, value, booster) {
  if (!(value > 0)) return '';
  const pack = booster ?? 5;
  if (tier >= 2 && value >= 20) return 'Rare et chère : range-la dans une pochette rigide.';
  if (tier === 3 && value < pack) return `Difficile à tirer, mais peu demandée : elle vaut moins ${booster ? 'que le booster' : 'qu’un booster'}.`;
  if (tier === 2 && value < 1) return 'Belle carte, mais facile à acheter à l’unité.';
  if (tier < 2 && value >= pack) return 'Pas rare sur le papier, mais recherchée : regarde sa cote avant de l’échanger.';
  if (tier === 0 && value < 1) return 'Très courante : garde-la pour compléter ton classeur.';
  return '';
}

// Tous les symboles, pour l'aide
export const LEGEND = ['c', 'u', 'r', 'dr', 'ir', 'ur', 'sir', 'hr'].map((k) => ({ sym: R[k].west[0], color: R[k].west[1], label: R[k].label, asia: R[k].asia }));
