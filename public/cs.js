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

// ---------- Énergies de base ----------
// Elles n'ont pas de numéro, seulement un code devant l'illustrateur : « M6a FIG Illus. … », « 30th C MET Illus. … »
export const ENERGY = {
  GRA: ['Plante', 'Grass', '草'], FIR: ['Feu', 'Fire', '火'], WAT: ['Eau', 'Water', '水'], LIG: ['Électrique', 'Lightning', '雷'],
  PSY: ['Psy', 'Psychic', '超'], FIG: ['Combat', 'Fighting', '斗'], DAR: ['Obscurité', 'Darkness', '恶'], MET: ['Métal', 'Metal', '钢'],
};
// « Illus. » est écrit très petit : lu « lus », « Hus », « ius », « Ilys »… Le code seul ne suffit pas, il faut les deux.
export const energyIn = (text) => String(text ?? '').match(/(?<![A-Za-z0-9])(GRA|FIR|WAT|LIG|PSY|FIG|DAR|MET)[\s|.,)}\]-]{1,4}[A-Za-z1|]{0,4}[uy]s(?![a-z])/)?.[1] ?? null;
// sigle « 30th C » du chinois simplifié, « th » étant minuscule : lu « 30 C », « 304 C », « 30 CIP »
export const isCs30 = (text) => /(?<!\d)30\S{0,3}\s?C/.test(String(text ?? ''));
export const energyOf = (name) => Object.keys(ENERGY).find((k) => new RegExp(`^basic ${ENERGY[k][1]} energy`, 'i').test(name ?? '')) ?? null;
export const energyName = (code, cs = true) => `Énergie ${ENERGY[code][0]} de base${cs ? ` · 基本${ENERGY[code][2]}能量` : ''}`;
