// Remet à plat une carte photographiée de travers : ses quatre coins, puis une image droite.

// Enveloppe convexe (chaîne monotone)
function hull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => { const h = []; for (const q of list) { while (h.length > 1 && cross(h.at(-2), h.at(-1), q) <= 0) h.pop(); h.push(q); } h.pop(); return h; };
  return [...half(p), ...half(p.reverse())];
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

// Coins [haut gauche, haut droit, bas droit, bas gauche] d'une forme en carte, d'après les points de son contour.
// null si la forme n'a pas quatre bords droits aux proportions d'une carte tenue en hauteur.
export function quadOf(pts) {
  const H = hull(pts);
  if (H.length < 4) return null;
  // rectangle englobant le plus petit : donne l'inclinaison
  let best = null;
  for (let i = 0; i < H.length; i++) {
    const a = H[i], b = H[(i + 1) % H.length];
    let t = Math.atan2(b[1] - a[1], b[0] - a[0]);
    t -= Math.round(t / (Math.PI / 2)) * (Math.PI / 2);
    const c = Math.cos(t), s = Math.sin(t);
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (const [x, y] of H) { const u = x * c + y * s, v = y * c - x * s; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) best = { area, c, s, u0, u1, v0, v1, t };
  }
  const { c, s, u0, u1, v0, v1 } = best, w = u1 - u0, h = v1 - v0;
  if (!(w > 0) || w / h < 0.6 || w / h > 0.82) return null;
  const P = pts.map(([x, y]) => [x * c + y * s, y * c - x * s]);
  // chaque bord : une droite ajustée sur sa partie centrale (les coins sont arrondis), insensible à quelques points faux
  const side = (along, across, lo, len, sign) => {
    const N = 24, bin = Array(N).fill(null);
    for (const p of P) {
      const k = Math.floor(((p[along] - lo) / len - 0.12) / 0.76 * N);
      if (k < 0 || k >= N) continue;
      if (!bin[k] || sign * p[across] > sign * bin[k][1]) bin[k] = [p[along], p[across]];
    }
    const q = bin.filter(Boolean);
    if (q.length < 12) return null;
    const sl = [];
    for (let i = 0; i < q.length; i++) for (let j = i + 6; j < q.length; j++) sl.push((q[j][1] - q[i][1]) / (q[j][0] - q[i][0]));
    const m = median(sl), k = median(q.map(([a, b]) => b - m * a));
    const err = median(q.map(([a, b]) => Math.abs(b - m * a - k)));
    return Math.abs(m) < 0.15 && err < w * 0.012 ? { m, k } : null;
  };
  const L = side(1, 0, v0, h, -1), R = side(1, 0, v0, h, 1), T = side(0, 1, u0, w, -1), B = side(0, 1, u0, w, 1);
  if (!L || !R || !T || !B) return null;
  // bord vertical u = m·v + k, bord horizontal v = m·u + k
  const meet = (V, Z) => { const v = (Z.m * V.k + Z.k) / (1 - Z.m * V.m), u = V.m * v + V.k; return [u * c - v * s, u * s + v * c]; };
  const q = [meet(L, T), meet(R, T), meet(R, B), meet(L, B)];
  const len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const ratio = (len(q[0], q[1]) + len(q[3], q[2])) / (len(q[0], q[3]) + len(q[1], q[2]));
  return ratio > 0.62 && ratio < 0.8 ? q : null;
}

// Écart à une carte bien droite, en fraction de sa largeur
export function skewOf(q) {
  const w = Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]);
  return Math.max(Math.abs(q[1][1] - q[0][1]), Math.abs(q[2][1] - q[3][1]), Math.abs(q[3][0] - q[0][0]) * 0.7, Math.abs(q[2][0] - q[1][0]) * 0.7) / w;
}

// Transformation qui envoie le rectangle (0,0)-(W,H) sur les quatre coins q
export function mapping(q, W, H) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3;
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det;
  const a = x1 - x0 + g * x1, b = x3 - x0 + h * x3, d = y1 - y0 + g * y1, e = y3 - y0 + h * y3;
  return (X, Y) => { const u = X / W, v = Y / H, z = g * u + h * v + 1; return [(a * u + b * v + x0) / z, (d * u + e * v + y0) / z]; };
}

// Image droite de la carte, avec une petite marge ; { canvas, rect } où rect est la carte dans cette image
export function flatten(src, sw, sh, q) {
  const w = Math.round(Math.min(1100, Math.max(500, Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1])))), h = Math.round(w * 88 / 63), m = Math.round(w * 0.04);
  const s = document.createElement('canvas'); s.width = sw; s.height = sh;
  const sc = s.getContext('2d', { willReadFrequently: true });
  sc.drawImage(src, 0, 0, sw, sh);
  const S = new Uint8ClampedArray(sc.getImageData(0, 0, sw, sh).data.buffer);
  const out = document.createElement('canvas'); out.width = w + 2 * m; out.height = h + 2 * m;
  const oc = out.getContext('2d'), img = oc.createImageData(out.width, out.height), O = img.data, at = mapping(q, w, h);
  for (let y = 0, o = 0; y < out.height; y++) for (let x = 0; x < out.width; x++, o += 4) {
    const [fx, fy] = at(x - m, y - m);
    const px = Math.min(sw - 1.001, Math.max(0, fx)), py = Math.min(sh - 1.001, Math.max(0, fy));
    const ix = px | 0, iy = py | 0, ax = px - ix, ay = py - iy, i = (iy * sw + ix) * 4, j = i + sw * 4;
    for (let k = 0; k < 3; k++) O[o + k] = (S[i + k] * (1 - ax) + S[i + 4 + k] * ax) * (1 - ay) + (S[j + k] * (1 - ax) + S[j + 4 + k] * ax) * ay;
    O[o + 3] = 255;
  }
  oc.putImageData(img, 0, 0);
  return { canvas: out, rect: { x: m, y: m, w, h } };
}
