import { RingBuffer } from './source/ringbuffer.js';
import { Timeline } from './source/timeline.js';
import { BelaStream } from './source/bela.js';
import { spectrum } from './dsp/fft.js';
import { detectPitch, noteFromFreq, levels, centroid, findPeaks } from './dsp/analysis.js';
import { WaveformView } from './views/waveform.js';
import { SpectrumView } from './views/spectrum.js';
import { HistoryView } from './views/history.js';
import { EnvelopeView } from './views/envelope.js';
import { SpectrogramView } from './views/spectrogram.js';
import { fmtHz } from './views/common.js';
import { Chat } from './chat.js';
import { CameraView } from './camera/view.js';
import { Recorder } from './camera/recorder.js';
import { HumFilter } from './dsp/hum.js';
import { estimateTempo } from './dsp/tempo.js';
import { SG_HOP } from './source/timeline.js';
import { BranchVisuals, DEFAULT_PARAMS, PARAMS_VERSION } from './visuals/branch.js';

const CAPACITY_SECONDS = 10;   // ring buffer size (max history setting)
const PITCH_N = 4096;          // pitch detection window, independent of the FFT setting
const READOUT_MS = 100;        // readout refresh rate (numbers are unreadable at 60 fps)
const SILENCE_DB = -70;        // below this RMS, pitch/brightness are not shown
const TEMPO_SECONDS = 8;       // tempo looks at the last 8 s of note onsets
const TEMPO_MS = 500;          // tempo refresh rate
const IN_TUNE_CENTS = 5;       // needle turns green within ±5 cents
const DEFAULT_VISIBLE = { camera: false, visuals: false, waveform: true, spectrum: true, envelope: false, spectrogram: false, history: true, readouts: true, chat: true };
const $ = (id) => document.getElementById(id);
const SCOPE_VIEWS = ['camera', 'visuals', 'waveform', 'spectrum', 'envelope', 'spectrogram', 'history'];
const VIS_CONTROLS = [
  { group: 'Note engine' },
  { key: 'sensitivity', label: 'Sensitivity', min: 1, max: 10, step: 1, fmt: (v) => `${v}` },
  { key: 'maxCells', label: 'Max Trees', min: 6, max: 200, step: 1, fmt: (v) => `${v}` },
  { key: 'fade', label: 'Fade', min: 0.3, max: 3, step: 0.1, fmt: (v) => `${(+v).toFixed(1)}s` },
  { key: 'chaos', label: 'Chaos', min: 0, max: 100, step: 5, fmt: (v) => `${v}%` },
  { key: 'multiplier', label: 'Multiplier', min: 1, max: 20, step: 1, fmt: (v) => `${v}x` },
  { key: 'fadeBurst', label: 'Fade Burst', min: 0, max: 20, step: 1, fmt: (v) => `${v}x` },
  { group: 'Follow signal' },
  { key: 'growth', label: 'Growth', min: 0, max: 10, step: 0.5, fmt: (v) => `${v}/s` },
  { key: 'pitchFollow', label: 'Pitch trigger', min: 0, max: 12, step: 0.5, fmt: (v) => (+v ? `${v} st` : 'off') },
  { key: 'timbreFollow', label: 'Timbre trigger', min: 0, max: 100, step: 5, fmt: (v) => (+v ? `${v}%` : 'off') },
  { key: 'heightFollow', label: 'Height ← brightness', min: 0, max: 100, step: 5, fmt: (v) => `${v}%` },
  { key: 'sizeFollow', label: 'Size ← brightness', min: 0, max: 100, step: 5, fmt: (v) => `${v}%` },
  { group: 'Branch' },
  { key: 'web', label: 'Web', min: 0, max: 100, step: 5, fmt: (v) => `${v}%` },
];

