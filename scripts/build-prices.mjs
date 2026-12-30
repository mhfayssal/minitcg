// Génère public/data/*.json à partir de tcgcsv.com (miroir quotidien des prix TCGplayer)
// + le taux USD→EUR de la BCE. Lancé chaque nuit par GitHub Actions. Node 20+, aucune dépendance.
import { csSources, isOldJp } from '../public/cs.js';
import { mkdir, readFile, readdir, writeFile, mkdtemp } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { setValue, packsIn, boxValue, tpFormatOf, BOX_MODELS } from './rentabilite.mjs';
import { packOf, buildCovers } from './covers.mjs';
import { pickSorties } from './sorties.mjs';
import { buildCoffrets } from './coffrets.mjs';
import { tmpdir } from 'node:os';

const OUT = new URL('../public/data/', import.meta.url);
const BASE = 'https://tcgcsv.com/tcgplayer';
const UA = 'tcg-collection-perso/1.0 (+github pages)';
const DELAY_MS = 250; // politesse envers tcgcsv
// Dates de sortie des extensions (onglet « Sorties ») : remplies pendant le build
const SORTIES = [];

// Les catégories sont retrouvées par nom : pas besoin de connaître les IDs à l'avance.
export const GAMES = [
  { key: 'pokemon-jp', label: 'Pokémon JP', match: /^pok[eé]mon japan$/i },
  { key: 'gundam', label: 'Gundam Card Game', match: /gundam/i },
  { key: 'dbs-fw', label: 'Dragon Ball Super Fusion World', match: /dragon ball super.*fusion/i },
  { key: 'dbs-masters', label: 'Dragon Ball Super Masters', match: /^dragon ball super(?!.*fusion)/i },
  { key: 'one-piece', label: 'One Piece Card Game', match: /^one piece card game$/i },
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

export function buildGame(groups, productsByGroup, pricesByGroup, sealed = null) {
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
      if (!number) { // scellé : boosters, displays, coffrets… (à part, seulement s'il a un prix)
        const pr = prices.get(p.productId);
        if (sealed && pr && isSealedName(p.name)) sealed.push({ id: p.productId, name: p.name, set: g.name, prices: pr });
        continue;
      }
      // Format compact : [id, nom, set, numéro, rareté, {variante: prix USD}, nom FR, image, code du set]
      cards.push([p.productId, p.name, g.name, number, ext(p, 'Rarity'), prices.get(p.productId) ?? {}, '', '', (g.abbreviation ?? '').toUpperCase()]);
    }
  }
  return cards;
}

// Ce qui n'est pas du scellé : accessoires, codes en ligne, cartes jumbo…
const NOT_SEALED = /sleeve|binder|portfolio|playmat|deck ?box|album|toploader|dice|coin|figure|plush|pin\b|code card|online code|jumbo|oversize|storage|accessor|card case|stamp|poster|art print/i;
export const isSealedName = (n) => !NOT_SEALED.test(n);

