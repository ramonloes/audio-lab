// Shared image pipeline: used by the page (preview, photo export) and by the render backend (video export).
// Pure pixel code, no DOM / canvas, so it runs the same in the browser and in Node.
// Images are { width, height, data: Uint8ClampedArray (RGBA) }.

export function rng(seed) { // mulberry32
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// ---------- filters ----------
// Each filter: (img, p {param: 0..1}, R) -> Uint8ClampedArray

function glitch(img, p, R) {
  const { width: W, height: H, data: s } = img;
  const d = new Uint8ClampedArray(s);
  const idx = (x, y) => (y * W + x) * 4;

  // moody darken
  if (p.darken > 0) for (let i = 0; i < d.length; i += 4) {
    for (let c = 0; c < 3; c++) d[i + c] = clamp((s[i + c] - 128) * (1 + 0.3 * p.darken) + 128 - 25 * p.darken, 0, 255) * (1 - 0.25 * p.darken);
  }
  const base = new Uint8ClampedArray(d);

  // streaks pulled left from an anchor column
  if (p.streaks > 0) {
    let y = 0;
    while (y < H) {
      const bh = 1 + Math.floor(R() * Math.max(2, H / 90));
      if (R() < p.streaks) {
        const anchor = Math.floor(W * (0.3 + R() * 0.4));
        const len = Math.max(1, Math.floor(R() * W * (0.05 + 0.6 * p.length)));
        const tint = [R() * 120 - 40, R() * 120 - 40, R() * 120 - 40];
        for (let yy = y; yy < Math.min(H, y + bh); yy++) {
          for (let x = anchor; x > Math.max(0, anchor - len); x--) {
            const t = (anchor - x) / len;
            const sx = clamp(anchor - Math.floor((anchor - x) * 0.08), 0, W - 1);
            const si = idx(sx, yy), di = idx(x, yy);
            const noise = (R() - 0.5) * 120 * p.noise;
            const fade = t > 0.85 ? (1 - t) / 0.15 : 1;
            for (let c = 0; c < 3; c++) {
              const v = base[si + c] + tint[c] * p.noise + noise;
              d[di + c] = d[di + c] * (1 - fade) + v * fade;
            }
          }
        }
      }
      y += bh;
    }
  }

  // displaced blocks
  const blocks = Math.floor(40 * p.blocks);
  for (let b = 0; b < blocks; b++) {
    const bw = Math.floor(W * (0.02 + R() * 0.12)), bh = Math.max(1, Math.floor(H * (0.005 + R() * 0.03)));
    const sx = Math.floor(R() * (W - bw)), sy = Math.floor(R() * (H - bh));
    const dx = clamp(sx + Math.floor((R() - 0.5) * W * 0.3), 0, W - bw);
    for (let yy = 0; yy < bh; yy++) for (let xx = 0; xx < bw; xx++) {
      const si = idx(sx + xx, sy + yy), di = idx(dx + xx, sy + yy);
      for (let c = 0; c < 3; c++) d[di + c] = Math.min(255, base[si + c] * 1.3);
    }
  }

  // RGB split
  const shift = Math.round(W * 0.012 * p.rgb);
  if (shift > 0) {
    const tmp = new Uint8ClampedArray(d);
    for (let yy = 0; yy < H; yy++) for (let x = 0; x < W; x++) {
      const i = idx(x, yy);
      d[i] = tmp[idx(clamp(x + shift, 0, W - 1), yy)];
      d[i + 2] = tmp[idx(clamp(x - shift, 0, W - 1), yy) + 2];
    }
  }

  // LED / scanline grid
  if (p.scanlines > 0) {
    const cell = Math.max(2, Math.round(Math.min(W, H) / 260));
    for (let yy = 0; yy < H; yy++) for (let x = 0; x < W; x++) {
      const i = idx(x, yy);
      const m = (yy % cell === 0 ? 0.6 : 1) * (x % cell === 0 ? 0.8 : 1);
      const f = 1 - (1 - m) * p.scanlines;
      d[i] *= f; d[i + 1] *= f; d[i + 2] *= f;
    }
  }
  return d;
}

function slice(img, p, R) {
  const { width: W, height: H, data: s } = img;
  const d = new Uint8ClampedArray(s.length);
  const maxShift = W * 0.25 * p.shift;
  let y = 0;
  while (y < H) {
    const bh = Math.max(1, Math.floor(H * (0.004 + 0.08 * p.size) * (0.4 + R())));
    const active = R() < p.amount;
    const dx = active ? Math.round((R() - 0.5) * 2 * maxShift) : 0;
    const dy = active && R() < p.repeat ? Math.round((R() - 0.5) * H * 0.1) : 0;
    for (let yy = y; yy < Math.min(H, y + bh); yy++) {
      const sy = clamp(yy + dy, 0, H - 1);
      for (let x = 0; x < W; x++) {
        const sx = clamp(x - dx, 0, W - 1);
        const si = (sy * W + sx) * 4, di = (yy * W + x) * 4;
        d[di] = s[si]; d[di + 1] = s[si + 1]; d[di + 2] = s[si + 2]; d[di + 3] = 255;
      }
    }
    y += bh;
  }
  return d;
}

function ghost(img, p, R) {
  const { width: W, height: H, data: s } = img;
  const d = new Uint8ClampedArray(s);
  const idx = (x, y) => (y * W + x) * 4;

  // blurred ghost copy offset to the right
  const off = Math.round(W * 0.25 * p.offset);
  const blur = Math.round(W * 0.03 * p.blur);
  const alpha = p.opacity;
  if (alpha > 0) for (let y = 0; y < H; y++) {
    const pre = new Float32Array((W + 1) * 3);
    for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) pre[(x + 1) * 3 + c] = pre[x * 3 + c] + s[idx(x, y) + c];
    for (let x = off; x < W; x++) {
      const gx = x - off;
      const a = Math.max(0, gx - blur), b = Math.min(W, gx + blur + 1), n = b - a;
      const i = idx(x, y);
      for (let c = 0; c < 3; c++) {
        const g = (pre[b * 3 + c] - pre[a * 3 + c]) / n, o = s[i + c];
        const blended = Math.min(o, g) * 0.6 + g * 0.4; // darken-biased so features read on light bg
        d[i + c] = o * (1 - alpha) + blended * alpha;
      }
    }
  }

  // horizontal smear streaks
  const streaks = Math.floor(H * 0.4 * p.streaks);
  const base = new Uint8ClampedArray(d);
  for (let n = 0; n < streaks; n++) {
    const y0 = Math.floor(R() * H);
    const bh = 1 + Math.floor(R() * Math.max(2, H / 150));
    const x0 = Math.floor(W * (0.15 + R() * 0.6));
    const len = Math.floor(W * (0.03 + R() * 0.4 * p.length));
    const dir = R() < 0.65 ? 1 : -1;
    for (let yy = y0; yy < Math.min(H, y0 + bh); yy++) {
      const si = idx(x0, yy);
      for (let t = 0; t < len; t++) {
        const x = x0 + dir * t;
        if (x < 0 || x >= W) break;
        const di = idx(x, yy);
        const f = (1 - t / len) * 0.85;
        for (let c = 0; c < 3; c++) d[di + c] = base[di + c] * (1 - f) + base[si + c] * f;
      }
    }
  }
  return d;
}

