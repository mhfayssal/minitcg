import { energyIn, isCs30 } from './cs.js';
import { quadOf, skewOf, flatten } from './flatten.js';
import { hashVariants } from './phash.js';
// Scan de carte : photo → OCR (Tesseract.js, dans le navigateur) → numéro de carte.

const CFG = {
  script: 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js',
  workerOptions: {},
  ...(globalThis.TESS_CONFIG ?? {}),
};

// Extrait les numéros de carte d'un texte OCR.
// - Pokémon : "025/165", "182/165" (secrètes), "GG35/GG70" ignoré
// - Codes Bandai : "GD01-001", "ST02-005" (Gundam), "FB01-139", "FS03-12" (DB Fusion World), "BT12-136" (DB Masters), "OP01-120", "PRB01-001" (One Piece)
export function parseNumbers(raw) {
  let text = String(raw ?? '').toUpperCase().replace(/[\\⁄∕／]/g, '/').replace(/(?<=\d)\s*[|](?=\s*\d)/g, '/');
  // corrige les confusions OCR (O→0, I/L→1) quand elles touchent des chiffres ; 2 passes pour "OO1"
  for (let i = 0; i < 2; i++) {
    text = text
      .replace(/(?<=\d)[OQD](?=[\dOQ/-])|(?<=[\d/-])[OQ](?=[\dOQ])/g, '0')
      .replace(/(?<=\d)[IL|!](?=[\d/-])|(?<=[\d/-])[IL|!](?=\d)/g, '1')
      .replace(/(?<=\/\d{1,2})[IL|!](?![A-Z\d])/g, '1') // "034/08l" en fin de numéro
      .replace(/(?<=\d)[S](?=[\d/])|(?<=\/)[S](?=\d)/g, "5")
      .replace(/(?<=\d)[B](?=\d)/g, '8');
  }
  const pokemon = [];
  for (const m of text.matchAll(/(?<![\d/])(\d{1,3})\s*\/\s*(\d{2,3})(?![\d/]|\s?T[HN][\s_-]|\s?T[HN]$)/g)) {
    const n = Number(m[1]), total = Number(m[2]);
    if (n > 0 && total >= 10 && n <= total * 2) pokemon.push({ n, total, raw: `${m[1]}/${m[2]}` });
  }
  const codes = [];
  // préfixes Bandai connus uniquement : évite les faux positifs dans le texte japonais
  // la police étroite des cartes Gundam fait lire « 6D04-O35 », « GDO4-035 »… : on tolère ces confusions
  const digits = (x) => x.replace(/O|Q|D/g, '0').replace(/I|L|\|/g, '1').replace(/S/g, '5').replace(/B/g, '8');
  const codeText = String(raw ?? '').toUpperCase()
    // tiret perdu à la lecture : « 6004 035 », « GD04 035 » (numéro Gundam isolé sur sa ligne)
    .replace(/(?<![A-Z0-9])([6G£€][D0O][0-9OQ][0-9OQIL])\s+([0-9OQ]{3})(?=[0O]{0,3}(?![0-9]))/g, (m, a, b) => `${a.replace(/^[£€]/, 'G')}-${b}`).replace(/(?<![A-Z0-9])[6¢©C(€G]\s?[D0O](?=[0-9OQ][0-9OQIL]?\s*[-–—~_.]\s*[0-9OQ])/g, 'GD').replace(/(?<![A-Z0-9])5T(?=[0-9OQ])/g, 'ST').replace(/(?<![A-Z0-9])[0Q]P(?=[0-9OQ][0-9OQIL]?\s*[-–—~_.])/g, 'OP');
  for (const m of codeText.matchAll(/(?<![A-Z0-9])(GD|ST|BT|SD|EX|EB|TB|DB|FB|FS|FP|EXB|SB|OP|PRB)\s?([0-9OQIL]{1,2})\s*[-–—~_.]\s*([0-9OQDILSB|]{2,3})(?![0-9](?<=(?:FB|FS|FP|BT|SD|EX|EB|TB|DB|EXB|SB|OP|PRB)\S*))/g)) {
    // Gundam : toujours 3 chiffres ; les suivants viennent de la case de rareté collée au numéro
    const set = digits(m[2]), num = digits(/^(GD|ST)$/.test(m[1]) ? m[3].slice(0, 3) : m[3]);
    if (/^\d+$/.test(set) && /^\d+$/.test(num)) codes.push(`${m[1]}${set.padStart(2, '0')}-${num}`);
  }
  const uniq = (arr, key) => [...new Map(arr.map((x) => [key(x), x])).values()];
  // codes de set imprimés à côté du numéro (M5, SV2a, MEW, PAR…) : servent à départager les candidates
  const setCodes = new Set();
  for (const m of String(raw ?? '').toUpperCase().matchAll(/(?<![A-Z0-9])([A-Z]{1,4}[0-9]{0,2}[A-Z]?)(?![A-Z0-9])/g)) {
    const t = m[1];
    if (t.length < 2 || t.length > 6) continue;
    setCodes.add(t);
    setCodes.add(t.replace(/(?<=[A-Z])S$/, '5').replace(/(?<=[A-Z])O$/, '0')); // "MS" lu pour "M5"
  }
  // numéros de promo asiatiques : « 217/M-P », « 011/30TH-P », « 045/SV-P », « 123/S-P »
  const promos = [...text.matchAll(/(?<![\d/])(\d{1,3})\s*\/\s*(\d{1,2}\s?T[HN]|[A-Z]{1,3}\d?)\s*[-–_~.]\s*P\b/g)]
    .map((m) => { const set = `${m[2].replace(/\s?T[HN]$/, 'th')}-P`; return { n: Number(m[1]), set, raw: `${m[1]}/${set}` }; });
  return { pokemon: uniq(pokemon, (p) => p.raw), codes: uniq(codes, (c) => c), promos: uniq(promos, (p) => p.raw), setCodes: [...setCodes].slice(0, 60), energy: energyIn(raw) };
}

// ---------- Image ----------
async function toBitmap(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.src = url;
    await img.decode();
    URL.revokeObjectURL(url);
    return img;
  }
}

const dims = (src) => ({ w: src.videoWidth || src.naturalWidth || src.width, h: src.videoHeight || src.naturalHeight || src.height });

