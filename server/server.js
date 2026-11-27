// Local server: serves web/, and runs Claude Code headless (`claude -p`) for the chat panel.
// Uses the logged-in Claude Code subscription — no API key. Listens on 127.0.0.1 only.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web');
const NOTES = path.join(ROOT, 'notes');
const WORK = path.join(ROOT, '.chat'); // Claude's working dir (screenshots live here)
const PORT = +(process.env.PORT || 8090);
const MODEL = process.env.SCOPE_MODEL || 'sonnet';
const EFFORT = process.env.SCOPE_EFFORT || 'low';
const CLAUDE = process.env.CLAUDE_BIN || 'claude';
const TIMEOUT_MS = 180_000;

// Local, untracked settings (e.g. the Pi's address). See config.local.example.json.
let LOCAL = {};
try { LOCAL = JSON.parse(await fs.readFile(path.join(ROOT, 'config.local.json'), 'utf8')); } catch { /* optional */ }
const PI_HOST = process.env.PI_HOST || LOCAL.piHost || null;
const PI_PORT = +(process.env.PI_PORT || LOCAL.piPort || 8888);

for (const d of [NOTES, WORK]) if (!existsSync(d)) mkdirSync(d, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.md': 'text/markdown; charset=utf-8',
};

const TUTOR = `You are a synthesizer tutor built into "Mavis Scope", a custom oscilloscope GUI.
The user is learning how analog synthesizers work. Setup: a Moog Mavis (mono semi-modular analog synth: VCO, Moog ladder low-pass filter (VCF), VCA, envelope, LFO) whose headphone/VCA output feeds a Bela board's audio input; the browser GUI shows Waveform (triggered), Spectrum (FFT, log freq, dBFS, dashed lines = harmonics of detected pitch), Readouts (frequency/note, peak-to-peak, RMS, brightness = spectral centroid), Envelope (peak/RMS over time), Spectrogram and a 5 s History.
Each message includes a JSON snapshot of the GUI's current measurements and settings, and may name a screenshot file in the working directory: when it does, use the Read tool to look at it before answering.
Guidelines:
- Tie explanations to what is on screen right now and to concrete controls on the Mavis.
- Be concise: short paragraphs or bullets. The chat panel is narrow.
- Amplitude is normalized to ±1 full scale, not volts. The Bela audio input is AC-coupled (DC and very slow signals don't show).
- If the data looks like silence or noise, say so and suggest what to check.
Also produce a compact study note capturing only the key takeaway of this exchange.`;

const SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    answer: { type: 'string', description: 'Reply to the user, in Markdown.' },
    note: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short title, max 8 words.' },
        question: { type: 'string', description: 'The question, restated in one line.' },
        points: { type: 'array', items: { type: 'string' }, description: '2-4 key takeaways, one line each.' },
        tags: { type: 'array', items: { type: 'string' }, description: '1-5 short concept tags, e.g. VCF, harmonics.' },
      },
      required: ['title', 'question', 'points', 'tags'],
    },
  },
  required: ['answer', 'note'],
});

// ---------- helpers ----------
function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

function readBody(req, limit = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Request too large')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function serveStatic(req, res) {
  const url = new URL(req.url, 'http://localhost');
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.resolve(WEB, '.' + rel);
  if (!file.startsWith(WEB + path.sep)) return send(res, 403, 'Forbidden', 'text/plain');
  try {
    const data = await fs.readFile(file);
    send(res, 200, data, MIME[path.extname(file)] || 'application/octet-stream');
  } catch {
    send(res, 404, 'Not found', 'text/plain');
  }
}

function runClaude(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(CLAUDE, args, { cwd: WORK, stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('Claude took too long (timeout)')); }, TIMEOUT_MS);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`Could not start "${CLAUDE}": ${e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Error(`claude exited with code ${code}: ${(err || out).trim().slice(0, 400)}`));
      }
    });
  });
}

function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return { day: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` };
}

function contextLine(ctx) {
  const r = ctx?.readouts || {};
  const parts = [];
  if (r.frequencyHz) parts.push(`${r.frequencyHz} Hz${r.note ? ` (${r.note} ${r.cents >= 0 ? '+' : ''}${r.cents}¢)` : ''}`);
  if (r.peakToPeak != null) parts.push(`Vpp ${r.peakToPeak}`);
  if (r.rmsDbfs != null) parts.push(`RMS ${r.rmsDbfs} dB`);
  if (r.brightnessHz) parts.push(`Brightness ${r.brightnessHz} Hz`);
  if (ctx?.settings?.fftWindowSamples) parts.push(`window ${ctx.settings.fftWindowSamples}`);
  if (ctx?.mode) parts.push(ctx.mode);
  return parts.join(' · ');
}

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

async function appendNote(note, ctx) {
  const { day, time } = localDate();
  const file = path.join(NOTES, `${day}.md`);
  const header = existsSync(file) ? '' : `# Study notes — ${day}\n\n`;
  const points = (note.points || []).slice(0, 6).map((p) => `- ${oneLine(p)}`).join('\n');
  const tags = (note.tags || []).slice(0, 6).map((t) => `\`${oneLine(t)}\``).join(' ');
  const ctxLine = contextLine(ctx);
  const md = `${header}### ${time} — ${oneLine(note.title)}\n**Q:** ${oneLine(note.question)}\n${points}\n${tags ? `Tags: ${tags}\n` : ''}${ctxLine ? `Context: ${ctxLine}\n` : ''}\n`;
  await fs.appendFile(file, md);
  return path.relative(ROOT, file);
}

