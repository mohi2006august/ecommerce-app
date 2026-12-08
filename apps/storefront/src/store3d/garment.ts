// Turning product photos into garments you can hang: the plain photo background is removed in the
// browser, the cut-out becomes a cloth that ripples and trails as it moves (a vertex shader), and it
// hangs on a wooden hanger, or on a hook for bags.
import * as THREE from 'three';
import type { Product } from '../lib/api';
import { look } from '../lib/look';

const FONT = '"Bricolage Grotesque Variable", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const DISPLAY_FONT = '"Bricolage Grotesque Variable", system-ui, sans-serif';

function paper(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })!] as const;
}
export function texture(c: HTMLCanvasElement) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
const loadImage = (url: string) => {
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  return img.decode().then(() => img);
};

export type Kind = 'hanger' | 'hook';
export const kindOf = (p: Product): Kind => (/\b(bag|tote|backpack|purse|pouch|sling)\b/i.test(p.name) ? 'hook' : 'hanger');

/**
 * Lifts the item off a plain backdrop. Flood-fills from the photo's edges, stepping only between
 * neighbouring pixels that barely differ, so soft shadows and lighting gradients go with the backdrop.
 * Sharp brightness changes (the item's outline) are walls the fill can't cross, thickened a little to
 * close gaps: that's what separates a white shirt from a white backdrop. Enclosed backdrop (inside a
 * bag's handle) is removed only when what surrounds it clearly differs from the backdrop.
 * Returns null when the result doesn't look like one item on a backdrop.
 */
