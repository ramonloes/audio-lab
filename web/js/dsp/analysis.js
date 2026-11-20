import { fft } from './fft.js';

const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

// Pitch by McLeod Pitch Method (normalized square difference via FFT autocorrelation).
// Returns { freq, clarity } or null when no clear periodicity.
export function detectPitch(x, sampleRate, { minFreq = 25, maxFreq = 4000, threshold = 0.9 } = {}) {
  const N = x.length;
  const M = 2 * N;
  const re = new Float64Array(M), im = new Float64Array(M);
  for (let i = 0; i < N; i++) re[i] = x[i];
  fft(re, im);
  for (let k = 0; k < M; k++) { re[k] = re[k] * re[k] + im[k] * im[k]; im[k] = 0; }
  fft(re, im); // power spectrum is real & even -> forward FFT gives M * autocorrelation
  const tauMax = Math.min(Math.floor(N / 2), Math.ceil(sampleRate / minFreq));
  const tauMin = Math.max(2, Math.floor(sampleRate / maxFreq));

  const nsdf = new Float64Array(tauMax + 1);
  let m = 0;
  for (let i = 0; i < N; i++) m += 2 * x[i] * x[i];
  if (m < 1e-9) return null;
  for (let tau = 0; tau <= tauMax; tau++) {
    if (tau > 0) m -= x[tau - 1] * x[tau - 1] + x[N - tau] * x[N - tau];
    nsdf[tau] = m > 1e-12 ? (2 * (re[tau] / M)) / m : 0;
  }

  // Key maxima: highest point between each positive-going and negative-going zero crossing.
  const peaks = [];
  let tau = 1;
  while (tau < tauMax && nsdf[tau] > 0) tau++; // skip the zero-lag lobe
  let best = -1, bestVal = -Infinity;
  for (; tau < tauMax; tau++) {
    if (nsdf[tau] > 0) {
      if (nsdf[tau] > bestVal && tau >= tauMin) { bestVal = nsdf[tau]; best = tau; }
    } else if (best >= 0) {
      peaks.push(best); best = -1; bestVal = -Infinity;
    }
  }
  if (best >= 0) peaks.push(best);
  if (!peaks.length) return null;

  let globalMax = 0;
  for (const p of peaks) globalMax = Math.max(globalMax, nsdf[p]);
  const pick = peaks.find((p) => nsdf[p] >= threshold * globalMax);
  if (pick === undefined || nsdf[pick] < 0.5) return null;

  // Parabolic interpolation around the chosen lag.
  const a = nsdf[pick - 1], b = nsdf[pick], c = nsdf[pick + 1] ?? b;
  const denom = a - 2 * b + c;
  const shift = denom !== 0 ? (0.5 * (a - c)) / denom : 0;
  return { freq: sampleRate / (pick + shift), clarity: b };
}

export function noteFromFreq(freq) {
  const midi = 69 + 12 * Math.log2(freq / 440);
  const n = Math.round(midi);
  return {
    name: NOTE_NAMES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1),
    cents: Math.round((midi - n) * 100),
    midi: n,
  };
}

export function levels(x) {
  let mn = Infinity, mx = -Infinity, s2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (v < mn) mn = v;
    if (v > mx) mx = v;
    s2 += v * v;
  }
  const rms = Math.sqrt(s2 / x.length);
  return { min: mn, max: mx, vpp: mx - mn, rms, rmsDb: 20 * Math.log10(rms + 1e-12) };
}

// Spectral centroid ("brightness") over 20 Hz–20 kHz.
export function centroid(mag, sampleRate, n) {
  const binHz = sampleRate / n;
  const k0 = Math.max(1, Math.ceil(20 / binHz));
  const k1 = Math.min(mag.length - 1, Math.floor(20000 / binHz));
  let num = 0, den = 0;
  for (let k = k0; k <= k1; k++) { num += k * binHz * mag[k]; den += mag[k]; }
  return den > 1e-9 ? num / den : null;
}

// Strongest local maxima in a dB spectrum. Returns [{ freq, db }] sorted by level.
export function findPeaks(db, sampleRate, n, { count = 8, floor = -80 } = {}) {
  const binHz = sampleRate / n;
  const out = [];
  for (let k = 2; k < db.length - 2; k++) {
    const v = db[k];
    if (v > floor && v > db[k - 1] && v >= db[k + 1] && v > db[k - 2] && v >= db[k + 2]) {
      const a = db[k - 1], c = db[k + 1];
      const d = a - 2 * v + c;
      const p = d !== 0 ? (0.5 * (a - c)) / d : 0;
      out.push({ freq: (k + p) * binHz, db: v - 0.25 * (a - c) * p });
    }
  }
  out.sort((a, b) => b.db - a.db);
  return out.slice(0, count);
}
