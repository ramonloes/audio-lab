// Tempo (BPM) from an onset-strength envelope (spectral flux), by autocorrelation.
// Returns { bpm, confidence, onsets } or null when there is no clear pulse.

// Flux units: sum of positive per-band changes in the spectrogram (200 bands, 0-255 each).
// Measured: note onsets 2.6k (legato) to 20k (plucks); held drone noise <= 1.3k; silence <= 0.6k.
export const ONSET_MIN_FLUX = 1800;

// Picks onset peaks: local maxima above max(mean + k·std, absMin), at least minGap frames apart.
export function pickOnsets(x, { k = 1.5, minGap = 6, absMin = ONSET_MIN_FLUX } = {}) {
  let mean = 0;
  for (const v of x) mean += v;
  mean /= x.length;
  let sd = 0;
  for (const v of x) sd += (v - mean) ** 2;
  sd = Math.sqrt(sd / x.length);
  const thr = Math.max(mean + k * sd, absMin), out = [];
  for (let i = 1; i < x.length - 1; i++) {
    if (x[i] > thr && x[i] >= x[i - 1] && x[i] > x[i + 1] && (!out.length || i - out[out.length - 1] >= minGap)) out.push(i);
  }
  return out;
}

export function estimateTempo(flux, hopSec, { minBpm = 50, maxBpm = 220, minOnsets = 4, minConfidence = 0.4 } = {}) {
  if (!flux || flux.length < 32) return null;
  const onsets = pickOnsets(flux);
  if (onsets.length < minOnsets) return null;

  // Impulse train at the onsets (smoothed by one frame either side) — robust to sustained noise.
  const n = flux.length;
  const x = new Float32Array(n);
  for (const i of onsets) { x[i] += 1; if (i > 0) x[i - 1] += 0.5; if (i < n - 1) x[i + 1] += 0.5; }
  let r0 = 0;
  for (let i = 0; i < n; i++) r0 += x[i] * x[i];

  const lagMin = Math.max(2, Math.floor(60 / (maxBpm * hopSec)));
  const lagMax = Math.min(Math.floor(n / 2), Math.ceil(60 / (minBpm * hopSec)));
  if (lagMax <= lagMin + 2) return null;
  const r = new Float32Array(lagMax + 2);
  for (let lag = lagMin - 1; lag <= lagMax + 1; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += x[i] * x[i + lag];
    r[lag] = (s / r0) * (n / (n - lag)); // unbiased, ~1 for a perfect pulse
  }

  // Mild preference for 80–160 BPM to resolve half/double-tempo ambiguity.
  let best = -1, bestScore = -Infinity;
  for (let lag = lagMin; lag <= lagMax; lag++) {
    if (!(r[lag] >= r[lag - 1] && r[lag] >= r[lag + 1])) continue;
    const bpm = 60 / (lag * hopSec);
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 115) / 0.9) ** 2);
    const score = r[lag] * (0.6 + 0.4 * prior);
    if (score > bestScore) { bestScore = score; best = lag; }
  }
  if (best < 0 || r[best] < minConfidence) return null;
  const a = r[best - 1], b = r[best], c = r[best + 1], d = a - 2 * b + c;
  const lag = best + (d !== 0 ? (0.5 * (a - c)) / d : 0);
  return { bpm: 60 / (lag * hopSec), confidence: Math.min(1, b), onsets: onsets.length };
}
