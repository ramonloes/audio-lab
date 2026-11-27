// "Branch" visuals, migrated from visual_art_test/docs/pluck-scope.html.
// Every detected note grows a seeded root/lightning tree; nearby notes are linked by tendrils ("Web").
// Input: the Bela stream (app.ring) instead of getUserMedia. Kaleidoscope, feedback warp,
// particles and the other patterns were intentionally left out.
import { detectPitch } from '../dsp/analysis.js';

// ---------- constants (from pluck-scope) ----------
const LOG_LOW = Math.log2(32.70);     // C1 — widened from the bass range (E1–G4) for the Mavis
const LOG_HIGH = Math.log2(1046.5);   // C6
const BRANCH_LIFETIME = 16000;        // ms before a tree starts fading on its own
const BRANCH_GROWTH_MS = 2200;        // ms for a tree to fully reveal
const REFRACTORY_MS = 140;            // min gap between detected notes
const ABSOLUTE_MIN_RMS = 0.004;
const FADE_BURST_INTERVAL = 450;      // ms between Fade Burst cull ticks
const AMBIENT_LIFE = 2600;            // faint background trees
const AMBIENT_MAX = 10;
const PLAIN_DECAY = 0.35;             // per-frame trail darkening
const RMS_N = 2048;
const PITCH_N = 4096;
const INK = '238,241,239';
const BG = '#060708';

// Note engine + Web are from pluck-scope. Max Cells / Fade Burst defaults changed (18 / 3x were tuned
// for plucked bass; a sustained synth needs more room). "Follow signal" params are new for the Mavis.
export const DEFAULT_PARAMS = {
  sensitivity: 8, maxCells: 40, fade: 1.2, chaos: 50, multiplier: 1, fadeBurst: 0, web: 45,
  growth: 2,          // sprouts per second while a sound is held (0 = off)
  pitchFollow: 1,     // new tree when pitch moves by this many semitones (0 = off)
  timbreFollow: 15,   // new tree when brightness changes by this % (0 = off)
  heightFollow: 70,   // how much brightness sets the vertical position (0 = random, as in pluck-scope)
  sizeFollow: 60,     // how much brightness scales tree size (0 = fixed size)
};
export const PARAMS_VERSION = 3;
const BRIGHT_LO = Math.log2(250), BRIGHT_HI = Math.log2(4000); // brightness range mapped to bottom..top
const SOUNDING_RMS = 0.008;       // below this, the input counts as silent
const FOLLOW_GAP_MS = 120;        // min gap for pitch/timbre/growth spawns

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sensitivityToMultiplier = (v) => 3.4 - (v - 1) * (2.35 / 9);

function seededRandom(seed) {
  let state = Math.floor(Math.abs(seed) * 10000) % 233280 || 1;
  return () => { state = (state * 9301 + 49297) % 233280; return state / 233280; };
}

function growBranch(x, y, angle, length, depth, weight, branches, rand) {
  const segs = [[x, y]];
  const steps = 5 + Math.floor(rand() * 4);
  const stepLen = length / steps;
  let cur = angle;
  for (let s = 0; s < steps; s++) {
    cur += (rand() - 0.5) * 0.9;
    x += Math.cos(cur) * stepLen;
    y += Math.sin(cur) * stepLen;
    segs.push([x, y]);
    if (depth < 3 && rand() < 0.35) growBranch(x, y, cur + (rand() - 0.5) * 1.6, length * 0.6, depth + 1, weight * 0.6, branches, rand);
  }
  branches.push({ points: segs, weight });
}

function generateBranches(seed, weight, scale = 1) {
  const rand = seededRandom(seed);
  const branches = [];
  growBranch(0, 0, rand() * Math.PI * 2, (60 + weight * 140) * scale, 0, 1, branches, rand);
  return branches;
}

