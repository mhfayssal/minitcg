// Génère public/data/*.json à partir de tcgcsv.com (miroir quotidien des prix TCGplayer)
// + le taux USD→EUR de la BCE. Lancé chaque nuit par GitHub Actions. Node 20+, aucune dépendance.
import { mkdir, writeFile } from 'node:fs/promises';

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
      // Format compact : [id, nom, set, numéro, rareté, {variante: prix USD}]
      cards.push([p.productId, p.name, g.name, number, ext(p, 'Rarity'), prices.get(p.productId) ?? {}]);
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

async function main() {
  await mkdir(OUT, { recursive: true });
  const { results: categories } = await getJson(`${BASE}/categories`);
  const meta = { updated: new Date().toISOString(), usdToEur: await fetchUsdToEur(), games: {} };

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
