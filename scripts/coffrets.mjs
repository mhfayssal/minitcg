// Coffrets de « Ça vaut le coup ? » : contenu tenu à la main (coffrets.json), prix et valeurs calculés chaque nuit.
// coffrets.json : packs = { extension TCGdex: nombre de boosters }, promo = numéros MEP, en = mots du nom Cardmarket,
// price = prix public conseillé (ou constaté en boutique si seen).
const r2 = (v) => Math.round(v * 100) / 100;

// evSets : extensions de ev.json ; promoOf(numéro) → { id, name, price } ; sealedOf(mots) → identifiant scellé ou null
export function buildCoffrets(list, evSets, promoOf, sealedOf = () => null) {
  const byId = new Map(evSets.filter((s) => !s.game).map((s) => [s.id, s]));
  const out = [], skipped = [];
  for (const c of list) {
    const packs = Object.entries(c.packs).map(([id, q]) => {
      const s = byId.get(id);
      const unit = s && (s.formats.booster?.perPack ?? Math.min(...Object.values(s.formats).map((f) => f.perPack)));
      return s && Number.isFinite(unit) ? { name: s.name, q, ev: r2(s.ev), unit } : null;
    });
    if (packs.includes(null)) { skipped.push(c.id); continue; }
    const promos = c.promo.map((n) => promoOf(n) ?? { id: null, name: '', price: null });
    out.push({ id: c.id, name: c.n, v: c.v, d: c.d, price: c.price, ...(c.seen ? { seen: true } : {}), packs, promos, sealed: sealedOf(c.en) });
  }
  return { coffrets: out, skipped };
}