function chroma(img, p, R) {
  const { width: W, height: H, data: s } = img;
  const N = W * H;

  // 1. wavy warp: smooth diagonal displacement, quantized into stair-step blocks
  const warped = new Uint8ClampedArray(s.length);
  const amp = W * 0.12 * p.warp;
  const fy = (1.5 + 10 * p.waves) * Math.PI * 2 / H, fx = fy * 0.3;
  const ph = [R(), R(), R(), R()].map((v) => v * Math.PI * 2);
  const step = Math.max(1, Math.round((Math.min(W, H) / 90) * p.jaggy));
  for (let y = 0; y < H; y++) {
    const qy = y - (y % step);
    for (let x = 0; x < W; x++) {
      const qx = x - (x % step);
      const dx = amp * (Math.sin(qy * fy + qx * fx + ph[0]) + 0.5 * Math.sin(qy * fy * 2.3 - qx * fx * 1.7 + ph[1]) + 0.25 * Math.sin(qy * fy * 5.1 + ph[2]));
      const dy = amp * 0.15 * Math.sin(qx * fx * 1.3 + qy * fy * 0.5 + ph[3]);
      const si = (clamp(Math.round(y + dy), 0, H - 1) * W + clamp(Math.round(x + dx), 0, W - 1)) * 4;
      const di = (y * W + x) * 4;
      warped[di] = s[si]; warped[di + 1] = s[si + 1]; warped[di + 2] = s[si + 2];
    }
  }

  // 2. horizontal smear (box blur along rows)
  const r = Math.round(W * 0.03 * p.smear);
  const sm = r > 0 ? new Uint8ClampedArray(s.length) : warped;
  if (r > 0) {
    const pre = new Float32Array((W + 1) * 3);
    for (let y = 0; y < H; y++) {
      const row = y * W * 4;
      for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) pre[(x + 1) * 3 + c] = pre[x * 3 + c] + warped[row + x * 4 + c];
      for (let x = 0; x < W; x++) {
        const a = Math.max(0, x - r), b = Math.min(W, x + r + 1), n = b - a;
        for (let c = 0; c < 3; c++) sm[row + x * 4 + c] = (pre[b * 3 + c] - pre[a * 3 + c]) / n;
      }
    }
  }

  // 3. rainbow false colour: hue cycles with brightness  4. grain
  const d = new Uint8ClampedArray(s.length);
  const cycles = 0.5 + 3.5 * p.bands, phase = R(), mix = p.color, grain = 90 * p.grain;
  for (let k = 0; k < N; k++) {
    const i = k * 4;
    const r0 = sm[i], g0 = sm[i + 1], b0 = sm[i + 2];
    const L = (0.299 * r0 + 0.587 * g0 + 0.114 * b0) / 255;
    const hue = (L * cycles + rgbHue(r0, g0, b0) * 0.35 + phase) % 1;
    const [cr, cg, cb] = hsv2rgb(hue, 0.8, 0.3 + 0.7 * L);
    const n = (R() - 0.5) * grain;
    d[i] = r0 * (1 - mix) + cr * mix + n + (R() - 0.5) * grain * 0.3;
    d[i + 1] = g0 * (1 - mix) + cg * mix + n + (R() - 0.5) * grain * 0.3;
    d[i + 2] = b0 * (1 - mix) + cb * mix + n + (R() - 0.5) * grain * 0.3;
    d[i + 3] = 255;
  }
  return d;
}

