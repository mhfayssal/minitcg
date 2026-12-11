// Génère public/data/*.json à partir de tcgcsv.com (miroir quotidien des prix TCGplayer)
// + le taux USD→EUR de la BCE. Lancé chaque nuit par GitHub Actions. Node 20+, aucune dépendance.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const OUT = new URL('../public/data/', import.meta.url);
const BASE = 'https://tcgcsv.com/tcgplayer';
const UA = 'tcg-collection-perso/1.0 (+github pages)';
const DELAY_MS = 250; // politesse envers tcgcsv

// Les catégories sont retrouvées par nom : pas besoin de connaître les IDs à l'avance.
export const GAMES = [
  { key: 'pokemon-jp', label: 'Pokémon JP', match: /^pok[eé]mon japan$/i },
  { key: 'gundam', label: 'Gundam Card Game', match: /gundam/i },
  { key: 'dbs-fw', label: 'Dragon Ball Super Fusion World', match: /dragon ball super.*fusion/i },
  { key: 'dbs-masters', label: 'Dragon Ball Super Masters', match: /^dragon ball super(?!.*fusion)/i },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA } });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return await res.json();
    } catch (e) {
      if (i >= tries) throw e;
      await sleep(1000 * i);
    }
  }
}

const ext = (p, name) => p.extendedData?.find((e) => e.name === name)?.value ?? '';

export function buildGame(groups, productsByGroup, pricesByGroup) {
  const cards = [];
  for (const g of groups) {
    const prices = new Map();
    for (const pr of pricesByGroup.get(g.groupId) ?? []) {
      const v = pr.marketPrice ?? pr.midPrice ?? pr.lowPrice;
      if (typeof v !== 'number') continue;
      const m = prices.get(pr.productId) ?? {};
      m[pr.subTypeName || 'Normal'] = Math.round(v * 100) / 100;
      prices.set(pr.productId, m);
    }
    for (const p of productsByGroup.get(g.groupId) ?? []) {
      const number = ext(p, 'Number');
      if (!number) continue; // on garde les cartes, pas le scellé (boosters, displays…)
      // Format compact : [id, nom, set, numéro, rareté, {variante: prix USD}, nom FR, image, code du set]
      cards.push([p.productId, p.name, g.name, number, ext(p, 'Rarity'), prices.get(p.productId) ?? {}, '', '', (g.abbreviation ?? '').toUpperCase()]);
    }
  }
  return cards;
}