// Type de produit, pour l'affichage et le filtre
export function sealedType(name, category = '') {
  const t = `${name} ${category}`;
  if (/elite trainer|\betb\b/i.test(t)) return 'ETB';
  if (/display|booster box|\bbox\b.*booster|booster.*\bbox\b|36 packs?|30 packs?|24 packs?/i.test(t)) return 'Display';
  if (/blister/i.test(t)) return 'Blister';
  if (/tin\b|tins\b|pokéball tin/i.test(t)) return 'Tin';
  if (/bundle|booster bundle/i.test(t)) return 'Bundle';
  if (/starter|theme deck|deck\b|trial|battle/i.test(t)) return 'Deck';
  if (/booster|pack\b/i.test(t)) return 'Booster';
  if (/collection|coffret|box|premium|gift|case/i.test(t)) return 'Coffret';
  return 'Scellé';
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
// couvertures des extensions, remplies au fil du build puis analysées à la fin (scripts/covers.mjs)
const coverEntries = [];
const cnSetList = [];
// extension CN → extensions JP de ses cartes (via les identifiants TCGplayer de TCGdex), pour reprendre la couverture JP
const cnJpVotes = new Map();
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

// ---------- Cotes Cardmarket (EUR) pour Pokémon FR / EN ----------
// Cardmarket publie chaque jour un fichier public avec les prix de tous les produits Pokémon.
// La base open source de TCGdex donne, pour chaque carte, son identifiant Cardmarket : on croise les deux.
const CM_GUIDE = 'https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json';
const TCGDEX_REPO = 'https://github.com/tcgdex/cards-database.git';
const CM_SINGLES = 'https://downloads.s3.cardmarket.com/productCatalog/productList/products_singles_6.json';
const CM_SEALED = 'https://downloads.s3.cardmarket.com/productCatalog/productList/products_nonsingles_6.json';

// Extrait l'identifiant Cardmarket d'un fichier de carte TCGdex (TypeScript, lu comme du texte).
// Priorité au thirdParty de la carte, sinon à la première variante (la version normale).
export function cardmarketIdOf(src) {
  const top = src.match(/^\tthirdParty:\s*\{([\s\S]*?)^\t\}/m);
  const m = (top?.[1] ?? src).match(/cardmarket:\s*(\d+)/);
  return m ? Number(m[1]) : null;
}

async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

// carte TCGdex (ex. « sv03.5-001 ») → identifiant produit Cardmarket
// Nom traduit dans le bloc « name: { en: "…", fr: "…" } » (les apostrophes sont gardées)
function nameIn(src, lang) {
  const block = src.match(/^\tname:\s*\{([\s\S]*?)^\t\}/m)?.[1] ?? '';
  const m = block.match(new RegExp(`(?:^|[\\s{,])['"]?${lang}['"]?:\\s*(["'\`])((?:\\\\.|(?!\\1).)*)\\1`));
  return m ? m[2].replace(/\\(.)/g, '$1') : '';
}

export async function tcgdexToCardmarket(dataDir) {
  const map = new Map();
  const setIds = new Map(); // chemin du dossier du set → id TCGdex
  const sets = new Map(); // id TCGdex → { serie, release, en, fr }
  const cards = new Map(); // id carte → { set, rarity, name }
  for (const file of await walk(dataDir)) {
    const src = await readFile(file, 'utf8');
    const folder = file.slice(0, -3);
    const id = src.match(/^\tid:\s*["']([^"']+)["']/m)?.[1];
    if (id && /^\tcardCount:/m.test(src)) {
      setIds.set(folder, id);
      const rel = folder.slice(dataDir.length + 1);
      sets.set(id, {
        serie: rel.includes('/') ? rel.split('/')[0] : '',
        release: src.match(/releaseDate:\s*["']([^"']+)["']/)?.[1] ?? '',
        en: nameIn(src, 'en'),
        fr: nameIn(src, 'fr'),
      });
    }
  }
  for (const file of await walk(dataDir)) {
    const dir = file.slice(0, file.lastIndexOf('/'));
    const setId = setIds.get(dir);
    if (!setId) continue;
    const local = file.slice(dir.length + 1, -3);
    const src = await readFile(file, 'utf8');
    const cm = cardmarketIdOf(src);
    const cid = `${setId}-${local}`;
    if (cm) map.set(cid, cm);
    cards.set(cid, {
      set: setId, cm,
      rarity: src.match(/^\trarity:\s*["']([^"']+)["']/m)?.[1] ?? '',
      name: nameIn(src, 'en'),
      nameFr: nameIn(src, 'fr'),
    });
  }
  map.info = { sets, cards };
  return map;
}

const r2 = (v) => (typeof v === 'number' && v > 0 ? Math.round(v * 100) / 100 : null);
// Prix d'une carte : { normal, holo } (cote « tendance » Cardmarket) + moyennes 7 et 30 jours.
export function cardmarketPrices(g) {
  if (!g) return null;
  const prices = {};
  const normal = r2(g.trend) ?? r2(g.avg) ?? r2(g.low);
  const holo = r2(g['trend-holo']) ?? r2(g['avg-holo']) ?? r2(g['low-holo']);
  if (normal) prices.normal = normal;
  if (holo) prices.holo = holo;
  if (!normal && !holo) return null;
  return { prices, trend: [r2(g.avg7), r2(g.avg30), r2(g['avg7-holo']), r2(g['avg30-holo'])] };
}

let cmGuide = null;
let pokemonEnRows = [];
let tcgdexDir = null;
// identifiant TCGplayer d'une carte japonaise → son nom en japonais (pour la reconnaissance du nom imprimé)
export const jaNames = new Map();
let cmInfo = null;
let cmSealed = [];
// Produits scellés Pokémon de Cardmarket (displays, ETB, coffrets…), cotés en euros
async function buildCardmarketSealed() {
  if (!cmGuide) return [];
  try {
    const list = await getJson(CM_SEALED);
    const products = Array.isArray(list) ? list : list.products ?? [];
    cmSealed = products;
    const rows = [];
    for (const p of products) {
      if (!p?.name || !isSealedName(`${p.name} ${p.categoryName ?? ''}`)) continue;
      const pr = cardmarketPrices(cmGuide.get(p.idProduct));
      if (!pr?.prices.normal) continue;
      rows.push([`cm-${p.idProduct}`, p.name, p.categoryName ?? 'Pokémon', sealedType(p.name, p.categoryName), 'pokemon', { normal: pr.prices.normal }, '', '', '', pr.trend.slice(0, 2)]);
    }
    console.log(`✔ Scellé Pokémon (Cardmarket) : ${rows.length} produits sur ${products.length}`);
    return rows;
  } catch (e) {
    console.warn(`⚠ Scellé Cardmarket indisponible : ${e.message}`);
    return [];
  }
}

// Format d'un produit scellé, d'après son nom Cardmarket (les catégories mélangent les formats)
export function formatOf(name) {
  const n = String(name);
  if (/\b(case|blister|build & battle|coins?|checklane|pok[eé]mon center|fun pack|code|half|mini|tins?|collection|premium)\b|\(\d+ cards?\)/i.test(n)) return null;
  if (/elite trainer box/i.test(n)) return 'etb';
  if (/booster bundle/i.test(n)) return 'bundle';
  if (/booster box|display/i.test(n)) return 'display';
  if (/booster$/i.test(n.trim())) return 'booster';
  return null;
}

// ---------- Rentabilité des extensions Écarlate et Violet / Méga-Évolution ----------
const EV_SERIES = /^(Scarlet & Violet|Mega Evolution)$/;
// Extensions spéciales dont la composition des boosters et les taux de tirage ne sont pas connus
const EV_SKIP = new Set();
async function buildProfitability(sealedType) {
  if (!cmGuide || !cmInfo || !cmSealed.length) return null;
  try {
    const singles = await getJson(CM_SINGLES);
    const expOf = new Map((Array.isArray(singles) ? singles : singles.products ?? []).map((p) => [p.idProduct, p.idExpansion]));
    const bySet = new Map();
    for (const [id, c] of cmInfo.cards) {
      const set = cmInfo.sets.get(c.set);
      // les rééditions Classic Collection sont tirées dans les boosters 30 ans
      const setKey = c.set === '30th-c' ? '30th' : c.set;
      const rarity = c.set === '30th-c' ? 'Classic Collection' : c.rarity;
      if (!set || !EV_SERIES.test(set.serie) || EV_SKIP.has(setKey) || !c.cm) continue;
      const g = cmGuide.get(c.cm);
      const normal = g?.trend || g?.avg || 0;
      const holo = g?.['trend-holo'] || g?.['avg-holo'] || 0;
      (bySet.get(setKey) ?? bySet.set(setKey, []).get(setKey)).push({ id, name: c.name, nameFr: c.nameFr, rarity, normal, holo, exp: c.set === '30th-c' ? null : expOf.get(c.cm) });
    }
    const out = [];
    for (const [setId, cards] of bySet) {
      const set = cmInfo.sets.get(setId);
      // extension Cardmarket : celle de la majorité de ses cartes
      const count = new Map();
      for (const c of cards) if (c.exp) count.set(c.exp, (count.get(c.exp) ?? 0) + 1);
      const exp = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (!exp) { console.log(`  ${setId} écartée : extension Cardmarket introuvable`); continue; }
      const formats = {};
      for (const p of cmSealed) {
        if (p.idExpansion !== exp) continue;
        const key = formatOf(p.name);
        if (!key) continue;
        const g = cmGuide.get(p.idProduct);
        const price = g?.trend || g?.avg || 0;
        const packs = packsIn(p.name, { booster: 'Booster', display: 'Display', etb: 'ETB', bundle: 'Bundle' }[key]);
        if (!(price > 0.5) || !packs) continue;
        const per = price / packs;
        if (!formats[key] || per < formats[key].perPack) formats[key] = { name: p.name, price: Math.round(price * 100) / 100, packs, perPack: Math.round(per * 100) / 100 };
      }
      // garde-fou : un format à moins de 40 % ou plus de 300 % du prix d'un booster est une erreur de classement
      const ref = formats.booster?.perPack;
      if (ref) for (const k of Object.keys(formats)) if (k !== 'booster' && (formats[k].perPack < ref * 0.4 || formats[k].perPack > ref * 3)) delete formats[k];
      if (!Object.keys(formats).length) { console.log(`  ${setId} écartée : aucun booster, display ou ETB trouvé (extension ${exp})`); continue; }
      const v = setValue(setId, cards);
      if (v.priced < 20) { console.log(`  ${setId} écartée : ${v.priced} cartes cotées`); continue; }
      out.push({ id: setId, name: set.fr || set.en, en: set.en, release: set.release, ...v, formats });
    }
    out.sort((a, b) => (b.release ?? '').localeCompare(a.release ?? ''));

    console.log(`✔ Rentabilité : ${out.length} extensions (${out.map((x) => x.id).join(', ')})`);
    return out;
  } catch (e) {
    console.warn(`⚠ Rentabilité indisponible : ${e.message}`);
    return null;
  }
}

// ---------- Empreintes visuelles (reconnaissance par l'illustration) ----------
// Pokémon : images TCGdex des extensions Écarlate et Violet et Méga (la carte FR a la même illustration que l'EN).
// Autres jeux : images TCGplayer. Le cache garde les empreintes d'une nuit à l'autre ; au plus HASH_MAX_NEW nouvelles par nuit.
async function buildImageHashes(catalogs) {
  try {
    await import('sharp');
  } catch {
    console.warn('⚠ Empreintes ignorées : module sharp absent');
    return;
  }
  const { buildHashes } = await import('./hashes.mjs');
  const tp = (id) => `https://tcgplayer-cdn.tcgplayer.com/product/${id}_200w.jpg`;
  const entries = [];
  for (const r of pokemonEnRows) if (r[7] && /^(sv|me)/i.test(r[0])) entries.push({ key: 'pokemon', id: r[0], url: `${r[7]}/low.webp` });
  for (const r of catalogs['pokemon-jp'] ?? []) if (/^(SV|M\d|m\d|MEGA)/i.test(r[2]) && Object.keys(r[5] ?? {}).length) entries.push({ key: 'pokemon-jp', id: r[0], url: tp(r[0]) });
  for (const r of catalogs['pokemon-jp'] ?? []) if (isOldJp(r[2]) && Object.keys(r[5] ?? {}).length) entries.push({ key: 'pokemon-jp-old', id: r[0], url: tp(r[0]) });
  for (const key of ['one-piece', 'gundam', 'dbs-fw']) for (const r of catalogs[key] ?? []) if (Object.keys(r[5] ?? {}).length) entries.push({ key, id: r[0], url: tp(r[0]) });
  const sources = await buildHashes(entries, {
    cachePath: new URL('.hash-cache.json', import.meta.url),
    maxNew: Number(process.env.HASH_MAX_NEW ?? 60000),
    ua: UA,
  });
  // Soleil et Lune, Épée et Bouclier japonais : à part, chargées seulement pour les extensions chinoises simplifiées de ces ères
  const old = sources['pokemon-jp-old'];
  delete sources['pokemon-jp-old'];
  if (old) await writeFile(new URL('hashes-jp-old.json', OUT), JSON.stringify({ v: 1, sources: { 'pokemon-jp': old } }));
  console.log(`  empreintes japonaises : ${sources['pokemon-jp']?.length ?? 0} récentes, ${old?.length ?? 0} anciennes`);
  await writeFile(new URL('hashes.json', OUT), JSON.stringify({ v: 1, sources }));
}

// ---------- Pokémon chinois (traditionnel : Taïwan, Hong Kong) ----------
// Les cartes chinoises traditionnelles reprennent les extensions japonaises, numéros compris.
// TCGdex (data-asia) donne leurs noms chinois et le lien vers la carte japonaise chez Cardmarket et TCGplayer :
// la cote affichée est celle de la version japonaise, en estimation.
export async function buildChineseCatalog(jpByProduct, usdToEur, dir = tcgdexDir) {
  if (!dir) return [];
  try {
    const root = join(dir, 'data-asia');
    const files = await walk(root);
    const sets = new Map();
    for (const f of files) {
      const src = await readFile(f, 'utf8');
      if (!/^\tcardCount:/m.test(src)) continue;
      const id = src.match(/^\tid:\s*["']([^"']+)["']/m)?.[1];
      if (!id) continue;
      sets.set(f.slice(0, -3), { id, name: nameIn(src, 'zh-tw') || nameIn(src, 'ja') || id, official: Number(src.match(/official:\s*(\d+)/)?.[1] ?? 0) });
    }
    cnSetList.push(...[...sets.values()].map(({ id, name }) => ({ id, name })));
    const rows = [];
    jaNames.clear();
    for (const f of files) {
      const dir = f.slice(0, f.lastIndexOf('/'));
      const set = sets.get(dir);
      if (!set) continue;
      const src = await readFile(f, 'utf8');
      const zh = nameIn(src, 'zh-tw');
      const tp = Number(src.match(/tcgplayer:\s*(\d+)/)?.[1] ?? 0) || null;
      const ja = nameIn(src, 'ja');
      if (tp && ja && jpByProduct.has(tp)) jaNames.set(tp, ja);
      if (!zh) continue;
      const local = f.slice(dir.length + 1, -3);
      const cmId = Number(src.match(/cardmarket:\s*(\d+)/)?.[1] ?? 0) || null;
      const g = cmId ? cmGuide?.get(cmId) : null;
      const jp = tp ? jpByProduct.get(tp) : null;
      if (jp) { const v = cnJpVotes.get(set.name) ?? new Map(); v.set(jp[2], (v.get(jp[2]) ?? 0) + 1); cnJpVotes.set(set.name, v); }
      const usd = jp ? jp[5]?.Normal ?? jp[5]?.Holofoil ?? Object.values(jp[5] ?? {})[0] : null;
      const eur = g?.trend || g?.avg || (usd ? usd * usdToEur : 0);
      const number = set.official ? `${local.padStart(3, '0')}/${String(set.official).padStart(3, '0')}` : `${local}/${set.id}`;
      const alias = [nameIn(src, 'ja'), jp ? baseName(jp[1]) : ''].filter(Boolean).join(' · ');
      rows.push([`${set.id}-${local}`, zh, set.name, number, src.match(/^\trarity:\s*["']([^"']+)["']/m)?.[1] ?? '', eur ? { normal: Math.round(eur * 100) / 100 } : {}, alias, tp ? `tp:${tp}` : '', set.id]);
    }
    console.log(`✔ Pokémon CN (TCGdex) : ${new Set(rows.map((r) => r[8])).size} sets, ${rows.length} cartes, ${rows.filter((r) => r[5].normal).length} avec cote (version JP)`);
    return rows;
  } catch (e) {
    console.warn(`⚠ Catalogue chinois indisponible : ${e.message}`);
    return [];
  }
}

// ---------- Pokémon chinois simplifié (Chine continentale) ----------
// Extensions propres (CSM…C, CS…C, CSV…C, CBB…C) : TCGdex donne la liste et le nombre de cartes,
// mais presque jamais les cartes elles-mêmes. L'appli s'en sert pour le choix de l'extension ;
// la cote vient d'une carte équivalente (même illustration) choisie dans l'appli.
export async function buildSimplifiedCatalog(jpByProduct, usdToEur, dir = tcgdexDir) {
  if (!dir) return null;
  try {
    const root = join(dir, 'data-asia');
    const files = await walk(root);
    const sets = new Map();
    for (const f of files) {
      const src = await readFile(f, 'utf8');
      if (!/^\tcardCount:/m.test(src)) continue;
      // l'identifiant du fichier : celui écrit dedans est parfois faux (CBB1C.ts contient « CSV1C »)
      const id = f.slice(f.lastIndexOf('/') + 1, -3);
      const zh = nameIn(src, 'zh-cn');
      if (!id || !zh || !/C$/.test(id)) continue;
      sets.set(f.slice(0, -3), { id, name: zh, official: Number(src.match(/official:\s*(\d+)/)?.[1] ?? 0), date: src.match(/releaseDate:\s*["']([^"']+)["']/)?.[1] ?? '' });
    }
    const rows = [];
    for (const f of files) {
      const d = f.slice(0, f.lastIndexOf('/'));
      const set = sets.get(d);
      if (!set) continue;
      const src = await readFile(f, 'utf8');
      const zh = nameIn(src, 'zh-cn');
      if (!zh) continue;
      const local = f.slice(d.length + 1, -3);
      const tp = Number(src.match(/tcgplayer:\s*(\d+)/)?.[1] ?? 0) || null;
      const jp = tp ? jpByProduct.get(tp) : null;
      const usd = jp ? jp[5]?.Normal ?? jp[5]?.Holofoil ?? Object.values(jp[5] ?? {})[0] : null;
      const number = set.official ? `${local.padStart(3, '0')}/${String(set.official).padStart(3, '0')}` : `${local}/${set.id}`;
      const alias = [nameIn(src, 'ja'), nameIn(src, 'en'), jp ? baseName(jp[1]) : ''].filter(Boolean).join(' · ');
      rows.push([`${set.id}-${local}`, zh, `${set.id} ${set.name}`, number, (src.match(/^\trarity:\s*["']([^"']+)["']/m)?.[1] ?? '').replace(/^None$/, ''), usd ? { normal: Math.round(usd * usdToEur * 100) / 100 } : {}, alias, tp ? `tp:${tp}` : '', set.id]);
    }
    const list = [...sets.values()].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)).map((x) => [x.id, x.name, x.official, x.date]);
    console.log(`✔ Pokémon CN simplifié (TCGdex) : ${list.length} extensions, ${rows.length} cartes connues`);
    return { currency: 'EUR', sets: list, cards: rows };
  } catch (e) {
    console.warn(`⚠ Catalogue chinois simplifié indisponible : ${e.message}`);
    return null;
  }
}