function rgbHue(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), c = mx - mn;
  if (c === 0) return 0;
  let h = mx === r ? ((g - b) / c) % 6 : mx === g ? (b - r) / c + 2 : (r - g) / c + 4;
  return (h / 6 + 1) % 1;
}

function hsv2rgb(h, s, v) {
  const f = (n) => { const k = (n + h * 6) % 6; return 255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))); };
  return [f(5), f(3), f(1)];
}

export function toGray(d, contrast) {
  for (let i = 0; i < d.length; i += 4) {
    let v = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    v = clamp((v - 128) * contrast + 128, 0, 255);
    d[i] = d[i + 1] = d[i + 2] = v;
  }
}

// ---------- filter definitions (the page builds its UI from these) ----------
export const FILTERS = [
  {
    id: 'glitch', name: 'Data Glitch', desc: 'Streaks, RGB noise, scanlines', fn: glitch,
    params: [
      ['streaks', 'Streak amount', 60], ['length', 'Streak length', 55], ['noise', 'Color noise', 50],
      ['blocks', 'Blocks', 40], ['rgb', 'RGB split', 30], ['scanlines', 'Scanlines', 60], ['darken', 'Darken', 40],
    ],
  },
  {
    id: 'slice', name: 'Slice Shift', desc: 'Horizontal bands offset', fn: slice,
    params: [
      ['amount', 'Slices shifted', 70], ['shift', 'Shift distance', 35], ['size', 'Slice height', 40],
      ['repeat', 'Vertical repeat', 25],
    ],
  },
  {
    id: 'ghost', name: 'Ghost Smear', desc: 'Double exposure + motion', fn: ghost,
    params: [
      ['offset', 'Ghost offset', 40], ['opacity', 'Ghost opacity', 55], ['blur', 'Ghost blur', 40],
      ['streaks', 'Streak amount', 40], ['length', 'Streak length', 50],
    ],
  },
  {
    id: 'chroma', name: 'Chroma Melt', desc: 'Wavy warp + rainbow false colour', fn: chroma,
    params: [
      ['warp', 'Warp strength', 45], ['waves', 'Wave count', 30], ['jaggy', 'Jagged steps', 35],
      ['smear', 'Smear', 50], ['bands', 'Colour cycles', 45], ['color', 'Rainbow mix', 85],
      ['grain', 'Grain', 30],
    ],
  },
];
const byId = Object.fromEntries(FILTERS.map((f) => [f.id, f]));