async function fetchUsdToEur() {
  try {
    const res = await fetch('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml');
    const xml = await res.text();
    const m = xml.match(/currency=['"]USD['"]\s+rate=['"]([\d.]+)['"]/);
    if (m) return Math.round((1 / Number(m[1])) * 10000) / 10000;
  } catch {}
  return 0.92; // valeur de secours
}

// ---------- Catalogue Pokémon FR / EN depuis TCGdex ----------
const TCGDEX = 'https://api.tcgdex.net/v2';
export const baseName = (n) => String(n ?? '').replace(/\s*[-–(\[].*$/, '').trim().toLowerCase();

// Format compact identique aux index TCGplayer : [id, nom, set, numéro, rareté, prix, autres noms, image]
export function buildTcgdex(cards, sets) {
  const byId = new Map(sets.map((s) => [s.id, s]));
  return cards.map((c) => {
    const setId = c.id.slice(0, c.id.lastIndexOf('-'));
    const set = byId.get(setId);
    const official = set?.cardCount?.official;
    const number = official && /^\d+$/.test(c.localId) ? `${c.localId}/${String(official).padStart(3, '0')}` : c.localId;
    return [c.id, c.name, set?.name ?? setId, number, '', {}, '', c.image ?? '', (set?.abbr ?? '').toUpperCase()];
  });
}

async function buildPokemonCatalogs(meta) {
  const names = {};
  for (const lang of ['fr', 'en']) {
    try {
      const [cards, sets] = await Promise.all([getJson(`${TCGDEX}/${lang}/cards`), getJson(`${TCGDEX}/${lang}/sets`)]);
      // code imprimé sur les cartes (MEW, PAR…), seulement dans la fiche détaillée du set
      for (let i = 0; i < sets.length; i += 8) {
        await Promise.all(sets.slice(i, i + 8).map(async (st) => {
          try { const full = await getJson(`${TCGDEX}/${lang}/sets/${encodeURIComponent(st.id)}`, 1); st.abbr = full.abbreviation?.official ?? ''; } catch {}
        }));
      }
      const rows = buildTcgdex(cards, sets);
      names[lang] = new Map(cards.map((c) => [c.id, c.name]));
      // chaque carte est aussi trouvable par son nom dans l'autre langue (Dracaufeu ↔ Charizard)
      await writeFile(new URL(`pokemon-${lang}.json`, OUT), JSON.stringify({ currency: 'EUR', cards: rows }));
      meta.games[`pokemon-${lang}`] = { label: `Pokémon ${lang.toUpperCase()}`, cards: rows.length };
      console.log(`✔ Pokémon ${lang.toUpperCase()} (TCGdex) : ${sets.length} sets, ${rows.length} cartes`);
    } catch (e) {
      console.warn(`⚠ TCGdex ${lang} indisponible : ${e.message}`);
    }
  }
  // dictionnaire nom anglais → nom français, pour chercher les cartes JP/EN avec les noms FR
  const enToFr = new Map();
  if (names.fr && names.en) {
    for (const [id, en] of names.en) {
      const fr = names.fr.get(id);
      if (fr && fr !== en) enToFr.set(baseName(en), baseName(fr));
    }
  }
  return enToFr;
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const meta = { updated: new Date().toISOString(), usdToEur: await fetchUsdToEur(), games: {} };
  const enToFr = await buildPokemonCatalogs(meta);
  if (enToFr.size) {
    for (const lang of ['en']) {
      // ajoute le nom FR aux cartes EN pour la recherche
      const file = new URL(`pokemon-${lang}.json`, OUT);
      try {
        const data = JSON.parse(await readFile(file, 'utf8'));
        for (const r of data.cards) r[6] = enToFr.get(baseName(r[1])) ?? '';
        await writeFile(file, JSON.stringify(data));
      } catch {}
    }
  }
  const { results: categories } = await getJson(`${BASE}/categories`);

  for (const game of GAMES) {
    const cat = categories.find((c) => game.match.test(c.name) || game.match.test(c.displayName ?? ''));
    if (!cat) {
      console.warn(`⚠ Catégorie introuvable pour ${game.label}, ignorée`);
      continue;
    }
    const { results: groups } = await getJson(`${BASE}/${cat.categoryId}/groups`);
    const productsByGroup = new Map();
    const pricesByGroup = new Map();
    for (const g of groups) {
      const [prod, price] = await Promise.all([
        getJson(`${BASE}/${cat.categoryId}/${g.groupId}/products`),
        getJson(`${BASE}/${cat.categoryId}/${g.groupId}/prices`),
      ]);
      productsByGroup.set(g.groupId, prod.results ?? []);
      pricesByGroup.set(g.groupId, price.results ?? []);
      await sleep(DELAY_MS);
    }
    const cards = buildGame(groups, productsByGroup, pricesByGroup);
    if (game.key === 'pokemon-jp') for (const r of cards) r[6] = enToFr.get(baseName(r[1])) ?? '';
    await writeFile(new URL(`${game.key}.json`, OUT), JSON.stringify({ currency: 'USD', cards }));
    meta.games[game.key] = { label: game.label, categoryId: cat.categoryId, cards: cards.length };
    console.log(`✔ ${game.label} (cat ${cat.categoryId}) : ${groups.length} sets, ${cards.length} cartes`);
  }
  await writeFile(new URL('meta.json', OUT), JSON.stringify(meta, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
