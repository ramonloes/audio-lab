// Camera view: Pi video (relayed by the server) -> glitch filters driven by the Mavis signal.
import { FILTERS, rng, toGray } from './filters.js';
import { ONSET_MIN_FLUX } from '../dsp/tempo.js';

const LOG = (lo, hi, v) => Math.max(0, Math.min(1, (Math.log2(v) - Math.log2(lo)) / (Math.log2(hi) - Math.log2(lo))));
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// Which filter parameters each audio feature drives.
const ROLES = {
  intensity: { glitch: ['streaks', 'blocks', 'noise'], slice: ['amount'], ghost: ['opacity', 'streaks'] }, // loudness + note punch
  bright: { glitch: ['rgb'], slice: ['shift'] },                                                             // filter cutoff
  pitchUp: { ghost: ['offset'] },                                                                            // higher note = more
  pitchDown: { slice: ['size'] },                                                                            // higher note = thinner slices
};

export const DEFAULT_CAMERA = {
  on: { glitch: true, slice: false, ghost: false },
  values: Object.fromEntries(FILTERS.map((f) => [f.id, Object.fromEntries(f.params.map(([k, , v]) => [k, v]))])),
  gray: false,
  width: 640,
  seed: 'notes',               // 'notes' | 'frame' | 'fixed'
  follow: { loudness: 70, notes: 70, brightness: 60, pitch: 50 },
  showControls: true,
  collapsed: {},               // filter id -> true when its sliders are folded
};

export class CameraView {
  constructor(canvas, app, { metaEl, controlsEl, settings, onChange }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.app = app;
    this.metaEl = metaEl;
    this.controlsEl = controlsEl;
    this.onChange = onChange;
    this.s = structuredClone(DEFAULT_CAMERA);
    if (settings) this.merge(settings);
    this.proc = document.createElement('canvas');
    this.pctx = this.proc.getContext('2d', { willReadFrequently: true });
    this.active = false;
    this.bitmap = null; this.fresh = false; this.decoding = false; this.pendingBlob = null;
    this.frames = 0; this.fps = 0; this._fpsT = 0; this._fpsN = 0; this.procMs = 0;
    this.status = 'off';
    this.level = 0; this.punch = 0; this.seedVal = 1; this._lastT = 0; this._sgSeen = 0; this._lastOnset = 0;
    this.w = 0; this.h = 0;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    this.buildControls();
  }

  merge(saved) {
    const s = this.s;
    Object.assign(s.on, saved.on || {});
    for (const f of FILTERS) Object.assign(s.values[f.id], saved.values?.[f.id] || {});
    Object.assign(s.follow, saved.follow || {});
    for (const k of ['gray', 'width', 'seed', 'showControls']) if (k in saved) s[k] = saved[k];
    Object.assign(s.collapsed, saved.collapsed || {});
  }

  resize() {
    const r = this.canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    this.w = r.width; this.h = r.height;
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // ---------- stream ----------
  setActive(on) {
    if (on === this.active) return;
    this.active = on;
    if (on) this.start(); else this.stop();
  }

  async start() {
    this.abort = new AbortController();
    this.status = 'connecting';
    try {
      const res = await fetch('/api/camera/stream', { signal: this.abort.signal });
      if (!res.ok) { this.status = (await res.json().catch(() => ({}))).error || `HTTP ${res.status}`; return; }
      this.status = 'waiting for frames';
      const reader = res.body.getReader();
      let buf = new Uint8Array(0);
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const nb = new Uint8Array(buf.length + value.length);
        nb.set(buf); nb.set(value, buf.length); buf = nb;
        let off = 0;
        while (buf.length - off >= 4) {
          const len = ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
          if (buf.length - off - 4 < len) break;
          this.onJpeg(buf.slice(off + 4, off + 4 + len));
          off += 4 + len;
        }
        buf = buf.slice(off);
      }
      this.status = 'stream ended';
    } catch (e) {
      if (e.name !== 'AbortError') this.status = `error: ${e.message}`;
    }
    if (this.active) setTimeout(() => this.active && !this.abort.signal.aborted && this.start(), 2000);
  }

  stop() { this.abort?.abort(); this.status = 'off'; }

  // Decode off the main thread, resized to the processing width; keep only the latest frame.
  onJpeg(bytes) {
    this.status = 'streaming';
    this._fpsN++;
    const blob = new Blob([bytes], { type: 'image/jpeg' });
    if (this.decoding) { this.pendingBlob = blob; return; }
    this.decode(blob);
  }

  async decode(blob) {
    this.decoding = true;
    try {
      const bmp = await createImageBitmap(blob, { resizeWidth: this.s.width, resizeQuality: 'low' });
      this.bitmap?.close();
      this.bitmap = bmp; this.fresh = true;
    } catch { /* corrupt frame */ }
    this.decoding = false;
    if (this.pendingBlob) { const b = this.pendingBlob; this.pendingBlob = null; this.decode(b); }
  }