export function cutout(img: HTMLImageElement, tune = { edge: 30, grow: 4 }): HTMLCanvasElement | null {
  const s = Math.min(1, 900 / Math.max(img.naturalWidth, img.naturalHeight));
  const W = Math.round(img.naturalWidth * s), H = Math.round(img.naturalHeight * s), N = W * H;
  const [c, g] = paper(W, H);
  g.drawImage(img, 0, 0, W, H);
  const im = g.getImageData(0, 0, W, H), d = im.data;
  let br = 0, bgg = 0, bb = 0, n = 0;
  const sample = (i: number) => { br += d[i * 4]; bgg += d[i * 4 + 1]; bb += d[i * 4 + 2]; n++; };
  for (let x = 0; x < W; x++) { sample(x); sample((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { sample(y * W); sample(y * W + W - 1); }
  br /= n; bgg /= n; bb /= n;
  const far = (i: number) => Math.max(Math.abs(d[i * 4] - br), Math.abs(d[i * 4 + 1] - bgg), Math.abs(d[i * 4 + 2] - bb));
  const step = (i: number, j: number) =>
    Math.max(Math.abs(d[i * 4] - d[j * 4]), Math.abs(d[i * 4 + 1] - d[j * 4 + 1]), Math.abs(d[i * 4 + 2] - d[j * 4 + 2]));

  // Walls: where brightness changes sharply, thickened by 2 px so small gaps in an outline close.
  const lum = new Float32Array(N);
  for (let i = 0; i < N; i++) lum[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  let wall = new Uint8Array(N);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x, gx = lum[i + 1] - lum[i - 1], gy = lum[i + W] - lum[i - W];
    if (gx * gx + gy * gy > tune.edge) wall[i] = 1;
  }
  for (let pass = 0; pass < tune.grow; pass++) {
    const next = wall.slice();
    for (let i = 0; i < N; i++) {
      if (wall[i]) continue;
      const x = i % W;
      if ((x > 0 && wall[i - 1]) || (x < W - 1 && wall[i + 1]) || (i >= W && wall[i - W]) || (i < N - W && wall[i + W])) next[i] = 1;
    }
    wall = next;
  }

  const bg = new Uint8Array(N), stack = new Int32Array(N);
  let sp = 0;
  const seed = (i: number) => { if (!bg[i] && !wall[i] && far(i) < 44) { bg[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < W; x++) { seed(x); seed((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { seed(y * W); seed(y * W + W - 1); }
  const grow = (i: number, j: number) => { if (!bg[j] && !wall[j] && step(i, j) <= 6 && far(j) < 44) { bg[j] = 1; stack[sp++] = j; } };
  while (sp) {
    const i = stack[--sp], x = i % W;
    if (x > 0) grow(i, i - 1);
    if (x < W - 1) grow(i, i + 1);
    if (i >= W) grow(i, i - W);
    if (i < N - W) grow(i, i + W);
  }
  // The thickened walls left a thin band of backdrop round the item: peel off what matches the backdrop.
  for (let pass = 0; pass <= tune.grow; pass++) {
    const peel: number[] = [];
    for (let i = 0; i < N; i++) {
      if (bg[i] || far(i) > 12) continue;
      const x = i % W;
      if ((x > 0 && bg[i - 1]) || (x < W - 1 && bg[i + 1]) || (i >= W && bg[i - W]) || (i < N - W && bg[i + W])) peel.push(i);
    }
    for (const i of peel) bg[i] = 1;
  }
  // Backdrop the fill couldn't reach (inside a bag's handle): patches of almost exactly its colour.
  // Removed only when the item as a whole is clearly a different colour from the backdrop (a cream bag
  // on grey), never when it's the same colour (a white shirt on white, whose middle matches the backdrop).
  let itemFar = 0, itemN = 0;
  for (let i = 0; i < N; i++) if (!bg[i]) { itemFar += far(i); itemN++; }
  if (itemN && itemFar / itemN > 20) { // measured: cream bag on grey ≈ 30, white shirt on white ≈ 11
    // Same brightness and the same tint as the backdrop: a shadowed fold keeps the fabric's warmer tint.
    const tint = (i: number) => Math.abs(d[i * 4] - d[i * 4 + 2] - (br - bb)) + Math.abs(d[i * 4 + 1] - d[i * 4 + 2] - (bgg - bb));
    const holeLike = (i: number) => far(i) <= 14 && tint(i) <= 5;
    const seen = new Uint8Array(N), members = new Int32Array(N);
    for (let start = 0; start < N; start++) {
      if (bg[start] || seen[start] || !holeLike(start)) continue;
      let len = 0;
      sp = 0;
      stack[sp++] = start;
      seen[start] = 1;
      while (sp) {
        const i = stack[--sp], x = i % W;
        members[len++] = i;
        for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
          if (j >= 0 && j < N && !bg[j] && !seen[j] && holeLike(j)) { seen[j] = 1; stack[sp++] = j; }
        }
      }
      if (len > N * 0.002) for (let k = 0; k < len; k++) bg[members[k]] = 1;
    }
  }
  // Keep the item: the biggest piece, and any piece at least 15% of its size (the other sock of a pair).
  // Specks of textured backdrop the walls held back are dropped.
  const label = new Int32Array(N), sizes: number[] = [0];
  for (let start = 0; start < N; start++) {
    if (bg[start] || label[start]) continue;
    const id = sizes.length;
    let len = 0;
    sp = 0;
    stack[sp++] = start;
    label[start] = id;
    while (sp) {
      const i = stack[--sp], x = i % W;
      len++;
      for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W]) {
        if (j >= 0 && j < N && !bg[j] && !label[j]) { label[j] = id; stack[sp++] = j; }
      }
    }
    sizes.push(len);
  }
  const biggest = Math.max(...sizes);
  for (let i = 0; i < N; i++) if (!bg[i] && sizes[label[i]] < biggest * 0.15) bg[i] = 1;

  let fg = 0, x0 = W, y0 = H, x1 = 0, y1 = 0;
  for (let i = 0; i < N; i++) {
    if (bg[i]) { d[i * 4 + 3] = 0; continue; }
    fg++;
    const x = i % W, y = (i / W) | 0;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    const edge = (x > 0 && bg[i - 1]) || (x < W - 1 && bg[i + 1]) || (i >= W && bg[i - W]) || (i < N - W && bg[i + W]);
    d[i * 4 + 3] = edge ? 150 : 255; // a slightly soft outline
  }
  if (fg < N * 0.05 || fg > N * 0.92) return null;
  g.putImageData(im, 0, 0);
  const [out, og] = paper(x1 - x0 + 5, y1 - y0 + 5);
  og.drawImage(c, x0 - 2, y0 - 2, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

/** Without a photo: a plain garment shape in the product's colour, with its name. */
function silhouette(p: Product, kind: Kind) {
  const { face, ink } = look(p);
  const [c, g] = paper(600, 640);
  g.fillStyle = face;
  g.beginPath();
  if (kind === 'hook') {
    g.rect(90, 200, 420, 420);
    g.fill();
    g.strokeStyle = face;
    g.lineWidth = 26;
    g.beginPath();
    g.ellipse(300, 200, 110, 170, 0, Math.PI, 0);
    g.stroke();
  } else {
    g.moveTo(215, 30); g.quadraticCurveTo(300, 105, 385, 30);
    g.lineTo(520, 80); g.lineTo(595, 230); g.lineTo(482, 272); g.lineTo(476, 630);
    g.lineTo(124, 630); g.lineTo(118, 272); g.lineTo(5, 230); g.lineTo(80, 80);
    g.closePath();
    g.fill();
  }
  g.fillStyle = ink;
  g.font = `800 46px ${FONT}`;
  g.textAlign = 'center';
  g.fillText(p.name.length > 18 ? `${p.name.slice(0, 17)}…` : p.name, 300, 400);
  return c;
}

/** A photo that is already a cut-out (a PNG with a transparent background) is used as it is. */
function asCutout(img: HTMLImageElement) {
  const [, probe] = paper(48, 48);
  probe.drawImage(img, 0, 0, 48, 48);
  const d = probe.getImageData(0, 0, 48, 48).data;
  let clear = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 128) clear++;
  if (clear < 48 * 48 * 0.03) return null;
  const s = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
  const [c, g] = paper(Math.round(img.naturalWidth * s), Math.round(img.naturalHeight * s));
  g.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

/**
 * Where the hanger goes, read from the cut-out's outline, as fractions of its size: the collar's centre
 * (neckX), how far down the shoulders are (shoulderY) and how far the shoulders reach either side of
 * the collar (reach, the narrower side, so the hanger stays hidden on both).
 */
export type Fit = { neckX: number; shoulderY: number; reach: number };
function measureFit(c: HTMLCanvasElement): Fit | null {
  const W = c.width, H = c.height, d = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, W, H).data;
  const rows = Math.round(H * 0.32), L = new Int32Array(rows).fill(-1), R = new Int32Array(rows).fill(-1);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 128) { L[y] = x; break; }
    for (let x = W - 1; x >= 0; x--) if (d[(y * W + x) * 4 + 3] > 128) { R[y] = x; break; }
  }
  const first = L.findIndex(v => v >= 0);
  if (first < 0) return null;
  let cx = 0, n = 0;
  for (let y = first; y < Math.min(rows, first + Math.max(2, H * 0.02)); y++) if (L[y] >= 0) { cx += (L[y] + R[y]) / 2; n++; }
  cx /= n;
  const reach = (y: number) => (L[y] < 0 ? 0 : Math.min(cx - L[y], R[y] - cx));
  let most = 0;
  for (let y = first; y < rows; y++) most = Math.max(most, reach(y));
  // The shoulders: the first row that reaches most of the way out (below it hang the sleeves).
  let sy = first;
  while (sy < rows - 1 && reach(sy) < most * 0.82) sy++;
  return { neckX: cx / W, shoulderY: sy / H, reach: reach(Math.min(rows - 1, sy + Math.round(H * 0.01))) / W };
}

/**
 * The back of the garment, made from the front. From behind you see what forms the outline: sleeves
 * and coat panels, then trousers below the hem. So each row takes the colour at its outer edges (a coat
 * open over a top is coat-coloured at the back), keeps the front's soft light and shade, and loses the
 * details: no buttons, lapels or prints. Seen from behind the plane mirrors it, matching the outline.
 */
function backOf(front: HTMLCanvasElement): HTMLCanvasElement {
  const W = front.width, H = front.height;
  const src = front.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, W, H).data;
  const [c, g] = paper(W, H);
  const out = g.createImageData(W, H), o = out.data;
  const lum = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) lum[i] = 0.299 * src[i * 4] + 0.587 * src[i * 4 + 1] + 0.114 * src[i * 4 + 2];
  const rowRGB = new Float32Array(H * 3), has = new Uint8Array(H);
  const edge = (y: number, x0: number, x1: number) => {
    let r = 0, gg = 0, b = 0, n = 0;
    for (let x = x0; x <= x1; x++) {
      const i = (y * W + x) * 4;
      if (src[i + 3] > 128) { r += src[i]; gg += src[i + 1]; b += src[i + 2]; n++; }
    }
    return [r / n, gg / n, b / n];
  };
  let prev: number[] | null = null;
  for (let y = 0; y < H; y++) {
    let l = -1, r = -1;
    for (let x = 0; x < W; x++) if (src[(y * W + x) * 4 + 3] > 128) { if (l < 0) l = x; r = x; }
    if (l < 0) continue;
    const band = Math.max(2, Math.round((r - l) * 0.12));
    const L = edge(y, l, Math.min(r, l + band)), R = edge(y, Math.max(l, r - band), r);
    const dist = (a: number[], b: number[]) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
    // The two sides agree: use both. They don't (a bag hangs on one side): keep the one that carries on from above.
    const pick: number[] = dist(L, R) < 45 || !prev ? L.map((v, k) => (v + R[k]) / 2) : dist(L, prev) <= dist(R, prev) ? L : R;
    rowRGB.set(pick, y * 3);
    has[y] = 1;
    prev = pick;
  }
  // Smooth down the garment so it changes colour only where the clothes do (coat hem, trousers).
  const span = Math.max(2, Math.round(H * 0.015)), smoothRGB = new Float32Array(H * 3);
  for (let y = 0; y < H; y++) {
    if (!has[y]) continue;
    const acc = [0, 0, 0];
    let n = 0;
    for (let k = y - span; k <= y + span; k++) if (k >= 0 && k < H && has[k]) { acc[0] += rowRGB[k * 3]; acc[1] += rowRGB[k * 3 + 1]; acc[2] += rowRGB[k * 3 + 2]; n++; }
    smoothRGB.set([acc[0] / n, acc[1] / n, acc[2] / n], y * 3);
  }
  // The front's light and shade, heavily blurred (a summed-area table), relative to each row's colour.
  const sat = new Float64Array((W + 1) * (H + 1)), cnt = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, s = (y + 1) * (W + 1) + x + 1, on = src[i * 4 + 3] > 128 ? 1 : 0;
    sat[s] = lum[i] * on + sat[s - 1] + sat[s - W - 1] - sat[s - W - 2];
    cnt[s] = on + cnt[s - 1] + cnt[s - W - 1] - cnt[s - W - 2];
  }
  const rad = Math.max(3, Math.round(W * 0.06));
  const box = (t: Float64Array, x0: number, y0: number, x1: number, y1: number) =>
    t[(y1 + 1) * (W + 1) + x1 + 1] - t[y0 * (W + 1) + x1 + 1] - t[(y1 + 1) * (W + 1) + x0] + t[y0 * (W + 1) + x0];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, a = src[i * 4 + 3];
    o[i * 4 + 3] = a;
    if (!a || !has[y]) continue;
    const x0 = Math.max(0, x - rad), x1 = Math.min(W - 1, x + rad), y0 = Math.max(0, y - rad), y1 = Math.min(H - 1, y + rad);
    const soft = box(sat, x0, y0, x1, y1) / Math.max(1, box(cnt, x0, y0, x1, y1));
    const r = smoothRGB[y * 3], gg = smoothRGB[y * 3 + 1], b = smoothRGB[y * 3 + 2];
    const base = Math.max(8, 0.299 * r + 0.587 * gg + 0.114 * b);
    const shade = Math.min(1.05, Math.max(0.9, 1 + 0.2 * (soft / base - 1))) * (1 + (Math.random() - 0.5) * 0.03);
    o[i * 4] = r * shade;
    o[i * 4 + 1] = gg * shade;
    o[i * 4 + 2] = b * shade;
  }
  g.putImageData(out, 0, 0);
  return c;
}