// Après binarisation : retire les taches trop petites pour être des caractères (grain, texture du tapis, poussière)
// et les traits trop longs (bords de carte, cadres), qui perdent le moteur de lecture.
function despeckle(d, W, H) {
  const N = W * H;
  const seen = new Uint8Array(N);
  const stack = new Int32Array(N);
  const minArea = Math.max(12, Math.round(N * 0.00004));
  const minH = Math.max(6, Math.round(H * 0.03));
  for (let start = 0; start < N; start++) {
    if (seen[start] || d[start * 4] !== 0) continue;
    let top = 0, area = 0, x0 = W, x1 = 0, y0 = H, y1 = 0;
    stack[top++] = start; seen[start] = 1;
    const comp = [];
    while (top) {
      const p = stack[--top];
      comp.push(p); area++;
      const x = p % W, y = (p / W) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const q of [p - 1, p + 1, p - W, p + W]) {
        if (q < 0 || q >= N || seen[q] || d[q * 4] !== 0) continue;
        if ((q === p - 1 && x === 0) || (q === p + 1 && x === W - 1)) continue;
        seen[q] = 1; stack[top++] = q;
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    // un tiret est bas mais large : on le garde
    if (area < minArea || (bh < minH && bw < bh * 1.2) || bw > W * 0.35 || bh > H * 0.6) {
      for (const p of comp) d[p * 4] = d[p * 4 + 1] = d[p * 4 + 2] = 255;
    }
  }
}

// Sur une zone binarisée : isole la ligne de caractères la plus fournie (même hauteur, même alignement)
// et la renvoie seule, à une taille confortable pour le moteur. Le numéro se lit bien mieux sans le décor autour.
export function textLine(canvas) {
  const W = canvas.width, H = canvas.height;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  const N = W * H, seen = new Uint8Array(N), stack = new Int32Array(N), boxes = [];
  for (let start = 0; start < N; start++) {
    if (seen[start] || d[start * 4] !== 0) continue;
    let top = 0, x0 = W, x1 = 0, y0 = H, y1 = 0;
    stack[top++] = start; seen[start] = 1;
    while (top) {
      const p = stack[--top], x = p % W, y = (p / W) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const q of [p - 1, p + 1, p - W, p + W]) {
        if (q < 0 || q >= N || seen[q] || d[q * 4] !== 0) continue;
        if ((q === p - 1 && x === 0) || (q === p + 1 && x === W - 1)) continue;
        seen[q] = 1; stack[top++] = q;
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (bh >= H * 0.05 && bh <= H * 0.45 && bw <= bh * 2.5) boxes.push({ x0, x1, y0, y1, h: bh, cy: (y0 + y1) / 2 });
  }
  // regroupe les caractères alignés (centre vertical proche, hauteur proche, espacement raisonnable)
  let best = null;
  for (const b of boxes) {
    const row = boxes.filter((o) => Math.abs(o.cy - b.cy) < b.h * 0.35 && o.h > b.h * 0.6 && o.h < b.h * 1.6).sort((a, c) => a.x0 - c.x0);
    // coupe la rangée aux grands trous
    let run = [row[0]];
    for (let i = 1; i < row.length; i++) {
      if (row[i].x0 - row[i - 1].x1 > b.h * 1.5) { if (!best || run.length > best.length) best = run; run = []; }
      run.push(row[i]);
    }
    if (!best || run.length > best.length) best = run;
  }
  if (!best || best.length < 4) return null;
  const x0 = Math.min(...best.map((b) => b.x0)), x1 = Math.max(...best.map((b) => b.x1));
  const y0 = Math.min(...best.map((b) => b.y0)), y1 = Math.max(...best.map((b) => b.y1));
  const h = y1 - y0 + 1, pad = Math.round(h * 0.4);
  const scale = Math.min(2, 48 / h); // caractères d'environ 48 px de haut
  const sx = Math.max(0, x0 - pad), sy = Math.max(0, y0 - pad);
  const sw = Math.min(W - sx, x1 - x0 + 1 + 2 * pad), sh = Math.min(H - sy, h + 2 * pad);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(sw * scale)); c.height = Math.max(1, Math.round(sh * scale));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}

// Recadre (fractions de la zone `rect`, en pixels de la source), agrandit, passe en niveaux de gris contrastés.
export function prepare(bmp, { y0 = 0, y1 = 1, x0 = 0, x1 = 1, targetW = 1400, rect, adaptive = false, light = false } = {}) {
  const { w, h } = dims(bmp);
  const R = rect ?? { x: 0, y: 0, w, h };
  // les zones peuvent déborder du cadre détecté (bord de carte mal repéré) : on reste dans l'image
  const sx = Math.max(0, Math.round(R.x + R.w * x0)), sw = Math.min(w - sx, Math.round(R.w * (x1 - x0)));
  const sy = Math.max(0, Math.round(R.y + R.h * y0)), sh = Math.min(h - sy, Math.round(R.h * (y1 - y0)));
  const scale = Math.min(4, targetW / sw);
  const c = document.createElement('canvas');
  c.width = Math.round(sw * scale);
  c.height = Math.round(sh * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  // niveaux de gris + étirement du contraste entre les percentiles 2 et 98 (robuste au fond noir et aux reflets)
  const g = new Uint8ClampedArray(d.length / 4);
  const hist = new Uint32Array(256);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) {
    const v = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
    g[j] = v;
    hist[g[j]]++;
  }
  const pick = (q) => { let acc = 0; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= g.length * q) return v; } return 255; };
  const min = pick(0.02), max = pick(0.98);
  const span = max - min || 1;
  if (adaptive) {
    // seuil local (moyenne du voisinage) : efface la texture du fond de carte et les dégradés,
    // garde les caractères — c'est ce qui rend lisibles les numéros en italique sur fond texturé
    const W = c.width, H = c.height;
    const r = Math.max(8, Math.min(24, Math.round(W / 110)));
    const I = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) {
        row += g[y * W + x];
        I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row;
      }
    }
    for (let y = 0; y < H; y++) {
      const ya = Math.max(0, y - r), yb = Math.min(H, y + r + 1);
      for (let x = 0; x < W; x++) {
        const xa = Math.max(0, x - r), xb = Math.min(W, x + r + 1);
        const sum = I[yb * (W + 1) + xb] - I[ya * (W + 1) + xb] - I[yb * (W + 1) + xa] + I[ya * (W + 1) + xa];
        const mean = sum / ((yb - ya) * (xb - xa));
        // light : texte clair sur fond sombre (numéros Gundam) → on garde ce qui est plus clair que le voisinage
        const v = (light ? g[y * W + x] > mean + 12 : g[y * W + x] < mean - 10) ? 0 : 255;
        const i = (y * W + x) * 4;
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    }
    if (light) despeckle(d, W, H); // texte clair sur fond sombre : grain et texture du fond très présents
  } else {
    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      const v = ((g[j] - min) * 255) / span;
      d[i] = d[i + 1] = d[i + 2] = v;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

export async function thumbnail(fileOrBitmap, width = 240, rect) {
  const bmp = fileOrBitmap instanceof Blob ? await toBitmap(fileOrBitmap) : fileOrBitmap;
  const { w, h } = dims(bmp);
  const R = rect ?? { x: 0, y: 0, w, h };
  const c = document.createElement('canvas');
  c.width = width;
  c.height = Math.round((R.h / R.w) * width);
  c.getContext('2d').drawImage(bmp, R.x, R.y, R.w, R.h, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.75);
}

// ---------- Comparaison d'images (départage visuel des candidates) ----------
// Signature = illustration de la carte réduite à 8×6 pixels couleur.
function signature(src, rect) {
  const { w, h } = dims(src);
  const R = rect ?? { x: 0, y: 0, w, h };
  const c = document.createElement('canvas');
  c.width = 8; c.height = 6;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, R.x + R.w * 0.1, R.y + R.h * 0.12, R.w * 0.8, R.h * 0.4, 0, 0, 8, 6);
  return ctx.getImageData(0, 0, 8, 6).data; // lève une erreur si l'image distante interdit la lecture (CORS)
}
function distance(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i += 4) d += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  return d / (a.length / 4) / 3;
}
function loadImg(url, ms = 4000) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const t = setTimeout(() => rej(new Error('timeout')), ms);
    img.onload = () => { clearTimeout(t); res(img); };
    img.onerror = () => { clearTimeout(t); rej(new Error('image')); };
    img.src = url;
  });
}
// Ajoute `dist` (0 = identique, 255 = opposé) aux candidates dont l'image est lisible.
export async function rankByImage(photo, rect, candidates, max = 12) {
  let ref;
  try { ref = signature(photo, rect); } catch { return candidates; }
  await Promise.all(candidates.slice(0, max).map(async (c) => {
    if (!c.img) return;
    try { c.dist = distance(ref, signature(await loadImg(c.img))); } catch {}
  }));
  return candidates;
}