  // ---------- audio features ----------
  updateAudio(now) {
    const app = this.app, dt = this._lastT ? Math.min(0.1, (now - this._lastT) / 1000) : 0;
    this._lastT = now;
    // Loudness: RMS of the last ~23 ms, fast attack / ~150 ms release, mapped -50..-6 dBFS -> 0..1.
    const N = 1024, x = app.ring.read(app.cursor() - N, N);
    let s2 = 0;
    for (let i = 0; i < N; i++) s2 += x[i] * x[i];
    const db = 20 * Math.log10(Math.sqrt(s2 / N) + 1e-9);
    const gate = app.state.gateDb;                     // noise gate: map gate..-6 dBFS -> 0..1, below = clean
    const lo = gate != null ? Math.min(gate, -10) : -50;
    const gated = gate != null && db < gate;
    const target = gated ? 0 : clamp01((db - lo) / (-6 - lo));
    this.level = target > this.level ? target : this.level + (target - this.level) * Math.min(1, dt / 0.15);
    // Note onsets from spectral flux (same detector family as Tempo).
    const tl = app.timeline;
    if (!app.state.frozen) {
      for (let c = Math.max(this._sgSeen, tl.sgCount - 8); c < tl.sgCount; c++) {
        const f = tl.flux[c % tl.sgCap], prev = tl.flux[(c - 1 + tl.sgCap) % tl.sgCap];
        if (!gated && f > ONSET_MIN_FLUX && f > prev && now - this._lastOnset > 100) {
          this._lastOnset = now; this.punch = 1;
          if (this.s.seed === 'notes') this.seedVal = (Math.random() * 1e9) | 0;
          this.onsets = (this.onsets || 0) + 1;
        }
      }
      this._sgSeen = tl.sgCount;
    }
    this.punch *= Math.exp(-dt / 0.15);
    const snap = app.snapshot || {};
    this.bright = snap.centroid ? LOG(250, 4000, snap.centroid) : null;
    this.pitch = snap.pitch ? LOG(32.7, 1046.5, snap.pitch.freq) : null;
  }

  // Base slider value (0..1) bent by the audio features.
  paramsFor(id) {
    const f = this.s.follow, out = {};
    const kl = f.loudness / 100, kn = f.notes / 100, kb = f.brightness / 100, kp = f.pitch / 100;
    const energy = Math.min(1.5, this.level + this.punch * kn * 0.8);
    for (const [k, v] of Object.entries(this.s.values[id])) {
      let p = v / 100;
      if (ROLES.intensity[id]?.includes(k)) p = p * ((1 - kl) + kl * energy * 1.6);
      if (ROLES.bright[id]?.includes(k) && this.bright != null) p = p + (this.bright - p) * kb;
      if (ROLES.pitchUp[id]?.includes(k) && this.pitch != null) p = p + (this.pitch - p) * kp;
      if (ROLES.pitchDown[id]?.includes(k) && this.pitch != null) p = p + (1 - this.pitch - p) * kp;
      out[k] = clamp01(p);
    }
    return out;
  }

  // ---------- render ----------
  draw(now) {
    if (now - this._fpsT >= 1000) { this.fps = this._fpsN; this._fpsN = 0; this._fpsT = now; }
    this.updateAudio(now);
    const { ctx } = this;
    if (this.w < 2 || this.h < 2) return;

    if (this.fresh && this.bitmap) {
      this.fresh = false;
      const t0 = performance.now();
      const bmp = this.bitmap, W = bmp.width, H = bmp.height;
      if (this.proc.width !== W || this.proc.height !== H) { this.proc.width = W; this.proc.height = H; }
      this.pctx.drawImage(bmp, 0, 0);
      const img = this.pctx.getImageData(0, 0, W, H);
      let data = img.data;
      if (this.s.seed === 'frame') this.seedVal = (Math.random() * 1e9) | 0;
      FILTERS.forEach((f, n) => {
        if (this.s.on[f.id]) data = f.fn({ width: W, height: H, data }, this.paramsFor(f.id), rng(this.seedVal + n * 7919));
      });
      for (let i = 3; i < data.length; i += 4) data[i] = 255;
      if (this.s.gray) toGray(data, 1.12);
      this.pctx.putImageData(new ImageData(data, W, H), 0, 0);
      this.procMs = this.procMs * 0.8 + (performance.now() - t0) * 0.2;
      this.hasImage = true;
    }

    ctx.fillStyle = '#060708';
    ctx.fillRect(0, 0, this.w, this.h);
    if (this.hasImage) {
      const s = Math.min(this.w / this.proc.width, this.h / this.proc.height);
      const dw = this.proc.width * s, dh = this.proc.height * s;
      ctx.drawImage(this.proc, (this.w - dw) / 2, (this.h - dh) / 2, dw, dh);
    }
    if (this.status !== 'streaming') {
      ctx.fillStyle = 'rgba(13,15,19,.75)'; ctx.fillRect(0, this.h / 2 - 34, this.w, 68);
      ctx.fillStyle = '#d7dde5'; ctx.font = '13px -apple-system, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(`Camera: ${this.status}`, this.w / 2, this.h / 2 - 6);
      ctx.fillStyle = '#7b8592';
      ctx.fillText('Start rpicam-vid on the Pi (see Camera.md, step 6)', this.w / 2, this.h / 2 + 14);
    }
    const bar = (v) => '▮'.repeat(Math.round(v * 5)).padEnd(5, '▯');
    this.metaEl.textContent = `${this.fps} fps · ${this.procMs.toFixed(0)} ms/frame · loud ${bar(this.level)} · notes ${this.onsets || 0}`;
  }