export type GarmentArt = { map: THREE.Texture; back: THREE.Texture; aspect: number; fit: Fit | null };
const arts = new Map<string, Promise<GarmentArt>>();
export function garmentArt(p: Product): Promise<GarmentArt> {
  const key = `${p.id}:${p.images[0]?.url ?? ''}`;
  let a = arts.get(key);
  if (!a) {
    a = (async () => {
      const img = p.images[0] ? await loadImage(p.images[0].url).catch(() => null) : null;
      const cut = img && (asCutout(img) ?? cutout(img));
      const c = cut ?? silhouette(p, kindOf(p));
      return { map: texture(c), back: texture(cut ? backOf(c) : c), aspect: c.width / c.height, fit: cut ? measureFit(c) : null };
    })();
    arts.set(key, a);
  }
  return a;
}

/**
 * Real-world size of the hanging item, in metres. Clothes are about a body's width across, so a
 * full-length look (coat over trousers) hangs long and a shirt hangs short.
 */
export function garmentSize(kind: Kind, aspect: number) {
  if (kind === 'hook') return { w: Math.min(0.62, Math.max(0.3, 0.5 * aspect)), h: 0.5 };
  const h = Math.min(1.2, Math.max(0.74, 0.5 / aspect));
  return { w: Math.min(0.92, h * aspect), h };
}