// Rentabilité des displays TCGplayer (One Piece, Gundam, Dragon Ball Fusion World, Pokémon JP)
function gameProfitability(key, groups, cards, sealed, usdToEur) {
  const model = BOX_MODELS[key];
  const out = [];
  const bySet = new Map();
  for (const r of cards) {
    const pr = r[5] ?? {};
    const usd = pr.Normal ?? pr.Foil ?? pr.Holofoil ?? Object.values(pr)[0];
    if (!(usd > 0)) continue;
    (bySet.get(r[2]) ?? bySet.set(r[2], []).get(r[2])).push({ id: r[0], name: r[1], rarity: r[4], price: usd * usdToEur });
  }
  for (const g of groups) {
    const list = bySet.get(g.name);
    if (!list || list.length < 30) continue;
    const formats = {};
    for (const x of sealed.filter((y) => y.set === g.name)) {
      const f = tpFormatOf(x.name);
      const usd = x.prices.Normal ?? Object.values(x.prices)[0];
      if (!f || !(usd > 0.5)) continue;
      const packs = f === 'booster' ? 1 : packsIn(x.name, 'Display') === 36 ? model.packs : packsIn(x.name, 'Display');
      const price = usd * usdToEur;
      const per = price / packs;
      if (!formats[f] || per < formats[f].perPack) formats[f] = { name: x.name, price: Math.round(price * 100) / 100, packs, perPack: Math.round(per * 100) / 100 };
    }
    const ref = formats.booster?.perPack;
    if (ref && formats.display && (formats.display.perPack < ref * 0.4 || formats.display.perPack > ref * 3)) delete formats.display;
    if (!Object.keys(formats).length) continue;
    const v = boxValue(key, list);
    if (v.priced < 30 || !v.chase.length) continue;
    out.push({ id: `${key}-${g.groupId}`, game: key, name: g.name, release: (g.publishedOn ?? '').slice(0, 10), ...v, formats });
  }
  out.sort((a, b) => b.release.localeCompare(a.release));
  const kept = out.slice(0, 16);
  console.log(`  rentabilité : ${kept.length} sets (${kept.map((x) => x.name.slice(0, 18)).join(', ')})`);
  return kept;
}