  // ---------- controls ----------
  buildControls() {
    const el = this.controlsEl, s = this.s;
    el.innerHTML = '';
    const row = (cls = 'vis-controls-row') => { const r = document.createElement('div'); r.className = cls; el.appendChild(r); return r; };
    const group = (r, text) => { const g = document.createElement('span'); g.className = 'vis-group'; g.textContent = text; r.appendChild(g); };
    const fader = (r, label, value, min, max, step, fmt, onInput) => {
      const w = document.createElement('label');
      w.className = 'fader';
      w.innerHTML = `<span class="fader-label"><span>${label}</span><b>${fmt(value)}</b></span><input type="range" min="${min}" max="${max}" step="${step}" value="${value}">`;
      const inp = w.querySelector('input'), b = w.querySelector('b');
      inp.addEventListener('input', () => { b.textContent = fmt(+inp.value); onInput(+inp.value); this.onChange?.(); });
      r.appendChild(w);
    };
    const chip = (r, label, on, onClick) => {
      const b = document.createElement('button');
      b.className = 'chip' + (on ? ' on' : ''); b.textContent = label;
      b.addEventListener('click', () => { onClick(); this.onChange?.(); this.buildControls(); });
      r.appendChild(b);
    };
    const select = (r, label, value, options, onSel) => {
      const w = document.createElement('label'); w.className = 'sel';
      w.innerHTML = `${label} <select>${options.map(([v, t]) => `<option value="${v}"${String(v) === String(value) ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
      w.querySelector('select').addEventListener('change', (e) => { onSel(e.target.value); this.onChange?.(); });
      r.appendChild(w);
    };

    const r1 = row();
    group(r1, 'Filters');
    for (const f of FILTERS) chip(r1, f.name, s.on[f.id], () => { s.on[f.id] = !s.on[f.id]; });
    chip(r1, 'Gray', s.gray, () => { s.gray = !s.gray; });
    select(r1, 'Res', s.width, [[480, '480 px'], [640, '640 px'], [820, '820 px']], (v) => { s.width = +v; });
    select(r1, 'New glitch', s.seed, [['notes', 'on each note'], ['frame', 'every frame'], ['fixed', 'never']], (v) => { s.seed = v; });

    const r2 = row();
    group(r2, 'Follow signal');
    const pct = (v) => `${v}%`;
    fader(r2, 'Loudness → amount', s.follow.loudness, 0, 100, 5, pct, (v) => (s.follow.loudness = v));
    fader(r2, 'Notes → punch', s.follow.notes, 0, 100, 5, pct, (v) => (s.follow.notes = v));
    fader(r2, 'Brightness → split', s.follow.brightness, 0, 100, 5, pct, (v) => (s.follow.brightness = v));
    fader(r2, 'Pitch → slices', s.follow.pitch, 0, 100, 5, pct, (v) => (s.follow.pitch = v));

    for (const f of FILTERS) {
      if (!s.on[f.id]) continue;
      const r = row();
      const folded = !!s.collapsed[f.id];
      const head = document.createElement('button');
      head.className = 'vis-group fold';
      head.textContent = `${folded ? '▸' : '▾'} ${f.name} sliders`;
      head.title = folded ? 'Show this filter\'s sliders' : 'Hide this filter\'s sliders';
      head.addEventListener('click', () => { s.collapsed[f.id] = !folded; this.onChange?.(); this.buildControls(); });
      r.appendChild(head);
      if (folded) continue;
      for (const [k, label] of f.params) fader(r, label, s.values[f.id][k], 0, 100, 1, (v) => `${v}`, (v) => (s.values[f.id][k] = v));
    }
    el.classList.toggle('hidden', !s.showControls);
  }

  reset() { this.s = structuredClone({ ...DEFAULT_CAMERA, showControls: this.s.showControls }); this.buildControls(); this.onChange?.(); }
  toggleControls() { this.s.showControls = !this.s.showControls; this.buildControls(); this.onChange?.(); return this.s.showControls; }
}
