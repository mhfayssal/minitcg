// Import d'une collection venue d'une autre appli (Collectr, Dragon Shield, PokéCardex, Cardmarket, un tableur…)
// ou d'une liste collée. Fonctions pures : lecture du fichier, colonnes, normalisation des lignes, score d'une carte.

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const key = (s) => fold(s).replace(/[^a-z0-9]/g, '');

// --- lecture CSV / TSV (guillemets, séparateur deviné, BOM) ---
export function parseTable(text) {
  text = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  // « sep=, » en tête (Excel, Dragon Shield) : le séparateur est donné
  const forced = text.match(/^\s*"?sep=(.)"?\s*\n/i);
  if (forced) text = text.slice(forced[0].length);
  const first = text.split('\n').find((l) => l.trim()) ?? '';
  const count = (ch) => first.split(ch).length - 1;
  const sep = [',', ';', '\t', '|'].map((c) => [c, count(c)]).sort((a, b) => b[1] - a[1])[0];
  const delim = forced ? forced[1] : sep[1] > 0 ? sep[0] : null;
  if (!delim) return text.split('\n').map((l) => [l]);
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim()));
}

// --- colonnes reconnues, quel que soit leur nom ou leur langue ---
const FIELDS = {
  name: ['name', 'cardname', 'productname', 'product', 'card', 'nom', 'carte', 'nomdelacarte', 'nomcarte', 'pokemon', 'article', 'title', 'titre', 'enname'],
  set: ['set', 'setname', 'expansion', 'expansionname', 'edition', 'extension', 'serie', 'series', 'groupname', 'group', 'collection', 'nomdelextension', 'setfullname'],
  setCode: ['setcode', 'expansioncode', 'editioncode', 'codeextension', 'code', 'setid', 'abbreviation'],
  number: ['number', 'cardnumber', 'collectornumber', 'collectorsnumber', 'no', 'num', 'numero', 'printnumber', 'localid', 'cardno', 'nr', 'nombredelacarte', 'numerodelacarte'],
  qty: ['quantity', 'qty', 'count', 'amount', 'quantite', 'nombre', 'qte', 'copies', 'have', 'owned', 'nb', 'exemplaires'],
  lang: ['language', 'langue', 'lang', 'cardlanguage'],
  cond: ['condition', 'etat', 'cardcondition', 'state'],
  printing: ['printing', 'foil', 'finish', 'printingvariance', 'variance', 'variant', 'version', 'isfoil', 'reverse', 'holo', 'treatment'],
  buy: ['pricebought', 'purchaseprice', 'averagecostpaid', 'prixdachat', 'costpaid', 'cost', 'paid', 'buyprice', 'achat', 'prixpaye', 'purchasecost', 'acquisitionprice'],
  grade: ['grade', 'gradingcompany', 'grading', 'graded', 'gradedby', 'gradingservice', 'note'],
  tcgplayer: ['tcgplayerid', 'tcgplayerproductid', 'productid', 'tcgproductid', 'tcgid'],
  cardmarket: ['cardmarketid', 'idproduct', 'cardmarketproductid', 'mkmid', 'cmid'],
  folder: ['foldername', 'folder', 'portfolio', 'portfolioname', 'binder', 'binderName', 'list', 'liste', 'dossier', 'classeur', 'deck'].map(key),
  rarity: ['rarity', 'rarete'],
  game: ['game', 'tcg', 'jeu', 'productline', 'category', 'categoryname'],
};
export function mapColumns(header) {
  const keys = header.map(key);
  const out = {};
  const used = new Set();
  // nom exact d'abord, puis nom qui contient le synonyme (« Card Name (EN) »)
  for (const pass of [0, 1]) {
    for (const [f, syn] of Object.entries(FIELDS)) {
      if (out[f] != null) continue;
      const i = keys.findIndex((k, j) => !used.has(j) && k && (pass === 0 ? syn.includes(k) : syn.some((s) => s.length > 3 && k.includes(s))));
      if (i >= 0) { out[f] = i; used.add(i); }
    }
  }
  return out;
}