export class BranchVisuals {
  constructor(canvas, app, { onNote } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.app = app;
    this.onNote = onNote;
    this.params = { ...DEFAULT_PARAMS };
    this.scene = document.createElement('canvas');
    this.sceneCtx = this.scene.getContext('2d');
    this.W = 0; this.H = 0;
    this.points = [];
    this.ambient = [];
    this.idCounter = 0;
    this.nextAmbientAt = 0;
    this.nextCullAt = 0;
    this.lastOnsetAt = 0;
    this.noiseFloor = ABSOLUTE_MIN_RMS;
    this.prevRms = 0;
    this.frame = 0;
    this.lastHead = -1;
    this._rmsBuf = new Float32Array(RMS_N);
    this._pitchBuf = new Float32Array(PITCH_N);
    this.nextGrowthAt = 0;
    this.lastSpawnFreq = null;
    this.timbreRef = null; // brightness at the last timbre/onset tree (NOT reset by growth sprouts)
    this.spawnTimes = [];
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.W = Math.max(1, r.width); this.H = Math.max(1, r.height);
    for (const c of [this.canvas, this.scene]) { c.width = Math.round(this.W * dpr); c.height = Math.round(this.H * dpr); }
    for (const c of [this.ctx, this.sceneCtx]) c.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.sceneCtx.fillStyle = BG;
    this.sceneCtx.fillRect(0, 0, this.W, this.H);
  }

  setParams(p) { Object.assign(this.params, p); }

  // ---------- note engine ----------
  markDying(p, now) { p.dying = true; p.dieStart = now; }

  // Brightness (spectral centroid) -> tree size: closed filter = small trees, open = big ones.
  sizeScale() {
    const c = this.app.snapshot?.centroid;
    const k = this.params.sizeFollow / 100;
    if (!c || k <= 0) return 1;
    return Math.max(0.4, Math.min(2.2, 1 + k * 0.45 * Math.log2(c / 1000)));
  }

  spawnOne(freq, vel, now) {
    const chaos = this.params.chaos / 100;
    const pitchX = clamp((Math.log2(freq) - LOG_LOW) / (LOG_HIGH - LOG_LOW), 0, 1);
    const xN = clamp(pitchX * (1 - chaos) + Math.random() * chaos, 0, 1);
    let yN = clamp(0.5 + (Math.random() - 0.5) * (0.12 + chaos * 0.76), 0.04, 0.96);
    const c = this.app.snapshot?.centroid, k = this.params.heightFollow / 100;
    if (c && k > 0) {
      // Brighter (filter open) = higher up. Chaos still scatters it a little.
      const brightY = 1 - clamp((Math.log2(c) - BRIGHT_LO) / (BRIGHT_HI - BRIGHT_LO), 0, 1);
      const jitter = (Math.random() - 0.5) * chaos * 0.25;
      yN = clamp(yN * (1 - k) + (brightY + jitter) * k, 0.04, 0.96);
    }
    const weight = clamp(vel + (Math.random() - 0.5) * chaos * 0.3, 0.15, 1);
    const id = this.idCounter++;
    this.points.push({ id, xN, yN, weight, born: now, dying: false, dieStart: 0, branches: generateBranches(id * 1.37 + 1, weight, this.sizeScale()) });
    const alive = this.points.filter((p) => !p.dying);
    if (alive.length > this.params.maxCells) {
      let oldest = null;
      for (const p of alive) if (!oldest || p.born < oldest.born) oldest = p;
      if (oldest) this.markDying(oldest, now);
    }
  }

  spawnNote(freq, vel, now, reason = 'onset', count = Math.max(1, Math.round(this.params.multiplier))) {
    for (let i = 0; i < count; i++) this.spawnOne(freq, vel, now);
    this.lastOnsetAt = now;
    this.lastSpawnFreq = freq;
    if (reason === 'onset' || reason === 'timbre' || this.timbreRef == null) this.timbreRef = this.app.snapshot?.centroid ?? this.timbreRef;
    this.spawnTimes.push(now);
    this.onNote?.(freq, vel, reason);
  }

  get spawnRate() {
    const now = performance.now();
    this.spawnTimes = this.spawnTimes.filter((t) => now - t < 5000);
    return this.spawnTimes.length / 5;
  }

