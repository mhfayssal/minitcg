// Chinois simplifié : nos sources ne listent pas ces cartes, mais elles reprennent des cartes japonaises.
// Une extension : [id, nom, total imprimé, date, extension japonaise aux mêmes numéros, extensions japonaises d'origine]
const code = (jpSet) => String(jpSet).split(':')[0].trim().toLowerCase();
// origine donnée par son code (« SV7a ») ou, pour les decks qui se partagent le code « SV: », par le début de son nom
const isFrom = (k, jpSet) => (k.includes(':') ? String(jpSet).toLowerCase().startsWith(k.toLowerCase()) : code(jpSet) === k.toLowerCase());
// extension dont on ne connaît pas l'origine exacte : toutes les cartes japonaises de la même ère
const era = (id) => (/^CSM/i.test(id) ? /^sm\d/ : /^CS\d/i.test(id) ? /^s\d/ : /^CM/i.test(id) ? /^m\d/ : /^sv/);

// noms des extensions japonaises (« SV7a: … ») d'où viennent les cartes de x, les principales d'abord
export function csSources(x, jpNames) {
  if (x[5]?.length) return x[5].flatMap((c) => jpNames.filter((n) => isFrom(c, n)));
  const re = era(x[0]);
  return jpNames.filter((n) => re.test(code(n)));
}
// extensions chinoises qui peuvent contenir une carte de cette extension japonaise ; total = nombre imprimé après « / »
export function csSetsFor(sets, jpSet, total) {
  const c = code(jpSet);
  const ok = sets.filter((x) => !total || x[2] === total);
  const at = (x) => (x[5] ?? []).findIndex((k) => isFrom(k, jpSet));
  const known = ok.filter((x) => at(x) >= 0).sort((a, b) => at(a) - at(b));
  return known.length ? known : ok.filter((x) => !x[5]?.length && era(x[0]).test(c));
}
// « Pikachu - 025/165 (Master Ball) » → « pikachu » : même Pokémon, même illustration rééditée ailleurs
export const plainName = (n) => String(n ?? '').replace(/\s+-\s+.*$/, '').replace(/\s*[([].*$/, '').trim().toLowerCase();
export const isOldJp = (jpSet) => /^sm?\d/.test(code(jpSet));
