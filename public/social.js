// Partage du classeur (lien public, image) et teams. Données Firestore :
//   profiles/{uid}            nom, photo, stats, public (lien public actif), teams (ids, 5 max)
//   profiles/{uid}/cards/{id} version publique des cartes (sans prix payé)
//   teams/{id}                nom, owner, members, memberInfo, inviteCode, joins
import { loadFirebase } from './sync.js';

export const MAX_TEAMS = 5;
const SITE = () => location.origin + location.pathname;
export const shareUrl = (uid) => `${SITE()}#/c/${uid}`;
// Invitation en paramètres (et non après #) : le lien survit à l'ouverture dans Chrome depuis une autre appli.
export const inviteUrl = (team) => `${SITE()}?j=${encodeURIComponent(team.id)}&c=${encodeURIComponent(team.inviteCode)}&n=${encodeURIComponent(team.name)}`;
// Lit une invitation, ancien format (#/join/id/code/nom) ou nouveau (?j=…&c=…&n=…), dans un lien ou un texte collé
export function parseInvite(text) {
  const t = String(text ?? '');
  const q = t.match(/[?&]j=([^&\s#]+)&c=([^&\s#]+)(?:&n=([^&\s#]*))?/);
  if (q) return { id: decodeURIComponent(q[1]), code: decodeURIComponent(q[2]), name: decodeURIComponent(q[3] || 'la team') };
  const h = t.match(/#\/join\/([^/\s]+)\/([^/\s]+)(?:\/([^\s]*))?/);
  if (h) return { id: h[1], code: h[2], name: decodeURIComponent(h[3] || 'la team') };
  return null;
}

const code = () => {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => a[b % a.length]).join('');
};

export async function fetchProfile(uid) {
  const { db, F } = await loadFirebase();
  const d = await F.getDoc(F.doc(db, 'profiles', uid));
  return d.exists() ? { uid, ...d.data() } : null;
}

export async function fetchCards(uid) {
  const { db, F } = await loadFirebase();
  const snap = await F.getDocs(F.collection(db, 'profiles', uid, 'cards'));
  return snap.docs.map((d) => d.data());
}

export async function setPublic(uid, on) {
  const { db, F } = await loadFirebase();
  await F.setDoc(F.doc(db, 'profiles', uid), { public: !!on, updatedAt: Date.now() }, { merge: true });
}

async function setProfileTeams(uid, ids) {
  const { db, F } = await loadFirebase();
  await F.setDoc(F.doc(db, 'profiles', uid), { teams: ids.slice(0, MAX_TEAMS) }, { merge: true });
}

let identity = (user) => ({ name: user.displayName || 'Collectionneur', photo: user.photoURL || '' });
export const setIdentity = (fn) => { identity = () => JSON.parse(JSON.stringify(fn())); };
const info = (user) => identity(user);

export async function myTeams(user) {
  const { db, F } = await loadFirebase();
  const q = F.query(F.collection(db, 'teams'), F.where('members', 'array-contains', user.uid));
  const snap = await F.getDocs(q);
  const teams = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  // la liste des teams du profil sert aux règles de sécurité : on la garde à jour
  await setProfileTeams(user.uid, teams.map((t) => t.id)).catch(() => {});
  return teams;
}

export async function createTeam(user, name, current = []) {
  if (current.length >= MAX_TEAMS) throw new Error(`${MAX_TEAMS} teams au maximum`);
  const { db, F } = await loadFirebase();
  const ref = F.doc(F.collection(db, 'teams'));
  const team = { name: name.trim().slice(0, 40) || 'Ma team', owner: user.uid, members: [user.uid], memberInfo: { [user.uid]: info(user) }, inviteCode: code(), createdAt: Date.now() };
  await F.setDoc(ref, team);
  await setProfileTeams(user.uid, [...current.map((t) => t.id), ref.id]);
  return { id: ref.id, ...team };
}

export async function joinTeam(user, teamId, inviteCode, current = []) {
  if (current.some((t) => t.id === teamId)) return;
  if (current.length >= MAX_TEAMS) throw new Error(`${MAX_TEAMS} teams au maximum`);
  const { db, F } = await loadFirebase();
  await F.updateDoc(F.doc(db, 'teams', teamId), {
    members: F.arrayUnion(user.uid),
    [`memberInfo.${user.uid}`]: info(user),
    [`joins.${user.uid}`]: inviteCode,
  });
  await setProfileTeams(user.uid, [...current.map((t) => t.id), teamId]);
}

export async function leaveTeam(user, team, current = []) {
  const { db, F } = await loadFirebase();
  await F.updateDoc(F.doc(db, 'teams', team.id), { members: F.arrayRemove(user.uid), [`memberInfo.${user.uid}`]: F.deleteField() });
  await setProfileTeams(user.uid, current.filter((t) => t.id !== team.id).map((t) => t.id));
}

export async function deleteTeam(user, team, current = []) {
  const { db, F } = await loadFirebase();
  await F.deleteDoc(F.doc(db, 'teams', team.id));
  await setProfileTeams(user.uid, current.filter((t) => t.id !== team.id).map((t) => t.id));
}

export async function newInviteCode(team) {
  const { db, F } = await loadFirebase();
  const c = code();
  await F.updateDoc(F.doc(db, 'teams', team.id), { inviteCode: c });
  return c;
}

// ---------- Image à partager ----------
function loadImg(url) {
  return new Promise((res) => {
    if (!url) return res(null);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const t = setTimeout(() => res(null), 5000);
    img.onload = () => { clearTimeout(t); res(img); };
    img.onerror = () => { clearTimeout(t); res(null); };
    img.src = url;
  });
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Carte récap 1080×1350 (format Instagram) : nom, valeur, nombre de cartes, 3 plus belles cartes.
export async function shareImage({ name, total, count, games, top }, { withImages = true } = {}) {
  await document.fonts?.ready;
  const W = 1080, H = 1350;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const bg = ctx.createRadialGradient(W / 2, -200, 100, W / 2, 200, 1100);
  bg.addColorStop(0, '#2a2553'); bg.addColorStop(1, '#17152a');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  const foil = ctx.createLinearGradient(140, 0, 940, 0);
  ['#8ee8dc', '#b9a2ff', '#ffbfdc', '#ffe6a3'].forEach((col, i) => foil.addColorStop(i / 3, col));
  const font = '"Bricolage Grotesque", system-ui, sans-serif';

  // éventail des 3 plus belles cartes
  const imgs = withImages ? await Promise.all(top.slice(0, 3).map((t) => loadImg(t.img))) : [];
  const order = [1, 0, 2];
  const pos = [{ r: -0.24, dx: -230, s: 0.9 }, { r: 0, dx: 0, s: 1.08 }, { r: 0.24, dx: 230, s: 0.9 }];
  order.forEach((k, slot) => {
    const card = top[k];
    if (!card) return;
    const p = pos[slot];
    const cw = 300 * p.s, ch = cw * 88 / 63;
    ctx.save();
    ctx.translate(W / 2 + p.dx, 640);
    ctx.rotate(p.r);
    ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 40; ctx.shadowOffsetY = 18;
    roundRect(ctx, -cw / 2, -ch + 120, cw, ch, 18);
    ctx.fillStyle = '#2b2747'; ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.clip();
    if (imgs[k]) ctx.drawImage(imgs[k], -cw / 2, -ch + 120, cw, ch);
    else {
      ctx.fillStyle = '#9d97b8'; ctx.font = `600 30px ${font}`; ctx.textAlign = 'center';
      ctx.fillText(card.name.slice(0, 16), 0, -ch / 2 + 120);
    }
    ctx.restore();
  });

  ctx.textAlign = 'center';
  ctx.fillStyle = '#9d97b8'; ctx.font = `500 40px ${font}`;
  ctx.fillText(`Le classeur de ${name}`, W / 2, 110);
  ctx.fillStyle = foil; ctx.font = `800 150px ${font}`;
  ctx.fillText(total, W / 2, 940);
  ctx.fillStyle = '#efeaf8'; ctx.font = `500 42px ${font}`;
  ctx.fillText(`${count} carte${count > 1 ? 's' : ''}${games ? ` · ${games}` : ''}`, W / 2, 1015);
  // mention des 3 cartes
  ctx.fillStyle = '#9d97b8'; ctx.font = `400 34px ${font}`;
  top.slice(0, 3).forEach((t, i) => ctx.fillText(`${t.name} · ${t.value}`, W / 2, 1105 + i * 50));
  ctx.fillStyle = foil; ctx.fillRect(W / 2 - 60, H - 90, 120, 6);
  ctx.fillStyle = '#9d97b8'; ctx.font = `500 28px ${font}`;
  ctx.fillText('Classeur', W / 2, H - 40);

  try {
    return await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('image'))), 'image/png'));
  } catch (e) {
    // une image distante interdit l'export (CORS) : on refait la carte sans les illustrations
    if (withImages) return shareImage({ name, total, count, games, top }, { withImages: false });
    throw e;
  }
}
