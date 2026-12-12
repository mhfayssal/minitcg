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
  // la police étroite des cartes Gundam fait lire « 6D04-O35 », « GDO4-035 »… : on tolère ces confusions
  const digits = (x) => x.replace(/O|Q|D/g, '0').replace(/I|L|\|/g, '1').replace(/S/g, '5').replace(/B/g, '8');
  const codeText = String(raw ?? '').toUpperCase().replace(/(?<![A-Z0-9])[6¢©C(€G]\s?[D0O](?=[0-9OQ][0-9OQIL]?\s*[-–—~_.]\s*[0-9OQ])/g, 'GD').replace(/(?<![A-Z0-9])5T(?=[0-9OQ])/g, 'ST');
  for (const m of codeText.matchAll(/(?<![A-Z0-9])(GD|ST|BT|SD|EX|EB|TB|DB|FB|FS|FP|EXB|SB)\s?([0-9OQIL]{1,2})\s*[-–—~_.]\s*([0-9OQDILSB|]{2,3})(?![0-9](?<=(?:FB|FS|FP|BT|SD|EX|EB|TB|DB|EXB|SB)\S*))/g)) {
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
function prepare(bmp, { y0 = 0, y1 = 1, x0 = 0, x1 = 1, targetW = 1400, rect, adaptive = false, light = false } = {}) {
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
        // light : texte clair sur fond sombre (numéros Gundam) → on garde ce qui est plus clair que le voisinage
        const v = (light ? g[y * W + x] > mean + 12 : g[y * W + x] < mean - 10) ? 0 : 255;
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

// Zones où sont imprimés les numéros, en fractions de la carte (cadre du scanner ou carte détectée sur la photo).
const ZONES = [
  { y0: 0.74, y1: 1, x0: 0, x1: 0.6, adaptive: true, targetW: 1000, psm: '3' }, // bas gauche : Pokémon, Dragon Ball
  { y0: 0, y1: 0.12, x0: 0.45, x1: 1, adaptive: true, light: true, targetW: 1200, psm: '6' }, // haut droite : Gundam (texte blanc)
  { y0: 0.76, y1: 1, adaptive: true, targetW: 1400, psm: '11' }, // bas complet
  { y0: 0, y1: 0.12, x0: 0.45, x1: 1, adaptive: true, light: true, targetW: 1200, psm: '11' },
  { y0: 0.74, y1: 1, x0: 0.4, x1: 1, adaptive: true, targetW: 1000, psm: '3' },
  { y0: 0.74, y1: 1, x0: 0, x1: 0.6, targetW: 1600, psm: '11' },
];

// Repère la carte sur une photo : on estime la couleur du fond sur les bords de l'image,
// puis on garde le plus grand bloc de lignes et de colonnes qui s'en distinguent nettement.
export function detectCard(src) {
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
    if (ratio < 0.6 || ratio > 0.85 || bw < W * 0.25) continue;
    if (!best || bw * bh > best.bw * best.bh) best = { x0: minX, y0: minY, bw, bh };
  }
  if (!best) return null;
  const { x0, y0 } = best, cw = best.bw, ch = best.bh;
  const k = w / W;
  return { x: x0 * k, y: y0 * k, w: cw * k, h: ch * k };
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
    // cartes Gundam : le numéro est en haut à droite
    { crop: { y0: 0, y1: 0.5, x0: 0.45, x1: 1, targetW: 1400, adaptive: true }, psm: '11' },
    { crop: { y0: 0, y1: 0.5, x0: 0.45, x1: 1, targetW: 1800 }, psm: '11' },
    { crop: { y0: 0.6, y1: 1, x0: 0, x1: 0.6, targetW: 1800 }, psm: '11' },
    { crop: { y0: 0.55, y1: 1, targetW: 1800 }, psm: '11' },
    { crop: { y0: 0.55, y1: 1, x0: 0.35, x1: 1, targetW: 1800 }, psm: '11' },
    { crop: { targetW: 1600 }, psm: '3' },
  ];
  let text = '';
  // si la carte est repérée sur la photo, on lit d'abord ses zones de numéro, comme le scanner en direct
  const card = detectCard(bmp);
  if (card) passes.unshift(...ZONES.slice(0, 4).map(({ psm, ...z }) => ({ crop: { ...z, rect: card }, psm })));
  for (const { crop, psm } of passes) {
    await worker.setParameters({ tessedit_pageseg_mode: psm });
    const { data } = await worker.recognize(prepare(bmp, crop));
    text += `\n${data.text}`;
    const found = parseNumbers(text);
    if (found.pokemon.length || found.codes.length) return { ...found, text, thumb };
  }
  return { ...parseNumbers(text), text, thumb, photo: bmp, rect: card ?? undefined, live: !!card };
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

  async start() {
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

  async loop() {
    const recent = []; let tries = 0, nameTried = false;
    while (this.running) {
      const rect = this.getFrameRect();
      if (!rect || this.video.readyState < 2) { await sleep(200); continue; }
      tries++;
      // alterne plusieurs zones : bas gauche (Pokémon, Dragon Ball), bas complet (Gundam), bande plus haute
      const band = ZONES[tries % ZONES.length];
      await this.worker.setParameters({ tessedit_pageseg_mode: band.psm });
      const crop = prepare(this.video, { ...band, rect });
      const { data } = await this.worker.recognize(crop);
      if (!this.running) return;
      const found = parseNumbers(data.text);
      const key = found.pokemon[0]?.raw ?? found.codes[0] ?? '';
      // validation quand le même numéro revient deux fois parmi les 8 dernières lectures
      // (les zones alternent : un numéro Gundam en haut n'est lu qu'une lecture sur trois)
      recent.push(key);
      if (recent.length > 8) recent.shift();
      if (key) {
        const hits = recent.filter((k) => k === key).length;
        this.onStatus?.(hits >= 2 ? `Numéro ${key} lu` : `Je lis ${key}… garde la carte immobile`);
        if (hits >= 2) return this.finish(found, data.text, rect);
      } else if (tries > 4) {
        this.onStatus?.(tries > 12
          ? 'Toujours flou ? Recule un peu, touche l’image pour la mise au point, ou change d’objectif ⟲'
          : 'Le numéro en bas doit être net : recule un peu si c’est flou');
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