class App {
  constructor() {
    const saved = JSON.parse(localStorage.getItem('scope.settings') || '{}');
    this.state = {
      frozen: false,
      cursorPos: 0,
      fftSize: saved.fftSize || 4096,
      historySeconds: saved.historySeconds || 5,
      hist: { span: null, back: 0 },
      visible: { ...DEFAULT_VISIBLE, ...(saved.visible || {}), ...(saved.visuals ? { visuals: true } : {}) },
      historyExpanded: !!saved.historyExpanded,
      visKnobs: saved.visKnobs !== false,
      camera: saved.camera || null,
      hum: !!saved.hum,
      gateDb: typeof saved.gateDb === 'number' ? saved.gateDb : null, // null = gate off
      visParams: { ...DEFAULT_PARAMS, ...(saved.visVersion === PARAMS_VERSION ? saved.visParams : {}) },
    };
    this.sampleRate = 44100;
    this.makeBuffers();
    this.snapshot = null;
    this._lastReadout = 0;
    this._lastKey = '';
    this._win = new Float32Array(this.state.fftSize);
    this._pitchWin = new Float32Array(PITCH_N);
    this._specOut = {};

    this.views = {
      waveform: new WaveformView($('cv-waveform'), this, $('meta-waveform')),
      spectrum: new SpectrumView($('cv-spectrum'), this, $('meta-spectrum')),
      envelope: new EnvelopeView($('cv-envelope'), this, $('meta-envelope')),
      spectrogram: new SpectrogramView($('cv-spectrogram'), this, $('meta-spectrogram')),
      history: new HistoryView($('cv-history'), this, $('meta-history')),
    };
    this.visuals = new BranchVisuals($('cv-visuals'), this, {
      onNote: (f, vel, reason) => { this._lastNote = { f, reason }; },
    });
    this.visuals.setParams(this.state.visParams);
    this.buildVisualControls();
    this.camera = new CameraView($('cv-camera'), this, {
      metaEl: $('meta-camera'), controlsEl: $('cam-controls'), settings: this.state.camera, onChange: () => this.save(),
    });
    this.recorder = new Recorder({
      canvas: this.camera.proc, getSampleRate: () => this.sampleRate,
      onState: (on, sec) => {
        const b = $('btn-camera-rec');
        b.classList.toggle('rec', on);
        b.textContent = on ? `■ Stop ${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}` : '● Rec';
      },
    });
    this.chat = new Chat(this);
    this.bindUi();
    this.applyVisibility();
    this.connect();
    requestAnimationFrame(() => this.loop());
  }

  makeBuffers() {
    this.ring = new RingBuffer(Math.round(this.sampleRate * CAPACITY_SECONDS));
    this.timeline = new Timeline(this.ring, this.sampleRate);
    this.hum = new HumFilter(this.sampleRate);
  }

  save() {
    const { fftSize, historySeconds, visible, historyExpanded, visParams, visKnobs, hum, gateDb } = this.state;
    const camera = this.camera?.s;
    localStorage.setItem('scope.settings', JSON.stringify({ fftSize, historySeconds, visible, historyExpanded, visParams, visKnobs, visVersion: PARAMS_VERSION, camera, hum, gateDb }));
  }

  // ---------- data ----------
  connect() {
    const params = new URLSearchParams(location.search);
    const host = params.get('bela') || localStorage.getItem('scope.belaHost') || '192.168.7.2';
    this.host = host;
    this.stream?.stop();
    this.stream = new BelaStream({
      host,
      onFormat: ({ sampleRate }) => {
        if (sampleRate && Math.abs(sampleRate - this.sampleRate) > 1) {
          this.sampleRate = sampleRate;
          this.makeBuffers();
        }
        this.setStatus('connected');
      },
      onSamples: (s) => {
        this.recorder?.addAudio(s); // records even while the view is frozen
        if (this.state.frozen) return; // freeze = stop capturing
        if (this.state.hum) s = this.hum.process(s); // views/analysis see the cleaned signal; Rec keeps raw
        this.ring.push(s);
        this.timeline.push(s);
      },
      onStatus: (st) => this.setStatus(st),
    });
    this.stream.start();
  }

  // Idle level of the last second (95th percentile of 23 ms RMS blocks, so a stray click doesn't count) + 4 dB.
  learnGate() {
    const B = 1024, n = Math.floor(this.sampleRate / B), head = this.ring.written, x = new Float32Array(B), dbs = [];
    for (let b = 0; b < n; b++) {
      this.ring.read(head - (b + 1) * B, B, x);
      let s2 = 0;
      for (let i = 0; i < B; i++) s2 += x[i] * x[i];
      dbs.push(20 * Math.log10(Math.sqrt(s2 / B) + 1e-9));
    }
    dbs.sort((a, b) => a - b);
    return Math.min(-6, dbs[Math.floor(dbs.length * 0.95)] + 4);
  }

