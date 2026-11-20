import { CanvasView, theme, niceStep, fmtTime } from './common.js';

// Classic triggered scope view: a few cycles ending at the cursor, held still by a rising-edge trigger.
const DEFAULT_MS = 20;
const PRE = 0.1; // trigger point sits 10% from the left edge

export class WaveformView extends CanvasView {
  constructor(canvas, app, metaEl) {
    super(canvas, app);
    this.metaEl = metaEl;
    this.timebaseMs = DEFAULT_MS;
    this.gain = 1;
    this.triggerLevel = 0;
    this.triggered = false;
    this._buf = new Float32Array(0);

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const f = Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0025));
      if (e.altKey) this.gain = clamp(this.gain / f, 0.25, 64);
      else this.timebaseMs = clamp(this.timebaseMs * f, 0.5, 500);
    }, { passive: false });

    let drag = false;
    const setLevel = (e) => {
      const r = canvas.getBoundingClientRect();
      const p = this.plot;
      const y = e.clientY - r.top;
      this.triggerLevel = clamp(((p.y + p.h / 2 - y) / (p.h / 2)) / this.gain, -1, 1);
    };
    canvas.addEventListener('pointerdown', (e) => { drag = true; canvas.setPointerCapture(e.pointerId); setLevel(e); });
    canvas.addEventListener('pointermove', (e) => { if (drag) setLevel(e); });
    canvas.addEventListener('pointerup', () => { drag = false; });
    canvas.addEventListener('dblclick', () => { this.timebaseMs = DEFAULT_MS; this.gain = 1; this.triggerLevel = 0; });
    canvas.style.cursor = 'ns-resize';
  }

  settings() {
    return { timebaseMs: +this.timebaseMs.toFixed(2), verticalGain: +this.gain.toFixed(2), triggerLevel: +this.triggerLevel.toFixed(3), triggered: this.triggered };
  }

  // Find the latest rising crossing of the trigger level (with hysteresis) whose window fits before the cursor.
  findTrigger(span) {
    const app = this.app, sr = app.sampleRate;
    const cursor = app.cursor();
    const pre = Math.round(span * PRE);
    const tMax = cursor - span + pre;
    const search = Math.max(span, Math.round(sr * 0.06));
    const start = Math.max(app.ring.oldest, tMax - search);
    const len = tMax - start + 1;
    if (len < 4) return null;
    if (this._buf.length < len) this._buf = new Float32Array(len * 2);
    const x = this._buf;
    app.ring.read(start, len, x);
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < len; i++) { if (x[i] < mn) mn = x[i]; if (x[i] > mx) mx = x[i]; }
    const lvl = this.triggerLevel;
    if (!(mn < lvl && mx > lvl)) return null;
    const hyst = Math.max(0.002, 0.05 * (mx - mn));
    let armed = false, found = -1;
    for (let i = 1; i < len; i++) {
      if (x[i] < lvl - hyst) armed = true;
      else if (armed && x[i] >= lvl && x[i - 1] < lvl) { found = i; armed = false; }
    }
    if (found < 0) return null;
    const frac = (lvl - x[found - 1]) / (x[found] - x[found - 1] || 1); // sub-sample position
    return start + found - 1 + frac;
  }

  draw() {
    if (!this.begin()) return;
    const { ctx } = this, p = this.plot, app = this.app, sr = app.sampleRate;
    const span = Math.max(8, Math.round((this.timebaseMs / 1000) * sr));
    const trig = this.findTrigger(span);
    this.triggered = trig !== null;
    // Window start (fractional) in absolute samples.
    const t0 = this.triggered ? trig - span * PRE : app.cursor() - span;

    // Grid
    ctx.strokeStyle = theme.grid; ctx.lineWidth = 1;
    ctx.fillStyle = theme.muted; ctx.textBaseline = 'top'; ctx.textAlign = 'center';
    const stepS = niceStep(span / sr, p.w / 90);
    for (let t = 0; t <= span / sr + 1e-9; t += stepS) {
      const x = Math.round(p.x + (t / (span / sr)) * p.w) + 0.5;
      ctx.beginPath(); ctx.moveTo(x, p.y); ctx.lineTo(x, p.y + p.h); ctx.stroke();
      ctx.fillText(fmtTime(t, stepS), x, p.y + p.h + 4);
    }
    const mid = p.y + p.h / 2, half = p.h / 2;
    const yOf = (val) => mid - val * this.gain * half;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    const ampStep = niceStep(1 / this.gain, 4);
    for (let a = -Math.floor(1 / this.gain / ampStep) * ampStep; a <= 1 / this.gain + 1e-9; a += ampStep) {
      const y = Math.round(yOf(a)) + 0.5;
      ctx.strokeStyle = Math.abs(a) < 1e-9 ? theme.gridStrong : theme.grid;
      ctx.beginPath(); ctx.moveTo(p.x, y); ctx.lineTo(p.x + p.w, y); ctx.stroke();
      if (y < p.y + p.h - 6) ctx.fillText(a.toFixed(ampStep < 0.1 ? 2 : 1), p.x - 6, y);
    }

    // Trace
    ctx.save();
    ctx.beginPath(); ctx.rect(p.x, p.y, p.w, p.h); ctx.clip();
    ctx.strokeStyle = theme.trace; ctx.lineWidth = 1.5; ctx.lineJoin = 'round';
    ctx.beginPath();
    const ring = app.ring;
    const perPx = span / p.w;
    if (perPx > 2) {
      for (let px = 0; px < p.w; px++) {
        const a = Math.floor(t0 + px * perPx), b = Math.floor(t0 + (px + 1) * perPx);
        const mm = ring.minMax(a, Math.max(a + 1, b));
        if (!mm) continue;
        ctx.moveTo(p.x + px + 0.5, yOf(mm[1]));
        ctx.lineTo(p.x + px + 0.5, yOf(mm[0]) + 0.5);
      }
    } else {
      const i0 = Math.floor(t0), i1 = Math.ceil(t0 + span) + 1;
      for (let i = i0; i <= i1; i++) {
        const x = p.x + ((i - t0) / span) * p.w;
        const y = yOf(ring.get(i));
        i === i0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
    }
    ctx.stroke();

    // Trigger level + position
    const ty = Math.round(yOf(this.triggerLevel)) + 0.5;
    ctx.strokeStyle = theme.accent; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(p.x, ty); ctx.lineTo(p.x + p.w, ty); ctx.stroke();
    ctx.setLineDash([]);
    if (this.triggered) {
      const tx = p.x + p.w * PRE;
      ctx.fillStyle = theme.accent;
      ctx.beginPath(); ctx.moveTo(tx - 5, p.y); ctx.lineTo(tx + 5, p.y); ctx.lineTo(tx, p.y + 7); ctx.fill();
    }
    ctx.restore();

    this.metaEl.textContent = `${this.timebaseMs.toFixed(this.timebaseMs < 10 ? 1 : 0)} ms · ×${this.gain.toFixed(this.gain < 10 ? 2 : 0)} · trig ${this.triggerLevel.toFixed(2)} · ${this.triggered ? "trig'd" : 'auto'}`;
  }
}

function clamp(x, a, b) { return Math.min(b, Math.max(a, x)); }
