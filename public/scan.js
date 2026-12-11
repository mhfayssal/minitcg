// Scan de carte : photo → OCR (Tesseract.js, dans le navigateur) → numéro de carte.

const CFG = {
  script: 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js',
  workerOptions: {},
  ...(globalThis.TESS_CONFIG ?? {}),
};

// Extrait les numéros de carte d'un texte OCR.
// - Pokémon : "025/165", "182/165" (secrètes), "GG35/GG70" ignoré
// - Codes Bandai : "GD01-001", "ST02-005" (Gundam), "FB01-139", "FS03-12" (DB Fusion World), "BT12-136" (DB Masters)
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
  for (const m of text.matchAll(/(?<![\d/])(\d{1,3})\s*\/\s*(\d{2,3})(?![\d/])/g)) {
    const n = Number(m[1]), total = Number(m[2]);
    if (n > 0 && total >= 10 && n <= total * 2) pokemon.push({ n, total, raw: `${m[1]}/${m[2]}` });
  }
  const codes = [];
  // préfixes Bandai connus uniquement : évite les faux positifs dans le texte japonais
  for (const m of text.matchAll(/(?<![A-Z\d])(GD|ST|BT|SD|EX|EB|TB|DB|FB|FS|FP|EXB|SB)\s?(\d{1,2})\s*[-–—]\s*(\d{2,3})(?!\d)/g)) {
    codes.push(`${m[1]}${m[2].padStart(2, '0')}-${m[3]}`);
  }
  const uniq = (arr, key) => [...new Map(arr.map((x) => [key(x), x])).values()];
  return { pokemon: uniq(pokemon, (p) => p.raw), codes: uniq(codes, (c) => c) };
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

// Recadre (fractions de hauteur), agrandit, passe en niveaux de gris contrastés : l'OCR lit bien mieux.
function prepare(bmp, { y0 = 0, y1 = 1, x0 = 0, x1 = 1, targetW = 1400 } = {}) {
  const sx = Math.round(bmp.width * x0), sw = Math.round(bmp.width * (x1 - x0));
  const sy = Math.round(bmp.height * y0), sh = Math.round(bmp.height * (y1 - y0));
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
  for (let i = 0, j = 0; i < d.length; i += 4, j++) {
    const v = ((g[j] - min) * 255) / span;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

export async function thumbnail(fileOrBitmap, width = 240) {
  const bmp = fileOrBitmap instanceof Blob ? await toBitmap(fileOrBitmap) : fileOrBitmap;
  const c = document.createElement('canvas');
  c.width = width;
  c.height = Math.round((bmp.height / bmp.width) * width);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.75);
}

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

// Lit la photo : d'abord le bas de la carte (où sont les numéros), puis la carte entière si besoin.
export async function scanCard(file, onProgress) {
  progressCb = onProgress;
  const bmp = await toBitmap(file);
  const thumb = await thumbnail(bmp);
  onProgress?.({ status: 'Préparation du moteur de lecture', progress: 0 });
  const worker = await getWorker();
  // Plusieurs lectures, de la plus ciblée à la plus large : on s'arrête dès qu'un numéro est trouvé.
  // Le numéro est en bas à gauche (Pokémon, Dragon Ball) ou en bas (Gundam) ; PSM 11 = texte épars.
  const passes = [
    { crop: { y0: 0.6, y1: 1, x0: 0, x1: 0.6, targetW: 1800 }, psm: '11' },
    { crop: { y0: 0.55, y1: 1, targetW: 1800 }, psm: '11' },
    { crop: { y0: 0.55, y1: 1, x0: 0.35, x1: 1, targetW: 1800 }, psm: '11' },
    { crop: { targetW: 1600 }, psm: '3' },
  ];
  let text = '';
  for (const { crop, psm } of passes) {
    await worker.setParameters({ tessedit_pageseg_mode: psm });
    const { data } = await worker.recognize(prepare(bmp, crop));
    text += `\n${data.text}`;
    const found = parseNumbers(text);
    if (found.pokemon.length || found.codes.length) return { ...found, text, thumb };
  }
  return { ...parseNumbers(text), text, thumb };
}
