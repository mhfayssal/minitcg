// Compte facultatif et synchronisation du classeur avec Firebase (Google + Firestore).
// Le classeur reste stocké sur l'appareil ; le compte sert de sauvegarde et de synchro entre appareils.
// Données : users/{uid}/cards/{uid carte} (un document par carte) et users/{uid}/meta/history.

export const firebaseConfig = {
  apiKey: 'AIzaSyB39e3bV00GMLITUSIZa47CUENhKw_bUqk',
  authDomain: 'minitcg-bb0b0.firebaseapp.com',
  projectId: 'minitcg-bb0b0',
  storageBucket: 'minitcg-bb0b0.firebasestorage.app',
  messagingSenderId: '973700907507',
  appId: '1:973700907507:web:5918da0cee8e86cd195286',
};
const CDN = globalThis.FIREBASE_CDN ?? 'https://www.gstatic.com/firebasejs/13.5.0';
const FLAG = 'classeur-sync';

// ---------- Logique pure (testable sans Firebase) ----------
const clean = (c) => JSON.parse(JSON.stringify(c)); // Firestore refuse les undefined

// Fusion à la première connexion : union par uid, la version modifiée le plus récemment gagne.
export function mergeCollections(local, remote) {
  const byUid = new Map(local.map((c) => [c.uid, c]));
  for (const r of remote) {
    const l = byUid.get(r.uid);
    if (!l || (r.updatedAt ?? 0) > (l.updatedAt ?? 0)) byUid.set(r.uid, r);
  }
  return [...byUid.values()];
}

// Ce qui a changé depuis la dernière synchro : cartes à envoyer, uid à supprimer.
export function diffForPush(collection, synced, now = Date.now()) {
  const upserts = [];
  const seen = new Set();
  for (const c of collection) {
    seen.add(c.uid);
    const { updatedAt, ...rest } = c;
    const sig = JSON.stringify(rest);
    if (synced.get(c.uid) !== sig) {
      c.updatedAt = now;
      upserts.push({ card: clean(c), sig });
    }
  }
  const deletes = [...synced.keys()].filter((uid) => !seen.has(uid));
  return { upserts, deletes };
}
const sigOf = (c) => { const { updatedAt, ...rest } = c; return JSON.stringify(rest); };

// classeurs modèles : le plus récent l'emporte, les suppressions sont gardées comme marques
export function mergeBinders(a = [], b = []) {
  const m = new Map();
  for (const x of [...a, ...b]) {
    const cur = m.get(x.id);
    if (!cur || (x.updatedAt ?? 0) > (cur.updatedAt ?? 0)) m.set(x.id, x);
  }
  return [...m.values()];
}

export function mergeHistory(a = [], b = []) {
  const m = new Map(b.map((h) => [h.day, h]));
  for (const h of a) m.set(h.day, h); // l'appareil gagne pour un même jour
  return [...m.values()].sort((x, y) => x.day.localeCompare(y.day)).slice(-730);
}

// ---------- Firebase ----------
let fbP = null;
export function loadFirebase() {
  fbP ??= Promise.all([
    import(`${CDN}/firebase-app.js`),
    import(`${CDN}/firebase-auth.js`),
    import(`${CDN}/firebase-firestore.js`),
  ]).then(([appM, A, F]) => {
    const app = appM.initializeApp(firebaseConfig);
    return { auth: A.getAuth(app), db: F.getFirestore(app), A, F };
  }).catch((e) => { fbP = null; throw e; });
  return fbP;
}

// Version publique d'une carte (lien public et teams) : jamais le prix payé ni l'objectif de wishlist.
// listes visibles par les amis (teams, lien public) ; les autres restent privées
export const SHARED_TAGS = ['À vendre', 'À échanger'];
export function publicCard(c, valueEur) {
  return clean({
    uid: c.uid, source: c.source, refId: c.refId ?? null, name: c.name, set: c.set ?? '', number: c.number ?? '',
    rarity: c.rarity ?? '', img: c.img ?? '', game: c.game ?? 'Autre', lang: c.lang ?? '', qty: c.qty || 1,
    condition: c.condition ?? '', variant: c.variant ?? '', list: c.list === 'wish' ? 'wish' : 'owned',
    value: Math.round((valueEur || 0) * 100) / 100, addedAt: c.addedAt ?? 0,
    tags: (c.tags ?? []).filter((t) => SHARED_TAGS.includes(t)),
    grading: c.grading ? { co: c.grading.co ?? '', grade: c.grading.grade ?? '', ...(c.grading.coName ? { coName: c.grading.coName } : {}) } : null,
  });
}
const PROJ_VERSION = 3; // 2 : ajout du gradage ; 3 : listes à vendre / à échanger