// Zones où sont imprimés les numéros, en fractions de la carte (cadre du scanner ou carte détectée sur la photo).
const ZONES = [
  { y0: 0.74, y1: 1, x0: 0, x1: 0.6, adaptive: true, targetW: 1000, psm: '3' }, // bas gauche : Pokémon, Dragon Ball
  { y0: -0.07, y1: 0.12, x0: 0.45, x1: 1.03, adaptive: true, light: true, targetW: 1200, psm: '6' }, // haut droite : Gundam (texte blanc)
  { y0: 0.74, y1: 1, x0: 0.4, x1: 1, adaptive: true, targetW: 1000, psm: '3' }, // bas droite : One Piece
  { y0: 0.76, y1: 1, adaptive: true, targetW: 1400, psm: '11' }, // bas complet
  { y0: -0.07, y1: 0.12, x0: 0.45, x1: 1.03, adaptive: true, light: true, targetW: 1200, psm: '11' },
  { y0: 0.74, y1: 1, x0: 0, x1: 0.6, targetW: 1600, psm: '11' },
];

// Repère la carte sur une photo : on estime la couleur du fond sur les bords de l'image,
// puis on garde le plus grand bloc de lignes et de colonnes qui s'en distinguent nettement.
// corners : rend aussi les quatre coins (quad), et accepte une carte plus penchée
export function detectCard(src, corners = false) {
  const { w, h } = dims(src);
  const W = 240, H = Math.round((h / w) * W);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  const m = Math.max(2, Math.round(W * 0.03));
  // couleur du fond = médiane des pixels du bord de l'image (robuste à un coin de table qui dépasse)
  const hr = new Uint32Array(256), hg = new Uint32Array(256), hb = new Uint32Array(256);
  let n = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (x >= m && x < W - m && y >= m && y < H - m) continue;
    const i = (y * W + x) * 4; hr[d[i]]++; hg[d[i + 1]]++; hb[d[i + 2]]++; n++;
  }
  const med = (hst) => { let acc = 0; for (let v = 0; v < 256; v++) { acc += hst[v]; if (acc >= n / 2) return v; } return 0; };
  const br = med(hr), bg = med(hg), bb = med(hb);
  const fg = new Uint8Array(W * H);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) fg[j] = Math.abs(d[i] - br) + Math.abs(d[i + 1] - bg) + Math.abs(d[i + 2] - bb) > 70 ? 1 : 0;
  // composantes connexes du masque : la carte est le plus grand bloc aux proportions d'une carte (63×88)
  const label = new Int32Array(W * H);
  const stack = new Int32Array(W * H);
  let best = null, id = 0;
  for (let start = 0; start < W * H; start++) {
    if (!fg[start] || label[start]) continue;
    id++;
    let sp = 0, minX = W, minY = H, maxX = 0, maxY = 0, count = 0;
    stack[sp++] = start; label[start] = id;
    while (sp) {
      const p = stack[--sp];
      const x = p % W, y = (p - x) / W;
      count++;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 0 && fg[p - 1] && !label[p - 1]) { label[p - 1] = id; stack[sp++] = p - 1; }
      if (x < W - 1 && fg[p + 1] && !label[p + 1]) { label[p + 1] = id; stack[sp++] = p + 1; }
      if (y > 0 && fg[p - W] && !label[p - W]) { label[p - W] = id; stack[sp++] = p - W; }
      if (y < H - 1 && fg[p + W] && !label[p + W]) { label[p + W] = id; stack[sp++] = p + W; }
    }
    const bw = maxX - minX + 1, bh = maxY - minY + 1, ratio = bw / bh;
    if (ratio < 0.6 || ratio > (corners ? 1.1 : 0.85) || bw < W * 0.25) continue;
    if (!best || bw * bh > best.bw * best.bh) best = { x0: minX, y0: minY, bw, bh, id };
  }
  if (!best) return null;
  const { x0, y0 } = best, cw = best.bw, ch = best.bh;
  const k = w / W, box = { x: x0 * k, y: y0 * k, w: cw * k, h: ch * k };
  if (!corners) return box;
  // contour : premiers et derniers points de la forme sur chaque ligne et chaque colonne
  const pts = [];
  for (let y = y0; y < y0 + ch; y++) { let a = -1, b = -1; for (let x = x0; x < x0 + cw; x++) if (label[y * W + x] === best.id) { if (a < 0) a = x; b = x; } if (a >= 0) pts.push([a, y], [b + 1, y]); }
  for (let x = x0; x < x0 + cw; x++) { let a = -1, b = -1; for (let y = y0; y < y0 + ch; y++) if (label[y * W + x] === best.id) { if (a < 0) a = y; b = y; } if (a >= 0) pts.push([x, a], [x, b + 1]); }
  return { ...box, quad: quadOf(pts)?.map(([x, y]) => [x * k, y * k]) ?? null };
}

// Carte dans un étui rigide (toploader) : detectCard cadre l'étui, d'environ 76 × 102 mm, et la carte (63 × 88) repose
// au fond. On ne sait pas distinguer à coup sûr un étui d'une carte : ce cadrage s'essaie en plus de l'autre, jamais à sa place.
export const inCase = (r) => (r ? { x: r.x + r.w * 0.085, y: r.y + r.h * 0.085, w: r.w * 0.83, h: r.h * 0.87 } : null);

// ---------- OCR ----------
let workerP;
function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = res;
    s.onerror = () => rej(new Error("Impossible de charger le moteur de lecture (connexion nécessaire la 1re fois)"));
    document.head.appendChild(s);
  });
}
let progressCb = null;
async function getWorker() {
  if (!workerP) {
    workerP = (async () => {
      if (!globalThis.Tesseract) await loadScript(CFG.script);
      return globalThis.Tesseract.createWorker('eng', 1, {
        ...CFG.workerOptions,
        logger: (m) => progressCb?.(m),
      });
    })().catch((e) => { workerP = null; throw e; });
  }
  return workerP;
}

// ---------- Empreinte visuelle ----------
// Même calcul que la génération nocturne (phash.js) : la zone autour de la carte réduite à 256 px de large
// en niveaux de gris, puis les empreintes de plusieurs cadrages autour de la carte repérée.
export function imageHashes(src, rect, quick = false) {
  const { w, h } = dims(src);
  const R = rect ?? { x: w * 0.06, y: h * 0.06, w: w * 0.88, h: h * 0.88 };
  // marge autour de la carte, pour pouvoir décaler et agrandir le cadrage
  const m = 0.16;
  const ex = Math.max(0, R.x - R.w * m), ey = Math.max(0, R.y - R.h * m);
  const ew = Math.min(w - ex, R.w * (1 + 2 * m)), eh = Math.min(h - ey, R.h * (1 + 2 * m));
  // réduction par étapes (÷ 2) pour moyenner proprement, puis 256 px de large
  let cur = src, sx = ex, sy = ey, cw = ew, ch = eh;
  while (cw / 2 >= 256) {
    const c = document.createElement('canvas');
    c.width = Math.round(cw / 2); c.height = Math.round(ch / 2);
    const x = c.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(cur, sx, sy, cw, ch, 0, 0, c.width, c.height);
    cur = c; sx = 0; sy = 0; cw = c.width; ch = c.height;
  }
  const W = 256, H = Math.max(1, Math.round((eh / ew) * 256));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cur, sx, sy, cw, ch, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  const g = new Float64Array(W * H);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const k = W / ew;
  return hashVariants(g, W, H, { x: (R.x - ex) * k, y: (R.y - ey) * k, w: R.w * k, h: R.h * k }, quick);
}