/**
 * Cloth: the flat cut-out gets a little body (edges fall back as if round a torso), ripples that grow
 * towards the hem, and can fold up when it goes into the bag. Normals follow the shape so light moves on it.
 */
export function clothMaterial(map: THREE.Texture, backMap: THREE.Texture, w: number, h: number) {
  const u = {
    uTime: { value: 0 }, uWave: { value: 0.006 }, uFold: { value: 0 }, uW: { value: w }, uH: { value: h },
  };
  // Two sheets that meet at the edges: the front curves back round the body, the back bulges behind,
  // so the garment has some depth and the hanger sits inside it.
  const sheet = (side: THREE.Side, back: number) => {
    const m = new THREE.MeshStandardMaterial({ map: back ? backMap : map, alphaTest: 0.4, side, roughness: 0.9, metalness: 0 });
    m.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, u);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime, uWave, uFold, uW, uH;')
        .replace('#include <beginnormal_vertex>', `
          float gx = position.x / uW;
          float gt = clamp(0.5 - position.y / uH, 0.0, 1.0);
          float ph = position.y * 9.0 + position.x * 4.0 + uTime * 2.4;
          float body = ${back ? '-0.09 + 0.22 * gx * gx' : '-0.14 * gx * gx'};
          float gz = body + sin(ph) * uWave * gt;
          float dzdx = ${back ? '0.44' : '-0.28'} * gx / uW + cos(ph) * 4.0 * uWave * gt;
          float dzdy = cos(ph) * 9.0 * uWave * gt - sin(ph) * uWave / uH;
          vec3 objectNormal = normalize(vec3(-dzdx, -dzdy, 1.0));
          #ifdef USE_TANGENT
            vec3 objectTangent = vec3(tangent.xyz);
          #endif`)
        .replace('#include <begin_vertex>', `
          vec3 transformed = vec3(position.x, position.y, position.z + gz);
          transformed.y = mix(transformed.y, uH * 0.5 - (uH * 0.5 - transformed.y) * 0.42, uFold);
          transformed.x *= 1.0 - 0.35 * uFold;
          transformed.z -= uFold * 0.06 * gt;`);
    };
    m.customProgramCacheKey = () => `cloth-v2-${back}`;
    return m;
  };
  return { m: sheet(THREE.FrontSide, 0), back: sheet(THREE.BackSide, 1), u };
}

