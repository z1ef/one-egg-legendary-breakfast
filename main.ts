// One Egg, One Legendary Breakfast — make.fun entry.
//
// The program draws the finished dish and writes it to
// /output/entry.png (or the directory $MAKEFUN_OUTPUT_DIR names):
// a 1024x1024 flat-lay photograph-style plate — one sunny-side-up egg,
// its yolk the sauce, stretched by plain kitchen ingredients: toast
// soldiers, cherry tomato halves, chilli oil, herbs and flaky salt,
// with black coffee and a linen napkin beside the plate. Everything is
// drawn by this program itself, pixel by pixel, with no network and no
// dependencies: a deterministic software rasterizer plus a small PNG
// encoder (node:zlib). The gate needs a whole PNG or JPEG, at most
// 1 MiB and exactly 1024 by 1024 pixels; the program checks all three
// before it exits, and fails loudly instead of handing the judge a
// broken picture.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const W = 1024;
const H = 1024;
const MAX_BYTES = 1_048_576;

// ---------------------------------------------------------------- utils

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

function sstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

type RGB = [number, number, number];

function mix(a: RGB, b: RGB, t: number): RGB {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

// Deterministic 2D hash in [0, 1): no Math.random, no Date, so two runs
// draw the same plate.
function hash2(ix: number, iy: number): number {
  let h = (ix * 374761393 + iy * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

// Smooth value noise in [0, 1].
function vnoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return lerp(lerp(a, b, sx), lerp(c, d, sx), sy);
}

// Coverage of a filled circle: 1 inside, 0 outside, ~1.5 px antialiased.
function circleCov(x: number, y: number, cx: number, cy: number, r: number): number {
  return 1 - sstep(0, 1.5, Math.hypot(x - cx, y - cy) - r);
}

function ellipseCov(
  x: number,
  y: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rot: number,
): number {
  const dx = x - cx;
  const dy = y - cy;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const u = (dx * c + dy * s) / rx;
  const v = (-dx * s + dy * c) / ry;
  return 1 - sstep(0, 0.03, Math.hypot(u, v) - 1);
}

// Signed distance to a rounded rect centred at (cx, cy), half-size
// (hx, hy), corner radius r; coverage from the distance.
function rrectCov(
  x: number,
  y: number,
  cx: number,
  cy: number,
  hx: number,
  hy: number,
  r: number,
  rot: number,
): number {
  const dx = x - cx;
  const dy = y - cy;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const px = Math.abs(dx * c + dy * s) - (hx - r);
  const py = Math.abs(-dx * s + dy * c) - (hy - r);
  const ox = Math.max(px, 0);
  const oy = Math.max(py, 0);
  const d = Math.hypot(ox, oy) + Math.min(Math.max(px, py), 0) - r;
  return 1 - sstep(0, 1.5, d);
}

function over(dst: RGB, src: RGB, alpha: number): RGB {
  if (alpha <= 0) return dst;
  if (alpha >= 1) return src;
  return mix(dst, src, alpha);
}

// ------------------------------------------------------------- the plate
//
// Flat-lay, top down. Table first, then napkin and coffee on the table,
// then the plate with its shadow, then the food on the plate, then
// steam and a vignette. All positions are fixed constants, so the
// picture is the same on every run.

const PLATE_X = 512;
const PLATE_Y = 545;
const EGG_X = 480;
const EGG_Y = 520;

// Egg-white edge: a wobbly radius so the white reads fried, not stamped.
function eggWhiteRadius(theta: number): number {
  return (
    150 *
    (1 +
      0.12 * Math.sin(3 * theta + 1.3) +
      0.08 * Math.sin(5 * theta + 0.5) +
      0.05 * Math.sin(8 * theta + 2.1))
  );
}

function eggWhiteCov(x: number, y: number): number {
  const dx = x - EGG_X;
  const dy = y - EGG_Y;
  const d = Math.hypot(dx, dy);
  const theta = Math.atan2(dy, dx);
  return 1 - sstep(0, 2, d - eggWhiteRadius(theta));
}

// Toast soldiers: [cx, cy, rotation].
const TOASTS: Array<[number, number, number]> = [
  [655, 385, -0.21],
  [712, 425, 0.18],
];

// Cherry tomato halves: [cx, cy].
const TOMATOES: Array<[number, number]> = [
  [330, 640],
  [398, 694],
];

// Herb flecks on the egg and the plate: [x, y, rx, ry, rot].
const HERBS: Array<[number, number, number, number, number]> = [
  [420, 470, 7, 3, 0.4],
  [545, 460, 6, 3, -0.7],
  [560, 560, 7, 3, 0.9],
  [400, 585, 6, 3, 1.2],
  [500, 640, 7, 3, -0.3],
  [620, 520, 6, 3, 0.6],
  [360, 560, 6, 3, -1.0],
  [640, 640, 7, 3, 0.2],
  [300, 700, 6, 3, 0.8],
  [470, 420, 6, 3, -0.5],
];

// Flaky salt on the egg white: [x, y, r].
const SALT: Array<[number, number, number]> = [
  [400, 480, 2.2],
  [560, 480, 2.0],
  [590, 540, 2.2],
  [380, 550, 2.0],
  [430, 620, 2.2],
  [540, 620, 2.0],
  [350, 500, 1.8],
  [610, 470, 1.8],
];

function pixel(x: number, y: number): RGB {
  // --- walnut table: planks, grain, warm light from the top left.
  const plank = Math.floor(y / 128);
  const plankTone = 0.92 + 0.16 * hash2(plank, 7);
  const grain = vnoise(x * 0.02, y * 0.12) * 14 - 7;
  const seam = sstep(0, 2, Math.abs((y % 128) - 1)) * 0 + 0;
  void seam;
  let c: RGB = [
    (122 * plankTone + grain) | 0,
    (76 * plankTone + grain * 0.7) | 0,
    (42 * plankTone + grain * 0.5) | 0,
  ];
  const light = 1 + 0.08 * (1 - Math.hypot(x - 300, y - 200) / 1100);
  c = [c[0] * light, c[1] * light, c[2] * light];
  // Plank seams: thin dark lines every 128 px.
  const seamD = Math.abs(((y + 64) % 128) - 64);
  if (seamD > 62.5) c = mix(c, [52, 30, 16], 0.55);

  // --- linen napkin, bottom right on the table.
  const napCov = rrectCov(x, y, 838, 878, 105, 78, 14, -0.21);
  if (napCov > 0) {
    const nap: RGB = [168, 178, 186];
    const weave = (vnoise(x * 0.35, y * 0.35) - 0.5) * 8;
    c = over(c, [nap[0] + weave, nap[1] + weave, nap[2] + weave], napCov);
    const stitch = rrectCov(x, y, 838, 878, 92, 65, 10, -0.21);
    const stitchEdge = stitch * (1 - rrectCov(x, y, 838, 878, 86, 59, 9, -0.21));
    c = over(c, [128, 138, 148], stitchEdge * 0.7);
  }

  // --- black coffee, top right: saucer, cup, coffee, handle.
  const saucer = circleCov(x, y, 878, 152, 92);
  if (saucer > 0) {
    c = over(c, [238, 231, 220], saucer);
    const saucerRing = circleCov(x, y, 878, 152, 92) - circleCov(x, y, 878, 152, 78);
    c = over(c, [214, 205, 190], Math.max(0, saucerRing) * 0.8);
  }
  const cupShadow = circleCov(x, y, 884, 160, 70);
  if (cupShadow > 0) c = over(c, [60, 40, 26], cupShadow * 0.25);
  const cup = circleCov(x, y, 878, 152, 66);
  if (cup > 0) {
    c = over(c, [250, 246, 238], cup);
    const coffee = circleCov(x, y, 878, 152, 55);
    if (coffee > 0) {
      const sheen = ellipseCov(x, y, 862, 136, 26, 14, -0.6);
      let cof: RGB = [43, 26, 18];
      cof = over(cof, [96, 62, 40], sheen * 0.5);
      c = over(c, cof, coffee);
    }
    const rim = circleCov(x, y, 878, 152, 66) - circleCov(x, y, 878, 152, 61);
    c = over(c, [226, 219, 206], Math.max(0, rim) * 0.9);
  }
  // Cup handle: a ring arc on the right side.
  const hd = Math.hypot(x - 946, y - 152);
  const handle = (1 - sstep(0, 2, Math.abs(hd - 20) - 5)) * (x > 940 ? 1 : 0);
  if (handle > 0) c = over(c, [244, 239, 230], handle * 0.9);

  // --- plate shadow, then the plate.
  const pShadow = ellipseCov(x, y, PLATE_X + 12, PLATE_Y + 20, 345, 338, 0);
  if (pShadow > 0) c = over(c, [20, 10, 6], pShadow * 0.22);
  const plate = circleCov(x, y, PLATE_X, PLATE_Y, 340);
  if (plate > 0) {
    // Radial shading: bright rim, warm well.
    const d = Math.hypot(x - PLATE_X, y - PLATE_Y);
    const well = 1 - sstep(240, 290, d);
    let plateCol: RGB = mix([247, 244, 236], [238, 228, 210], well);
    const rimLight = ellipseCov(x, y, PLATE_X - 90, PLATE_Y - 110, 260, 200, -0.5);
    plateCol = over(plateCol, [255, 255, 252], rimLight * 0.35);
    c = over(c, plateCol, plate);
    const rimLine = circleCov(x, y, PLATE_X, PLATE_Y, 340) - circleCov(x, y, PLATE_X, PLATE_Y, 336);
    c = over(c, [206, 198, 184], Math.max(0, rimLine) * 0.8);
    const wellLine = circleCov(x, y, PLATE_X, PLATE_Y, 268) - circleCov(x, y, PLATE_X, PLATE_Y, 264);
    c = over(c, [222, 212, 194], Math.max(0, wellLine) * 0.7);
  }

  // --- toast soldiers: crust, crumb, butter gloss.
  for (const [tx, ty, rot] of TOASTS) {
    const crust = rrectCov(x, y, tx, ty, 33, 106, 12, rot);
    if (crust > 0) {
      c = over(c, [178, 112, 42], crust);
      const crumb = rrectCov(x, y, tx, ty, 26, 99, 9, rot);
      if (crumb > 0) {
        const toastTone = 0.9 + 0.2 * vnoise(x * 0.1, y * 0.1);
        c = over(c, [243 * toastTone, 207 * toastTone, 138 * toastTone], crumb);
        const gloss = rrectCov(x, y, tx - 8, ty - 20, 8, 60, 6, rot);
        c = over(c, [255, 236, 180], gloss * 0.35);
      }
    }
  }

  // --- cherry tomato halves: skin, flesh, seeds, highlight.
  for (const [tx, ty] of TOMATOES) {
    const skin = circleCov(x, y, tx, ty, 42);
    if (skin > 0) {
      c = over(c, [206, 52, 32], skin);
      const flesh = circleCov(x, y, tx, ty, 34);
      if (flesh > 0) {
        c = over(c, [232, 90, 58], flesh);
        for (let s = 0; s < 3; s++) {
          const a = (s / 3) * Math.PI * 2 + 0.5;
          const sx = tx + Math.cos(a) * 15;
          const sy = ty + Math.sin(a) * 15;
          const seed = ellipseCov(x, y, sx, sy, 7, 4, a);
          c = over(c, [245, 180, 140], seed * 0.9);
        }
        const hi = ellipseCov(x, y, tx - 12, ty - 14, 12, 7, -0.6);
        c = over(c, [255, 200, 170], hi * 0.5);
      }
    }
  }

  // --- the egg white: fried edge, golden where it crisped.
  const white = eggWhiteCov(x, y);
  if (white > 0) {
    const d = Math.hypot(x - EGG_X, y - EGG_Y);
    const edge = sstep(eggWhiteRadius(Math.atan2(y - EGG_Y, x - EGG_X)) - 14, eggWhiteRadius(Math.atan2(y - EGG_Y, x - EGG_X)) - 2, d);
    let wc: RGB = mix([255, 253, 246], [238, 214, 160], edge * 0.55);
    // A few crisp brown freckles near the edge.
    const fr = vnoise(x * 0.25, y * 0.25);
    if (edge > 0.4 && fr > 0.72) wc = mix(wc, [176, 118, 52], (fr - 0.72) * 2.2 * edge);
    c = over(c, wc, white);
  }

  // --- chilli oil drizzle over the white: three thin arcs.
  for (const [r, a0, a1] of [
    [118, 0.4, 2.2],
    [138, 2.6, 4.4],
    [100, 3.6, 5.6],
  ] as Array<[number, number, number]>) {
    const dx = x - EGG_X;
    const dy = y - EGG_Y;
    const d = Math.hypot(dx, dy);
    let a = Math.atan2(dy, dx);
    if (a < 0) a += Math.PI * 2;
    const inArc = a >= a0 && a <= a1 ? 1 : 0;
    // A drizzle wobbles; a perfect ring reads as decoration, not sauce.
    const rr = r + 12 * Math.sin(2 * a + r * 0.7);
    const band = 1 - sstep(0, 2.5, Math.abs(d - rr) - 2.5);
    c = over(c, [192, 58, 18], band * inArc * 0.75 * white);
  }

  // --- the yolk: deep orange heart, golden middle, glossy highlight.
  const yolkD = Math.hypot(x - EGG_X, y - EGG_Y - 4);
  const yolk = 1 - sstep(0, 2, yolkD - 88);
  if (yolk > 0) {
    const t = clamp(yolkD / 88, 0, 1);
    let yc: RGB = mix([255, 122, 0], [255, 183, 3], sstep(0, 0.45, t));
    yc = mix(yc, [244, 140, 6], sstep(0.75, 1, t));
    const gloss = ellipseCov(x, y, EGG_X - 30, EGG_Y - 34, 30, 16, -0.5);
    yc = over(yc, [255, 236, 190], gloss * 0.65);
    const dot = circleCov(x, y, EGG_X - 38, EGG_Y - 42, 7);
    yc = over(yc, [255, 250, 225], dot * 0.9);
    c = over(c, yc, yolk);
  }

  // --- herbs and flaky salt.
  for (const [hx, hy, rx, ry, rot] of HERBS) {
    const h = ellipseCov(x, y, hx, hy, rx, ry, rot);
    if (h > 0) c = over(c, [47, 107, 47], h * 0.95);
  }
  for (const [sx, sy, sr] of SALT) {
    const s = circleCov(x, y, sx, sy, sr);
    if (s > 0) c = over(c, [255, 255, 255], s * 0.95);
  }

  // --- steam: two faint wisps rising off the egg.
  const steam1 = ellipseCov(x, y, 440, 300, 46, 90, 0.12);
  const steam2 = ellipseCov(x, y, 545, 285, 38, 80, -0.1);
  c = over(c, [255, 255, 255], steam1 * 0.07);
  c = over(c, [255, 255, 255], steam2 * 0.06);

  // --- vignette: the corners fall away, the plate stays lit.
  const v = Math.hypot(x - 512, y - 512) / 724;
  const dark = sstep(0.55, 1.0, v) * 0.16;
  c = [c[0] * (1 - dark), c[1] * (1 - dark), c[2] * (1 - dark)];

  return [clamp(Math.round(c[0]), 0, 255), clamp(Math.round(c[1]), 0, 255), clamp(Math.round(c[2]), 0, 255)];
}

// ------------------------------------------------------------ PNG encode

const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 8 + data.length);
  return out;
}