  // Gate as linear RMS (0 when off). Visuals and Camera ignore anything below it.
  gateRms() { return this.state.gateDb == null ? 0 : 10 ** (this.state.gateDb / 20); }

  setStatus(st) {
    const el = $('conn');
    el.classList.toggle('ok', st === 'connected');
    $('conn-text').textContent = st === 'connected'
      ? `${this.host} · ${(this.sampleRate / 1000).toFixed(1)} kHz`
      : st === 'connecting' ? `connecting to ${this.host}…` : `${this.host} offline · retrying`;
    el.title = `Bela WebSocket ${st}. Dropped frames: ${this.stream?.dropped ?? 0}. Click to change the address.`;
  }

  // ---------- time model ----------
  head() { return this.ring.written; }
  cursor() { return this.state.frozen ? this.state.cursorPos : this.ring.written; }

  setFrozen(on) {
    this.state.frozen = on;
    if (on) this.state.cursorPos = this.ring.written;
    const b = $('btn-freeze');
    b.classList.toggle('frozen', on);
    b.textContent = on ? '● Live' : '❚❚ Freeze';
    this._lastKey = '';
  }

  setCursor(s) {
    if (!this.state.frozen) this.setFrozen(true);
    const head = this.ring.written;
    const min = Math.max(this.ring.oldest, head - this.state.historySeconds * this.sampleRate);
    this.state.cursorPos = Math.round(Math.min(head, Math.max(min, s)));
  }

  historyRange() {
    const head = this.ring.written, sr = this.sampleRate;
    const maxSpan = this.state.historySeconds * sr;
    const h = this.state.hist;
    const span = Math.min(maxSpan, Math.max(64, h.span ?? maxSpan));
    const back = Math.min(maxSpan - span, Math.max(0, h.back));
    h.span = span; h.back = back;
    const end = head - back;
    return { start: end - span, end };
  }
  zoomHistory(factor, anchor) {
    const r = this.historyRange();
    const span = r.end - r.start;
    const newSpan = Math.min(this.state.historySeconds * this.sampleRate, Math.max(64, span * factor));
    const frac = (anchor - r.start) / span;
    const newEnd = anchor - frac * newSpan + newSpan;
    this.state.hist.span = newSpan;
    this.state.hist.back = this.ring.written - newEnd;
  }
  panHistory(d) { this.state.hist.back -= d; }
  resetHistory() { this.state.hist = { span: null, back: 0 }; }

  // ---------- analysis ----------
  computeSnapshot(now) {
    const n = this.state.fftSize, c = this.cursor(), sr = this.sampleRate;
    if (this._win.length !== n) this._win = new Float32Array(n);
    this.ring.read(c - n, n, this._win);
    this._specOut = spectrum(this._win, this._specOut);
    const spec = this._specOut;
    const snap = this.snapshot || {};
    snap.spec = spec;
    snap.peaks = findPeaks(spec.db, sr, n);

    // Heavier/number-y stuff: throttled when live, recomputed on change when frozen.
    const key = `${this.state.frozen}|${c}|${n}`;
    const due = this.state.frozen ? key !== this._lastKey : now - this._lastReadout > READOUT_MS;
    if (due) {
      this._lastReadout = now; this._lastKey = key;
      snap.levels = levels(this._win);
      const silent = snap.levels.rmsDb < SILENCE_DB;
      this.ring.read(c - PITCH_N, PITCH_N, this._pitchWin);
      snap.pitch = silent ? null : detectPitch(this._pitchWin, sr);
      snap.note = snap.pitch ? noteFromFreq(snap.pitch.freq) : null;
      snap.centroid = silent ? null : centroid(spec.mag, sr, n);
      if (this.state.frozen || now - (this._lastTempo || 0) > TEMPO_MS) {
        this._lastTempo = now;
        snap.tempo = estimateTempo(this.timeline.fluxWindow(c, TEMPO_SECONDS), SG_HOP / sr);
      }
      this.updateReadouts(snap);
    }
    this.snapshot = snap;
  }

