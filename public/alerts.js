// Alertes de prix, partagées entre l'appli et le service worker (script classique : pas d'import/export).
// Règles : objectif de wishlist atteint ; carte du classeur qui a bougé d'au moins `threshold` % sur 7 jours.
(function (root) {
  const DEFAULTS = { wish: true, moves: true, sorties: true, threshold: 20, minEur: 2, notify: false };
  const isoDay = (t) => new Date(t).toISOString().slice(0, 10);
  const localDay = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const weekOf = (t) => Math.floor(t / (7 * 864e5));

  // priceOf(card) → prix unitaire en euros (0 si inconnu)
  function computeAlerts(cards, priceOf, opts = {}, now = Date.now()) {
    const o = { ...DEFAULTS, ...opts };
    const out = [];
    for (const c of cards) {
      const p = priceOf(c);
      if (!p) continue;
      if (o.wish && c.list === 'wish' && typeof c.target === 'number' && p <= c.target) {
        out.push({ kind: 'target', key: `t:${c.uid}:${c.target}`, uid: c.uid, name: c.name, price: p, target: c.target });
        continue;
      }
      if (!o.moves || c.list === 'wish' || c.list === 'sold' || !(c.hist?.length)) continue;
      const from = isoDay(now - 7 * 864e5);
      const ref = c.hist.find((h) => h.d >= from && h.d < isoDay(now)) ?? null;
      if (!ref || !ref.v) continue;
      const rel = ((p - ref.v) / ref.v) * 100;
      const diff = (p - ref.v) * (c.qty || 1);
      if (Math.abs(rel) >= o.threshold && Math.abs(diff) >= o.minEur) {
        const kind = rel > 0 ? 'up' : 'down';
        out.push({ kind, key: `m:${c.uid}:${kind}:${weekOf(now)}`, uid: c.uid, name: c.name, price: p, from: ref.v, rel, diff });
      }
    }
    return out.sort((a, b) => (a.kind === 'target' ? -1 : 0) - (b.kind === 'target' ? -1 : 0) || Math.abs(b.diff ?? 0) - Math.abs(a.diff ?? 0));
  }

  const money = (n) => n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 });
  const pctTxt = (n) => `${n > 0 ? '+' : ''}${Math.round(n)} %`;
  function alertText(a) {
    if (a.kind === 'target') return `${a.name} est à ${money(a.price)}, sous ton objectif de ${money(a.target)}`;
    return `${a.name} ${a.kind === 'up' ? 'monte' : 'baisse'} : ${money(a.price)} (${pctTxt(a.rel)} sur 7 jours)`;
  }
  function notificationFor(list) {
    if (!list.length) return null;
    const t = list.filter((a) => a.kind === 'target').length;
    const title = list.length === 1
      ? (t ? 'Objectif atteint' : list[0].kind === 'up' ? 'Une carte monte' : 'Une carte baisse')
      : `${list.length} alertes de prix`;
    return { title, body: list.slice(0, 4).map(alertText).join('\n') + (list.length > 4 ? `\n… et ${list.length - 4} autres` : '') };
  }

  // Calendrier des sorties : quels jeux suit-on, d'après la source de chaque carte (sinon son jeu)
  const SRC_GAME = { 'pokemon-fr': 'pokemon', 'pokemon-en': 'pokemon', 'pokemon-jp': 'pokemon-jp', 'one-piece': 'one-piece', gundam: 'gundam', 'dbs-fw': 'dbs-fw', 'dbs-masters': 'dbs-masters' };
  function gamesOf(cards) {
    const out = new Set();
    for (const c of cards) if (c.list !== 'sold' && SRC_GAME[c.source]) out.add(SRC_GAME[c.source]);
    return out;
  }
  // Sorties du jour et du lendemain → notification, ou null
  function releaseAlerts(items, cards, now = Date.now()) {
    const games = gamesOf(cards);
    const d = new Date(now);
    const today = localDay(now), tomorrow = localDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime());
    return items.filter((x) => games.has(x.g) && (x.d === today || x.d === tomorrow))
      .map((x) => ({ key: `s:${x.g}:${x.n}:${x.d === today ? 'j' : 'v'}`, name: x.fr || x.n, today: x.d === today, note: x.note || '' }));
  }
  const releaseText = (a) => `${a.name}${a.note ? ` (${a.note.toLowerCase()})` : ''} : ${a.today ? 'c’est aujourd’hui' : 'c’est demain'}`;

  root.ClasseurAlerts = { DEFAULTS, computeAlerts, alertText, notificationFor, gamesOf, releaseAlerts, releaseText, localDay };
})(typeof self !== 'undefined' ? self : globalThis);