// ---------- Nom en japonais ou en chinois ----------
// Chargés seulement quand le numéro reste illisible (environ 2 Mo par langue, gardés ensuite par le navigateur).
const cjkWorkers = {};
function cjkWorker(lang) {
  if (!cjkWorkers[lang]) {
    cjkWorkers[lang] = (async () => {
      if (!globalThis.Tesseract) await loadScript(CFG.script);
      const { langPath, ...opts } = CFG.workerOptions ?? {};
      return globalThis.Tesseract.createWorker(lang, 1, { ...opts, ...(CFG.cjkLangPath ? { langPath: CFG.cjkLangPath } : {}) });
    })().catch((e) => { delete cjkWorkers[lang]; throw e; });
  }
  return cjkWorkers[lang];
}
const KANA = /[\u3040-\u30ff]/g;
// Le nom est imprimé en haut de la carte : bande du haut de la carte repérée (ou du cadre), sinon haut de la photo.
// accept(texte) : facultatif, dit si le nom est reconnu. On lit alors d'abord le nom seul, serré, dans la carte puis
// dans la carte sous étui, et on s'arrête à la première lecture qui donne un nom connu.
const NAME_ZONES = [
  { y0: 0.02, y1: 0.095, x0: 0.16, x1: 0.55, targetW: 500 },
  { y0: 0.03, y1: 0.1, x0: 0.16, x1: 0.62, targetW: 500, adaptive: true },
  { y0: 0.035, y1: 0.115, x0: 0.12, x1: 0.6, targetW: 500 },
];
export async function readCjkName(src, rect, prefer = 'jpn', accept) {
  if (accept && rect) {
    const w = await cjkWorker(prefer);
    await w.setParameters({ tessedit_pageseg_mode: '7' });
    for (const z of NAME_ZONES) {
      for (const r of [rect, inCase(rect)]) {
        const t = (await w.recognize(prepare(src, { ...z, rect: r }))).data.text.replace(/\s+/g, '');
        if (accept(t)) return t;
      }
    }
  }
  const zones = rect
    ? [{ rect, y0: 0.02, y1: 0.13, x0: 0.04, x1: 0.78, targetW: 1000 }, { rect, y0: 0, y1: 0.2, targetW: 1200 }]
    : [{ y0: 0.05, y1: 0.5, targetW: 1400 }];
  const order = prefer === 'chi_sim' ? ['chi_sim', 'jpn'] : prefer === 'chi_tra' ? ['chi_tra', 'jpn'] : ['jpn', 'chi_tra'];
  let out = '';
  for (const lang of order) {
    const w = await cjkWorker(lang);
    for (const z of zones) {
      await w.setParameters({ tessedit_pageseg_mode: '6' });
      out += `\n${(await w.recognize(prepare(src, z))).data.text}`;
    }
    // des kana : c'est du japonais, inutile d'essayer le chinois (et inversement)
    const kana = (out.match(KANA) ?? []).length;
    if (lang === 'jpn' ? kana >= 2 : /[\u4e00-\u9fff]{2}/.test(out)) break;
  }
  return out;
}

// Lit la photo : d'abord le bas de la carte (où sont les numéros), puis la carte entière si besoin.
// ---------- Page de classeur ----------
// Une photo de page entière (3 × 3, 4 × 3 ou 4 × 4 pochettes) : on la découpe en pochettes, on repère la carte
// dans chacune et on lit ses zones de numéro. Chaque pochette est rendue dès qu'elle est lue (onCell), avec une
// image de la carte pour la comparaison d'illustration.
export async function scanPage(file, { cols = 3, rows = 3 } = {}, onCell) {
  const bmp = await toBitmap(file);
  const { w, h } = dims(bmp);
  const worker = await getWorker();
  // la page remplit la photo : petite marge autour, puis grille régulière
  const mx = w * 0.02, my = h * 0.02;
  const cw = (w - 2 * mx) / cols, ch = (h - 2 * my) / rows;
  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cell = { x: mx + c * cw, y: my + r * ch, w: cw, h: ch };
      // la pochette seule, en image, pour y repérer la carte
      const can = document.createElement('canvas');
      const k = Math.min(1.5, 1200 / cell.w); // les petites pochettes sont agrandies un peu
      can.width = Math.round(cell.w * k); can.height = Math.round(cell.h * k);
      can.getContext('2d').drawImage(bmp, cell.x, cell.y, cell.w, cell.h, 0, 0, can.width, can.height);
      const found = detectCard(can);
      const area = found ? (found.w * found.h) / (can.width * can.height) : 0;
      // carte repérée si elle occupe une bonne part de la pochette, sinon la pochette un peu rognée
      const rect = area > 0.35 ? found : { x: can.width * 0.05, y: can.height * 0.04, w: can.width * 0.9, h: can.height * 0.92 };
      const empty = isEmptyPocket(can, rect);
      let text = '';
      let res = { pokemon: [], codes: [], promos: [], setCodes: [] };
      if (!empty) {
        // zones de numéro de la carte, puis lectures plus larges et plus agrandies si rien n'est sorti
        const tries = [
          ...ZONES.slice(0, 5).map(({ psm, ...z }) => ({ psm, crop: { ...z, rect } })),
          { psm: '11', crop: { rect, y0: 0.8, y1: 1, x0: 0, x1: 0.7, targetW: 1600, adaptive: true } },
          { psm: '11', crop: { rect, y0: 0.8, y1: 1, x0: 0, x1: 0.7, targetW: 1600 } },
          { psm: '11', crop: { rect, y0: 0.82, y1: 1, x0: 0.3, x1: 1, targetW: 1600, adaptive: true } },
        ];
        for (const { psm, crop } of tries) {
          text += `\n${await readZone(worker, prepare(can, crop), psm, crop.adaptive)}`;
          res = parseNumbers(text);
          if (res.pokemon.length || res.codes.length || res.promos.length) break;
        }
      }
      const thumb = await thumbnail(can, 240, rect);
      const item = { index: out.length, row: r, col: c, empty, ...res, text, thumb, photo: can, rect };
      out.push(item);
      onCell?.(item);
    }
  }
  return out;
}

