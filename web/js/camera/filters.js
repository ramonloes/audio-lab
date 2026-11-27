// Pixel filters ported from filter_experiments/index.html (Data Glitch, Slice Shift, Ghost Smear).
// Algorithms unchanged; only turned into an ES module. Each filter:
//   (img {width, height, data}, p {param: 0..1}, R = seeded random) -> Uint8ClampedArray

export function rng(seed) { // mulberry32
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function glitch(img, p, R) {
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

export function slice(img, p, R) {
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

export function ghost(img, p, R) {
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

export function toGray(d, contrast) {
  for (let i = 0; i < d.length; i += 4) {
    let v = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    v = clamp((v - 128) * contrast + 128, 0, 255);
    d[i] = d[i + 1] = d[i + 2] = v;
  }
}

// Filter definitions with the original default values (0-100).
export const FILTERS = [
  {
    id: 'glitch', name: 'Data Glitch', fn: glitch,
    params: [
      ['streaks', 'Streak amount', 60], ['length', 'Streak length', 55], ['noise', 'Color noise', 50],
      ['blocks', 'Blocks', 40], ['rgb', 'RGB split', 30], ['scanlines', 'Scanlines', 60], ['darken', 'Darken', 40],
    ],
  },
  {
    id: 'slice', name: 'Slice Shift', fn: slice,
    params: [['amount', 'Slices shifted', 70], ['shift', 'Shift distance', 35], ['size', 'Slice height', 40], ['repeat', 'Vertical repeat', 25]],
  },
  {
    id: 'ghost', name: 'Ghost Smear', fn: ghost,
    params: [['offset', 'Ghost offset', 40], ['opacity', 'Ghost opacity', 55], ['blur', 'Ghost blur', 40], ['streaks', 'Streak amount', 40], ['length', 'Streak length', 50]],
  },
];
