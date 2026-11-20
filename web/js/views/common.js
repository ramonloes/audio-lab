// Shared canvas plumbing, theme colors, axes and the time-axis interactions
// used by every history view (History, Envelope, Spectrogram).

const css = getComputedStyle(document.documentElement);
const v = (name) => css.getPropertyValue(name).trim();
export const theme = {
  panel: v('--panel'), grid: v('--grid'), gridStrong: v('--grid-strong'), text: v('--text'),
  muted: v('--muted'), trace: v('--trace'), traceDim: v('--trace-dim'), accent: v('--accent'),
  accentDim: v('--accent-dim'),
  font: '10px ui-monospace, "SF Mono", Menlo, monospace',
};

// Same left/right margins everywhere so history views line up vertically.
export const MARGIN = { L: 48, R: 12, T: 8, B: 18 };

export class CanvasView {
  constructor(canvas, app, margin = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.app = app;
    this.margin = { ...MARGIN, ...margin };
    this.w = 0; this.h = 0;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.w = r.width; this.h = r.height;
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  get plot() {
    const m = this.margin;
    return { x: m.L, y: m.T, w: Math.max(1, this.w - m.L - m.R), h: Math.max(1, this.h - m.T - m.B) };
  }

  // Clears the canvas. Returns false when the canvas is hidden (skip drawing).
  begin() {
    if (this.w < 2 || this.h < 2) return false;
    const ctx = this.ctx;
    ctx.fillStyle = theme.panel;
    ctx.fillRect(0, 0, this.w, this.h);
    ctx.font = theme.font;
    return true;
  }
}

export function niceStep(range, maxTicks) {
  const raw = range / Math.max(1, maxTicks);
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

export function fmtHz(f) {
  if (f == null || !isFinite(f)) return '—';
  if (f >= 1000) return (f / 1000).toFixed(f >= 10000 ? 1 : 2) + 'k';
  return f.toFixed(f < 100 ? 1 : 0);
}

// Compact axis label: 20, 500, 1k, 2k, 10k.
export function fmtHzAxis(f) {
  return f >= 1000 ? `${+(f / 1000).toFixed(1)}k` : `${+f.toFixed(0)}`;
}

export function fmtTime(sec, step) {
  const a = Math.abs(sec);
  if (step < 0.001 || (a < 0.1 && step < 0.01)) return (sec * 1000).toFixed(step < 0.0001 ? 2 : step < 0.001 ? 1 : 0) + 'ms';
  const d = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
  return sec.toFixed(d) + 's';
}

// ---------- time axis (history views) ----------
export const sampleToX = (p, s, range) => p.x + ((s - range.start) / (range.end - range.start)) * p.w;
export const xToSample = (p, x, range) => range.start + ((x - p.x) / p.w) * (range.end - range.start);

export function drawTimeGrid(view, range, { labels = true, inside = false } = {}) {
  const { ctx } = view, p = view.plot, app = view.app, sr = app.sampleRate;
  const head = app.ring.written;
  const spanSec = (range.end - range.start) / sr;
  const step = niceStep(spanSec, p.w / 80);
  const t0 = (range.start - head) / sr, t1 = (range.end - head) / sr;
  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1;
  ctx.fillStyle = theme.muted;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let t = Math.ceil(t0 / step) * step; t <= t1 + 1e-9; t += step) {
    const x = Math.round(sampleToX(p, head + t * sr, range)) + 0.5;
    ctx.beginPath(); ctx.moveTo(x, p.y); ctx.lineTo(x, p.y + p.h); ctx.stroke();
    if (labels) {
      const label = Math.abs(t) < step / 2 ? 'now' : fmtTime(t, step);
      ctx.fillText(label, x, inside ? p.y + p.h - 11 : p.y + p.h + 4);
    }
  }
}

// Cursor line plus shaded snapshot window (what Spectrum/Readouts are looking at).
export function drawCursor(view, range) {
  const { ctx } = view, p = view.plot, app = view.app;
  const c = app.cursor();
  const w0 = sampleToX(p, c - app.state.fftSize, range);
  const x = sampleToX(p, c, range);
  ctx.save();
  ctx.beginPath(); ctx.rect(p.x, p.y, p.w, p.h); ctx.clip();
  ctx.fillStyle = theme.accentDim;
  ctx.fillRect(w0, p.y, Math.max(1, x - w0), p.h);
  ctx.strokeStyle = theme.accent;
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(x, p.y); ctx.lineTo(x, p.y + p.h); ctx.stroke();
  ctx.restore();
}

export function attachTimeInteractions(view) {
  const el = view.canvas, app = view.app;
  const sampleAt = (e) => {
    const r = el.getBoundingClientRect();
    return xToSample(view.plot, e.clientX - r.left, app.historyRange());
  };
  el.addEventListener('wheel', (e) => {
    e.preventDefault();
    const range = app.historyRange();
    const span = range.end - range.start;
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey;
    if (horizontal && !e.ctrlKey) {
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      app.panHistory((d / view.plot.w) * span);
    } else {
      const factor = Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0025));
      app.zoomHistory(factor, sampleAt(e));
    }
  }, { passive: false });

  let dragging = false;
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    el.setPointerCapture(e.pointerId);
    app.setCursor(sampleAt(e));
  });
  el.addEventListener('pointermove', (e) => { if (dragging) app.setCursor(sampleAt(e)); });
  el.addEventListener('pointerup', () => { dragging = false; });
  el.addEventListener('pointercancel', () => { dragging = false; });
  el.addEventListener('dblclick', () => app.resetHistory());
  el.style.cursor = 'crosshair';
}