// Pochette vide : presque pas de détails (fond uni du classeur ou plastique)
function isEmptyPocket(can, rect) {
  const W = 48, H = 64;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(can, rect.x, rect.y, rect.w, rect.h, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  let sum = 0, sq = 0;
  const n = W * H;
  for (let i = 0; i < d.length; i += 4) { const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; sum += g; sq += g * g; }
  const sd = Math.sqrt(sq / n - (sum / n) ** 2);
  return sd < 14;
}

export async function scanCard(file, onProgress) {
  progressCb = onProgress;
  const bmp = await toBitmap(file);
  const thumb = await thumbnail(bmp);
  onProgress?.({ status: 'Préparation du moteur de lecture', progress: 0 });
  const worker = await getWorker();
  // Plusieurs lectures, de la plus ciblée à la plus large : on s'arrête dès qu'un numéro est trouvé.
  // Le numéro est en bas à gauche (Pokémon, Dragon Ball) ou en bas (Gundam) ; PSM 11 = texte épars.
  const passes = [
    { crop: { y0: 0.6, y1: 1, x0: 0, x1: 0.6, targetW: 1000, adaptive: true }, psm: '3' },
    { crop: { y0: 0.55, y1: 1, targetW: 1400, adaptive: true }, psm: '11' },
    // cartes Gundam : le numéro est en haut à droite
    { crop: { y0: 0, y1: 0.5, x0: 0.45, x1: 1, targetW: 1400, adaptive: true }, psm: '11' },
    { crop: { y0: 0, y1: 0.5, x0: 0.45, x1: 1, targetW: 1800 }, psm: '11' },
    { crop: { y0: 0.6, y1: 1, x0: 0, x1: 0.6, targetW: 1800 }, psm: '11' },
    { crop: { y0: 0.55, y1: 1, targetW: 1800 }, psm: '11' },
    { crop: { y0: 0.55, y1: 1, x0: 0.35, x1: 1, targetW: 1800 }, psm: '11' },
    { crop: { targetW: 1600 }, psm: '3' },
  ];
  let text = '', extra = 0;
  // si la carte est repérée sur la photo, on lit d'abord ses zones de numéro, comme le scanner en direct
  const card = detectCard(bmp);
  if (card) {
    // la bande du bas sans binarisation : la seule qui lise juste sous un toploader (reflets, plastique)
    const low = { y0: 0.88, y1: 1.02, x0: 0, x1: 0.6, targetW: 1000, psm: '11' };
    passes.unshift(...[ZONES[0], low, ...ZONES.slice(1, 4)].map(({ psm, ...z }) => ({ crop: { ...z, rect: card }, psm })));
  }
  // carte penchée ou prise en biais : on la remet à plat et on commence par là
  let flat = null;
  const { quad } = detectCard(bmp, true) ?? {};
  if (quad && skewOf(quad) > 0.03) {
    flat = flatten(bmp, bmp.width, bmp.height, quad);
    const low = { y0: 0.88, y1: 1.02, x0: 0, x1: 0.6, targetW: 1000, psm: '11' };
    passes.unshift(...[ZONES[0], low, ...ZONES.slice(1, 4)].map(({ psm, ...z }) => ({ src: flat.canvas, crop: { ...z, rect: flat.rect }, psm })));
  }
  const seen = flat ? { photo: flat.canvas, rect: flat.rect } : { photo: bmp, rect: card ?? undefined };
  // carte gradée : l'étiquette du boîtier, en haut de la photo, donne le nom, le numéro et la note
  let slab = null;
  const label = detectLabel(bmp);
  const labelCrops = label ? [{ rect: label, targetW: 1600 }, { rect: label, targetW: 1600, adaptive: true }] : [];
  for (const crop of labelCrops) {
    await worker.setParameters({ tessedit_pageseg_mode: '6' });
    const { data } = await worker.recognize(prepare(bmp, crop));
    slab = parseSlab(data.text);
    if (slab) break;
  }
  for (const { crop, psm, src = bmp } of slab ? passes.slice(0, 4) : passes) {
    text += `\n${await readZone(worker, prepare(src, crop), psm, crop.adaptive)}`;
    const found = parseNumbers(text);
    // énergie trouvée : le sigle de l'extension, blanc sur noir, est tout petit ; on le lit seul, agrandi
    if (found.energy && !extra && !isCs30(text) && seen.rect) {
      for (const z of [{ y0: 0.935, y1: 0.985, x0: 0.08, x1: 0.165 }, { y0: 0.94, y1: 0.98, x0: 0.07, x1: 0.24 }]) {
        await worker.setParameters({ tessedit_pageseg_mode: '7' });
        const t = (await worker.recognize(prepare(seen.photo, { ...z, rect: seen.rect, targetW: 500 }))).data.text;
        if (isCs30(t)) { text += `\n${t}`; break; }
      }
    }
    // la photo reste jointe : illustration et nom chinois servent si le numéro ne mène à aucune carte
    // énergie de base : pas de numéro à attendre, mais quelques lectures de plus pour le sigle de l'extension
    const energy = found.energy && (isCs30(text) || ++extra > 4);
    if (found.pokemon.length || found.codes.length || found.promos.length || energy) return { ...found, text, thumb, slab, ...seen };
  }
  return { ...parseNumbers(text), text, thumb, ...seen, live: !!(flat || card), slab };
}

// Lit une zone ; si rien d'exploitable n'en sort, relit sa ligne de caractères isolée (zones binarisées seulement)
async function readZone(worker, canvas, psm, adaptive) {
  await worker.setParameters({ tessedit_pageseg_mode: psm });
  const { data } = await worker.recognize(canvas);
  let text = data.text;
  const f = parseNumbers(text);
  if (adaptive && !f.pokemon.length && !f.codes.length && !f.promos.length) {
    const line = textLine(canvas);
    if (line) {
      await worker.setParameters({ tessedit_pageseg_mode: '7' });
      text += `\n${(await worker.recognize(line)).data.text}`;
    }
  }
  return text;
}

// ---------- Scan en direct ----------
// Lit en continu la bande du bas du cadre ; valide quand le même numéro est lu deux fois de suite.
export class LiveScanner {
  constructor(video, { getFrameRect, onStatus, onResult }) {
    Object.assign(this, { video, getFrameRect, onStatus, onResult });
    this.running = false;
  }

  // Sur Android, « caméra arrière » désigne souvent l'ultra grand-angle, à mise au point fixe : l'image reste floue
  // de près. On choisit donc l'objectif principal (autofocus), d'après le nom de la caméra et ses capacités.
  async openStream(deviceId) {
    this.stream?.getTracks().forEach((t) => t.stop());
    const base = { width: { ideal: 1920 }, height: { ideal: 1080 } };
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: deviceId ? { ...base, deviceId: { exact: deviceId } } : { ...base, facingMode: { ideal: 'environment' } },
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.track = this.stream.getVideoTracks()[0];
    return this.track;
  }

  caps() {
    try { return this.track?.getCapabilities?.() ?? {}; } catch { return {}; }
  }

  async backCameras() {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    const backs = devs.filter((d) => /back|rear|arri[eè]re|environment|principal|main/i.test(d.label));
    const pool = backs.length ? backs : devs;
    const score = (d) => {
      const l = d.label.toLowerCase();
      let sc = 0;
      if (/ultra|wide|grand|0[.,]5|macro|tele|zoom|depth|profondeur|infra|\bir\b/.test(l)) sc -= 10;
      const m = l.match(/camera2? ?(\d+)/);
      if (m) sc -= Number(m[1]) * 0.1; // « camera2 0 » est l'objectif principal sur la plupart des Android
      return sc;
    };
    return [...pool].sort((x, y) => score(y) - score(x));
  }

  async openCamera() {
    await this.openStream(localStorage.getItem('classeur-cam') || undefined).catch(() => this.openStream());
    // les noms des caméras ne sont lisibles qu'une fois l'autorisation donnée
    try {
      this.cameras = await this.backCameras();
      if (!localStorage.getItem('classeur-cam')) {
        let ok = false;
        for (const cam of this.cameras.slice(0, 3)) {
          if (cam.deviceId !== this.track.getSettings?.().deviceId) await this.openStream(cam.deviceId);
          if ((this.caps().focusMode ?? []).includes('continuous') || !this.caps().focusMode) { ok = true; break; }
        }
        if (!ok && this.cameras[0] && this.cameras[0].deviceId !== this.track.getSettings?.().deviceId) await this.openStream(this.cameras[0].deviceId);
      }
    } catch {}
    await this.tuneFocus();
    // fermé pendant que la caméra s'ouvrait : ne pas la laisser allumée
    if (this.stopped) { this.stop(); return false; }
    return true;
  }

  async start() {
    if (!await this.openCamera()) return;
    this.running = true;
    this.onStatus?.('Préparation de la lecture…');
    progressCb = null;
    this.worker = await getWorker();
    if (!this.running) return;
    this.onStatus?.('Place la carte dans le cadre, à 15-20 cm');
    this.loop();
  }

  // mise au point continue + léger zoom : on tient la carte un peu plus loin, au-delà de la distance minimale de netteté
  async tuneFocus() {
    const c = this.caps();
    const adv = {};
    if ((c.focusMode ?? []).includes('continuous')) adv.focusMode = 'continuous';
    if (c.zoom?.max >= 1.5) adv.zoom = Math.min(c.zoom.max, 1.8);
    if (Object.keys(adv).length) { try { await this.track.applyConstraints({ advanced: [adv] }); } catch {} }
  }

  // toucher l'image relance la mise au point
  async refocus(x = 0.5, y = 0.5) {
    const c = this.caps();
    try {
      const adv = { pointsOfInterest: [{ x, y }] };
      if ((c.focusMode ?? []).includes('single-shot')) adv.focusMode = 'single-shot';
      await this.track.applyConstraints({ advanced: [adv] });
      setTimeout(() => this.tuneFocus(), 1500);
    } catch {}
  }

  get canSwitch() { return (this.cameras?.length ?? 0) > 1; }

  async switchCamera() {
    if (!this.canSwitch) return null;
    const current = this.track.getSettings?.().deviceId;
    const i = this.cameras.findIndex((c) => c.deviceId === current);
    const next = this.cameras[(i + 1) % this.cameras.length];
    await this.openStream(next.deviceId);
    localStorage.setItem('classeur-cam', next.deviceId);
    await this.tuneFocus();
    return next.label;
  }

  get canTorch() {
    try { return !!this.track?.getCapabilities?.().torch; } catch { return false; }
  }
  async torch(on) {
    try { await this.track.applyConstraints({ advanced: [{ torch: on }] }); return true; } catch { return false; }
  }

  // Note l'image avant de la lire : netteté (variance du laplacien), mouvement (écart avec l'image précédente),
  // luminosité et reflets (pixels brûlés dans les bandes du numéro). Calcul sur une vignette de 120 px : quelques ms.
  quality(rect) {
    const W = 120, H = Math.round(W * rect.h / rect.w);
    this.qc ??= document.createElement('canvas');
    const c = this.qc;
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(this.video, rect.x, rect.y, rect.w, rect.h, 0, 0, W, H);
    const d = ctx.getImageData(0, 0, W, H).data;
    const g = new Float32Array(W * H);
    let sum = 0;
    for (let i = 0, j = 0; j < g.length; i += 4, j++) { g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; sum += g[j]; }
    const mean = sum / g.length;
    let lap = 0, lapSq = 0, n = 0, burnt = 0, band = 0, motion = 0;
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const k = y * W + x;
        const v = 4 * g[k] - g[k - 1] - g[k + 1] - g[k - W] - g[k + W];
        lap += v; lapSq += v * v; n++;
        if (y > H * 0.72 || y < H * 0.12) { band++; if (g[k] > 245) burnt++; }
      }
    }
    if (this.prevQ?.length === g.length) { for (let j = 0; j < g.length; j += 3) motion += Math.abs(g[j] - this.prevQ[j]); motion /= g.length / 3; }
    this.prevQ = g;
    const sharp = lapSq / n - (lap / n) ** 2;
    return { mean, sharp, motion, glare: burnt / Math.max(1, band) };
  }

  async loop() {
    const recent = [];
    let energyText = ''; let tries = 0, nameTried = false, skipped = 0, sharpMax = 0;
    while (this.running) {
      const rect = this.getFrameRect();
      if (!rect || this.video.readyState < 2) { await sleep(200); continue; }
      const q = this.quality(rect);
      if (globalThis.__scanDebug) globalThis.__scanDebug.push([Math.round(q.sharp), Math.round(q.motion), Math.round(q.mean), Math.round(q.glare * 100)]);
      sharpMax = Math.max(sharpMax * 0.995, q.sharp);
      // pièce sombre : la lampe s'allume toute seule une fois (le bouton permet de l'éteindre)
      if (q.mean < 55 && this.canTorch && !this.autoTorch) { this.autoTorch = true; if (await this.torch(true)) this.onTorch?.(true); }
      const moving = q.motion > 14;
      // flou : très en dessous de la meilleure image vue, ou sous un seuil absolu (une carte nette en a des milliers)
      const blurry = q.sharp < 150 || q.sharp < sharpMax * 0.35;
      const state = moving ? 'move' : blurry ? 'blur' : q.glare > 0.04 ? 'glare' : 'ok';
      this.onQuality?.(state);
      // on ne lit que les images nettes et immobiles (une sur cinq malgré tout, au cas où la mesure se trompe)
      if ((moving || blurry) && ++skipped % 5) {
        this.onStatus?.(moving ? 'Ne bouge plus…' : 'Image floue : recule un peu ou touche l’écran pour faire la mise au point');
        await sleep(90);
        continue;
      }
      if (state === 'glare') this.onStatus?.('Reflet sur la carte : incline-la légèrement');
      tries++;
      // alterne plusieurs zones : bas gauche (Pokémon, Dragon Ball), bas complet (Gundam), bande plus haute
      const band = ZONES[tries % ZONES.length];
      const crop = prepare(this.video, { ...band, rect });
      const data = { text: await readZone(this.worker, crop, band.psm, band.adaptive) };
      if (!this.running) return;
      const found = parseNumbers(data.text);
      const key = found.pokemon[0]?.raw ?? found.codes[0] ?? found.promos[0]?.raw ?? (found.energy ? `Énergie ${found.energy}` : '');
      if (found.energy) energyText += `\n${data.text}`;
      // validation quand le même numéro revient deux fois parmi les 8 dernières lectures
      // (les zones alternent : un numéro Gundam en haut n'est lu qu'une lecture sur trois)
      recent.push(key);
      if (recent.length > 8) recent.shift();
      if (key) {
        const hits = recent.filter((k) => k === key).length;
        this.onStatus?.(hits >= 2 ? `${found.energy ? '' : 'Numéro '}${key} lu` : `Je lis ${key}… garde la carte immobile`);
        if (hits >= 2) return this.finish(found, `${data.text}${energyText}`, rect);
      } else if (tries > 4 && state === 'ok') {
        this.onStatus?.(tries > 12
          ? 'Toujours flou ? Recule un peu, touche l’image pour la mise au point, ou change d’objectif ⟲'
          : 'Le numéro en bas doit être net : recule un peu si c’est flou');
      }
      // sans numéro : l'illustration, comparée aux empreintes du catalogue (validée si reconnue deux fois)
      if (!key && tries >= 5 && tries % 3 === 0 && this.onImage && state === 'ok') {
        const c = document.createElement('canvas');
        c.width = Math.round(rect.w); c.height = Math.round(rect.h);
        c.getContext('2d').drawImage(this.video, rect.x, rect.y, rect.w, rect.h, 0, 0, c.width, c.height);
        try {
          const rows = await this.onImage(c);
          if (!this.running) return;
          if (rows?.length) return this.finish(found, data.text, rect, { imageRows: rows });
        } catch {}
      }
      // toutes les 6 lectures sans numéro : photo pleine résolution (si le téléphone le permet), lecture plus fine
      if (!key && tries % 6 === 0 && 'ImageCapture' in globalThis) {
        try {
          const still = await createImageBitmap(await new ImageCapture(this.track).takePhoto());
          const { w: vw, h: vh } = dims(this.video);
          const k = still.width / vw;
          const r2 = { x: rect.x * k, y: rect.y * (still.height / vh), w: rect.w * k, h: rect.h * (still.height / vh) };
          await this.worker.setParameters({ tessedit_pageseg_mode: '11' });
          const { data: d2 } = await this.worker.recognize(prepare(still, { y0: 0.7, y1: 1, rect: r2, targetW: 2000 }));
          if (!this.running) return;
          const f2 = parseNumbers(d2.text);
          if (f2.pokemon.length || f2.codes.length) return this.finish(f2, d2.text, rect);
        } catch {}
      }
      // carte gradée : l'étiquette du boîtier est juste au-dessus de la carte (dans ou au-dessus du cadre)
      if (!key && tries % 5 === 2) {
        const { w: vw, h: vh } = dims(this.video);
        const top = Math.max(0, rect.y - rect.h * 0.45);
        const lab = { x: Math.max(0, rect.x - rect.w * 0.08), y: top, w: Math.min(vw, rect.w * 1.16), h: Math.min(vh - top, rect.y - top + rect.h * 0.3) };
        await this.worker.setParameters({ tessedit_pageseg_mode: '6' });
        const { data: dl } = await this.worker.recognize(prepare(this.video, { rect: lab, targetW: 1600, adaptive: true }));
        if (!this.running) return;
        const slab = parseSlab(dl.text);
        if (slab) {
          this.slab = slab;
          this.onStatus?.(`Carte gradée${slab.co ? ` ${slab.co}` : ''} ${slab.grade} : ${slab.name || slab.number}`);
          if (this.slabSeen === `${slab.name}|${slab.number}`) return this.finish(parseNumbers(dl.text), dl.text, rect);
          this.slabSeen = `${slab.name}|${slab.number}`;
        }
      }
      // toujours rien : le nom en japonais ou en chinois, en haut du cadre
      if (!this.cjkTried && tries >= 14 && this.onNameText) {
        this.cjkTried = true;
        this.onStatus?.('Lecture du nom japonais ou chinois…');
        const c = document.createElement('canvas');
        c.width = Math.round(rect.w); c.height = Math.round(rect.h);
        c.getContext('2d').drawImage(this.video, rect.x, rect.y, rect.w, rect.h, 0, 0, c.width, c.height);
        try {
          const t = await readCjkName(c, { x: 0, y: 0, w: c.width, h: c.height }, this.cjkPrefer);
          if (!this.running) return;
          if (this.onNameText(t, true)) return this.finish(parseNumbers(t), t, rect);
        } catch {}
      }
      // pas de numéro après ~10 lectures : on tente le nom sur la carte entière
      if (!nameTried && tries >= 10) {
        nameTried = true;
        await this.worker.setParameters({ tessedit_pageseg_mode: '3' });
        const full = await this.worker.recognize(prepare(this.video, { rect, targetW: 1400 }));
        if (!this.running) return;
        const p = parseNumbers(full.data.text);
        if (this.onNameText?.(full.data.text)) return this.finish(p, full.data.text, rect);
      }
      await sleep(120);
    }
  }

  async finish(found, text, rect, extra = {}) {
    navigator.vibrate?.(25);
    const c = document.createElement('canvas');
    c.width = Math.round(rect.w); c.height = Math.round(rect.h);
    c.getContext('2d').drawImage(this.video, rect.x, rect.y, rect.w, rect.h, 0, 0, c.width, c.height);
    const thumb = await thumbnail(c);
    this.stop();
    this.onResult?.({ ...found, text, thumb, photo: c, rect: null, live: true, slab: this.slab ?? null, ...extra });
  }

  stop() {
    this.stopped = true;
    this.running = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.video.srcObject = null;
  }
}
// ---------- Ouverture de booster ----------
// La caméra ne s'arrête jamais : on attend que l'image soit immobile, on la compare aux empreintes de l'extension,
// et on ne lit le numéro (plus lent) que si l'illustration ne suffit pas. Tout mouvement remet à zéro.
export class PackScanner extends LiveScanner {
  async start() {
    if (!await this.openCamera()) return;
    this.running = true;
    progressCb = null;
    getWorker().then((w) => { this.worker = w; }).catch(() => {}); // facultatif : hors ligne, l'image suffit
    this.loop();
  }