  // Sustained sounds rarely produce new amplitude onsets, so also follow the signal:
  // pitch moves, timbre (brightness) changes, and steady growth while a sound is held.
  follow(now, rms) {
    if (rms < SOUNDING_RMS || now - this.lastOnsetAt < FOLLOW_GAP_MS) return;
    const snap = this.app.snapshot || {};
    const freq = snap.pitch?.freq ?? this.lastSpawnFreq;
    if (!freq) return;
    const vel = clamp(rms * 2.5, 0.15, 1);
    const p = this.params;

    if (p.pitchFollow > 0 && snap.pitch && this.lastSpawnFreq &&
        Math.abs(12 * Math.log2(snap.pitch.freq / this.lastSpawnFreq)) >= p.pitchFollow) {
      return this.spawnNote(snap.pitch.freq, vel, now, 'pitch');
    }
    if (p.timbreFollow > 0 && snap.centroid && this.timbreRef &&
        Math.abs(Math.log2(snap.centroid / this.timbreRef)) >= Math.log2(1 + p.timbreFollow / 100)) {
      return this.spawnNote(freq, vel, now, 'timbre', 1);
    }
    if (p.growth > 0 && now >= this.nextGrowthAt) {
      this.nextGrowthAt = now + (1000 / p.growth) * (0.6 + Math.random() * 0.8);
      this.spawnNote(freq, vel * 0.8, now, 'sustain', 1);
    }
  }

  // Onset = RMS rising through an adaptive threshold (noise floor × sensitivity), as in pluck-scope.
  analyze(now) {
    const ring = this.app.ring, head = ring.written;
    if (head === this.lastHead) return; // frozen or no new data
    this.lastHead = head;
    ring.read(head - RMS_N, RMS_N, this._rmsBuf);
    let s2 = 0;
    for (let i = 0; i < RMS_N; i++) s2 += this._rmsBuf[i] * this._rmsBuf[i];
    const rms = Math.sqrt(s2 / RMS_N);
    this.noiseFloor = this.noiseFloor * 0.985 + rms * 0.015;
    const threshold = Math.max(this.noiseFloor * sensitivityToMultiplier(this.params.sensitivity), ABSOLUTE_MIN_RMS);
    const rising = rms > threshold && this.prevRms <= threshold;
    this.lastRms = rms; this.lastThreshold = threshold;
    if (rms < (this.app.gateRms?.() || 0)) { this.prevRms = rms; return; } // noise gate: idle input spawns nothing
    if (rising && now - this.lastOnsetAt > REFRACTORY_MS) {
      ring.read(head - PITCH_N, PITCH_N, this._pitchBuf);
      const pitch = detectPitch(this._pitchBuf, this.app.sampleRate);
      if (pitch && pitch.freq > 20 && pitch.freq < 2000) {
        this.spawnNote(pitch.freq, clamp((rms - this.noiseFloor) / (threshold * 2), 0.15, 1), now);
      }
    }
    this.follow(now, rms);
    this.prevRms = rms;
  }

  updateLifecycle(now) {
    const fadeMs = this.params.fade * 1000;
    for (const p of this.points) if (!p.dying && now - p.born > BRANCH_LIFETIME) this.markDying(p, now);
    this.points = this.points.filter((p) => !(p.dying && now - p.dieStart > fadeMs));

    // Fade Burst: periodically cull a random batch so big Multiplier bursts clear out.
    if (this.params.fadeBurst > 0 && now >= this.nextCullAt) {
      this.nextCullAt = now + FADE_BURST_INTERVAL;
      const alive = this.points.filter((p) => !p.dying);
      for (let i = 0, n = Math.min(this.params.fadeBurst, alive.length); i < n; i++) {
        const idx = Math.floor(Math.random() * alive.length);
        this.markDying(alive[idx], now);
        alive.splice(idx, 1);
      }
    }

    this.ambient = this.ambient.filter((w) => now - w.born < AMBIENT_LIFE);
    if (now >= this.nextAmbientAt && this.ambient.length < AMBIENT_MAX) {
      const seed = Math.random() * 20, weight = 0.15 + Math.random() * 0.35;
      this.ambient.push({ xN: Math.random(), yN: Math.random(), born: now, weight, branches: generateBranches(seed * 997 + 3, weight) });
      this.nextAmbientAt = now + 900 + Math.random() * 2200;
    }
  }