// ---------- color grade: RGB gains + tint (shadows → tint color → light tint) ----------
export const GRADE_DEFAULTS = { tint: '#e0103c', amt: 0, r: 100, g: 100, b: 100 };
export const gradeActive = (g) => g.amt > 0 || g.r !== 100 || g.g !== 100 || g.b !== 100;
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

export function applyGrade(d, g) {
  if (!gradeActive(g)) return;
  const kr = g.r / 100, kg = g.g / 100, kb = g.b / 100, a = g.amt / 100;
  const [tr, tg, tb] = hexRgb(g.tint);
  for (let i = 0; i < d.length; i += 4) {
    let r = d[i] * kr, gg = d[i + 1] * kg, b = d[i + 2] * kb;
    if (a > 0) {
      const L = clamp((0.299 * r + 0.587 * gg + 0.114 * b) / 255, 0, 1);
      let cr, cg, cb;
      if (L < 0.5) { const k = L * 2; cr = tr * k; cg = tg * k; cb = tb * k; }
      else { const k = (L - 0.5) * 2 * 0.7; cr = tr + (255 - tr) * k; cg = tg + (255 - tg) * k; cb = tb + (255 - tb) * k; }
      r += (cr - r) * a; gg += (cg - gg) * a; b += (cb - b) * a;
    }
    d[i] = r; d[i + 1] = gg; d[i + 2] = b;
  }
}

// ---------- resampling ----------
// Draw the src rect (sx,sy,sw,sh) into the dst rect (dx,dy,dw,dh), clipped to dst.
// Box-averages when shrinking (no aliasing on big downscales), bilinear when enlarging.
export function drawImage(dst, src, sx, sy, sw, sh, dx, dy, dw, dh, flipY = false) {
  const { width: DW, height: DH, data: D } = dst;
  const { width: SW, height: SH, data: S } = src;
  const x0 = Math.max(0, Math.floor(dx)), x1 = Math.min(DW, Math.ceil(dx + dw));
  const y0 = Math.max(0, Math.floor(dy)), y1 = Math.min(DH, Math.ceil(dy + dh));
  if (x1 <= x0 || y1 <= y0 || sw <= 0 || sh <= 0) return;
  const scx = sw / dw, scy = sh / dh;
  const lx = Math.max(0, Math.floor(sx)), hx = Math.min(SW - 1, Math.ceil(sx + sw) - 1);
  const ly = Math.max(0, Math.floor(sy)), hy = Math.min(SH - 1, Math.ceil(sy + sh) - 1);

  // per-axis sample plan: either a box [a,b) or a bilinear pair (a, a+1, weight)
  const plan = (n, start, d, sc, s0, len, lo, hi, flip) => {
    const A = new Int32Array(n), B = new Int32Array(n), Wt = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let u = (start + i + 0.5 - d) * sc;
      if (flip) u = len - u;
      const c = s0 + u; // continuous src coord (pixel centers at k+0.5)
      if (sc > 1) {
        let a = Math.floor(c - sc / 2), b = Math.ceil(c + sc / 2);
        a = clamp(a, lo, hi); b = clamp(b, a + 1, hi + 1);
        A[i] = a; B[i] = b;
      } else {
        const f = c - 0.5, a = Math.floor(f);
        A[i] = clamp(a, lo, hi); B[i] = clamp(a + 1, lo, hi); Wt[i] = clamp(f - a, 0, 1);
      }
    }
    return { A, B, Wt, box: sc > 1 };
  };
  const px = plan(x1 - x0, x0, dx, scx, sx, sw, lx, hx, false);
  const py = plan(y1 - y0, y0, dy, scy, sy, sh, ly, hy, flipY);

  for (let j = 0; j < y1 - y0; j++) {
    const yA = py.A[j], yB = py.B[j], wy = py.Wt[j];
    let rowOut = ((y0 + j) * DW + x0) * 4;
    for (let i = 0; i < x1 - x0; i++, rowOut += 4) {
      const xA = px.A[i], xB = px.B[i], wx = px.Wt[i];
      let r = 0, g = 0, b = 0;
      if (px.box || py.box) {
        // box in the shrinking axis, nearest line in the other
        const xn = wx < 0.5 ? xA : xB, yn = wy < 0.5 ? yA : yB;
        const xa = px.box ? xA : xn, xb = px.box ? xB : xn + 1;
        const ya = py.box ? yA : yn, yb = py.box ? yB : yn + 1;
        let n = 0;
        for (let y = ya; y < yb; y++) {
          let k = (y * SW + xa) * 4;
          for (let x = xa; x < xb; x++, k += 4) { r += S[k]; g += S[k + 1]; b += S[k + 2]; n++; }
        }
        r /= n; g /= n; b /= n;
      } else {
        const k00 = (yA * SW + xA) * 4, k01 = (yA * SW + xB) * 4, k10 = (yB * SW + xA) * 4, k11 = (yB * SW + xB) * 4;
        const w00 = (1 - wx) * (1 - wy), w01 = wx * (1 - wy), w10 = (1 - wx) * wy, w11 = wx * wy;
        r = S[k00] * w00 + S[k01] * w01 + S[k10] * w10 + S[k11] * w11;
        g = S[k00 + 1] * w00 + S[k01 + 1] * w01 + S[k10 + 1] * w10 + S[k11 + 1] * w11;
        b = S[k00 + 2] * w00 + S[k01 + 2] * w01 + S[k10 + 2] * w10 + S[k11 + 2] * w11;
      }
      D[rowOut] = r; D[rowOut + 1] = g; D[rowOut + 2] = b; D[rowOut + 3] = 255;
    }
  }
}