  // au retour dans l'appli, le téléphone a souvent coupé la caméra
  async resume() {
    if (!this.running) return;
    if (this.track?.readyState === 'ended' || this.track?.muted) await this.openStream(this.track.getSettings?.().deviceId).catch(() => this.openStream());
    else if (this.video.paused) await this.video.play();
    if (this.stopped) this.stop();
  }

  async loop() {
    let scene = null, turn = 0;
    const moved = () => { scene = null; turn = 0; this.onMove?.(); };
    while (this.running) {
      try {
        const rect = this.getFrameRect();
        if (!rect || this.video.readyState < 2 || document.hidden) { await sleep(150); continue; }
        const first = !this.prevQ;
        const q = this.quality(rect);
        const now = this.prevQ;
        if (q.mean < 55 && this.canTorch && !this.autoTorch) { this.autoTorch = true; if (await this.torch(true)) this.onTorch?.(true); }
        if (scene && (q.motion > 14 || thumbDiff(scene, now) > 12)) { moved(); await sleep(50); continue; }
        if (first || q.motion > 9) { await sleep(50); continue; }
        scene ??= now;
        if (!this.wantRead()) {
          // carte déjà reconnue : on ne lit son numéro que s'il manque (chinois simplifié)
          if (this.wantNumber?.() && this.worker) await this.readNumber(this.cardRect(rect) ?? rect, turn++, scene, moved);
          await sleep(80);
          continue;
        }
        // la carte telle que repérée, même mal centrée ; le cadre lui-même si elle ne l'est pas, et une fois sur trois au cas où
        const card = turn++ % 3 < 2 ? this.cardRect(rect) : null, at = card ?? rect;
        const needNumber = this.onHashes(imageHashes(this.video, at, !!card));
        if (needNumber && this.worker && this.wantRead()) {
          await this.readNumber(at, turn >> 1, scene, moved);
        }
        await sleep(needNumber ? 20 : 60);
      } catch (e) {
        globalThis.__scanDebug?.push(['erreur', String(e)]);
        await sleep(250); // une image illisible ne doit pas arrêter l'ouverture
      }
    }
  }

