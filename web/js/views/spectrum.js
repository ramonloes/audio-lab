import { CanvasView, theme, fmtHz, fmtHzAxis } from './common.js';

const FMIN = 20, FMAX = 20000, DB_MIN = -100, DB_MAX = 0;
const GRID_F = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];

export class SpectrumView extends CanvasView {
  constructor(canvas, app, metaEl) {
    super(canvas, app, { B: 18 });
    this.metaEl = metaEl;
    this.hover = null;
    canvas.addEventListener('pointermove', (e) => {
      const r = canvas.getBoundingClientRect();
      this.hover = { x: e.clientX - r.left, y: e.clientY - r.top };
    });
    canvas.addEventListener('pointerleave', () => { this.hover = null; });
    canvas.style.cursor = 'crosshair';
  }

  xOf(f) { const p = this.plot; return p.x + (Math.log(f / FMIN) / Math.log(FMAX / FMIN)) * p.w; }
  fOf(x) { const p = this.plot; return FMIN * Math.pow(FMAX / FMIN, (x - p.x) / p.w); }
  yOf(db) { const p = this.plot; return p.y + ((DB_MAX - db) / (DB_MAX - DB_MIN)) * p.h; }

  draw() {
    if (!this.begin()) return;
    const { ctx } = this, p = this.plot, app = this.app, snap = app.snapshot;
    // Grid
    ctx.strokeStyle = theme.grid; ctx.lineWidth = 1; ctx.fillStyle = theme.muted;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (const f of GRID_F) {
      const x = Math.round(this.xOf(f)) + 0.5;
      ctx.beginPath(); ctx.moveTo(x, p.y); ctx.lineTo(x, p.y + p.h); ctx.stroke();
      ctx.textAlign = f === FMAX ? 'right' : f === FMIN ? 'left' : 'center';
      ctx.fillText(fmtHzAxis(f), f === FMAX ? x + 4 : f === FMIN ? x - 4 : x, p.y + p.h + 4);
    }
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let db = DB_MIN; db <= DB_MAX; db += 20) {
      const y = Math.round(this.yOf(db)) + 0.5;
      ctx.beginPath(); ctx.moveTo(p.x, y); ctx.lineTo(p.x + p.w, y); ctx.stroke();
      if (db > DB_MIN) ctx.fillText(db + '', p.x - 6, y);
    }
    if (!snap?.spec) return;
    const { db, n } = snap.spec;
    const binHz = app.sampleRate / n;

    ctx.save();
    ctx.beginPath(); ctx.rect(p.x, p.y, p.w, p.h); ctx.clip();

    // Harmonic markers of the detected pitch
    if (snap.pitch) {
      ctx.strokeStyle = theme.gridStrong; ctx.setLineDash([3, 4]);
      ctx.fillStyle = theme.muted; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      for (let h = 1; h * snap.pitch.freq < FMAX && h <= 20; h++) {
        const x = Math.round(this.xOf(h * snap.pitch.freq)) + 0.5;
        if (x < p.x) continue;
        ctx.beginPath(); ctx.moveTo(x, p.y + 12); ctx.lineTo(x, p.y + p.h); ctx.stroke();
        if (h <= 10) ctx.fillText(h + '', x, p.y + 1);
      }
      ctx.setLineDash([]);
    }

    // Curve: max dB per pixel column at high frequencies, straight lines between bins at low ones.
    const pts = [];
    let lastPx = -1;
    for (let k = 1; k < db.length; k++) {
      const f = k * binHz;
      if (f < FMIN * 0.9) continue;
      if (f > FMAX * 1.05) break;
      const x = this.xOf(f), px = Math.floor(x);
      if (px === lastPx) { const last = pts[pts.length - 1]; if (db[k] > last[1]) last[1] = db[k]; }
      else { pts.push([x, db[k]]); lastPx = px; }
    }
    ctx.beginPath();
    pts.forEach(([x, d], i) => { const y = this.yOf(Math.max(DB_MIN - 5, d)); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.strokeStyle = theme.trace; ctx.lineWidth = 1.3; ctx.stroke();
    if (pts.length) {
      ctx.lineTo(pts[pts.length - 1][0], p.y + p.h); ctx.lineTo(pts[0][0], p.y + p.h); ctx.closePath();
      ctx.fillStyle = theme.traceDim; ctx.fill();
    }

    // Peak markers
    ctx.fillStyle = theme.accent; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    snap.peaks.slice(0, 6).forEach((pk, i) => {
      const x = this.xOf(pk.freq), y = this.yOf(pk.db);
      ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
      if (i === 0) ctx.fillText(`${fmtHz(pk.freq)} Hz  ${pk.db.toFixed(1)} dB`, x + 6, y - 2);
    });

    // Hover readout
    if (this.hover && this.hover.x >= p.x && this.hover.x <= p.x + p.w) {
      const f = this.fOf(this.hover.x);
      const k = Math.min(db.length - 1, Math.max(1, Math.round(f / binHz)));
      const x = Math.round(this.hover.x) + 0.5;
      ctx.strokeStyle = theme.muted; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, p.y); ctx.lineTo(x, p.y + p.h); ctx.stroke();
      const label = `${fmtHz(f)} Hz · ${db[k].toFixed(1)} dB`;
      ctx.font = theme.font;
      const tw = ctx.measureText(label).width + 10;
      const lx = Math.min(x + 6, p.x + p.w - tw);
      ctx.fillStyle = 'rgba(13,15,19,.85)'; ctx.fillRect(lx, p.y + 16, tw, 16);
      ctx.fillStyle = theme.text; ctx.textBaseline = 'middle'; ctx.fillText(label, lx + 5, p.y + 24);
    }
    ctx.restore();

    this.metaEl.textContent = `N=${n} · ${(n / app.sampleRate * 1000).toFixed(0)} ms · ${binHz.toFixed(1)} Hz/bin`;
  }
}
