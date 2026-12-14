// Alertes de prix, partagées entre l'appli et le service worker (script classique : pas d'import/export).
// Règles : objectif de wishlist atteint ; carte du classeur qui a bougé d'au moins `threshold` % sur 7 jours.
(function (root) {
  const DEFAULTS = { wish: true, moves: true, threshold: 20, minEur: 2, notify: false };
  const isoDay = (t) => new Date(t).toISOString().slice(0, 10);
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

  root.ClasseurAlerts = { DEFAULTS, computeAlerts, alertText, notificationFor };
})(typeof self !== 'undefined' ? self : globalThis);
