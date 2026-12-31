// « Comparer un échange » : ce que tu donnes, ce que tu reçois, qui y gagne, et comment équilibrer.
// Rien ne bouge dans le classeur avant « Valider l'échange ».

// ---------- Logique, sans écran ----------
export const FAIR = 0.1; // jusqu'à 10 % d'écart, l'échange est équitable
const r2 = (n) => Math.round(n * 100) / 100;
const gap = (give, get) => (Math.max(give, get) > 0 ? (get - give) / Math.max(give, get) : 0);
const fair = (give, get) => Math.abs(gap(give, get)) <= FAIR + 1e-9;

export function tradeVerdict(give, get, missing = 0) {
  if (missing) return { state: 'missing', diff: 0, ratio: 0 };
  if (!(give > 0) || !(get > 0)) return { state: 'empty', diff: 0, ratio: 0 };
  return { state: fair(give, get) ? 'fair' : get > give ? 'win' : 'lose', diff: r2(get - give), ratio: gap(give, get) };
}
// pool : tes cartes « À échanger » encore libres, [{ uid, eur }]. Renvoie ce qu'il faut ajouter, et de quel côté.
export function balance(give, get, pool = []) {
  const v = tradeVerdict(give, get);
  if (v.state !== 'win' && v.state !== 'lose') return null;
  const need = Math.abs(v.diff);
  if (v.state === 'win') {
    const best = pool.filter((p) => p.eur > 0 && fair(give + p.eur, get)).sort((a, b) => Math.abs(a.eur - need) - Math.abs(b.eur - need))[0];
    if (best) return { side: 'give', uid: best.uid, eur: best.eur };
  }
  const side = v.state === 'win' ? 'give' : 'get', round = Math.round(need); // un compte rond, si l'échange reste équitable
  const ok = round > 0 && (side === 'give' ? fair(give + round, get) : fair(give, get + round));
  return { side, cash: ok ? round : need };
}
// Des espèces ajoutées d'un côté annulent d'abord celles de l'autre
export function addCash(cash, side, n) {
  const net = r2(cash.get - cash.give + (side === 'get' ? n : -n));
  return { give: net < 0 ? -net : 0, get: net > 0 ? net : 0 };
}