  alphaOf(p, now) {
    let a = 1 - 0.45 * Math.min((now - p.born) / 600, 1);
    if (p.dying) a *= 1 - Math.min((now - p.dieStart) / (this.params.fade * 1000), 1);
    return a;
  }

  // ---------- drawing ----------
  drawBranchSet(ctx, branches, cx, cy, alpha, growth) {
    for (const br of branches) {
      const visible = Math.max(1, Math.floor((br.points.length - 1) * growth));
      ctx.beginPath();
      for (let i = 0; i <= visible && i < br.points.length; i++) {
        const [x, y] = br.points[i];
        i === 0 ? ctx.moveTo(cx + x, cy + y) : ctx.lineTo(cx + x, cy + y);
      }
      ctx.strokeStyle = `rgba(${INK},${(alpha * br.weight).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.5, 1.6 * br.weight);
      ctx.stroke();
    }
  }

  drawBranches(ctx, now) {
    const { W, H } = this;
    for (const p of this.points) {
      const a = this.alphaOf(p, now);
      if (a <= 0.01) continue;
      this.drawBranchSet(ctx, p.branches, p.xN * W, p.yN * H, a, Math.min((now - p.born) / BRANCH_GROWTH_MS, 1));
    }
    for (const w of this.ambient) {
      const t = (now - w.born) / AMBIENT_LIFE;
      const a = Math.min(Math.min(t / 0.15, 1), 1 - Math.max((t - 0.5) / 0.5, 0)) * 0.4 * w.weight;
      if (a > 0.01) this.drawBranchSet(ctx, w.branches, w.xN * W, w.yN * H, a, Math.min(t * 2, 1));
    }
  }

  // Web: nearby notes linked by a per-pair stable, jittered tendril.
  drawConnections(ctx, now) {
    const maxDist = (this.params.web / 100) * 340;
    if (maxDist <= 0) return;
    const { W, H } = this;
    const alive = this.points.filter((p) => this.alphaOf(p, now) > 0.02);
    for (let i = 0; i < alive.length; i++) {
      for (let j = i + 1; j < alive.length; j++) {
        const p1 = alive[i], p2 = alive[j];
        const x1 = p1.xN * W, y1 = p1.yN * H, x2 = p2.xN * W, y2 = p2.yN * H;
        const dist = Math.hypot(x2 - x1, y2 - y1);
        if (dist > maxDist || dist < 1) continue;
        const a = Math.min(this.alphaOf(p1, now), this.alphaOf(p2, now)) * (1 - dist / maxDist) * 0.8;
        if (a <= 0.02) continue;
        const rand = seededRandom(p1.id * 7919 + p2.id * 104729 + 1);
        const nl = dist || 1, nx = -(y2 - y1) / nl, ny = (x2 - x1) / nl;
        const jitter = (rand() - 0.5) * dist * 0.35;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.quadraticCurveTo((x1 + x2) / 2 + nx * jitter, (y1 + y2) / 2 + ny * jitter, x2, y2);
        ctx.strokeStyle = `rgba(${INK},${a.toFixed(3)})`;
        ctx.lineWidth = 0.5 + Math.min(p1.weight, p2.weight) * 0.9;
        ctx.stroke();
      }
    }
  }

  drawGrid(ctx) {
    const step = 46, { W, H } = this;
    ctx.strokeStyle = `rgba(${INK},0.035)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = step; x < W; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    for (let y = step; y < H; y += step) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.stroke();
  }

  draw(now) {
    if (this.W < 2 || this.H < 2) return;
    if (++this.frame % 2 === 0) this.analyze(now);
    this.updateLifecycle(now);

    const s = this.sceneCtx, { W, H } = this;
    s.fillStyle = `rgba(6,7,8,${PLAIN_DECAY})`; // trails
    s.fillRect(0, 0, W, H);
    this.drawBranches(s, now);
    this.drawConnections(s, now);

    const ctx = this.ctx;
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(this.scene, 0, 0, this.scene.width, this.scene.height, 0, 0, W, H);
    this.drawGrid(ctx);
  }

  get aliveCount() { return this.points.filter((p) => !p.dying).length; }
}
