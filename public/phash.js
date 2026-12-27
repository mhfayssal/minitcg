// Empreinte visuelle d'une carte (« perceptual hash », 64 bits) : partagée par l'appli et la génération nocturne,
// pour que les deux calculent exactement la même chose.
// Entrée : 128 × 128 niveaux de gris. On moyenne par blocs de 4 × 4 (32 × 32), on passe en fréquences (DCT)
// et on garde les 8 × 8 basses fréquences : la forme générale de l'illustration, insensible au flou, à la
// luminosité et aux petits décalages, mais différente d'une carte à l'autre.

const N = 32;
const COS = (() => {
  const t = new Float64Array(N * N);
  for (let u = 0; u < N; u++) for (let x = 0; x < N; x++) t[u * N + x] = Math.cos(((2 * x + 1) * u * Math.PI) / (2 * N));
  return t;
})();

export const BITS = 128;
// fréquences (u, v) triées par u + v, sans la composante continue en tête de liste (elle sert de référence)
const ZIGZAG = (() => {
  const all = [];
  for (let u = 0; u < 16; u++) for (let v = 0; v < 16; v++) all.push([u, v]);
  all.sort((a, b) => (a[0] + a[1]) - (b[0] + b[1]) || a[0] - b[0]);
  return all.slice(0, BITS);
})();

export function hashGray128(gray) {
  // 128 × 128 → 32 × 32 par moyenne de blocs
  const g = new Float64Array(N * N);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) g[(y >> 2) * N + (x >> 2)] += gray[y * 128 + x] / 16;
  // DCT 2D des basses fréquences, dans l'ordre « zigzag » (u + v croissant) : on en garde 128
  // en deux passes (colonnes puis lignes) : même résultat, six fois moins d'opérations
  const col = new Float64Array(16 * N);
  for (let u = 0; u < 16; u++) for (let y = 0; y < N; y++) {
    const cy = COS[u * N + y];
    for (let x = 0; x < N; x++) col[u * N + x] += g[y * N + x] * cy;
  }
  const coef = [];
  for (const [u, v] of ZIGZAG) {
    let s = 0;
    for (let x = 0; x < N; x++) s += col[u * N + x] * COS[v * N + x];
    coef.push(s);
  }
  const sorted = coef.slice(1).sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  let hex = '';
  for (let i = 0; i < BITS; i += 4) {
    let n = 0;
    for (let k = 0; k < 4; k++) n = (n << 1) | (coef[i + k] > med ? 1 : 0);
    hex += n.toString(16);
  }
  return hex;
}

// Distance entre deux empreintes : nombre de bits différents (0 = identiques, BITS / 2 = sans rapport)
const POP = Array.from({ length: 16 }, (_, i) => (i & 1) + ((i >> 1) & 1) + ((i >> 2) & 1) + ((i >> 3) & 1));
export function hamming(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += POP[parseInt(a[i], 16) ^ parseInt(b[i], 16)];
  return d;
}

// ---------- Recadrage et variantes, communs à l'appli et à la génération ----------
// gray : niveaux de gris W × H. Rééchantillonne la zone (x, y, w, h) en 128 × 128 (4 points par pixel).
export function grayResample(gray, W, H, x, y, w, h) {
  const out = new Float64Array(128 * 128);
  // positions et poids calculés une fois par colonne et par ligne (deux points par pixel dans chaque sens)
  const axis = (from, size, max) => {
    const at = new Int32Array(256), f = new Float64Array(256), step = size / 128;
    for (let i = 0; i < 256; i++) {
      const p = Math.min(max - 1.001, Math.max(0, from + ((i >> 1) + 0.25) * step + (i & 1 ? step / 2 : 0)));
      at[i] = p | 0; f[i] = p - at[i];
    }
    return [at, f];
  };
  const [X, FX] = axis(x, w, W), [Y, FY] = axis(y, h, H);
  for (let j = 0; j < 256; j++) {
    const r = Y[j] * W, fy = FY[j], gy = 1 - fy, o = (j >> 1) * 128;
    for (let i = 0; i < 256; i++) {
      const k = r + X[i], fx = FX[i], gx = 1 - fx;
      out[o + (i >> 1)] += ((gray[k] * gx + gray[k + 1] * fx) * gy + (gray[k + W] * gx + gray[k + W + 1] * fx) * fy) / 4;
    }
  }
  return out;
}