// Shared shapes. The hanger hangs from the rail at y = 0; its shoulder bar is at HANGER_BAR.
export const HANGER_BAR = -0.15;
/** A wooden bar as wide as the garment's shoulders (reach, each side) and sloping like them (drop). */
const bars = new Map<string, THREE.TubeGeometry>();
export function hangerBar(reach: number, drop: number) {
  const key = `${reach.toFixed(3)}:${drop.toFixed(3)}`;
  let g = bars.get(key);
  if (!g) {
    g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
      new THREE.Vector3(-reach, HANGER_BAR - drop, 0), new THREE.Vector3(-reach / 2, HANGER_BAR - drop * 0.42, 0),
      new THREE.Vector3(0, HANGER_BAR, 0), new THREE.Vector3(reach / 2, HANGER_BAR - drop * 0.42, 0), new THREE.Vector3(reach, HANGER_BAR - drop, 0),
    ]), 48, 0.011, 8, false);
    bars.set(key, g);
  }
  return g;
}
export const hangerHook = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
  new THREE.Vector3(0, HANGER_BAR, 0), new THREE.Vector3(0, -0.05, 0), new THREE.Vector3(0.022, 0.0, 0),
  new THREE.Vector3(0, 0.026, 0), new THREE.Vector3(-0.024, 0.006, 0), new THREE.Vector3(-0.02, -0.012, 0),
]), 32, 0.0035, 6, false);
export const HOOK_BOTTOM = -0.085;
export const sHook = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
  new THREE.Vector3(-0.018, -0.012, 0), new THREE.Vector3(-0.022, 0.008, 0), new THREE.Vector3(0, 0.026, 0),
  new THREE.Vector3(0.02, 0.004, 0), new THREE.Vector3(0, -0.04, 0), new THREE.Vector3(-0.02, -0.07, 0),
  new THREE.Vector3(0, HOOK_BOTTOM - 0.005, 0), new THREE.Vector3(0.018, HOOK_BOTTOM + 0.01, 0),
]), 40, 0.004, 6, false);