  updateReadouts(s) {
    $('r-freq').textContent = s.pitch ? (s.pitch.freq < 1000 ? s.pitch.freq.toFixed(1) : fmtHz(s.pitch.freq)) : '—';
    $('r-note').textContent = s.note ? s.note.name : '—';
    $('r-cents').textContent = s.note ? `${s.note.cents >= 0 ? '+' : ''}${s.note.cents}¢` : '';
    $('r-vpp').textContent = s.levels ? s.levels.vpp.toFixed(3) : '—';
    $('r-rms').textContent = s.levels ? Math.max(-120, s.levels.rmsDb).toFixed(1) : '—';
    $('r-bright').textContent = s.centroid ? fmtHz(s.centroid) : '—';
    this.updateTuner(s);
    $('r-bpm').textContent = s.tempo ? Math.round(s.tempo.bpm) : '—';
    $('r-bpm-sub').textContent = s.tempo
      ? `${s.tempo.onsets} notes · confidence ${Math.round(s.tempo.confidence * 100)}%`
      : 'needs ≥ 4 steady notes';
  }

  // Tuner: needle = cents from the nearest note; text = how far (cents + Hz) and which way to go.
  updateTuner(s) {
    const needle = $('tuner-needle'), text = $('tuner-text');
    if (!s.note || !s.pitch) {
      needle.className = 'tuner-needle';
      needle.style.left = '50%';
      text.textContent = '—';
      this._tunerCents = null;
      return;
    }
    const target = 440 * Math.pow(2, (s.note.midi - 69) / 12);
    const exact = 1200 * Math.log2(s.pitch.freq / target); // unrounded cents
    // Light smoothing while staying on the same note, so the needle doesn't jitter.
    const same = this._tunerNote === s.note.midi && this._tunerCents != null;
    const cents = same ? this._tunerCents * 0.5 + exact * 0.5 : exact;
    this._tunerNote = s.note.midi; this._tunerCents = cents;
    const a = Math.abs(cents);
    needle.style.left = `${50 + Math.max(-50, Math.min(50, cents))}%`;
    needle.className = `tuner-needle active${a <= IN_TUNE_CENTS ? ' intune' : a <= 15 ? ' close' : ''}`;
    const dHz = target - s.pitch.freq;
    text.innerHTML = a <= IN_TUNE_CENTS
      ? `<span class="ok">✓ in tune</span> · ${s.note.name} = ${target.toFixed(2)} Hz`
      : `${a.toFixed(0)}¢ ${cents < 0 ? 'flat → tune up' : 'sharp → tune down'} ${Math.abs(dHz).toFixed(2)} Hz to ${s.note.name} (${target.toFixed(2)})`;
  }

  // ---------- chat support ----------
  describeContext() {
    const s = this.snapshot || {}, sr = this.sampleRate;
    const r1 = (x, d = 1) => (x == null || !isFinite(x) ? null : +x.toFixed(d));
    return {
      mode: this.state.frozen ? 'frozen' : 'live',
      cursorSecondsBeforeNow: r1((this.ring.written - this.cursor()) / sr, 3),
      sampleRate: sr,
      gateDb: this.state.gateDb ?? "off",
      humFilter: this.state.hum ? "on (notches at every 60 Hz multiple up to 12 kHz, 2-12 Hz wide; views show cleaned signal)" : "off",
      settings: {
        fftWindowSamples: this.state.fftSize,
        fftWindowMs: r1((this.state.fftSize / sr) * 1000),
        historySeconds: this.state.historySeconds,
        waveform: this.views.waveform.settings(),
      },
      visibleViews: Object.keys(this.state.visible).filter((k) => this.state.visible[k]),
      readouts: {
        frequencyHz: r1(s.pitch?.freq, 2),
        pitchClarity: r1(s.pitch?.clarity, 2),
        note: s.note?.name ?? null,
        cents: s.note?.cents ?? null,
        peakToPeak: r1(s.levels?.vpp, 3),
        rmsDbfs: r1(s.levels?.rmsDb),
        brightnessHz: r1(s.centroid, 0),
        tempoBpm: r1(s.tempo?.bpm),
        tempoConfidence: r1(s.tempo?.confidence, 2),
      },
      spectrumPeaks: (s.peaks || []).map((p) => ({ hz: r1(p.freq, 1), db: r1(p.db) })),
      units: 'amplitude normalized to ±1 full scale (not volts); dBFS',
    };
  }