  async readNumber(rect, i, scene, moved) {
    const z = ZONES[this.zones[i % this.zones.length]];
    const text = await readZone(this.worker, prepare(this.video, { ...z, rect }), z.psm, z.adaptive);
    const r = this.getFrameRect();
    if (!this.running || !r) return;
    // la carte a changé pendant la lecture : ce numéro n'est pas celui de la carte visible
    this.quality(r);
    if (thumbDiff(scene, this.prevQ) > 12) return moved();
    this.onNumber(parseNumbers(text));
  }

  // repère la carte autour du cadre ; null si la forme trouvée n'est pas celle d'une carte
  cardRect(rect) {
    const { w, h } = dims(this.video);
    const m = 0.28, x = Math.max(0, rect.x - rect.w * m), y = Math.max(0, rect.y - rect.h * m);
    const W = Math.min(w - x, rect.w * (1 + 2 * m)), H = Math.min(h - y, rect.h * (1 + 2 * m));
    this.dc ??= document.createElement('canvas');
    this.dc.width = 240; this.dc.height = Math.round((240 * H) / W);
    this.dc.getContext('2d').drawImage(this.video, x, y, W, H, 0, 0, this.dc.width, this.dc.height);
    const r = detectCard(this.dc);
    const k = W / 240;
    if (!r || r.w < 90 || Math.abs(r.w / r.h - 63 / 88) > 0.09) return null;
    return { x: x + r.x * k, y: y + r.y * k, w: r.w * k, h: r.h * k };
  }
}
// écart moyen entre deux vignettes, luminosité égalisée
export function thumbDiff(a, b) {
  if (!a || !b || a.length !== b.length) return 255;
  let ma = 0, mb = 0, d = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  const off = (ma - mb) / a.length;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i] - off);
  return d / a.length;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Étiquette d'une carte gradée ----------
