import { CanvasView, theme, drawTimeGrid, drawCursor, attachTimeInteractions } from './common.js';

const DB_MIN = -60;

// Loudness over time: peak (line) and RMS (fill) per 10 ms block, in dBFS.
export class EnvelopeView extends CanvasView {
  constructor(canvas, app, metaEl) {
    super(canvas, app);
    this.metaEl = metaEl;
    attachTimeInteractions(this);
  }

  draw() {
    if (!this.begin()) return;
    const { ctx } = this, p = this.plot, app = this.app, tl = app.timeline;
    const range = app.historyRange();
    drawTimeGrid(this, range);
    const yOf = (lin) => {
      const db = 20 * Math.log10(lin + 1e-9);
      return p.y + (-Math.min(0, Math.max(DB_MIN, db)) / -DB_MIN) * p.h;
    };
    ctx.strokeStyle = theme.grid; ctx.fillStyle = theme.muted; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let db = 0; db >= DB_MIN; db -= 12) {
      const y = Math.round(p.y + (-db / -DB_MIN) * p.h) + 0.5;
      ctx.beginPath(); ctx.moveTo(p.x, y); ctx.lineTo(p.x + p.w, y); ctx.stroke();
      if (db > DB_MIN) ctx.fillText(db + '', p.x - 6, y);
    }

    const hop = tl.envHop;
    const span = range.end - range.start;
    const peakPts = [], rmsPts = [];
    for (let px = 0; px < p.w; px++) {
      const a = range.start + (px / p.w) * span, b = range.start + ((px + 1) / p.w) * span;
      const k0 = Math.floor(a / hop), k1 = Math.max(k0, Math.floor(b / hop) - 1);
      let pk = -1, rm = -1;
      for (let k = k0; k <= k1; k++) {
        const blk = tl.envBlock(k);
        if (!blk) continue;
        if (blk[0] > pk) pk = blk[0];
        if (blk[1] > rm) rm = blk[1];
      }
      if (pk < 0) continue;
      peakPts.push([p.x + px + 0.5, yOf(pk)]);
      rmsPts.push([p.x + px + 0.5, yOf(rm)]);
    }
    if (rmsPts.length) {
      ctx.beginPath();
      ctx.moveTo(rmsPts[0][0], p.y + p.h);
      for (const [x, y] of rmsPts) ctx.lineTo(x, y);
      ctx.lineTo(rmsPts[rmsPts.length - 1][0], p.y + p.h);
      ctx.closePath();
      ctx.fillStyle = 'rgba(94, 234, 212, 0.28)'; ctx.fill();
      ctx.beginPath();
      peakPts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.strokeStyle = theme.trace; ctx.lineWidth = 1.3; ctx.stroke();
    }
    drawCursor(this, range);
    this.metaEl.textContent = 'dBFS · 10 ms blocks';
  }
}