// ---------- /api/chat ----------
async function handleChat(req, res) {
  let body;
  try { body = JSON.parse(await readBody(req)); } catch (e) { return send(res, 400, { error: e.message || 'Bad JSON' }); }
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message || message.length > 8000) return send(res, 400, { error: 'Message is empty or too long' });

  let shot = null;
  if (typeof body.screenshot === 'string' && body.screenshot.startsWith('data:image/png;base64,')) {
    shot = `shot-${Date.now()}.png`;
    await fs.writeFile(path.join(WORK, shot), Buffer.from(body.screenshot.slice(22), 'base64'));
  }

  const prompt = [
    message,
    '',
    '--- GUI context (JSON) ---',
    JSON.stringify(body.context ?? {}, null, 1),
    shot ? `\nScreenshot of the visible views: ./${shot} (read it).` : '',
  ].join('\n');

  const args = [
    '-p', prompt,
    '--output-format', 'json',
    '--model', MODEL,
    '--effort', EFFORT,
    '--tools', 'Read',
    '--restricted',
    '--strict-mcp-config',
    '--permission-prompts', 'none',
    '--append-system-prompt', TUTOR,
    '--json-schema', SCHEMA,
  ];
  const sid = typeof body.sessionId === 'string' && /^[0-9a-f-]{36}$/i.test(body.sessionId) ? body.sessionId : null;
  if (sid) args.push('--resume', sid);

  const started = Date.now();
  try {
    const out = await runClaude(args);
    if (out.is_error) throw new Error(out.result || out.subtype || 'Claude returned an error');
    let data = out.structured_output;
    if (!data && typeof out.result === 'string') { try { data = JSON.parse(out.result); } catch { data = { answer: out.result }; } }
    const answer = data?.answer || '(empty answer)';
    let noteFile = null;
    if (data?.note) noteFile = await appendNote(data.note, body.context);
    console.log(`chat: ${((Date.now() - started) / 1000).toFixed(1)} s, session ${out.session_id}${shot ? ', screenshot' : ''}`);
    send(res, 200, { answer, sessionId: out.session_id, note: data?.note ?? null, noteFile });
  } catch (e) {
    console.error('chat error:', e.message);
    send(res, 502, { error: e.message });
  } finally {
    if (shot) fs.unlink(path.join(WORK, shot)).catch(() => {});
  }
}

// ---------- camera relay ----------
// rpicam-vid --listen serves a single TCP client, so the server holds the one connection
// and fans frames out to browser clients. Connects on the first viewer and disconnects
// 5 s after the last one leaves. Frames go to the browser length-prefixed: [uint32 BE length][jpeg].
const SOI = Buffer.from([0xff, 0xd8]), EOI = Buffer.from([0xff, 0xd9]);
const camera = {
  clients: new Set(), sock: null, status: PI_HOST ? 'idle' : 'not configured', frames: 0, fps: 0, _last: 0, _idle: null,
  connect() {
    if (this.sock || !PI_HOST) return;
    this.status = 'connecting';
    let buf = Buffer.alloc(0);
    const sock = (this.sock = net.connect(PI_PORT, PI_HOST, () => { this.status = 'streaming'; }));
    // The server never writes to the Pi, so a dead peer (Pi rebooted, Wi-Fi drop, rpicam-vid
    // restarted) can leave this socket "connected" forever. No data for 3 s = reconnect.
    sock.setKeepAlive(true, 1000);
    sock.setTimeout(3000, () => sock.destroy());
    sock.on('data', (d) => {
      buf = buf.length ? Buffer.concat([buf, d]) : d;
      for (;;) {
        const s = buf.indexOf(SOI);
        if (s < 0) { buf = Buffer.alloc(0); break; }
        const e = buf.indexOf(EOI, s + 2);
        if (e < 0) { buf = buf.subarray(s); break; }
        const jpg = buf.subarray(s, e + 2);
        buf = buf.subarray(e + 2);
        this.frames++;
        const head = Buffer.alloc(4);
        head.writeUInt32BE(jpg.length);
        for (const res of this.clients) { res.write(head); res.write(jpg); }
      }
    });
    sock.on('error', () => {});
    sock.on('close', () => {
      this.sock = null;
      if (this.clients.size) { this.status = 'waiting for Pi'; setTimeout(() => this.clients.size && this.connect(), 1000); }
      else this.status = 'idle';
    });
  },
  add(res) { clearTimeout(this._idle); this.clients.add(res); this.connect(); },
  remove(res) {
    this.clients.delete(res);
    if (!this.clients.size) this._idle = setTimeout(() => { if (!this.clients.size && this.sock) this.sock.destroy(); }, 5000);
  },
};
setInterval(() => { camera.fps = camera.frames - camera._last; camera._last = camera.frames; }, 1000);

function handleCamera(req, res) {
  if (req.url === '/api/camera/status') return send(res, 200, { configured: !!PI_HOST, status: camera.status, fps: camera.fps });
  if (!PI_HOST) return send(res, 503, { error: 'Camera not configured: set piHost in config.local.json or PI_HOST' });
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
  camera.add(res);
  req.on('close', () => camera.remove(res));
}

// ---------- server ----------
const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url.startsWith('/api/camera/')) return handleCamera(req, res);
  if (req.method === 'POST' && req.url === '/api/chat') return handleChat(req, res).catch((e) => send(res, 500, { error: e.message }));
  if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res);
  send(res, 405, 'Method not allowed', 'text/plain');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Mavis Scope: http://localhost:${PORT}/  (scope: /scope.html)`);
  console.log(`Chat: ${CLAUDE} -p, model ${MODEL}, effort ${EFFORT}. Notes -> ${path.relative(ROOT, NOTES)}/`);
  console.log(`Camera: ${PI_HOST ? `Pi on port ${PI_PORT} (address from config)` : 'not configured (config.local.json)'}`);
});