async function loadCardmarket(meta) {
  try {
    let dir = process.env.TCGDEX_DB;
    if (!dir) {
      dir = await mkdtemp(join(tmpdir(), 'tcgdex-'));
      execFileSync('git', ['clone', '-q', '--depth', '1', '--filter=blob:none', '--sparse', TCGDEX_REPO, dir], { stdio: 'inherit' });
      execFileSync('git', ['-C', dir, 'sparse-checkout', 'set', 'data', 'data-asia'], { stdio: 'inherit' });
    }
    tcgdexDir = dir;
    const [ids, guide] = await Promise.all([tcgdexToCardmarket(join(dir, 'data')), getJson(CM_GUIDE)]);
    const byProduct = new Map((guide.priceGuides ?? []).map((g) => [g.idProduct, g]));
    cmGuide = byProduct;
    cmInfo = ids.info;
    meta.cardmarketUpdated = guide.createdAt ?? new Date().toISOString();
    console.log(`✔ Cardmarket : ${byProduct.size} prix, ${ids.size} cartes TCGdex reliées`);
    return (cardId) => cardmarketPrices(byProduct.get(ids.get(cardId)));
  } catch (e) {
    console.warn(`⚠ Cotes Cardmarket indisponibles : ${e.message}`);
    return () => null;
  }
}