export const hashRegion = (gray, W, H, x, y, w, h) => hashGray128(grayResample(gray, W, H, x, y, w, h));

// Plusieurs cadrages autour de la carte repérée (échelle et décalage), pour rattraper un repérage approximatif
// quick : carte bien repérée, on se contente des cadrages proches (4 fois plus rapide)
export function hashVariants(gray, W, H, rect, quick = false) {
  const steps = quick ? [-0.04, 0, 0.04] : [-0.08, -0.04, 0, 0.04, 0.08];
  const out = [];
  for (const s of quick ? [0.84, 0.9, 0.96, 1.02] : [0.84, 0.9, 0.96, 1.02, 1.08, 1.15]) {
    for (const dy of steps) {
      for (const dx of steps) {
        const w = rect.w * s, h = rect.h * s;
        out.push(hashRegion(gray, W, H, rect.x + (rect.w - w) / 2 + dx * rect.w, rect.y + (rect.h - h) / 2 + dy * rect.h, w, h));
      }
    }
  }
  return out;
}

// Index de recherche : empreintes en deux entiers 32 bits, distance par comptage de bits
const pop32 = (v) => { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
const WORDS = BITS / 32;
const split = (hex) => Array.from({ length: WORDS }, (_, k) => parseInt(hex.slice(k * 8, k * 8 + 8), 16) >>> 0);
export function buildIndex(sources) {
  const keys = [], ids = [], words = [];
  for (const [key, list] of Object.entries(sources)) {
    for (const [id, hex] of list) { if (hex.length !== BITS / 4) continue; keys.push(key); ids.push(id); words.push(...split(hex)); }
  }
  return { keys, ids, w: Uint32Array.from(words) };
}
export function mergeIndex(a, b) {
  if (!a || !b) return a ?? b;
  const w = new Uint32Array(a.w.length + b.w.length);
  w.set(a.w); w.set(b.w, a.w.length);
  return { keys: [...a.keys, ...b.keys], ids: [...a.ids, ...b.ids], w };
}
// meilleures cartes pour un lot d'empreintes (la plus proche des variantes compte)
export function searchIndex(index, hashes, top = 8, maxD = Math.round(BITS * 0.3)) {
  const q = hashes.map(split);
  const n = index.ids.length, W = index.w;
  const best = new Uint8Array(n).fill(255);
  for (const qw of q) {
    for (let i = 0, o = 0; i < n; i++, o += WORDS) {
      let d = 0;
      for (let k = 0; k < WORDS; k++) d += pop32(W[o + k] ^ qw[k]);
      if (d < best[i]) best[i] = d;
    }
  }
  const order = [];
  for (let i = 0; i < n; i++) if (best[i] <= maxD) order.push(i);
  order.sort((a, b) => best[a] - best[b]);
  return order.slice(0, top).map((i) => ({ key: index.keys[i], id: index.ids[i], d: best[i] }));
}

// Réponse « sûre » : très proche, et nettement devant la suivante (seuils proportionnels à la taille de l'empreinte)
export const SURE_D = Math.round(BITS * 0.19), SURE_GAP = Math.round(BITS * 0.05), MAYBE_D = Math.round(BITS * 0.26);
export const isSure = (found) => found.length > 0 && found[0].d <= SURE_D && (!found[1] || found[1].d >= found[0].d + SURE_GAP);
export const imageThresholds = { sure: SURE_D, gap: SURE_GAP, maybe: MAYBE_D };