// ---------- Écran ----------
const EMPTY = () => ({ give: [], get: [], cash: { give: 0, get: 0 } });
const TITLE = { give: 'Tu donnes', get: 'Tu reçois' };
export function createTrade(x) {
  const { $, esc, eur, toast, buzz } = x;
  let st = EMPTY(), ready = null, open = null, busy = false, saving = Promise.resolve();
  // give : { uid, qty, price } (carte du classeur) ou { card, qty, price } ; get : { card, qty, price }. price = prix corrigé à la main
  const store = () => { const c = structuredClone(st); saving = saving.then(() => x.save('trade', c)).catch(() => {}); return saving; };
  const cardOf = (i) => (i.uid ? x.ownedCard(i.uid) : i.card);
  const unit = (i) => i.price ?? r2(x.unitEur(cardOf(i)));
  const noPrice = (i) => i.price == null && !(unit(i) > 0);
  const total = (s) => r2(st[s].reduce((a, i) => a + unit(i) * i.qty, 0) + st.cash[s]);
  const maxOf = (i) => (i.uid ? cardOf(i)?.qty || 1 : 99);
  const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
  // une carte vendue ou retirée du classeur entre-temps disparaît de l'échange
  const tidy = () => { st.give = st.give.filter((i) => cardOf(i)); for (const i of st.give) i.qty = Math.min(i.qty, maxOf(i)); };
  const pool = () => x.tradeable().filter((c) => !st.give.some((i) => i.uid === c.uid)).map((c) => ({ uid: c.uid, eur: r2(x.unitEur(c)) }));

  const init = () => (ready ??= x.load('trade').then((d) => { if (d?.give && d.get && d.cash) st = d; }).catch(() => {}));
  async function show() { await init(); open = null; render(); }

  function lineHTML(s, i, k) {
    const c = cardOf(i), note = i.price != null ? 'prix corrigé' : noPrice(i) ? '' : x.priceNote(c);
    const sub = [c.number, x.langLabel(c.lang), s === 'give' && !i.uid ? 'pas dans ton classeur' : ''].filter(Boolean).join(' · ');
    return `<li class="tr-line"><button type="button" class="tr-main" data-edit="${s}:${k}" aria-expanded="${open === `${s}:${k}`}">
        ${c.img ? `<img class="thumb" src="${esc(c.img)}" alt="" loading="lazy">` : '<span class="thumb"></span>'}
        <span class="meta"><span class="name">${i.qty > 1 ? `${i.qty} × ` : ''}${esc(x.shortName(c))}</span><span class="sub">${esc(sub)}</span>${note ? `<span class="sub">${esc(note)}</span>` : ''}${noPrice(i) ? '<span class="op-check">Pas de cote : indique un prix</span>' : ''}</span>
        <span class="amt">${noPrice(i) ? '—' : eur(unit(i) * i.qty)}</span></button>
      <button type="button" class="tr-x" data-rm="${s}:${k}" aria-label="Retirer ${esc(c.name)}">×</button></li>
      ${open === `${s}:${k}` ? editHTML(s, i) : ''}`;
  }
  function editHTML(s, i) {
    const c = cardOf(i), vs = s === 'get' || !i.uid ? x.variantsOf(c) : [];
    return `<li class="op-edit tr-edit">
      ${vs.length > 1 ? `<div class="chips">${vs.map((v) => `<button type="button" data-v="${esc(v.id)}" class="${v.id === c.variant ? 'on' : ''}">${esc(v.label)} ${eur(v.eur)}</button>`).join('')}</div>` : ''}
      <label class="field">Prix retenu l’unité (€)<input id="tr-price" inputmode="decimal" value="${i.price != null ? String(i.price).replace('.', ',') : ''}" placeholder="${noPrice(i) ? 'À indiquer' : String(unit(i)).replace('.', ',')}"></label>
      ${s === 'get' && x.conditions(c).length ? `<label class="field">État<select id="tr-cond">${x.conditions(c).map((q) => `<option ${q === c.condition ? 'selected' : ''}>${esc(q)}</option>`).join('')}</select></label>` : ''}
      <div class="op-qty"><button type="button" class="btn ghost" data-q="-1" aria-label="Un exemplaire de moins" ${i.qty > 1 ? '' : 'disabled'}>−</button><span>${i.qty}</span><button type="button" class="btn ghost" data-q="1" aria-label="Un exemplaire de plus" ${i.qty < maxOf(i) ? '' : 'disabled'}>+</button><button type="button" class="btn tr-ok" data-done="1">OK</button></div></li>`;
  }
  function sideHTML(s) {
    const cash = st.cash[s];
    return `<div class="panel tr-side"><div class="tr-head"><h2>${TITLE[s]}</h2><strong data-total="${s}">${eur(total(s))}</strong></div>
      <ul class="rows">${st[s].map((i, k) => lineHTML(s, i, k)).join('')}
        ${cash ? `<li class="tr-line"><span class="tr-main"><span class="thumb tr-coin" aria-hidden="true">€</span><span class="meta"><span class="name">En espèces</span></span><span class="amt">${eur(cash)}</span></span><button type="button" class="tr-x" data-nocash="${s}" aria-label="Retirer les espèces">×</button></li>` : ''}</ul>
      <div class="tr-add"><button type="button" class="btn ghost" data-scan="${s}">Scanner</button><button type="button" class="btn ghost" data-find="${s}">${s === 'give' ? 'Mon classeur' : 'Chercher'}</button><button type="button" class="btn ghost" data-cash="${s}">Espèces</button></div></div>`;
  }
  function topHTML() {
    const a = total('give'), b = total('get'), missing = [...st.give, ...st.get].filter(noPrice).length;
    const v = tradeVerdict(a, b, missing), hint = missing ? null : balance(a, b, pool());
    const title = { empty: 'Ajoute ce qui s’échange', missing: 'Il manque un prix', fair: 'Échange équitable', win: `Tu gagnes ${eur(v.diff)}`, lose: `Tu perds ${eur(-v.diff)}` }[v.state];
    const sub = { empty: 'Des cartes, ou des espèces, de chaque côté.', missing: `${plural(missing, 'carte')} sans cote : touche-${missing > 1 ? 'les' : 'la'} pour indiquer un prix.` }[v.state] ?? `Écart de ${Math.round(Math.abs(v.ratio) * 100)} %`;
    const card = hint?.uid && x.ownedCard(hint.uid);
    const text = card ? `Pour équilibrer, ajoute ${esc(x.shortName(card))} (${eur(hint.eur)}), de ta liste « À échanger ».`
      : hint?.side === 'give' ? `Pour équilibrer, ajoute ${eur(hint.cash)} en espèces.` : hint ? `Pour équilibrer, demande ${eur(hint.cash)} en espèces.` : '';
    return `<div class="tr-verdict" role="status"><b>${title}</b><span>${sub}</span></div>
      <div class="tr-bar is-${v.state}" aria-hidden="true"><u></u><i style="left:${50 + Math.max(-1, Math.min(1, v.ratio * 1.4)) * 46}%"></i></div>
      <div class="tr-scale" aria-hidden="true"><span>Tu perds</span><span>Équitable</span><span>Tu gagnes</span></div>
      ${hint ? `<div class="tr-hint"><p>${text}</p><button type="button" class="btn" data-fix="1">Équilibrer</button></div>` : ''}`;
  }
  function render() {
    tidy();
    const some = st.give.length + st.get.length > 0;
    $('#trade-body').innerHTML = `<div id="tr-top">${topHTML()}</div>
      ${sideHTML('give')}${sideHTML('get')}
      ${some ? '<button type="button" class="btn foil wide" data-commit="1">Valider l’échange</button>' : ''}
      ${some || st.cash.give || st.cash.get ? '<button type="button" class="btn ghost wide" data-clear="1">Tout effacer</button>' : ''}
      <p class="hint small">Les cotes sont des moyennes : l’état de la carte compte aussi. Pokémon JP et les autres jeux viennent du marché américain, converti en euros.</p>`;
    const p = $('#tr-price');
    // pendant la frappe, seuls le verdict et les totaux changent : le champ garde le curseur et le bouton touché ensuite reste en place
    if (p) p.oninput = () => {
      const i = current(), t = p.value.trim(), n = t ? x.num(t) : null;
      if (!i || (t && (n == null || n < 0))) return;
      i.price = t ? r2(n) : null;
      store();
      $('#tr-top').innerHTML = topHTML();
      for (const s of ['give', 'get']) $(`[data-total=${s}]`).textContent = eur(total(s));
      $(`[data-edit="${open}"] .amt`).textContent = noPrice(i) ? '—' : eur(unit(i) * i.qty);
      $(`[data-edit="${open}"] .op-check`)?.remove();
    };
    const q = $('#tr-cond');
    if (q) q.onchange = () => { const i = current(); if (i) { i.card.condition = q.value; store(); } };
    x.track();
  }
  const at = (key) => { const [s, k] = key.split(':'); return { s, k: Number(k), i: st[s]?.[Number(k)] }; };
  const current = () => (open ? at(open).i : null);
  const change = () => { store(); render(); };

  // ----- Ajouter -----
  function giveOwned(c) {
    const it = st.give.find((i) => i.uid === c.uid);
    if (it && it.qty >= maxOf(it)) { toast(`Tu n’en as que ${maxOf(it)}`); return false; }
    if (it) it.qty++; else st.give.push({ uid: c.uid, qty: 1, price: null });
    return true;
  }
  // carte trouvée par le scan ou la recherche
  async function pick(s, card) {
    await init();
    open = null;
    const { qty = 1, ...rest } = card;
    if (s === 'give') {
      const same = x.matchOwned(card), free = same.find((c) => (st.give.find((i) => i.uid === c.uid)?.qty ?? 0) < (c.qty || 1));
      if (free) for (let n = 0; n < Math.min(qty, free.qty || 1); n++) { if (!giveOwned(free)) break; }
      else if (same.length) toast('Tous tes exemplaires sont déjà dans l’échange');
      else st.give.push({ card: rest, qty, price: null });
    } else {
      const it = rest.refId != null && !rest.grading && st.get.find((i) => i.card.source === rest.source && String(i.card.refId) === String(rest.refId) && i.card.variant === rest.variant && !i.card.grading);
      if (it) it.qty += qty; else st.get.push({ card: rest, qty, price: null });
    }
    buzz(18);
    await store();
    x.back();
    render();
  }
  function openMine() {
    let q = '';
    const list = () => {
      const words = x.norm(q).split(/\s+/).filter(Boolean), tagged = new Set(x.tradeable().map((c) => c.uid));
      const all = x.owned().filter((c) => words.every((w) => x.norm(`${c.name} ${c.set} ${c.number} ${c.lang}`).includes(w)))
        .sort((a, b) => tagged.has(b.uid) - tagged.has(a.uid) || x.unitEur(b) - x.unitEur(a));
      return `${all.slice(0, 60).map((c) => { const n = st.give.find((i) => i.uid === c.uid)?.qty ?? 0; return `<li class="${n ? 'picked' : ''}"><button type="button" class="tr-main" data-mine="${esc(c.uid)}">${c.img ? `<img class="thumb" src="${esc(c.img)}" alt="" loading="lazy">` : '<span class="thumb"></span>'}
        <span class="meta"><span class="name">${esc(x.shortName(c))}</span><span class="sub">${esc([c.number, x.langLabel(c.lang), tagged.has(c.uid) ? 'À échanger' : ''].filter(Boolean).join(' · '))}</span>${n ? `<span class="op-check">Dans l’échange${n > 1 ? ` ×${n}` : ''}</span>` : ''}</span>
        <span class="amt">${x.unitEur(c) ? eur(x.unitEur(c)) : '—'}</span></button></li>`; }).join('')
        || `<li class="empty">${x.owned().length ? 'Aucune carte à ce nom.' : 'Ton classeur est vide : scanne la carte à la place.'}</li>`}${all.length > 60 ? '<li class="empty">Tape un nom pour voir les autres.</li>' : ''}`;
    };
    const sheet = $('#sheet');
    $('#sheet-body').innerHTML = `<div class="sheet-inner tr-pick"><div class="grabber"></div><h2>Ce que tu donnes</h2>
      <input id="tr-q" type="search" placeholder="Nom, set ou numéro" aria-label="Chercher dans mon classeur" autocomplete="off">
      <ul class="rows" id="tr-mine">${list()}</ul><button type="button" class="btn foil wide" data-close="1">Terminé</button></div>`;
    $('#tr-q').oninput = (e) => { q = e.target.value; $('#tr-mine').innerHTML = list(); };
    sheet.onclick = (e) => {
      if (e.target === sheet || e.target.closest('[data-close]')) return sheet.close();
      const c = x.ownedCard(e.target.closest('[data-mine]')?.dataset.mine);
      if (!c || !giveOwned(c)) return;
      buzz(); open = null; change();
      $('#tr-mine').innerHTML = list();
    };
    sheet.showModal();
  }
  function openCash(s) {
    const sheet = $('#sheet');
    $('#sheet-body').innerHTML = `<div class="sheet-inner"><div class="grabber"></div><h2>${s === 'give' ? 'Espèces que tu donnes' : 'Espèces que tu reçois'}</h2>
      <form id="tr-cash"><label class="field">Montant (€)<input name="n" inputmode="decimal" autocomplete="off" value="${st.cash[s] ? String(st.cash[s]).replace('.', ',') : ''}" placeholder="Ex. 5"></label><button class="btn foil wide">Enregistrer</button></form></div>`;
    sheet.onclick = (e) => { if (e.target === sheet) sheet.close(); };
    $('#tr-cash').onsubmit = (e) => {
      e.preventDefault();
      const t = e.target.n.value.trim(), n = t ? x.num(t) : 0;
      if (n == null || n < 0 || n > 1e6) return toast('Montant illisible');
      st.cash[s] = r2(n);
      sheet.close(); change();
    };
    sheet.showModal();
    $('#tr-cash').n.focus();
  }

  // ----- Valider -----
  async function commit() {
    tidy();
    for (const s of ['give', 'get']) { const k = st[s].findIndex(noPrice); if (k >= 0) { open = `${s}:${k}`; render(); $('#tr-price')?.focus(); return toast('Indique un prix pour cette carte'); } }
    if (!(st.give.length || st.cash.give) || !(st.get.length || st.cash.get)) return toast('Il manque un côté de l’échange');
    const out = st.give.filter((i) => i.uid).reduce((a, i) => a + i.qty, 0), inn = st.get.reduce((a, i) => a + i.qty, 0);
    const parts = [out && `${plural(out, 'carte')} ${out > 1 ? 'sortent' : 'sort'} de ton classeur`, inn && `${plural(inn, 'carte')} y ${inn > 1 ? 'entrent' : 'entre'}`].filter(Boolean);
    if (!confirm(`Valider l’échange ?${parts.length ? ` ${parts.join(', ')}.` : ''}`)) return;
    busy = true; // un double appui ne doit pas valider deux fois
    try {
      await x.commit(st.give.filter((i) => i.uid).map((i) => ({ uid: i.uid, qty: i.qty, eur: unit(i) })), st.get.map((i) => ({ card: i.card, qty: i.qty, eur: unit(i) })));
      st = EMPTY(); open = null;
      await store();
      buzz(30);
      render();
      x.done();
      toast('Échange validé, classeur à jour');
    } catch (e) { toast(`Échange impossible : ${e.message}`); } finally { busy = false; }
  }

  $('#trade-body').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b || busy) return;
    const d = b.dataset, i = current();
    if (d.edit) { open = open === d.edit ? null : d.edit; render(); const c = current() && cardOf(current()); if (c) x.loadVariants(c).then((ok) => { if (ok && open === d.edit) render(); }); return; }
    if (d.done) { open = null; return render(); }
    if (d.rm) { const t = at(d.rm); st[t.s].splice(t.k, 1); open = null; return change(); }
    if (d.nocash) { st.cash[d.nocash] = 0; return change(); }
    if (d.scan) return x.scan(d.scan);
    if (d.find) return d.find === 'give' ? openMine() : x.find('get');
    if (d.cash) return openCash(d.cash);
    if (d.v && i) { x.setVariant(i.card, d.v); i.price = null; return change(); }
    if (d.q && i) { i.qty = Math.max(1, Math.min(maxOf(i), i.qty + Number(d.q))); return change(); }
    if (d.fix) {
      const h = balance(total('give'), total('get'), pool());
      if (h?.uid) giveOwned(x.ownedCard(h.uid)); else if (h) st.cash = addCash(st.cash, h.side, h.cash);
      open = null; buzz(18);
      return change();
    }
    if (d.clear) { if (!confirm('Effacer cet échange ? Ton classeur ne change pas.')) return; st = EMPTY(); open = null; return change(); }
    if (d.commit) commit();
  };
  return { show, pick };
}
