// In-place iterative radix-2 FFT plus helpers. n must be a power of two.
const tables = new Map();

function getTables(n) {
  let t = tables.get(n);
  if (t) return t;
  const bits = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = -Math.sin((2 * Math.PI * i) / n);
  }
  t = { rev, cos, sin };
  tables.set(n, t);
  return t;
}

export function fft(re, im) {
  const n = re.length;
  const { rev, cos, sin } = getTables(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step], wi = sin[k * step];
        const a = start + k, b = a + half;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
}

const hannCache = new Map();
export function hann(n) {
  let w = hannCache.get(n);
  if (!w) {
    w = new Float32Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) { w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)); sum += w[i]; }
    w.sum = sum;
    hannCache.set(n, w);
  }
  return w;
}

const work = new Map();
function scratch(n) {
  let s = work.get(n);
  if (!s) { s = { re: new Float64Array(n), im: new Float64Array(n) }; work.set(n, s); }
  return s;
}

// Hann-windowed magnitude spectrum. A full-scale sine reads 0 dBFS.
// Returns { mag (linear, normalized), db } with n/2 + 1 bins.
export function spectrum(samples, out) {
  const n = samples.length;
  const w = hann(n);
  const { re, im } = scratch(n);
  for (let i = 0; i < n; i++) { re[i] = samples[i] * w[i]; im[i] = 0; }
  fft(re, im);
  const bins = n / 2 + 1;
  const mag = out?.mag?.length === bins ? out.mag : new Float32Array(bins);
  const db = out?.db?.length === bins ? out.db : new Float32Array(bins);
  const norm = 2 / w.sum;
  for (let k = 0; k < bins; k++) {
    const m = Math.hypot(re[k], im[k]) * norm;
    mag[k] = m;
    db[k] = 20 * Math.log10(m + 1e-12);
  }
  return { mag, db, n };
}
