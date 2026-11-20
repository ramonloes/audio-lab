import { CanvasView, theme, drawTimeGrid, drawCursor, attachTimeInteractions, fmtTime } from './common.js';

// The whole buffer as min/max per pixel column; raw samples when zoomed in.
export class HistoryView extends CanvasView {
  constructor(canvas, app, metaEl) {
    super(canvas, app, { T: 4, B: 4 });
    this.metaEl = metaEl;
    attachTimeInteractions(this);
  }

  draw() {
    if (!this.begin()) return;
    const { ctx } = this, p = this.plot, app = this.app, ring = app.ring;
    const range = app.historyRange();
    const compact = this.h < 120;
    drawTimeGrid(this, range, { inside: true });

    const mid = p.y + p.h / 2, half = p.h / 2 - 1;
    ctx.strokeStyle = theme.gridStrong;
    ctx.beginPath(); ctx.moveTo(p.x, Math.round(mid) + 0.5); ctx.lineTo(p.x + p.w, Math.round(mid) + 0.5); ctx.stroke();
    if (!compact) {
      ctx.fillStyle = theme.muted; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      for (const a of [1, 0.5, -0.5, -1]) ctx.fillText(a.toFixed(1), p.x - 6, mid - a * half);
    }

    const span = range.end - range.start;
    const perPx = span / p.w;
    ctx.save();
    ctx.beginPath(); ctx.rect(p.x, p.y, p.w, p.h); ctx.clip();
    ctx.strokeStyle = theme.trace; ctx.lineWidth = perPx > 2 ? 1 : 1.4;
    ctx.beginPath();
    if (perPx > 2) {
      for (let px = 0; px < p.w; px++) {
        const a = Math.floor(range.start + px * perPx), b = Math.floor(range.start + (px + 1) * perPx);
        const mm = ring.minMax(a, Math.max(a + 1, b));
        if (!mm) continue;
        ctx.moveTo(p.x + px + 0.5, mid - mm[1] * half);
        ctx.lineTo(p.x + px + 0.5, mid - mm[0] * half + 0.5);
      }
    } else {
      let first = true;
      for (let i = Math.floor(range.start); i <= Math.ceil(range.end); i++) {
        if (i < ring.oldest || i >= ring.written) continue;
        const x = p.x + ((i - range.start) / span) * p.w, y = mid - ring.get(i) * half;
        first ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
        first = false;
      }
    }
    ctx.stroke();
    ctx.restore();
    drawCursor(this, range);

    const spanSec = span / app.sampleRate;
    this.metaEl.textContent = `showing ${fmtTime(spanSec, spanSec / 10)}`;
  }
}
