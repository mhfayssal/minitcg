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

export function hashGray128(gray) {
  // 128 × 128 → 32 × 32 par moyenne de blocs
  const g = new Float64Array(N * N);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) g[(y >> 2) * N + (x >> 2)] += gray[y * 128 + x] / 16;
  // DCT 2D des 8 × 8 premières fréquences
  const coef = [];
  for (let u = 0; u < 8; u++) {
    for (let v = 0; v < 8; v++) {
      let s = 0;
      for (let y = 0; y < N; y++) {
        const cy = COS[u * N + y];
        for (let x = 0; x < N; x++) s += g[y * N + x] * cy * COS[v * N + x];
      }
      coef.push(s);
    }
  }
  const sorted = coef.slice(1).sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  let hex = '';
  for (let i = 0; i < 64; i += 4) {
    let n = 0;
    for (let k = 0; k < 4; k++) n = (n << 1) | (coef[i + k] > med ? 1 : 0);
    hex += n.toString(16);
  }
  return hex;
}

// Distance entre deux empreintes : nombre de bits différents (0 = identiques, 32 = sans rapport)
const POP = Array.from({ length: 16 }, (_, i) => (i & 1) + ((i >> 1) & 1) + ((i >> 2) & 1) + ((i >> 3) & 1));
export function hamming(a, b) {
  let d = 0;
  for (let i = 0; i < 16; i++) d += POP[parseInt(a[i], 16) ^ parseInt(b[i], 16)];
  return d;
}

// ---------- Recadrage et variantes, communs à l'appli et à la génération ----------
// gray : niveaux de gris W × H. Rééchantillonne la zone (x, y, w, h) en 128 × 128 (4 points par pixel).
export function grayResample(gray, W, H, x, y, w, h) {
  const out = new Float64Array(128 * 128);
  const px = (X, Y) => {
    X = Math.min(W - 1.001, Math.max(0, X)); Y = Math.min(H - 1.001, Math.max(0, Y));
    const x0 = X | 0, y0 = Y | 0, fx = X - x0, fy = Y - y0, k = y0 * W + x0;
    return gray[k] * (1 - fx) * (1 - fy) + gray[k + 1] * fx * (1 - fy) + gray[k + W] * (1 - fx) * fy + gray[k + W + 1] * fx * fy;
  };
  const sx = w / 128, sy = h / 128;
  for (let j = 0; j < 128; j++) {
    for (let i = 0; i < 128; i++) {
      const X = x + (i + 0.25) * sx, Y = y + (j + 0.25) * sy;
      out[j * 128 + i] = (px(X, Y) + px(X + sx / 2, Y) + px(X, Y + sy / 2) + px(X + sx / 2, Y + sy / 2)) / 4;
    }
  }
  return out;
}

export const hashRegion = (gray, W, H, x, y, w, h) => hashGray128(grayResample(gray, W, H, x, y, w, h));

// Plusieurs cadrages autour de la carte repérée (échelle et décalage), pour rattraper un repérage approximatif
export function hashVariants(gray, W, H, rect) {
  const out = [];
  for (const s of [0.92, 0.97, 1.02, 1.07]) {
    for (const dy of [-0.04, 0, 0.04]) {
      for (const dx of [-0.04, 0, 0.04]) {
        const w = rect.w * s, h = rect.h * s;
        out.push(hashRegion(gray, W, H, rect.x + (rect.w - w) / 2 + dx * rect.w, rect.y + (rect.h - h) / 2 + dy * rect.h, w, h));
      }
    }
  }
  return out;
}

// Index de recherche : empreintes en deux entiers 32 bits, distance par comptage de bits
const pop32 = (v) => { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
const split = (hex) => [parseInt(hex.slice(0, 8), 16) >>> 0, parseInt(hex.slice(8), 16) >>> 0];
export function buildIndex(sources) {
  const keys = [], ids = [], his = [], los = [];
  for (const [key, list] of Object.entries(sources)) {
    for (const [id, hex] of list) { const [hi, lo] = split(hex); keys.push(key); ids.push(id); his.push(hi); los.push(lo); }
  }
  return { keys, ids, hi: Uint32Array.from(his), lo: Uint32Array.from(los) };
}
// meilleures cartes pour un lot d'empreintes (la plus proche des variantes compte)
export function searchIndex(index, hashes, top = 8) {
  const q = hashes.map(split);
  const n = index.hi.length;
  const best = new Uint8Array(n).fill(64);
  for (const [hi, lo] of q) {
    for (let i = 0; i < n; i++) {
      const d = pop32(index.hi[i] ^ hi) + pop32(index.lo[i] ^ lo);
      if (d < best[i]) best[i] = d;
    }
  }
  const order = [];
  for (let i = 0; i < n; i++) if (best[i] <= 20) order.push(i);
  order.sort((a, b) => best[a] - best[b]);
  return order.slice(0, top).map((i) => ({ key: index.keys[i], id: index.ids[i], d: best[i] }));
}