// --- valeurs normalisées ---
const LANGS = [
  [/^(fr|fre|fra|french|francais)$/, 'FR'], [/^(en|eng|english|anglais|us|uk)$/, 'EN'], [/^(jp|ja|jpn|japanese|japonais)$/, 'JP'],
  [/^(cn|zh|zhtw|zhhant|chinese|chinois|traditionalchinese|chinoistraditionnel|tchinese|tc)$/, 'CN'],
  [/^(zhcn|zhhans|simplifiedchinese|chinoissimplifie|schinese|sc|cs)$/, 'CNS'], [/^(kr|ko|kor|korean|coreen)$/, 'KR'],
  [/^(de|ger|german|allemand|deutsch|it|ita|italian|italien|es|spa|spanish|espagnol|pt|portuguese)$/, 'Autre'],
];
export function langOf(v) {
  const k = key(v);
  if (!k) return null;
  for (const [re, l] of LANGS) if (re.test(k)) return l;
  // Cardmarket : idLanguage 1 EN, 2 FR, 3 DE, 4 ES, 5 IT, 6 CN simplifié, 7 JP, 8 PT, 10 KR, 11 CN traditionnel
  return { 1: 'EN', 2: 'FR', 3: 'Autre', 4: 'Autre', 5: 'Autre', 6: 'CNS', 7: 'JP', 8: 'Autre', 10: 'KR', 11: 'CN' }[k] ?? null;
}
export function condOf(v) {
  const k = key(v);
  if (!k) return 'NM';
  if (/^(ex|excellent|sp|slightlyplayed)$/.test(k)) return 'EX';
  if (/^(gd|good|bon|mp|moderatelyplayed)$/.test(k)) return 'GD';
  if (/^(lp|lightplayed|lightlyplayed)$/.test(k)) return 'LP';
  if (/^(pl|played|po|poor|hp|heavilyplayed|damaged|dmg|abime|mauvais)$/.test(k)) return 'PL';
  return 'NM'; // Mint, Near Mint, NM et le reste
}
// « reverse », « holofoil », « 1st edition »… → clé de variante qui ressemble
export function printingOf(v) {
  const k = key(v);
  if (!k || /^(no|false|0|normal|nonfoil|regular|standard|non)$/.test(k)) return 'normal';
  if (k.includes('reverse')) return 'reverse';
  if (k.includes('1st') || k.includes('firstedition') || k.includes('premiereedition')) return '1st';
  if (/^(yes|true|1|foil|holo|holofoil)$/.test(k) || k.includes('holo') || k.includes('foil')) return 'holo';
  return 'normal';
}
export function priceOf(v) {
  if (v == null) return null;
  let s = String(v).replace(/[^\d,.-]/g, '');
  if (!s) return null;
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else s = s.replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}
const GRADERS = ['PSA', 'CGC', 'BGS', 'PCA', 'SGC', 'ACE', 'TAG', 'AGS', 'BECKETT', 'COLLECT AURA'];
export function gradeOf(v, extra = '') {
  const s = `${v ?? ''} ${extra}`.toUpperCase();
  const co = GRADERS.find((g) => s.includes(g));
  const g = s.match(/(?:^|\D)(10|[1-9](?:[.,]5)?)(?!\d)/)?.[1];
  if (!co || !g) return null;
  return { co: co === 'BECKETT' ? 'BGS' : co === 'COLLECT AURA' ? 'Collect Aura' : co, grade: g.replace(',', '.') };
}