// Repère l'étiquette d'un boîtier : une bande claire et peu colorée, large, dans le haut de la photo.
export function detectLabel(src, rect) {
  const { w, h } = dims(src);
  const R = rect ?? { x: 0, y: 0, w, h };
  const W = 200, H = Math.round((R.h / R.w) * W);
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, R.x, R.y, R.w, R.h, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  // clair et peu saturé (tolérant à la lumière chaude d'une lampe)
  const light = (i) => { const r = d[i], g = d[i + 1], b = d[i + 2]; const mx = Math.max(r, g, b), mn = Math.min(r, g, b); return mx > 140 && mx - mn < 0.48 * mx; };
  // pour chaque ligne : le plus long segment clair continu
  const run = new Array(H).fill(0), from = new Array(H).fill(0);
  for (let y = 0; y < H; y++) {
    let best = 0, bs = 0, cur = 0, cs = 0;
    for (let x = 0; x < W; x++) {
      if (light((y * W + x) * 4)) { if (!cur) cs = x; cur++; if (cur > best) { best = cur; bs = cs; } } else cur = 0;
    }
    run[y] = best; from[y] = bs;
  }
  // les lignes de texte coupent le segment : on garde le maximum sur 7 lignes voisines
  const sm = run.map((_, y) => Math.max(...run.slice(Math.max(0, y - 3), y + 4)));
  // bande de lignes consécutives où ce segment couvre près de la moitié de la largeur
  let bestBand = null;
  for (let y = 0; y < H * 0.7; y++) {
    if (sm[y] < W * 0.45) continue;
    let y2 = y;
    while (y2 + 1 < H && sm[y2 + 1] >= W * 0.45) y2++;
    const bh = y2 - y + 1;
    if (bh >= H * 0.03 && bh <= H * 0.3 && (!bestBand || bh > bestBand.h)) {
      const xs = Math.min(...from.slice(y, y2 + 1)), xe = Math.max(...from.slice(y, y2 + 1).map((f, k) => f + run[y + k]));
      bestBand = { y, h: bh, x: xs, w: xe - xs };
    }
    y = y2;
  }
  if (!bestBand) return null;
  const k = R.w / W;
  // marges larges : le haut de l'étiquette (grosse note dorée) se distingue mal du plastique
  const y0 = Math.max(0, bestBand.y - bestBand.h * 0.5), y1 = Math.min(H, bestBand.y + bestBand.h * 1.2);
  return {
    x: R.x + Math.max(0, bestBand.x - bestBand.w * 0.03) * k,
    y: R.y + y0 * k,
    w: Math.min(W, bestBand.w * 1.06) * k,
    h: (y1 - y0) * k,
  };
}

// Lit l'étiquette du boîtier : société, note (et sous-notes), nom, année, set, numéro, langue, n° de certificat.
const GRADER_NAMES = [
  ['PSA', /\bPSA\b/], ['CGC', /\bCGC\b/], ['BGS', /\bBGS\b|BECKETT/], ['PCA', /\bPCA\b/], ['Collect Aura', /COLLECT\s*AURA|\bAURA\b/],
  ['SGC', /\bSGC\b/], ['ACE', /\bACE\s*GRADING\b|\bACE\b(?=.*\d)/], ['TAG', /\bTAG\b/], ['AGS', /\bAGS\b/], ['NXR', /\bNXR\b/],
];
const GRADE_WORDS = /GEM\s*-?\s*M[I1L]?N?T|PRISTINE|BLACK\s*LABEL|\bMINT\b|NM\s*-?\s*MT|\bAUTHENTIC\b/;
const LANG_CODES = { CT: 'CN', CS: 'CN', CHN: 'CN', JP: 'JP', JPN: 'JP', EN: 'EN', ENG: 'EN', FR: 'FR', KR: 'KR', KOR: 'KR' };
export function parseSlab(raw) {
  const text = String(raw ?? '');
  const up = text.toUpperCase();
  const lines = text.split('\n').map((l) => l.replace(/[^\p{L}\p{N} .#/&'’:-]/gu, ' ').replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}#]+|[^\p{L}\p{N}]+$/gu, '').trim()).filter(Boolean);
  // « 2026 PROMO 217 CT », « 2023 POKEMON JAPANESE SV2a 151 #201 »…
  let year = '', set = '', number = '', lang = '', at = -1;
  lines.forEach((l, i) => {
    if (at >= 0) return;
    const m = l.match(/\b((?:19|20)\d{2})\s+(.{2,40}?)\s+#?(\d{1,4}[A-Z]?)(?:\s+([A-Z]{2,3}))?\s*$/i);
    if (m) { [, year, set, number] = m; lang = LANG_CODES[(m[4] ?? '').toUpperCase()] ?? ''; at = i; }
  });
  // étiquette PSA : le numéro est sur sa propre ligne, « #199 »
  const hash = up.match(/#\s?(\d{1,4}[A-Z]?)\b/);
  if (hash) {
    number = hash[1];
    if (at >= 0) set = lines[at].replace(/^.*?\b(?:19|20)\d{2}\s+/, '').replace(/#.*$/, '').trim();
  }
  // nom : la ligne de lettres juste au-dessus (ou en dessous) de la ligne année / set
  const isName = (l) => l && /^[\p{L}][\p{L} .'’&-]{2,40}$/u.test(l) && !GRADE_WORDS.test(l.toUpperCase()) && !GRADER_NAMES.some(([, re]) => re.test(l.toUpperCase()));
  let name = '';
  if (at >= 0) name = [lines[at - 1], lines[at + 1], lines[at - 2]].find(isName) ?? '';
  name = name.replace(/(?<=^[A-Z])l(?=[a-z])/, 'i'); // « Plkachu » → « Pikachu »
  // notes : « GEM MINT 9.5 », puis les sous-notes (centrage, coins, bords, surface)
  const grades = [...up.matchAll(/(?<![\d.,])(10|[1-9](?:[.,][05])?)(?![\d.,]|\s*\/)/g)].map((m) => m[1].replace(',', '.'));
  const main = up.match(new RegExp(`(?:${GRADE_WORDS.source})\\D{0,12}(10|[1-9](?:[.,]5)?)`))?.[1]?.replace(',', '.');
  // sous-notes (centrage, coins, bords, surface) : le point décimal se perd souvent (« 95 » pour 9.5, « 98 » pour 9.5)
  const gradeTok = (t) => {
    t = t.replace(',', '.').replace(/^0+(?=\d)/, '');
    if (/^10(\.0)?$|^100$/.test(t)) return '10';
    if (/^[1-9](\.[05])?$/.test(t)) return t;
    if (/^[1-9]\.?[3-9]$/.test(t)) return `${t[0]}.5`;
    if (/^[1-9]\.?[0-2]$/.test(t)) return t[0];
    return null;
  };
  const subsLine = lines.find((l) => !/\b(19|20)\d{2}\b/.test(l) && (l.match(/\b\d{1,3}(?:[.,]\d)?\b/g) ?? []).filter(gradeTok).length >= 4);
  const subs = subsLine ? subsLine.match(/\b\d{1,3}(?:[.,]\d)?\b/g).map(gradeTok).filter(Boolean).slice(-4) : [];
  let grade = main ?? '';
  if (!grade && subs.length === 4) { // note finale ≈ médiane des sous-notes, à la demi-note
    const v = subs.map(Number).sort((a, b) => a - b);
    grade = String(Math.floor(((v[1] + v[2]) / 2) * 2) / 2);
  }
  if (!grade && /AUTHENTIC/.test(up)) grade = 'Authentique';
  const co = GRADER_NAMES.find(([, re]) => re.test(up))?.[0] ?? '';
  const cert = up.match(/(?<!\d)(\d{7,12})(?!\d)/)?.[1] ?? '';
  const slabby = !!(main || subs.length === 4 || GRADE_WORDS.test(up) || co);
  if (!slabby || !(name || number)) return null;
  return { co, grade, subs, name, year, set: set.trim(), number, lang, cert, graded: grades.length > 0 };
}