async function buildPokemonCatalogs(meta) {
  const priceOf = await loadCardmarket(meta);
  const names = {};
  const setsBy = {};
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
      setsBy[lang] = sets;
      let priced = 0;
      for (const r of rows) {
        const p = priceOf(r[0]);
        if (!p) continue;
        r[5] = p.prices;
        r[9] = p.trend;
        priced++;
      }
      names[lang] = new Map(cards.map((c) => [c.id, c.name]));
      if (lang === 'en') pokemonEnRows = rows;
      // chaque carte est aussi trouvable par son nom dans l'autre langue (Dracaufeu ↔ Charizard)
      await writeFile(new URL(`pokemon-${lang}.json`, OUT), JSON.stringify({ currency: 'EUR', cards: rows }));
      meta.games[`pokemon-${lang}`] = { label: `Pokémon ${lang.toUpperCase()}`, cards: rows.length, priced };
      console.log(`✔ Pokémon ${lang.toUpperCase()} (TCGdex) : ${sets.length} sets, ${rows.length} cartes, ${priced} avec cote Cardmarket`);
    } catch (e) {
      console.warn(`⚠ TCGdex ${lang} indisponible : ${e.message}`);
    }
  }
  // couvertures : logo et symbole TCGdex ; un set FR sans logo prend celui de la version anglaise
  const enById = new Map((setsBy.en ?? []).map((st) => [st.id, st]));
  for (const lang of ['fr', 'en']) {
    for (const st of setsBy[lang] ?? []) {
      const logo = st.logo ?? enById.get(st.id)?.logo;
      if (logo) coverEntries.push({ key: `pokemon-${lang}|${st.name}`, logo, symbol: st.symbol ?? enById.get(st.id)?.symbol });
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
  // Format commun : [id, nom, set ou catégorie, type, jeu, {normal: prix €}, '', image, '', [moy. 7 j, moy. 30 j]]
  const sealedRows = await buildCardmarketSealed();
  const otherEv = [];
  const jpByProduct = new Map();
  const catalogs = {};

  for (const game of GAMES) {
    const cat = categories.find((c) => game.match.test(c.name) || game.match.test(c.displayName ?? ''));
    if (!cat) {
      console.warn(`⚠ Catégorie introuvable pour ${game.label}, ignorée`);
      continue;
    }
    const { results: groups } = await getJson(`${BASE}/${cat.categoryId}/groups`);
    for (const g of groups) SORTIES.push({ g: game.key, n: g.name, d: (g.publishedOn ?? '').slice(0, 10), s: 'tcgplayer' });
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
    const sealed = [];
    const cards = buildGame(groups, productsByGroup, pricesByGroup, sealed);
    // couverture de chaque extension : l'image de son booster (ou display, deck…)
    for (const g of groups) {
      const pid = packOf(productsByGroup.get(g.groupId) ?? []);
      if (pid) coverEntries.push({ key: `${game.key}|${g.name}`, pack: pid, packUrl: `https://tcgplayer-cdn.tcgplayer.com/product/${pid}_200w.jpg` });
    }
    for (const x of sealed) {
      const usd = x.prices.Normal ?? Object.values(x.prices)[0];
      sealedRows.push([`tp-${x.id}`, x.name, x.set, sealedType(x.name), game.key, { normal: Math.round(usd * meta.usdToEur * 100) / 100 }, '', `tp:${x.id}`, '', null]);
    }
    console.log(`  + ${sealed.length} produits scellés`);
    if (game.key === 'pokemon-jp') for (const r of cards) jpByProduct.set(r[0], r);
    catalogs[game.key] = cards;
    if (BOX_MODELS[game.key]) otherEv.push(...gameProfitability(game.key, groups, cards, sealed, meta.usdToEur));
    // relevé des raretés et des variantes (pour le calcul de rentabilité)
    const rar = new Map(), tag = new Map();
    for (const c of cards) {
      rar.set(c[4], (rar.get(c[4]) ?? 0) + 1);
      for (const m of String(c[1]).matchAll(/\(([^)]{1,30})\)/g)) tag.set(m[1], (tag.get(m[1]) ?? 0) + 1);
    }
    console.log(`  raretés : ${[...rar].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => `${k}=${v}`).join(' | ')}`);
    console.log(`  variantes : ${[...tag].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([k, v]) => `${k}=${v}`).join(' | ')}`);
    const big = groups.slice().sort((a, b) => (b.publishedOn ?? '').localeCompare(a.publishedOn ?? '')).slice(0, 6).map((g) => `${g.groupId}:${g.name}:${g.abbreviation ?? ''}`);
    console.log(`  sets récents : ${big.join(' | ')}`);
    if (game.key === 'pokemon-jp') for (const r of cards) r[6] = enToFr.get(baseName(r[1])) ?? '';
    await writeFile(new URL(`${game.key}.json`, OUT), JSON.stringify({ currency: 'USD', cards }));
    meta.games[game.key] = { label: game.label, categoryId: cat.categoryId, cards: cards.length };
    console.log(`✔ ${game.label} (cat ${cat.categoryId}) : ${groups.length} sets, ${cards.length} cartes`);
  }
  await writeFile(new URL('sealed.json', OUT), JSON.stringify({ currency: 'EUR', cards: sealedRows }));
  const cn = await buildChineseCatalog(jpByProduct, meta.usdToEur);
  const cs = await buildSimplifiedCatalog(jpByProduct, meta.usdToEur);
  if (cs) {
    // cs-sets.json : origine japonaise de chaque extension, et celles que TCGdex n'a pas encore ; jp = mêmes numéros
    for (const x of JSON.parse(await readFile(new URL('./cs-sets.json', import.meta.url), 'utf8'))) {
      let st = cs.sets.find((y) => y[0].toLowerCase() === x.id.toLowerCase());
      if (!st) { if (!x.name) continue; cs.sets.push(st = [x.id, x.name, x.total, x.date ?? '']); }
      st[4] = x.jp ?? ''; st[5] = x.from;
    }
    cs.sets.sort((p, q) => q[3].localeCompare(p[3]));
    const jpNames = [...new Set([...jpByProduct.values()].map((r) => r[2]))];
    { const en = [...jpByProduct.values()].filter((r) => /\b(grass|fire|water|lightning|psychic|fighting|darkness|metal) energy/i.test(r[1])); console.log(`  énergies de base japonaises : ${en.length}, ${en.filter((r) => /^(m|sv)/i.test(r[2])).slice(0, 90).map((r) => [r[0], r[1], r[2].split(':')[0], r[3], r[4], Object.values(r[5] ?? {})[0]].join('/')).join(' | ')}`); }
    for (const x of cs.sets) {
      const names = new Set(csSources(x, jpNames));
      const absent = (x[5] ?? []).filter((c) => !csSources([x[0], '', 0, '', '', [c]], jpNames).length);
      console.log(`  CN simplifié ${x[0]} (/${x[2]}) : ${[...jpByProduct.values()].filter((r) => names.has(r[2])).length} cartes japonaises dans ${names.size} extensions${absent.length ? `, introuvables : ${absent.join(' ')}` : ''}`);
    }
    await writeFile(new URL('pokemon-cs.json', OUT), JSON.stringify(cs));
  }
  if (jaNames.size) {
    // ajoute le nom japonais aux cartes du catalogue JP (champ alias), puis réécrit le fichier
    const file = new URL('pokemon-jp.json', OUT);
    const jp = JSON.parse(await readFile(file, 'utf8'));
    let n = 0;
    for (const r of jp.cards) {
      const ja = jaNames.get(r[0]);
      if (ja) { r[6] = r[6] ? `${r[6]} · ${ja}` : ja; n++; }
    }
    await writeFile(file, JSON.stringify(jp));
    console.log(`✔ Noms japonais ajoutés à ${n} cartes JP`);
  }
  if (cn.length) {
    await writeFile(new URL('pokemon-cn.json', OUT), JSON.stringify({ currency: 'EUR', cards: cn }));
    meta.games['pokemon-cn'] = { label: 'Pokémon CN', cards: cn.length, priced: cn.filter((r) => r[5].normal).length };
  }
  // Pokémon CN (traditionnel) : logo TCGdex quand il existe
  try {
    const zh = await getJson(`${TCGDEX}/zh-tw/sets`, 1);
    const logos = new Map(zh.filter((st) => st.logo).map((st) => [st.id, st]));
    let n = 0;
    for (const { id, name } of cnSetList) {
      const st = logos.get(id);
      if (st) { coverEntries.push({ key: `pokemon-cn|${name}`, logo: st.logo, symbol: st.symbol }); n++; }
    }
    // pas de logo : la couverture du booster japonais dont viennent la plupart de ses cartes
    const jpCovers = new Map(coverEntries.filter((e) => e.key.startsWith('pokemon-jp|')).map((e) => [e.key.slice('pokemon-jp|'.length), e]));
    let m = 0;
    for (const { name } of cnSetList) {
      if (coverEntries.some((e) => e.key === `pokemon-cn|${name}`)) continue;
      const votes = [...(cnJpVotes.get(name) ?? [])].sort((a, b) => b[1] - a[1]);
      const jp = votes[0] && jpCovers.get(votes[0][0]);
      if (jp) { coverEntries.push({ key: `pokemon-cn|${name}`, pack: jp.pack, packUrl: jp.packUrl, from: votes[0][0] }); m++; }
    }
    console.log(`  CN : ${n} logos TCGdex, ${m} couvertures reprises de l'extension japonaise, sur ${cnSetList.length} extensions`);
  } catch (e) { console.warn(`⚠ Logos TCGdex zh-tw indisponibles : ${e.message}`); }
  try {
    await buildCovers(coverEntries, { cacheFile: new URL('./.cover-cache.json', import.meta.url), outFile: new URL('covers.json', OUT) });
  } catch (e) { console.warn(`⚠ Couvertures indisponibles : ${e.message}`); }
  const ev = await buildProfitability(sealedType);
  await buildImageHashes(catalogs);
  if (ev || otherEv.length) await writeFile(new URL('ev.json', OUT), JSON.stringify({ updated: meta.cardmarketUpdated ?? meta.updated, sets: [...(ev ?? []), ...otherEv], coffrets: ev ? await coffretsOf(ev, sealedRows) : [] }));
  meta.games.sealed = { label: 'Scellé', cards: sealedRows.length };
  console.log(`✔ Scellé : ${sealedRows.length} produits au total`);
  await writeSorties();
  await writeFile(new URL('meta.json', OUT), JSON.stringify(meta, null, 2));
}