  // Stack the visible views into one PNG.
  screenshot() {
    const items = SCOPE_VIEWS.filter((k) => this.state.visible[k])
      .map((k) => ({ k, v: k === 'visuals' ? { w: this.visuals.W, h: this.visuals.H, canvas: this.visuals.canvas } : k === 'camera' ? this.camera : this.views[k] }))
      .filter(({ v }) => v.w > 2);
    if (!items.length) return null;
    const scale = Math.min(1, 1200 / Math.max(...items.map(({ v }) => v.w)));
    const labelH = 18;
    const W = Math.round(Math.max(...items.map(({ v }) => v.w)) * scale);
    const H = items.reduce((a, { v }) => a + Math.round(v.h * scale) + labelH, 0);
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0d0f13'; ctx.fillRect(0, 0, W, H);
    let y = 0;
    for (const { k, v } of items) {
      ctx.fillStyle = '#d7dde5'; ctx.font = '12px sans-serif'; ctx.textBaseline = 'middle';
      ctx.fillText(`${k[0].toUpperCase()}${k.slice(1)}  ${document.getElementById(`meta-${k}`)?.textContent || ''}`, 6, y + labelH / 2);
      y += labelH;
      const h = Math.round(v.h * scale);
      ctx.drawImage(v.canvas, 0, y, Math.round(v.w * scale), h);
      y += h;
    }
    return c.toDataURL('image/png');
  }

  // ---------- visuals ----------
  buildVisualControls() {
    const root = $('vis-controls');
    root.innerHTML = '';
    for (const c of VIS_CONTROLS) {
      if (c.group) { const g = document.createElement('span'); g.className = 'vis-group'; g.textContent = c.group; root.appendChild(g); continue; }
      const wrap = document.createElement('label');
      wrap.className = 'fader';
      wrap.innerHTML = `<span class="fader-label"><span>${c.label}</span><b></b></span><input type="range" min="${c.min}" max="${c.max}" step="${c.step}">`;
      const input = wrap.querySelector('input'), val = wrap.querySelector('b');
      input.value = this.state.visParams[c.key];
      val.textContent = c.fmt(input.value);
      input.addEventListener('input', () => {
        this.state.visParams[c.key] = +input.value;
        val.textContent = c.fmt(input.value);
        this.visuals.setParams({ [c.key]: +input.value });
        this.save();
      });
      root.appendChild(wrap);
    }
  }