// « 2x Dracaufeu ex 006/165 », « Charizard [#4] x2 », « 1 OP05-119 Luffy »
export function parseLine(line) {
  let s = String(line).trim().replace(/\s+/g, ' ');
  if (!s || /^(#|\/\/|total|collection|cards?:)/i.test(s)) return null;
  let qty = 1;
  const pre = s.match(/^(\d{1,3})\s*[x×]?\s+(?=\D)/i);
  if (pre) { qty = Number(pre[1]); s = s.slice(pre[0].length); }
  const post = s.match(/\s+[x×]\s*(\d{1,3})$/i) || s.match(/\s+\((\d{1,3})\)$/);
  if (post) { qty = Number(post[1]); s = s.slice(0, post.index); }
  let number = '';
  const code = s.match(/\b([A-Z]{1,4}\d{0,2}[a-z]?-\d{2,3}[A-Z]?)\b/);
  const frac = s.match(/[\[#(]*\s*#?(\d{1,3}[a-z]?\s*\/\s*[A-Z]*\d{1,3})\s*[\])]*/i);
  const tail = s.match(/[\[#(]+\s*#?(\d{1,3}[a-z]?)\s*[\])]*\s*$/) || s.match(/\s#?(\d{1,3})$/);
  if (code) { number = code[1]; s = s.replace(code[0], ' '); }
  else if (frac) { number = frac[1].replace(/\s/g, ''); s = s.replace(frac[0], ' '); }
  else if (tail) { number = tail[1]; s = s.replace(tail[0], ' '); }
  const name = s.replace(/[\[\]()#]/g, ' ').replace(/\s+[-–—]\s*$/, '').replace(/\s+/g, ' ').trim();
  if (!name && !number) return null;
  return { name, number, qty: qty || 1 };
}

// lignes brutes → lignes normalisées { name, set, setCode, number, qty, lang, cond, printing, buy, grading, tp, cm, folder, game, rarity }
export function readImport(text) {
  const table = parseTable(text);
  if (!table.length) return { format: 'vide', rows: [] };
  const cols = mapColumns(table[0]);
  const isTable = table[0].length > 1 && (cols.name != null || cols.number != null || cols.tcgplayer != null) && (cols.qty != null || cols.set != null || cols.number != null);
  if (!isTable) {
    return { format: 'liste', rows: table.map((r) => parseLine(r.join(' '))).filter(Boolean) };
  }
  const get = (r, f) => (cols[f] != null ? String(r[cols[f]] ?? '').trim() : '');
  const rows = [];
  for (const r of table.slice(1)) {
    let name = get(r, 'name');
    let number = get(r, 'number');
    // « Charizard ex - 125/197 » : numéro collé au nom
    if (!number) { const m = name.match(/\s+[-–]\s+(#?[\w/-]*\d[\w/-]*)$/); if (m) { number = m[1].replace(/^#/, ''); name = name.slice(0, m.index); } }
    if (!name && !number && !get(r, 'tcgplayer')) continue;
    const qty = Math.max(1, Math.round(Number(String(get(r, 'qty')).replace(',', '.')) || 1));
    rows.push({
      name, number: number.replace(/^#/, ''), qty,
      set: get(r, 'set'), setCode: get(r, 'setCode'),
      lang: langOf(get(r, 'lang')) ?? (/japan|japonais|\bjp\b/i.test(`${get(r, 'game')} ${get(r, 'set')}`) ? 'JP' : /chin/i.test(get(r, 'game')) ? 'CN' : null), cond: condOf(get(r, 'cond')), printing: printingOf(get(r, 'printing')),
      buy: priceOf(get(r, 'buy')), grading: gradeOf(get(r, 'grade'), cols.grade != null ? '' : get(r, 'cond')),
      tp: Number(get(r, 'tcgplayer')) || null, cm: Number(get(r, 'cardmarket')) || null,
      folder: get(r, 'folder'), game: get(r, 'game'), rarity: get(r, 'rarity'),
    });
  }
  return { format: 'tableau', columns: Object.keys(cols), rows };
}

// --- rapprochement d'une ligne avec une carte d'un catalogue [id, nom, set, numéro, rareté, prix, alias, image, code] ---
const numParts = (n) => {
  const s = String(n ?? '').toUpperCase().replace(/\s/g, '');
  const code = s.match(/^([A-Z]{1,5}\d{0,2}[A-Z]?)-?(\d{2,3}[A-Z]?)$/);
  if (code && /[A-Z]/.test(code[1]) && s.includes('-')) return { code: `${code[1]}-${code[2]}` };
  const m = s.match(/(\d+)[A-Z]?(?:\/([A-Z]*\d+))?/);
  return m ? { n: Number(m[1]), den: m[2] ?? null, raw: s } : null;
};
const STOP = new Set(['pokemon', 'card', 'cards', 'carte', 'the', 'and', 'des', 'les', 'de', 'la', 'le', 'du', 'of', 'set', 'trading', 'game', 'tcg', 'scarlet', 'violet', 'sword', 'shield', 'ecarlate', 'epee', 'bouclier']);
const words = (s) => fold(s).replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 1 && !STOP.has(w));
const baseName = (s) => fold(s).replace(/\s*[-–]\s*[#\w]*\d[\w/-]*\s*$/, '').replace(/[^a-z0-9]+/g, ' ').trim();

export function scoreRow(line, r) {
  let score = 0;
  const a = numParts(line.number), b = numParts(r[3]);
  let numOk = false;
  if (a && b) {
    if (a.code || b.code) numOk = a.code && b.code ? a.code === b.code : false;
    else if (a.n === b.n) { numOk = true; if (a.den && b.den && a.den !== b.den && !/[A-Z]/.test(a.den + b.den)) score -= 2; }
    if (numOk) score += 4; else if (line.number) score -= 3;
  }
  const n = baseName(line.name);
  let nameS = 0;
  if (n) {
    for (const cand of [r[1], ...String(r[6] ?? '').split('·')]) {
      const c = baseName(cand);
      if (!c) continue;
      if (c === n) nameS = Math.max(nameS, 3);
      else if (c.startsWith(n) || n.startsWith(c)) nameS = Math.max(nameS, 2.5);
      else {
        const wa = new Set(words(n)), wb = words(c);
        const common = wb.filter((w) => wa.has(w)).length;
        if (common) nameS = Math.max(nameS, (2 * common) / Math.max(wa.size, wb.length));
      }
    }
    score += nameS * 2;
  }
  if (line.set || line.setCode) {
    const hay = new Set(words(`${r[2]} ${r[8] ?? ''}`));
    const ws = words(`${line.set} ${line.setCode}`);
    const common = ws.filter((w) => hay.has(w)).length;
    if (common) score += Math.min(3, 1.5 * common);
    if (line.setCode && r[8] && key(line.setCode) === key(r[8])) score += 2;
  }
  return { score, numOk, nameS };
}
