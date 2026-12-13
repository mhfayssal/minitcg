// Empreintes visuelles des images du catalogue, calculées chaque nuit.
// Un cache (restauré par le workflow) évite de retélécharger les images déjà traitées.
let sharpLib = null;
const sharp = async (buf) => (sharpLib ??= (await import('sharp')).default)(buf);
import { readFile, writeFile } from 'node:fs/promises';
import { hashRegion } from '../public/phash.js';
const V = 'v2:'; // version du calcul : une nouvelle version recalcule tout

// image → niveaux de gris, 256 px de large (comme l'appli avant le recadrage)
export async function grayFromBuffer(buf, width = 256) {
  const { data, info } = await (await sharp(buf)).resize({ width }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const g = new Float64Array(info.width * info.height);
  for (let i = 0, j = 0; j < g.length; i += info.channels, j++) g[j] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  return { g, W: info.width, H: info.height };
}

export async function hashBuffer(buf) {
  const { g, W, H } = await grayFromBuffer(buf);
  return hashRegion(g, W, H, 0, 0, W, H);
}

// entries : [{ key, id, url }] ; renvoie { key: [[id, hash], …] }
export async function buildHashes(entries, { cachePath, concurrency = 16, maxNew = 40000, ua } = {}) {
  let cache = {};
  try { cache = JSON.parse(await readFile(cachePath, 'utf8')); } catch {}
  const todo = entries.filter((e) => !(cache[e.url] ?? '').startsWith(V)).slice(0, maxNew);
  let done = 0, failed = 0;
  const t0 = Date.now();
  for (let i = 0; i < todo.length; i += concurrency) {
    await Promise.all(todo.slice(i, i + concurrency).map(async (e) => {
      try {
        const res = await fetch(e.url, { headers: ua ? { 'User-Agent': ua } : {} });
        if (!res.ok) throw new Error(res.status);
        cache[e.url] = V + await hashBuffer(Buffer.from(await res.arrayBuffer()));
        done++;
      } catch { cache[e.url] = cache[e.url] ?? null; failed++; }
    }));
    if (i % (concurrency * 100) === 0 && i) console.log(`  empreintes : ${done + failed}/${todo.length} (${Math.round((Date.now() - t0) / 1000)} s)`);
  }
  await writeFile(cachePath, JSON.stringify(cache));
  const out = {};
  for (const e of entries) {
    const h = cache[e.url];
    if (h?.startsWith(V)) (out[e.key] ??= []).push([e.id, h.slice(V.length)]);
  }
  console.log(`✔ Empreintes : ${entries.length} images, ${done} nouvelles, ${failed} échecs, ${Object.values(out).reduce((a, l) => a + l.length, 0)} utilisables`);
  return out;
}
