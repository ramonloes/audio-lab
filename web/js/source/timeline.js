import { spectrum } from '../dsp/fft.js';

// Derived data computed once as samples arrive, kept for the whole history:
//  - envelope: peak + RMS per 10 ms block
//  - spectrogram: one log-frequency column every SG_HOP samples
export const SG_SIZE = 2048;
export const SG_HOP = 512;
export const SG_ROWS = 200;
export const SG_FMIN = 20;
export const SG_FMAX = 20000;
export const SG_DB_MIN = -100;

export class Timeline {
  constructor(ring, sampleRate) {
    this.ring = ring;
    this.sampleRate = sampleRate;
    const seconds = ring.capacity / sampleRate;

    // Envelope
    this.envHop = Math.round(sampleRate * 0.01);
    this.envCap = Math.ceil((seconds * sampleRate) / this.envHop) + 2;
    this.envPeak = new Float32Array(this.envCap);
    this.envRms = new Float32Array(this.envCap);
    this.envCount = 0; // completed blocks; block k covers [k*hop, (k+1)*hop)
    this._accPeak = 0; this._accSq = 0; this._accN = 0;

    // Spectrogram
    this.sgCap = Math.ceil((seconds * sampleRate) / SG_HOP) + 2;
    this.sg = new Uint8Array(this.sgCap * SG_ROWS);
    this.sgCount = 0; // column c has window ending at (c+1)*SG_HOP
    // Spectral flux per column (sum of level increases across bands): spikes when a note starts,
    // including legato pitch changes with no loudness change. Feeds the tempo estimate.
    this.flux = new Float32Array(this.sgCap);
    this._prevCol = new Uint8Array(SG_ROWS);
    this._sgBuf = new Float32Array(SG_SIZE);
    this._sgOut = {};
    this._rowBins = this._buildRowMap();
  }

  _buildRowMap() {
    const binHz = this.sampleRate / SG_SIZE;
    const maxBin = SG_SIZE / 2;
    const rows = [];
    const ratio = SG_FMAX / SG_FMIN;
    for (let r = 0; r < SG_ROWS; r++) {
      const f0 = SG_FMIN * Math.pow(ratio, r / SG_ROWS);
      const f1 = SG_FMIN * Math.pow(ratio, (r + 1) / SG_ROWS);
      let b0 = Math.round(f0 / binHz), b1 = Math.round(f1 / binHz);
      b0 = Math.min(maxBin, Math.max(1, b0));
      b1 = Math.min(maxBin, Math.max(b0, b1));
      rows.push([b0, b1]);
    }
    return rows;
  }

  // Call after ring.push(samples).
  push(samples) {
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i];
      const a = Math.abs(v);
      if (a > this._accPeak) this._accPeak = a;
      this._accSq += v * v;
      if (++this._accN === this.envHop) {
        const slot = this.envCount % this.envCap;
        this.envPeak[slot] = this._accPeak;
        this.envRms[slot] = Math.sqrt(this._accSq / this.envHop);
        this.envCount++;
        this._accPeak = 0; this._accSq = 0; this._accN = 0;
      }
    }

    const range = 255 / -SG_DB_MIN;
    while ((this.sgCount + 1) * SG_HOP <= this.ring.written) {
      const end = (this.sgCount + 1) * SG_HOP;
      const col = (this.sgCount % this.sgCap) * SG_ROWS;
      if (end - SG_SIZE >= this.ring.oldest) {
        this.ring.read(end - SG_SIZE, SG_SIZE, this._sgBuf);
        this._sgOut = spectrum(this._sgBuf, this._sgOut);
        const db = this._sgOut.db;
        for (let r = 0; r < SG_ROWS; r++) {
          const [b0, b1] = this._rowBins[r];
          let m = -Infinity;
          for (let b = b0; b <= b1; b++) if (db[b] > m) m = db[b];
          const u = (m - SG_DB_MIN) * range;
          this.sg[col + r] = u < 0 ? 0 : u > 255 ? 255 : u;
        }
        let f = 0;
        for (let r = 0; r < SG_ROWS; r++) {
          const d = this.sg[col + r] - this._prevCol[r];
          if (d > 0) f += d;
          this._prevCol[r] = this.sg[col + r];
        }
        this.flux[this.sgCount % this.sgCap] = f;
      } else {
        this.sg.fill(0, col, col + SG_ROWS);
        this.flux[this.sgCount % this.sgCap] = 0;
      }
      this.sgCount++;
    }
  }

  envBlock(k) {
    if (k < 0 || k >= this.envCount || k < this.envCount - this.envCap + 1) return null;
    const s = k % this.envCap;
    return [this.envPeak[s], this.envRms[s]];
  }

  // Flux for columns whose window ends in (endSample - seconds, endSample], oldest first.
  fluxWindow(endSample, seconds) {
    const last = Math.min(this.sgCount - 1, Math.floor(endSample / SG_HOP) - 1);
    const count = Math.round((seconds * this.sampleRate) / SG_HOP);
    const first = Math.max(last - count + 1, this.sgCount - this.sgCap + 1, 0);
    if (last - first < 8) return null;
    const out = new Float32Array(last - first + 1);
    for (let c = first; c <= last; c++) out[c - first] = this.flux[c % this.sgCap];
    return out;
  }

  sgColumnOffset(c) {
    if (c < 0 || c >= this.sgCount || c < this.sgCount - this.sgCap + 1) return -1;
    return (c % this.sgCap) * SG_ROWS;
  }
}
