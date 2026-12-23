// Tri du calendrier des sorties : sorti du build pour pouvoir être testé seul.
const key = (x) => (x.fr || x.n).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/^mega-?evolution\s*[–—:-]\s*/, '').replace(/[^a-z0-9]+/g, ' ').trim();
// cartes d'événements, promos et lots de tournoi : ce ne sont pas des sorties en magasin
const NOT_A_RELEASE = /\b(release event|pre-?release|promos?|promotion(al)?|tournament|judge|contest|championships?|competition)\b/i;

// TCGplayer date du jour ses vieilles séries sans date connue : une date partagée par `CROWD` séries ou plus
// n'est pas une sortie, sauf pour celles qui portent un code d'extension (« M7: … », « OP18: … »).
const CROWD = 6;

export function pickSorties(all, now = Date.now()) {
  const from = new Date(now - 45 * 864e5).toISOString().slice(0, 10);
  const perDay = new Map();
  for (const x of all) if (x.s === 'tcgplayer') perDay.set(x.d, (perDay.get(x.d) ?? 0) + 1);
  const seen = new Set();
  return all
    .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.d) && x.d >= from)
    .filter((x) => x.s !== 'tcgplayer' || (!NOT_A_RELEASE.test(x.n) && (perDay.get(x.d) < CROWD || /^[A-Za-z]{1,4}-?\d+[A-Za-z]?(-[A-Z]+\d+)?:/.test(x.n))))
    .filter((x) => { // la liste officielle passe avant TCGdex quand les deux connaissent l'extension
      const k = `${x.g}|${key(x)}|${x.note ?? ''}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => a.d.localeCompare(b.d) || a.n.localeCompare(b.n))
    .slice(0, 120);
}