/** The print on the paper shopping bag: the shop's name. */
export function bagPrint(name: string) {
  const [c, g] = paper(512, 560);
  g.fillStyle = '#c9a26f';
  g.fillRect(0, 0, 512, 560);
  for (let i = 0; i < 900; i++) { // paper fibre
    g.fillStyle = `rgba(${Math.random() < 0.5 ? '255,240,215' : '110,80,45'},${0.05 + Math.random() * 0.06})`;
    g.fillRect(Math.random() * 512, Math.random() * 560, 1 + Math.random() * 3, 1);
  }
  g.fillStyle = '#2b2116';
  g.textAlign = 'center';
  g.font = `800 ${name.length > 14 ? 50 : 64}px ${DISPLAY_FONT}`;
  g.fillText(name.length > 22 ? `${name.slice(0, 21)}…` : name, 256, 300);
  g.fillRect(196, 336, 120, 4);
  g.font = `600 22px ${FONT}`;
  g.globalAlpha = 0.7;
  g.fillText('THANK YOU', 256, 384);
  return texture(c);
}

/** Warm light pools: a soft radial gradient, used for the spotlight on the wall and floor. */
export function glow(rgb = '255,244,225') {
  const [c, g] = paper(256, 256);
  const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grad.addColorStop(0, `rgba(${rgb},0.9)`);
  grad.addColorStop(0.5, `rgba(${rgb},0.32)`);
  grad.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}