export function createSync({ getCollection, getHistory, getBinders = () => [], applyBinders, onState, applyRemote, project, getProfile }) {
  let bindersSig = '';
  let user = null;
  let synced = new Map();
  let unsub = [];
  let timer = null;
  let pushing = false;
  let again = false;
  let state = 'off';
  const set = (s, extra = {}) => { state = s; onState?.({ state: s, user, ...extra }); };

  async function attach(u) {
    if (user?.uid === u.uid) return;
    user = u;
    const { db, F } = await loadFirebase();
    set('syncing');
    const cardsRef = F.collection(db, 'users', u.uid, 'cards');
    const histRef = F.doc(db, 'users', u.uid, 'meta', 'history');
    const bindersRef = F.doc(db, 'users', u.uid, 'meta', 'binders');
    try {
      const [snap, hist] = await Promise.all([F.getDocs(cardsRef), F.getDoc(histRef)]);
      const remote = snap.docs.map((d) => d.data());
      synced = new Map(remote.map((c) => [c.uid, sigOf(c)]));
      const merged = mergeCollections(getCollection(), remote);
      const history = mergeHistory(getHistory(), hist.exists() ? hist.data().items : []);
      try {
        const bd = await F.getDoc(bindersRef);
        const mergedB = mergeBinders(getBinders(), bd.exists() ? bd.data().items : []);
        if (JSON.stringify(mergedB) !== JSON.stringify(getBinders())) await applyBinders?.(mergedB);
      } catch {}
      await applyRemote(merged, history, { first: true, added: merged.length - getCollection().length });
      await push(true);
      await ensureProjection();
    } catch (e) {
      set('error', { message: e.message });
      return;
    }
    // changements venant des autres appareils
    unsub.push(F.onSnapshot(cardsRef, (s) => {
      if (s.metadata.hasPendingWrites) return;
      let col = getCollection();
      let changed = false;
      for (const ch of s.docChanges()) {
        const r = ch.doc.data();
        const id = ch.doc.id;
        if (ch.type === 'removed') {
          if (!synced.has(id)) continue;
          synced.delete(id);
          col = col.filter((c) => c.uid !== id);
          changed = true;
        } else {
          const sig = sigOf(r);
          if (synced.get(id) === sig) continue;
          synced.set(id, sig);
          const local = col.find((c) => c.uid === id);
          if (!local || (r.updatedAt ?? 0) >= (local.updatedAt ?? 0)) {
            col = local ? col.map((c) => (c.uid === id ? r : c)) : [...col, r];
            changed = true;
          }
        }
      }
      if (changed) applyRemote(col, null, { first: false });
    }, (e) => set('error', { message: e.message })));
    unsub.push(F.onSnapshot(bindersRef, (d) => {
      if (d.metadata.hasPendingWrites || !d.exists()) return;
      const mergedB = mergeBinders(getBinders(), d.data().items ?? []);
      const sig = JSON.stringify(mergedB);
      if (sig !== JSON.stringify(getBinders())) { bindersSig = sig; applyBinders?.(mergedB); }
    }, () => {}));
  }

  async function push(force = false) {
    if (!user) return;
    if (pushing) { again = true; return; }
    pushing = true;
    const { db, F } = await loadFirebase();
    try {
      const { upserts, deletes } = diffForPush(getCollection(), synced);
      if (upserts.length || deletes.length || force) set('syncing');
      const byUid = new Map(getCollection().map((c) => [c.uid, c]));
      const ops = [
        ...upserts.map((u) => (b) => b.set(F.doc(db, 'users', user.uid, 'cards', u.card.uid), u.card)),
        ...deletes.map((id) => (b) => b.delete(F.doc(db, 'users', user.uid, 'cards', id))),
        // version publique, lue par le lien public et les teams
        ...upserts.map((u) => (b) => {
          const pub = project(byUid.get(u.card.uid) ?? u.card);
          const ref = F.doc(db, 'profiles', user.uid, 'cards', u.card.uid);
          return pub ? b.set(ref, pub) : b.delete(ref);
        }),
        ...deletes.map((id) => (b) => b.delete(F.doc(db, 'profiles', user.uid, 'cards', id))),
      ];
      for (let i = 0; i < ops.length; i += 400) {
        const batch = F.writeBatch(db);
        ops.slice(i, i + 400).forEach((op) => op(batch));
        await batch.commit();
      }
      upserts.forEach((u) => synced.set(u.card.uid, u.sig));
      deletes.forEach((id) => synced.delete(id));
      await F.setDoc(F.doc(db, 'users', user.uid, 'meta', 'history'), { items: getHistory().slice(-730), updatedAt: Date.now() });
      const bsig = JSON.stringify(getBinders());
      if (bsig !== bindersSig) { await F.setDoc(F.doc(db, 'users', user.uid, 'meta', 'binders'), { items: JSON.parse(bsig), updatedAt: Date.now() }); bindersSig = bsig; }
      await writeProfile();
      set('ok', { at: Date.now() });
    } catch (e) {
      set(navigator.onLine === false ? 'offline' : 'error', { message: e.message });
    } finally {
      pushing = false;
      if (again) { again = false; schedule(); }
    }
  }

  // fiche publique : nom, photo, statistiques (les champs « public » et « teams » sont gérés ailleurs)
  async function writeProfile(extra = {}) {
    const { db, F } = await loadFirebase();
    await F.setDoc(F.doc(db, 'profiles', user.uid), clean({
      name: user.displayName || 'Collectionneur', photo: user.photoURL || '', ...getProfile(), ...extra, updatedAt: Date.now(),
    }), { merge: true });
  }

  // première fois : recopie toutes les cartes dans leur version publique
  async function ensureProjection() {
    const { db, F } = await loadFirebase();
    const prof = await F.getDoc(F.doc(db, 'profiles', user.uid));
    if (prof.exists() && prof.data().projVersion === PROJ_VERSION) return;
    const cards = getCollection();
    for (let i = 0; i < cards.length; i += 400) {
      const batch = F.writeBatch(db);
      cards.slice(i, i + 400).forEach((c) => {
        const pub = project(c);
        const ref = F.doc(db, 'profiles', user.uid, 'cards', c.uid);
        if (pub) batch.set(ref, pub); else batch.delete(ref);
      });
      await batch.commit();
    }
    await writeProfile({ projVersion: PROJ_VERSION });
  }

  function schedule() {
    if (!user) return;
    clearTimeout(timer);
    timer = setTimeout(() => push(), 1200);
  }

  let listening = false;
  async function listen() {
    if (listening) return;
    listening = true;
    const { auth, A } = await loadFirebase();
    A.onAuthStateChanged(auth, (u) => {
      if (u) attach(u);
      else if (user) { detach(); set('off'); }
    });
  }

  async function start() {
    if (localStorage.getItem(FLAG) !== '1') { set('off'); return; }
    try { await listen(); } catch (e) { set('offline', { message: e.message }); }
  }

  async function signIn() {
    const { auth, A } = await loadFirebase();
    const provider = new A.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    localStorage.setItem(FLAG, '1');
    let cred;
    try {
      cred = await A.signInWithPopup(auth, provider);
    } catch (e) {
      if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
        return A.signInWithRedirect(auth, provider);
      }
      if (!user) localStorage.removeItem(FLAG);
      throw e;
    }
    if (cred?.user) {
      await attach(cred.user);
      listen();
    }
  }

  function detach() {
    unsub.forEach((f) => f());
    unsub = [];
    user = null;
    synced = new Map();
  }

  async function signOut() {
    const { auth, A } = await loadFirebase();
    detach();
    localStorage.removeItem(FLAG);
    await A.signOut(auth);
    set('off');
  }

  return { start, signIn, signOut, schedule, get user() { return user; }, get state() { return state; } };
}
