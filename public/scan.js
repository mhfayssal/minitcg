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
  // codes de set imprimés à côté du numéro (M5, SV2a, MEW, PAR…) : servent à départager les candidates
  const setCodes = new Set();
  for (const m of String(raw ?? '').toUpperCase().matchAll(/(?<![A-Z0-9])([A-Z]{1,4}[0-9]{0,2}[A-Z]?)(?![A-Z0-9])/g)) {
    const t = m[1];
    if (t.length < 2 || t.length > 6) continue;
    setCodes.add(t);
    setCodes.add(t.replace(/(?<=[A-Z])S$/, '5').replace(/(?<=[A-Z])O$/, '0')); // "MS" lu pour "M5"
  }
  return { pokemon: uniq(pokemon, (p) => p.raw), codes: uniq(codes, (c) => c), setCodes: [...setCodes].slice(0, 60) };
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

// Recadre (fractions de la zone `rect`, en pixels de la source), agrandit, passe en niveaux de gris contrastés.
function prepare(bmp, { y0 = 0, y1 = 1, x0 = 0, x1 = 1, targetW = 1400, rect, adaptive = false } = {}) {
  const { w, h } = dims(bmp);
  const R = rect ?? { x: 0, y: 0, w, h };
  const sx = Math.round(R.x + R.w * x0), sw = Math.round(R.w * (x1 - x0));
  const sy = Math.round(R.y + R.h * y0), sh = Math.round(R.h * (y1 - y0));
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
        const v = g[y * W + x] < mean - 10 ? 0 : 255;
        const i = (y * W + x) * 4;
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    }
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
    { crop: { y0: 0.6, y1: 1, x0: 0, x1: 0.6, targetW: 1000, adaptive: true }, psm: '3' },
    { crop: { y0: 0.55, y1: 1, targetW: 1400, adaptive: true }, psm: '11' },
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
  return { ...parseNumbers(text), text, thumb, photo: bmp };
}

// ---------- Scan en direct ----------
// Lit en continu la bande du bas du cadre ; valide quand le même numéro est lu deux fois de suite.
export class LiveScanner {
  constructor(video, { getFrameRect, onStatus, onResult }) {
    Object.assign(this, { video, getFrameRect, onStatus, onResult });
    this.running = false;
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } },
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.track = this.stream.getVideoTracks()[0];
    try { await this.track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch {}
    this.running = true;
    this.onStatus?.('Préparation de la lecture…');
    progressCb = null;
    this.worker = await getWorker();
    if (!this.running) return;
    this.onStatus?.('Place la carte dans le cadre');
    this.loop();
  }

  get canTorch() {
    try { return !!this.track?.getCapabilities?.().torch; } catch { return false; }
  }
  async torch(on) {
    try { await this.track.applyConstraints({ advanced: [{ torch: on }] }); return true; } catch { return false; }
  }

  async loop() {
    let last = '', streak = 0, tries = 0, nameTried = false;
    while (this.running) {
      const rect = this.getFrameRect();
      if (!rect || this.video.readyState < 2) { await sleep(200); continue; }
      tries++;
      // alterne plusieurs zones : bas gauche (Pokémon, Dragon Ball), bas complet (Gundam), bande plus haute
      const band = [
        { y0: 0.74, y1: 1, x0: 0, x1: 0.6, adaptive: true, targetW: 1000, psm: '3' }, // bas gauche : Pokémon, Dragon Ball
        { y0: 0.76, y1: 1, adaptive: true, targetW: 1400, psm: '11' }, // bas complet : Gundam
        { y0: 0.74, y1: 1, x0: 0.4, x1: 1, adaptive: true, targetW: 1000, psm: '3' },
        { y0: 0.74, y1: 1, x0: 0, x1: 0.6, targetW: 1600, psm: '11' },
      ][tries % 4];
      await this.worker.setParameters({ tessedit_pageseg_mode: band.psm });
      const crop = prepare(this.video, { ...band, rect });
      const { data } = await this.worker.recognize(crop);
      if (!this.running) return;
      const found = parseNumbers(data.text);
      const key = found.pokemon[0]?.raw ?? found.codes[0] ?? '';
      if (key) {
        streak = key === last ? streak + 1 : 1;
        last = key;
        this.onStatus?.(streak >= 2 ? `Numéro ${key} lu` : `Je lis ${key}… garde la carte immobile`);
        if (streak >= 2) return this.finish(found, data.text, rect);
      } else if (tries > 4) {
        this.onStatus?.('Approche la carte : le numéro en bas doit être net');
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

  async finish(found, text, rect) {
    navigator.vibrate?.(25);
    const c = document.createElement('canvas');
    c.width = Math.round(rect.w); c.height = Math.round(rect.h);
    c.getContext('2d').drawImage(this.video, rect.x, rect.y, rect.w, rect.h, 0, 0, c.width, c.height);
    const thumb = await thumbnail(c);
    this.stop();
    this.onResult?.({ ...found, text, thumb, photo: c, rect: null, live: true });
  }

  stop() {
    this.running = false;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.video.srcObject = null;
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