async function coffretsOf(ev, sealedRows) {
  try {
    const list = JSON.parse(await readFile(new URL('./coffrets.json', import.meta.url), 'utf8'));
    const mep = new Map();
    for (const [id, c] of cmInfo.cards) if (/^mep$/i.test(c.set)) mep.set(Number(id.split('-').pop()), { id, ...c });
    const promoOf = (n) => {
      const c = mep.get(n);
      const g = c?.cm && cmGuide.get(c.cm);
      return c ? { id: c.id, name: c.nameFr || c.name, price: r2(g?.trend) ?? r2(g?.avg) ?? r2(g?.['trend-holo']) } : null;
    };
    // produit scellé Cardmarket : le nom le plus court qui contient tous les mots, hors lots et cartons
    const sealedOf = (words) => sealedRows
      .filter((r) => String(r[0]).startsWith('cm-') && !/\b(case|set of|bundle|display)\b/i.test(r[1]) && words.split(' ').every((w) => new RegExp(`\\b${w}\\b`, 'i').test(r[1])))
      .sort((a, b) => a[1].length - b[1].length)[0]?.[0] ?? null;
    const { coffrets, skipped } = buildCoffrets(list, ev, promoOf, sealedOf);
    console.log(`✔ Coffrets : ${coffrets.length} sur ${list.length}${skipped.length ? `, écartés : ${skipped.join(', ')}` : ''}`);
    const nameOf = new Map(sealedRows.map((r) => [r[0], r[1]]));
    for (const c of coffrets) console.log(`  ${c.id} | ${c.packs.map((p) => `${p.q} ${p.name}`).join(', ')} | promo ${c.promos.map((p) => `${p.id} ${p.name} ${p.price ?? '—'}`).join(' + ')} | scellé ${nameOf.get(c.sealed) ?? 'introuvable'}`);
    return coffrets;
  } catch (e) { console.warn(`⚠ Coffrets indisponibles : ${e.message}`); return []; }
}

// Calendrier : extensions déjà sorties depuis 45 jours et extensions à venir (TCGplayer + TCGdex FR/EN)
async function writeSorties() {
  const tcgdex = [...(cmInfo?.sets?.values?.() ?? [])].filter((x) => x.release).map((x) => ({ g: 'pokemon', n: x.en || x.fr, fr: x.fr || '', d: x.release, s: 'tcgdex' }));
  const manual = JSON.parse(await readFile(new URL('./sorties-fr.json', import.meta.url), 'utf8')).map((x) => ({ g: 'pokemon', s: 'officiel', ...x }));
  const items = pickSorties([...manual, ...tcgdex, ...SORTIES]);
  await writeFile(new URL('sorties.json', OUT), JSON.stringify({ updated: new Date().toISOString(), items }));
  const n = (g) => items.filter((x) => x.g === g).length;
  console.log(`✔ Sorties : ${items.length} extensions (Pokémon FR ${n('pokemon')}, JP ${n('pokemon-jp')})`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