export const blank = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });

export function resize(img, w, h) {
  const out = blank(w, h);
  drawImage(out, img, 0, 0, img.width, img.height, 0, 0, w, h);
  return out;
}

// ---------- pipeline ----------
// S = settings snapshot from the page:
// { order, on, values, seed, seedMode: 'steady'|'live', scale: 'color'|'gray', grade,
//   format: 'original'|'story', fill, zoom, fx, fy, bg, bgGrade }
export const STORY = { w: 1080, h: 1920 };
export const frameSeed = (S, frame) => (S.seedMode === 'live' ? (S.seed + frame * 7717) | 0 : S.seed);

// Where the photo sits in the story frame (output px), for a source of W×H.
export function storyLayout(W, H, S, OW, OH) {
  const fit = Math.min(OW / W, OH / H), cover = Math.max(OW / W, OH / H);
  const z = S.zoom;
  const s = z <= 100 ? fit + (cover - fit) * z / 100 : cover * (1 + (z - 100) / 100);
  const dw = W * s, dh = H * s;
  // focus point at the frame center, but never pull the photo's edge inside the frame
  const place = (frameLen, len, focus) =>
    len > frameLen ? clamp(frameLen / 2 - focus * len, frameLen - len, 0) : (frameLen - len) / 2;
  return { s, dw, dh, dx: place(OW, dw, S.fx / 100), dy: place(OH, dh, S.fy / 100) };
}

// Stage 1: scale to working size and run the filters (the slow part; the page caches it).
// opts: { frame, maxSide (original format), storyW, storyH }
export function filterStage(src, S, opts = {}) {
  const { frame = 0, maxSide = Infinity, storyW = STORY.w, storyH = STORY.h } = opts;
  const W = src.width, H = src.height;
  let layout = null, ws;
  if (S.format === 'story') { layout = storyLayout(W, H, S, storyW, storyH); ws = Math.min(1, layout.s); }
  else ws = Math.min(1, maxSide / Math.max(W, H));
  // filter at the size the photo will actually be shown at (never bigger than the source)
  const work = ws < 1 ? resize(src, Math.max(1, Math.round(W * ws)), Math.max(1, Math.round(H * ws))) : src;

  let data = new Uint8ClampedArray(work.data);
  const seed = frameSeed(S, frame);
  S.order.forEach((id, n) => {
    if (!S.on[id]) return;
    const p = Object.fromEntries(Object.entries(S.values[id]).map(([k, v]) => [k, v / 100]));
    data = byId[id].fn({ width: work.width, height: work.height, data }, p, rng(seed + n * 7919));
  });
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { img: { width: work.width, height: work.height, data }, layout, frame };
}

// Stage 2: tone + grade, then story framing. Cheap compared to the filters.
export function finishStage(f, S, opts = {}) {
  const { storyW = STORY.w, storyH = STORY.h } = opts;
  const img = { width: f.img.width, height: f.img.height, data: new Uint8ClampedArray(f.img.data) };
  if (S.scale === 'gray') toGray(img.data, 1.12);
  applyGrade(img.data, S.grade);
  if (!f.layout) return { ...img, place: null };
  return composeStory(img, f.layout, S, storyW, storyH, frameSeed(S, f.frame));
}

