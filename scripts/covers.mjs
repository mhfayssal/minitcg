// Couvertures des extensions : logo (TCGdex) ou image du booster (TCGplayer), et 3 couleurs tirées de l'image
// pour les dégradés de l'appli. Écrit public/data/covers.json : { "<catalogue>|<extension>": { logo, symbol, pack, c } }.
import { readFile, writeFile } from 'node:fs/promises';

let sharpP = null;
const sharp = () => (sharpP ??= import('sharp').then((m) => m.default));

// Le produit scellé le plus parlant d'une extension TCGplayer : booster, puis display, puis le reste.
const RANK = [
  /booster pack(?!.*(sleeved|case|bundle|set\b))/i,
  /sleeved booster/i,
  /booster box(?!.*case)|display(?!.*case)/i,
  /booster/i,
  /starter deck|structure deck|deck/i,
  /.*/,
];
const NOT_COVER = /case|bundle of|lot|sleeve|binder|playmat|code|jumbo|oversize|storage|card case|pin\b|coin|figure|plush|collection box|tin\b/i;
export function packOf(products) {
  const sealed = products.filter((p) => !p.extendedData?.some((e) => e.name === 'Number') && p.imageUrl && !NOT_COVER.test(p.name));
  for (const re of RANK) {
    const hit = sealed.find((p) => re.test(p.name));
    if (hit) return hit.productId;
  }
  return null;
}

const hex = (r, g, b) => `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
const lum = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
function hsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}
// assombrit pour que le blanc reste lisible dessus (fond de l'appli #17152a)
const deepen = (c, k) => [0, 1, 2].map((i) => c[i] * (1 - k) + [23, 21, 42][i] * k);

// 3 couleurs dominantes et colorées, de la plus présente à la moins présente
export async function paletteOf(buf) {
  const s = await sharp();
  const { data, info } = await s(buf).resize(48, 48, { fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const bins = new Map();
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i + 3] < 200) continue;
    const px = [data[i], data[i + 1], data[i + 2]];
    const [h, sat, l] = hsl(px);
    if (l < 0.08 || l > 0.95) continue; // noir et blanc purs : contours et fonds
    const key = `${Math.round(h / 24)}|${Math.round(l * 4)}`;
    const w = sat < 0.18 ? 0.04 : 0.3 + sat * 1.6; // les couleurs vives d'abord, les gris seulement à défaut
    const b = bins.get(key) ?? { w: 0, r: 0, g: 0, b: 0, h };
    b.w += w; b.r += px[0] * w; b.g += px[1] * w; b.b += px[2] * w;
    bins.set(key, b);
  }
  const sorted = [...bins.values()].sort((a, b) => b.w - a.w).map((b) => ({ c: [b.r / b.w, b.g / b.w, b.b / b.w], h: b.h, w: b.w }));
  const out = [];
  for (const x of sorted) {
    if (out.every((o) => Math.min(Math.abs(o.h - x.h), 360 - Math.abs(o.h - x.h)) > 28 || Math.abs(lum(o.c) - lum(x.c)) > 0.25)) out.push(x);
    if (out.length === 3) break;
  }
  while (out.length && out.length < 3) out.push({ c: deepen(out.at(-1).c, 0.35) });
  if (!out.length) return null;
  return out.map((o, i) => {
    const l = lum(o.c);
    return hex(...deepen(o.c, Math.max(i === 0 ? 0.05 : 0.15, l > 0.55 ? 0.4 : l > 0.4 ? 0.25 : 0)));
  });
}

// Photo de produit sur fond blanc : le cadre du paquet seul, en fractions de l'image
// [x, y, largeur, hauteur, rapport largeur/hauteur du cadre], et l'image recadrée pour les couleurs.
export async function trimBox(buf) {
  const s = await sharp();
  const meta = await s(buf).metadata();
  const { data, info } = await s(buf).flatten({ background: '#ffffff' }).trim({ background: '#ffffff', threshold: 28 }).toBuffer({ resolveWithObject: true });
  const x = Math.abs(info.trimOffsetLeft ?? 0), y = Math.abs(info.trimOffsetTop ?? 0);
  const r = (v) => Math.round(v * 1000) / 1000;
  // presque rien enlevé : pas de recadrage
  if (info.width * info.height > meta.width * meta.height * 0.94) return { box: null, buf };
  return { box: [r(x / meta.width), r(y / meta.height), r(info.width / meta.width), r(info.height / meta.height), r(info.width / info.height)], buf: data };
}

const CACHE_V = 'c2:';
export async function buildCovers(entries, { cacheFile, outFile, concurrency = 8 } = {}) {
  let cache = {};
  try { cache = JSON.parse(await readFile(cacheFile, 'utf8')); } catch {}
  const out = {};
  let fresh = 0, failed = 0;
  const work = entries.slice();
  const next = async () => {
    while (work.length) {
      const e = work.shift();
      const url = e.logo ? `${e.logo}.png` : e.packUrl;
      const rec = { ...(e.logo ? { logo: e.logo } : {}), ...(e.symbol ? { symbol: e.symbol } : {}), ...(e.pack ? { pack: e.pack } : {}), ...(e.from ? { from: e.from } : {}) };
      if (!url) continue;
      let got = cache[CACHE_V + url];
      if (got === undefined) {
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          let buf = Buffer.from(await res.arrayBuffer());
          let box = null;
          if (!e.logo) ({ box, buf } = await trimBox(buf));
          got = { c: await paletteOf(buf), box };
          fresh++;
        } catch {
          got = null; failed++;
          // un logo absent (fréquent en FR) : on garde le booster s'il y en a un
          if (e.logo) delete rec.logo;
        }
        if (got || !e.logo) cache[CACHE_V + url] = got;
      }
      if (got?.c) rec.c = got.c;
      if (got?.box) rec.box = got.box;
      if (rec.logo || rec.pack) out[e.key] = rec;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, next));
  if (cacheFile) await writeFile(cacheFile, JSON.stringify(cache));
  if (outFile) await writeFile(outFile, JSON.stringify(out));
  console.log(`✔ Couvertures : ${Object.keys(out).length} extensions (${fresh} images analysées, ${failed} introuvables, le reste en cache)`);
  return out;
}