  // ---------- UI ----------
  bindUi() {
    $('btn-visuals').addEventListener('click', () => {
      this.state.visible.visuals = !this.state.visible.visuals;
      this.applyVisibility(); this.save();
    });
    $('btn-camera').addEventListener('click', () => {
      this.state.visible.camera = !this.state.visible.camera;
      this.applyVisibility(); this.save();
    });
    $('btn-camera-knobs').addEventListener('click', () => { this.camera.toggleControls(); this.applyVisibility(); });
    $('btn-camera-reset').addEventListener('click', () => this.camera.reset());
    $('btn-camera-rec').addEventListener('click', () => this.recorder.toggle());
    $('btn-gate').addEventListener('click', () => {
      if (this.state.gateDb != null || this._learning) { this.state.gateDb = null; this._learning = false; this.applyVisibility(); this.save(); return; }
      this._learning = true; this.applyVisibility();
      setTimeout(() => {
        if (!this._learning) return;
        this._learning = false;
        this.state.gateDb = this.learnGate();
        this.applyVisibility(); this.save();
      }, 1000);
    });
    $('btn-hum').addEventListener('click', () => {
      this.state.hum = !this.state.hum;
      if (this.state.hum) this.hum = new HumFilter(this.sampleRate); // fresh state, no old ringing
      this.applyVisibility(); this.save();
    });
    // ⛶: show just that panel's canvas full screen (Esc or double-click exits).
    for (const b of document.querySelectorAll('[data-fullscreen]')) {
      const panel = $(b.dataset.fullscreen);
      b.addEventListener('click', () => panel.requestFullscreen?.().catch(() => {}));
      panel.addEventListener('dblclick', () => document.fullscreenElement === panel && document.exitFullscreen());
    }
    $('btn-visuals-knobs').addEventListener('click', () => {
      this.state.visKnobs = !this.state.visKnobs;
      this.applyVisibility(); this.save();
    });
    $('btn-visuals-reset').addEventListener('click', () => {
      this.state.visParams = { ...DEFAULT_PARAMS };
      this.visuals.setParams(this.state.visParams);
      this.buildVisualControls(); this.save();
    });
    $('btn-freeze').addEventListener('click', () => this.setFrozen(!this.state.frozen));
    const fft = $('sel-fft'), hist = $('sel-hist');
    fft.value = String(this.state.fftSize);
    hist.value = String(this.state.historySeconds);
    fft.addEventListener('change', () => { this.state.fftSize = +fft.value; this.save(); });
    hist.addEventListener('change', () => { this.state.historySeconds = +hist.value; this.resetHistory(); this.save(); });

    for (const b of document.querySelectorAll('#toggles button')) {
      b.addEventListener('click', () => {
        const k = b.dataset.view;
        this.state.visible[k] = !this.state.visible[k];
        this.applyVisibility(); this.save();
      });
    }
    $('btn-expand').addEventListener('click', () => {
      this.state.historyExpanded = !this.state.historyExpanded;
      this.applyVisibility(); this.save();
    });
    $('conn').addEventListener('click', () => {
      const h = prompt('Bela address (IP or hostname):', this.host);
      if (h && h.trim()) { localStorage.setItem('scope.belaHost', h.trim()); this.connect(); }
    });

    window.addEventListener('keydown', (e) => {
      if (e.target.matches('textarea, input, select')) return;
      if (e.code === 'Space') { e.preventDefault(); this.setFrozen(!this.state.frozen); }
      if ((e.code === 'ArrowLeft' || e.code === 'ArrowRight')) {
        e.preventDefault();
        const step = (e.shiftKey ? 0.1 : 0.01) * this.sampleRate;
        this.setCursor(this.cursor() + (e.code === 'ArrowLeft' ? -step : step));
      }
    });
  }

  applyVisibility() {
    const v = this.state.visible;
    for (const k of Object.keys(DEFAULT_VISIBLE)) $(`panel-${k}`).classList.toggle('hidden', !v[k]);
    for (const b of document.querySelectorAll('#toggles button')) b.classList.toggle('on', !!v[b.dataset.view]);
    $('btn-visuals').classList.toggle('on', !!v.visuals);
    $('btn-camera').classList.toggle('on', !!v.camera);
    $('btn-hum').classList.toggle('on', this.state.hum);
    const g = this.state.gateDb;
    $('btn-gate').classList.toggle('on', g != null || !!this._learning);
    $('btn-gate').textContent = this._learning ? 'Gate: listening…' : g != null ? `Gate ${g.toFixed(0)} dB` : 'Gate';
    this.camera?.setActive(!!v.camera);
    if (!v.camera) this.recorder?.stop(); // hidden camera stops drawing, so end the take
    if (this.camera) $('btn-camera-knobs').textContent = this.camera.s.showControls ? '▴ Hide controls' : '▾ Show controls';
    $('vis-controls').classList.toggle('hidden', !this.state.visKnobs);
    $('btn-visuals-knobs').textContent = this.state.visKnobs ? '▴ Hide controls' : '▾ Show controls';
    $('main').classList.toggle('no-side', !v.readouts && !v.chat);
    $('panel-history').classList.toggle('expanded', this.state.historyExpanded);
  }

  loop() {
    const now = performance.now();
    this.computeSnapshot(now);
    if (this.state.visible.camera) this.camera.draw(now);
    if (this.state.visible.visuals) {
      this.visuals.draw(now);
      const n = this._lastNote;
      $('meta-visuals').textContent = `${this.visuals.aliveCount} alive · ${this.visuals.spawnRate.toFixed(1)}/s${n ? ` · last: ${n.reason} ${fmtHz(n.f)} Hz` : ''}${this.state.frozen ? ' · frozen: no new notes' : ''}`;
    }
    for (const [k, view] of Object.entries(this.views)) if (this.state.visible[k]) view.draw();
    requestAnimationFrame(() => this.loop());
  }
}

window.app = new App();
