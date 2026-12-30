// Pokédex : retrouve la ou les espèces d'une carte à partir de son nom (FR, EN, JP, chinois).
// Utilisé par les classeurs modèles ; partagé avec les scripts de test Node.

export const GEN_LABELS = ['Kanto', 'Johto', 'Hoenn', 'Sinnoh', 'Unys', 'Kalos', 'Alola', 'Galar', 'Paldea'];

const latin = (s) => String(s ?? '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase()
  .replace(/œ/g, 'oe').replace(/æ/g, 'ae')
  .replace(/♀/g, ' f ').replace(/♂/g, ' m ')
  .replace(/['’`]/g, '')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();
// anciennes orthographes françaises vues sur les cartes
const OLD_NAMES = { raflesia: 45, elector: 145, nostenfert: 169, deuxmiaou: 150, carchacrock: 445, noeufnoeuf: 102 };
const CJK = /[぀-ヿ㐀-鿿]/;

export function makeDex(data) {
  const species = data.species.map(([id, gen, flag, fr, en, ja, zht, zhs]) => ({ id, gen, flag, fr, en, ja, zht, zhs }));
  const byId = new Map(species.map((s) => [s.id, s]));
  const words = new Map(); // nom latin normalisé → id
  const cjk = new Map(); // nom japonais / chinois → id
  let maxCjk = 0;
  for (const [k, id] of Object.entries(OLD_NAMES)) words.set(k, id);
  for (const s of species) {
    for (const n of [s.en, s.fr]) { const k = latin(n); if (k && !words.has(k)) words.set(k, s.id); }
    for (const n of [s.ja, s.zht, s.zhs]) if (n && !cjk.has(n)) { cjk.set(n, s.id); maxCjk = Math.max(maxCjk, n.length); }
  }

  // ids des espèces présentes dans le nom, dans l'ordre (cartes duo : plusieurs)
  function speciesOf(name) {
    const out = [];
    const t = latin(name).split(' ').filter(Boolean);
    const used = new Array(t.length).fill(false);
    const hits = [];
    for (let n = Math.min(4, t.length); n >= 1; n--) {
      for (let i = 0; i + n <= t.length; i++) {
        if (used.slice(i, i + n).some(Boolean)) continue;
        const id = words.get(t.slice(i, i + n).join(' '));
        if (id) { hits.push([i, id]); for (let k = i; k < i + n; k++) used[k] = true; }
      }
    }
    const s = String(name ?? '');
    if (CJK.test(s)) {
      const u = new Array(s.length).fill(false);
      for (let n = maxCjk; n >= 1; n--) {
        for (let i = 0; i + n <= s.length; i++) {
          if (u.slice(i, i + n).some(Boolean)) continue;
          const id = cjk.get(s.slice(i, i + n));
          if (id) { hits.push([1000 + i, id]); for (let k = i; k < i + n; k++) u[k] = true; }
        }
      }
    }
    hits.sort((a, b) => a[0] - b[0]);
    for (const [, id] of hits) if (!out.includes(id)) out.push(id);
    return out;
  }

  return { species, byId, speciesOf, label: (s, lang) => (lang === 'EN' ? s.en : lang === 'JP' ? s.ja || s.en : lang === 'CN' ? s.zht || s.zhs || s.en : lang === 'CNS' ? s.zhs || s.zht || s.en : s.fr) };
}

// Nom français d'une carte au nom anglais : « Alolan Exeggutor - 104/103 » → « Noadkoko d’Alola ».
// null dès qu'un mot n'est pas compris (cartes de dresseurs, « Cynthia's… ») : mieux vaut l'anglais qu'un nom faux.
const FORMS = { alolan: 'd’Alola', galarian: 'de Galar', hisuian: 'de Hisui', paldean: 'de Paldea' };
export function frenchName(dex, name) {
  const clean = String(name ?? '').replace(/\s+-\s+\S*\d.*$/, '').replace(/\s*[([].*$/, '').trim();
  const m = clean.match(/^(?:(mega|alolan|galarian|hisuian|paldean)\s+)?(.+?)(?:\s+([XYZ]))?(?:\s+(ex|EX|GX|VMAX|VSTAR|V))?$/i);
  if (!m) return null;
  const sp = dex?.species.find((s) => s.en.toLowerCase() === m[2].toLowerCase());
  if (!sp?.fr) return null;
  const form = m[1]?.toLowerCase(), suf = m[4] ? (/^ex$/.test(m[4]) ? '-ex' : ` ${m[4].toUpperCase()}`) : '';
  return `${form === 'mega' ? 'Méga-' : ''}${sp.fr}${FORMS[form] ? ` ${FORMS[form]}` : ''}${m[3] ? ` ${m[3].toUpperCase()}` : ''}${suf}`;
}
