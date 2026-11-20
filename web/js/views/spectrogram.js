import { CanvasView, drawTimeGrid, drawCursor, attachTimeInteractions, fmtHzAxis, theme } from './common.js';
import { SG_HOP, SG_ROWS, SG_FMIN, SG_FMAX, SG_SIZE, SG_DB_MIN } from '../source/timeline.js';

// Inferno-like colormap: dark -> purple -> orange -> yellow.
const STOPS = [[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]];
const LUT = new Uint8ClampedArray(256 * 3);
for (let i = 0; i < 256; i++) {
  const t = (i / 255) * (STOPS.length - 1), j = Math.min(STOPS.length - 2, Math.floor(t)), f = t - j;
  for (let c = 0; c < 3; c++) LUT[i * 3 + c] = STOPS[j][c] + (STOPS[j + 1][c] - STOPS[j][c]) * f;
}

export class SpectrogramView extends CanvasView {
  constructor(canvas, app, metaEl) {
    super(canvas, app);
    this.metaEl = metaEl;
    this.off = document.createElement('canvas');
    this.offCtx = this.off.getContext('2d');
    attachTimeInteractions(this);
  }

  draw() {
    if (!this.begin()) return;
    const { ctx } = this, p = this.plot, app = this.app, tl = app.timeline;
    const range = app.historyRange();
    const span = range.end - range.start;

    // One image column per pixel (or per spectrogram column if fewer).
    const firstCol = Math.floor(range.start / SG_HOP) - 1;
    const lastCol = Math.ceil(range.end / SG_HOP) - 1;
    const nCols = Math.max(1, lastCol - firstCol + 1);
    const W = Math.max(1, Math.min(Math.round(p.w), nCols));
    if (this.off.width !== W || this.off.height !== SG_ROWS) { this.off.width = W; this.off.height = SG_ROWS; this.img = null; }
    if (!this.img) this.img = this.offCtx.createImageData(W, SG_ROWS);
    const d = this.img.data;
    for (let x = 0; x < W; x++) {
      // Column whose window centre is at this pixel's time.
      const t = range.start + ((x + 0.5) / W) * span;
      const c = Math.round((t + SG_SIZE / 2) / SG_HOP) - 1;
      const off = tl.sgColumnOffset(c);
      for (let r = 0; r < SG_ROWS; r++) {
        const v = off >= 0 ? tl.sg[off + r] : 0;
        const i = ((SG_ROWS - 1 - r) * W + x) * 4;
        d[i] = LUT[v * 3]; d[i + 1] = LUT[v * 3 + 1]; d[i + 2] = LUT[v * 3 + 2]; d[i + 3] = 255;
      }
    }
    this.offCtx.putImageData(this.img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.off, p.x, p.y, p.w, p.h);

    drawTimeGrid(this, range);
    ctx.fillStyle = theme.muted; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const y = p.y + p.h - (Math.log(f / SG_FMIN) / Math.log(SG_FMAX / SG_FMIN)) * p.h;
      ctx.fillText(fmtHzAxis(f), p.x - 6, y);
      ctx.fillRect(p.x - 3, Math.round(y), 3, 1);
    }
    drawCursor(this, range);
    this.metaEl.textContent = `N=${SG_SIZE} · hop ${SG_HOP} · ${SG_DB_MIN}…0 dB`;
  }
}
