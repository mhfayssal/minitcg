// Images nettes : les listes partent d'une petite vignette, remplacée par une taille adaptée à la place occupée et à l'écran.
// Tailles connues de chaque hébergeur, de la plus petite à la plus grande. _400w est tentée ; si elle manque, on passe à la suivante.
const HOSTS = [
  { re: /^(https:\/\/tcgplayer-cdn\.tcgplayer\.com\/product\/\d+)_(200w|400w|in_1000x1000)\.jpg$/, sizes: [['200w', 200], ['400w', 400], ['in_1000x1000', 1000]], url: (b, s) => `${b}_${s}.jpg` },
  { re: /^(https:\/\/assets\.tcgdex\.net\/.+)\/(low|high)\.webp$/, sizes: [['low', 245], ['high', 600]], url: (b, s) => `${b}/${s}.webp` },
];
// Adresses à essayer dans l'ordre pour couvrir px pixels réels ; [] si l'image actuelle suffit
export function sharperUrls(src, px) {
  for (const h of HOSTS) {
    const m = String(src ?? '').match(h.re);
    if (!m) continue;
    const at = h.sizes.findIndex(([s]) => s === m[2]);
    if (px <= h.sizes[at][1] * 1.15) return [];
    const up = h.sizes.slice(at + 1);
    const first = Math.max(0, up.findIndex(([, w]) => w * 1.15 >= px));
    const from = up.some(([, w]) => w * 1.15 >= px) ? first : up.length - 1;
    return up.slice(Math.max(0, from)).map(([s]) => h.url(m[1], s));
  }
  return [];
}
export const biggest = (src) => sharperUrls(src, 1e5).at(-1) ?? src;

const best = new Map(); // vignette → meilleure version déjà chargée, pour ne pas repasser par le flou
const missing = new Set(); // adresses qui n'existent pas
const queue = [];
let running = 0, no400 = 0;
export const bestSrc = (src) => best.get(src) ?? src;

function fetchImage(url, wider) {
  return new Promise((res) => {
    const im = new Image();
    im.onload = () => res(im.naturalWidth > wider * 1.1);
    im.onerror = () => res(false);
    im.src = url;
  });
}
async function improve(img) {
  const src = img.getAttribute('src'), had = img.naturalWidth;
  for (const url of sharperUrls(src, img.clientWidth * devicePixelRatio)) {
    if (missing.has(url) || (no400 >= 3 && url.includes('_400w'))) continue;
    if (await fetchImage(url, had)) {
      if (url.includes('_400w')) no400 = -1e9;
      best.set(src, url);
      if (img.isConnected && img.getAttribute('src') === src) img.src = url;
      return;
    }
    if (navigator.onLine === false) return; // coupure de réseau : l'image existe peut-être
    missing.add(url);
    if (url.includes('_400w')) no400++;
  }
}
function next() {
  while (running < 4 && queue.length) {
    const img = queue.shift();
    if (!img.isConnected) continue; // l'écran a changé entre-temps
    running++;
    improve(img).catch(() => {}).finally(() => { running--; next(); });
  }
}
// Toute image de l'appli : dès que sa vignette est chargée (donc bientôt visible), on regarde si elle suffit
export function watchImages(root = document) {
  // image introuvable : un emplacement vide plutôt que l'icône cassée du navigateur
  root.addEventListener('error', (e) => {
    const img = e.target;
    if (img.tagName !== 'IMG' || img.hasAttribute('onerror') || !img.matches('.thumb, .est-img, .thumbs img, .cover-fan img, .cover-thumb img')) return;
    img.replaceWith(Object.assign(document.createElement(img.matches('.thumb, .est-img') ? 'div' : 'span'), { className: img.className }));
  }, true);
  root.addEventListener('load', (e) => {
    const img = e.target;
    if (img.tagName !== 'IMG' || !img.clientWidth || img.matches('.blur, .cover-blur')) return;
    if (navigator.connection?.saveData && !img.closest('.big-card')) return; // économiseur de données : seulement la fiche
    if (sharperUrls(img.getAttribute('src'), img.clientWidth * devicePixelRatio).length) { img.closest('.big-card') ? queue.unshift(img) : queue.push(img); next(); }
  }, true);
}