export function floorBoards() {
  const [c, g] = paper(512, 512);
  for (let i = 0; i < 8; i++) {
    const tone = 168 + Math.round(Math.random() * 16);
    g.fillStyle = `rgb(${tone + 20}, ${tone}, ${tone - 26})`;
    g.fillRect(0, i * 64, 512, 64);
    g.fillStyle = 'rgba(70,50,30,0.35)';
    g.fillRect(0, i * 64, 512, 2);
    g.fillRect(((i * 197) % 512), i * 64, 2, 64);
  }
  const t = texture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/**
 * The back wall, one 2.4 m × 6 m bay that repeats: warm limewash with an arched niche, softly lit from
 * inside. Returns the paint and a glow map (the light in the niche), both tiling sideways.
 */
export const BAY = 2.4;
export function plasterWall() {
  const px = 200, W = BAY * px, H = 6 * px, X = (m: number) => m * px, Y = (m: number) => H - m * px;
  const [c, g] = paper(W, H);
  const base = g.createLinearGradient(0, 0, 0, H);
  base.addColorStop(0, '#c4ae8e');
  base.addColorStop(0.55, '#dccab0');
  base.addColorStop(1, '#d3c0a3');
  g.fillStyle = base;
  g.fillRect(0, 0, W, H);
  // Limewash: big soft clouds a shade lighter or darker, drawn three times so the bay tiles seamlessly.
  const cloud = (x: number, y: number, r: number, rgb: string, a: number) => {
    for (const dx of [-W, 0, W]) {
      const grad = g.createRadialGradient(x + dx, y, 0, x + dx, y, r);
      grad.addColorStop(0, `rgba(${rgb},${a})`);
      grad.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = grad;
      g.fillRect(x + dx - r, y - r, r * 2, r * 2);
    }
  };
  for (let i = 0; i < 220; i++) {
    cloud(Math.random() * W, Math.random() * H, 30 + Math.random() * 110, Math.random() < 0.5 ? '255,247,232' : '140,108,72', 0.03 + Math.random() * 0.05);
  }
  // The niche: straight sides up to 1.85 m, a round top reaching 2.5 m.
  const arch = new Path2D();
  const cx = X(BAY / 2), r = X(0.65), spring = Y(1.85);
  arch.moveTo(cx - r, Y(0));
  arch.lineTo(cx - r, spring);
  arch.arc(cx, spring, r, Math.PI, 0);
  arch.lineTo(cx + r, Y(0));
  arch.closePath();
  g.save();
  g.clip(arch);
  const inside = g.createLinearGradient(0, Y(2.5), 0, Y(0));
  inside.addColorStop(0, 'rgba(120,92,60,0.22)');
  inside.addColorStop(1, 'rgba(120,92,60,0.06)');
  g.fillStyle = inside;
  g.fillRect(0, 0, W, H);
  g.lineWidth = 34; // the recess: its rim shades the back of the niche
  soft(g, 30, 'rgba(70,50,30,0.35)', () => g.stroke(arch));
  g.restore();
  g.strokeStyle = 'rgba(255,250,240,0.55)'; // light catching the rim
  g.lineWidth = 3;
  g.stroke(arch);
  // Skirting.
  g.fillStyle = '#bba383';
  g.fillRect(0, Y(0.1), W, X(0.1));
  g.fillStyle = 'rgba(255,248,235,0.5)';
  g.fillRect(0, Y(0.1), W, 2);

  // Light inside the niche: brightest low down, as if from a hidden uplight, fading towards the top.
  const [lc, lg] = paper(W / 4, H / 4);
  lg.scale(0.25, 0.25);
  lg.fillStyle = '#000';
  lg.fillRect(0, 0, W, H);
  lg.clip(arch);
  const up = lg.createRadialGradient(cx, Y(0.2), 0, cx, Y(0.2), X(2.4));
  up.addColorStop(0, 'rgba(255,255,255,0.9)');
  up.addColorStop(0.6, 'rgba(255,255,255,0.25)');
  up.addColorStop(1, 'rgba(255,255,255,0)');
  lg.fillStyle = up;
  lg.fillRect(0, 0, W, H);

  const map = texture(c), light = texture(lc);
  for (const t of [map, light]) t.wrapS = THREE.RepeatWrapping;
  return { map, light };
}

/** Sunlight through a window, falling across the wall: soft panes on black, for additive blending. */
export function windowLight() {
  const [c, g] = paper(512, 640);
  g.fillStyle = '#000';
  g.fillRect(0, 0, 512, 640);
  g.setTransform(1, 0.08, -0.38, 1, 170, 40);
  soft(g, 32, 'rgb(255,226,182)', () => {
    for (let col = 0; col < 2; col++) for (let row = 0; row < 3; row++) g.fillRect(col * 150, row * 180, 136, 166);
  });
  return new THREE.CanvasTexture(c);
}

/** Draws only the blurred shadow of a shape: the shape itself goes off the canvas. Works in every browser, unlike ctx.filter. */
function soft(g: CanvasRenderingContext2D, blur: number, color: string, draw: () => void) {
  g.save();
  g.shadowColor = color;
  g.shadowBlur = blur;
  g.shadowOffsetX = 10000;
  const m = g.getTransform();
  g.setTransform(m.a, m.b, m.c, m.d, m.e - 10000, m.f);
  g.fillStyle = g.strokeStyle = '#000';
  draw();
  g.restore();
}