export const renderFrame = (src, S, opts) => finishStage(filterStage(src, S, opts), S, opts);

// ---------- story framing (background layer + photo) ----------
function composeStory(P, L, S, OW, OH, seed) {
  const out = blank(OW, OH);
  const { dx, dy, dw, dh } = L;
  const k = OW / STORY.w; // pixel sizes below are tuned for 1080 wide
  const w = P.width, h = P.height;

  // base: cover-crop of the photo (shows through wherever smear/mirror don't reach)
  const cw = Math.min(w, h * OW / OH), ch = cw * OH / OW;
  drawImage(out, P, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, OW, OH);

  if (dy > 0 && S.fill === 'smear') {
    // glitchy vertical streaks: edge rows stretched outwards in jittered bands
    const R = rng(seed + 99);
    const band = (top, from, to) => {
      let y = from;
      while (y < to) {
        const bh = Math.min(to - y, (30 + R() * 220) * k);
        const row = Math.floor(R() * h * 0.06);
        const srcY = top ? row : h - 1 - row;
        const jx = (R() - 0.5) * dw * 0.04;
        drawImage(out, P, 0, srcY, w, 1, dx + jx, y, dw, bh);
        y += bh;
      }
    };
    band(true, 0, dy + 1);
    band(false, dy + dh - 1, OH);
  } else if (dy > 0 && S.fill === 'mirror') {
    drawImage(out, P, 0, 0, w, h, dx, dy - dh, dw, dh, true);
    drawImage(out, P, 0, 0, w, h, dx, dy + dh, dw, dh, true);
  }

  const p = S.bg;
  // blur: shrink the whole layer, then enlarge it again
  const b = p.blur / 100;
  if (b > 0) {
    const tw = Math.max(9, Math.round(OW / (1 + 119 * b * b))), th = Math.max(16, Math.round(tw * OH / OW));
    const small = resize(out, tw, th);
    drawImage(out, small, 0, 0, tw, th, 0, 0, OW, OH);
  }

  // tone/saturation/contrast/brightness, then the color grade (so gray + tint = one-color background), then grain
  const d = out.data;
  const sat = p.tone === 'gray' ? 0 : p.sat / 100, con = p.contrast / 100, bri = p.bright / 100, gr = 80 * p.grain / 100;
  if (sat !== 1 || con !== 1 || bri !== 1) {
    for (let i = 0; i < d.length; i += 4) {
      const Lm = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      for (let c = 0; c < 3; c++) d[i + c] = ((Lm + (d[i + c] - Lm) * sat - 128) * con + 128) * bri;
    }
  }
  applyGrade(d, S.bgGrade);
  if (gr > 0) {
    const R = rng(seed + 7);
    for (let i = 0; i < d.length; i += 4) {
      const n = (R() - 0.5) * gr;
      d[i] += n; d[i + 1] += n; d[i + 2] += n;
    }
  }

  // soft drop shadow around the photo
  const sh = p.shadow / 100;
  if (sh > 0) {
    const sigma = 40 * sh * k, a = 0.85 * sh, reach = sigma * 3;
    const rx0 = dx, rx1 = dx + dw, ry0 = dy, ry1 = dy + dh;
    for (let y = Math.max(0, Math.floor(ry0 - reach)); y < Math.min(OH, Math.ceil(ry1 + reach)); y++) {
      const ddy = y + 0.5 < ry0 ? ry0 - y - 0.5 : y + 0.5 > ry1 ? y + 0.5 - ry1 : 0;
      for (let x = Math.max(0, Math.floor(rx0 - reach)); x < Math.min(OW, Math.ceil(rx1 + reach)); x++) {
        const ddx = x + 0.5 < rx0 ? rx0 - x - 0.5 : x + 0.5 > rx1 ? x + 0.5 - rx1 : 0;
        const dist2 = ddx * ddx + ddy * ddy;
        if (dist2 === 0) continue; // under the photo
        const f = 1 - a * Math.exp(-dist2 / (2 * sigma * sigma));
        const i = (y * OW + x) * 4;
        d[i] *= f; d[i + 1] *= f; d[i + 2] *= f;
      }
    }
  }

  // the photo on top
  drawImage(out, P, 0, 0, w, h, dx, dy, dw, dh);
  return { ...out, place: { dx, dy, dw, dh } };
}