// Filter a scanline with the PNG filter type, given the previous row.
function filterRow(type: number, row: Buffer, prev: Buffer): Buffer {
  const out = Buffer.alloc(row.length + 1);
  out[0] = type;
  const bpp = 3;
  for (let i = 0; i < row.length; i++) {
    const left = i >= bpp ? row[i - bpp] : 0;
    const up = prev[i];
    const upLeft = i >= bpp ? prev[i - bpp] : 0;
    let v = row[i];
    if (type === 1) v -= left;
    else if (type === 2) v -= up;
    else if (type === 3) v -= (left + up) >> 1;
    else if (type === 4) {
      const p = left + up - upLeft;
      const pa = Math.abs(p - left);
      const pb = Math.abs(p - up);
      const pc = Math.abs(p - upLeft);
      v -= pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
    }
    out[i + 1] = v & 0xff;
  }
  return out;
}

function scoreRow(filtered: Buffer): number {
  let s = 0;
  for (let i = 1; i < filtered.length; i++) {
    const v = filtered[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}

function encodePng(rgb: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rows: Buffer[] = [];
  const prev = Buffer.alloc(W * 3);
  for (let y = 0; y < H; y++) {
    const row = rgb.subarray(y * W * 3, (y + 1) * W * 3);
    let best: Buffer | null = null;
    let bestScore = Infinity;
    for (let t = 0; t <= 4; t++) {
      const f = filterRow(t, Buffer.from(row), prev);
      const s = scoreRow(f);
      if (s < bestScore) {
        bestScore = s;
        best = f;
      }
    }
    rows.push(best!);
    row.copy(prev);
  }
  const raw = Buffer.concat(rows);
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------------ main

// Render every pixel once, in row order.
const rgb = Buffer.alloc(W * H * 3);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const [r, g, b] = pixel(x, y);
    const o = (y * W + x) * 3;
    rgb[o] = r;
    rgb[o + 1] = g;
    rgb[o + 2] = b;
  }
}

const png = encodePng(rgb);

// Gate checks, run locally before anything is handed over: a whole PNG,
// at most 1 MiB, exactly 1024 by 1024. Fail loudly rather than ship a
// picture the gate refuses.
if (png.length > MAX_BYTES) {
  throw new Error(`entry.png is ${png.length} bytes, over the ${MAX_BYTES} limit`);
}
if (png.readUInt32BE(16) !== W || png.readUInt32BE(20) !== H) {
  throw new Error("entry.png is not 1024 by 1024");
}
if (png[24] !== 8 || png[25] !== 2) {
  throw new Error("entry.png is not 8-bit RGB");
}

// An empty or whitespace-only $MAKEFUN_OUTPUT_DIR is treated as unset.
const rawOutputDir = process.env.MAKEFUN_OUTPUT_DIR?.trim();
const outputDir = rawOutputDir ? rawOutputDir : "/output";
mkdirSync(outputDir, { recursive: true });
const outputPath = join(outputDir, "entry.png");
writeFileSync(outputPath, png);
chmodSync(outputPath, 0o644);

// Prove the round trip: read the file back and refuse to finish if it
// is not exactly the PNG just encoded.
const written = readFileSync(outputPath);
if (!written.equals(png)) {
  throw new Error("entry.png does not match the encoded image");
}

// One line on stdout naming the dish, nothing else.
console.log(
  "One egg, one legendary breakfast: sunny-side-up egg with a molten yolk, toast soldiers, tomato, chilli oil — 1024x1024, " +
    `${png.length} bytes.`,
);
