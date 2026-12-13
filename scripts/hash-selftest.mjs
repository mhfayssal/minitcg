// Test de la reconnaissance par l'illustration, lancé après la génération des empreintes.
// Fabrique des photos réalistes à partir d'images du catalogue (carte posée sur un fond, légèrement tournée,
// floue, sous- ou surexposée, compressée, repérée approximativement) et vérifie qu'on retrouve la bonne carte.
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { buildIndex, searchIndex, hashVariants } from '../public/phash.js';

const data = JSON.parse(await readFile(new URL('../public/data/hashes.json', import.meta.url), 'utf8'));
const index = buildIndex(data.sources);
const tp = (id) => `https://tcgplayer-cdn.tcgplayer.com/product/${id}_200w.jpg`;
const cat = JSON.parse(await readFile(new URL('../public/data/pokemon-en.json', import.meta.url), 'utf8'));
const enImg = new Map(cat.cards.map((r) => [r[0], r[7]]));
const urlOf = (key, id) => (key === 'pokemon' ? `${enImg.get(id)}/high.webp` : tp(id).replace('_200w.jpg', '_in_1000x1000.jpg'));

let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = [];
for (const [key, list] of Object.entries(data.sources)) for (let i = 0; i < 40 && list.length; i++) pick.push([key, list[Math.floor(rnd() * list.length)][0]]);

let ok = 0, confident = 0, wrongConfident = 0, top5 = 0, n = 0;
const dists = [];
for (const [key, id] of pick) {
  try {
    const res = await fetch(urlOf(key, id));
    if (!res.ok) continue;
    const card = await sharp(Buffer.from(await res.arrayBuffer()))
      .resize({ width: 420 })
      .rotate((rnd() - 0.5) * 6, { background: { r: 40, g: 34, b: 30 } })
      .modulate({ brightness: 0.7 + rnd() * 0.5 })
      .blur(0.5 + rnd() * 1.5)
      .toBuffer();
    const meta = await sharp(card).metadata();
    const W = 720, H = 1280;
    const left = Math.round((W - meta.width) / 2 + (rnd() - 0.5) * 60), top = Math.round(H * 0.46 - meta.height / 2 + (rnd() - 0.5) * 60);
    const photo = await sharp({ create: { width: W, height: H, channels: 3, background: { r: Math.round(rnd() * 120), g: Math.round(rnd() * 120), b: Math.round(rnd() * 120) } } })
      .composite([{ input: card, left, top }]).jpeg({ quality: 55 }).toBuffer();
    // repérage approximatif : ± 5 % en position et en taille
    const R = { x: left + (rnd() - 0.5) * 0.1 * meta.width, y: top + (rnd() - 0.5) * 0.1 * meta.height, w: meta.width * (0.95 + rnd() * 0.1), h: meta.height * (0.95 + rnd() * 0.1) };
    const m = 0.1;
    const ex = Math.max(0, Math.round(R.x - R.w * m)), ey = Math.max(0, Math.round(R.y - R.h * m));
    const ew = Math.min(W - ex, Math.round(R.w * (1 + 2 * m))), eh = Math.min(H - ey, Math.round(R.h * (1 + 2 * m)));
    const { data: px, info } = await sharp(photo).extract({ left: ex, top: ey, width: ew, height: eh }).resize({ width: 256 }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const g = new Float64Array(info.width * info.height);
    for (let i = 0, j = 0; j < g.length; i += info.channels, j++) g[j] = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    const k = info.width / ew;
    const found = searchIndex(index, hashVariants(g, info.width, info.height, { x: (R.x - ex) * k, y: (R.y - ey) * k, w: R.w * k, h: R.h * k }), 5);
    n++;
    const hit = found[0] && found[0].key === key && found[0].id === id;
    if (hit) ok++;
    if (found.some((f) => f.key === key && f.id === id)) top5++;
    const conf = found[0] && found[0].d <= 12 && (!found[1] || found[1].d >= found[0].d + 3);
    if (conf) { confident++; if (!hit) wrongConfident++; }
    dists.push(found[0]?.d ?? 99);
  } catch {}
}
console.log(`✔ Test illustration : ${n} photos simulées, ${index.ids.length} cartes indexées`);
console.log(`  bonne carte en tête : ${ok}/${n} (${Math.round((100 * ok) / n)} %), dans les 5 premières : ${top5}/${n}`);
console.log(`  réponses « sûres » : ${confident}, dont fausses : ${wrongConfident}`);
console.log(`  distance de la 1re : médiane ${dists.sort((a, b) => a - b)[Math.floor(dists.length / 2)]}`);
