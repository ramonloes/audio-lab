// Local backend for the glitch editor.
//   node server.mjs   →   http://127.0.0.1:8091/
// Serves the page, receives uploaded videos and renders them at full resolution:
//   ffmpeg (decode to raw RGBA frames) → worker threads (lib/fx.js, same code as the page) → ffmpeg (H.264 MP4, original audio)
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const UPLOADS = path.join(ROOT, 'uploads');
const OUTPUT = path.join(ROOT, 'output');
const PORT = +process.env.PORT || 8091;
const HOST = '127.0.0.1'; // local only

await fsp.mkdir(OUTPUT, { recursive: true });
await fsp.rm(UPLOADS, { recursive: true, force: true }); // uploads are only kept while the server runs
await fsp.mkdir(UPLOADS, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.mp4': 'video/mp4', '.md': 'text/plain; charset=utf-8',
};

const uploads = new Map(); // id -> { file, name, info }
const jobs = new Map();    // id -> job
let running = null;

// ---------- probe ----------
function run(cmd, args) {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { maxBuffer: 16 << 20 }, (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(stdout))));
}

async function probe(file) {
  const j = JSON.parse(await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]));
  const v = j.streams.find((s) => s.codec_type === 'video');
  if (!v) throw new Error('No video stream found');
  const a = j.streams.find((s) => s.codec_type === 'audio');
  const rate = (r) => { const [n, d] = String(r || '0/0').split('/').map(Number); return d ? n / d : 0; };
  const fpsStr = rate(v.avg_frame_rate) > 0 ? v.avg_frame_rate : v.r_frame_rate;
  const fps = rate(fpsStr);
  // phones store portrait video as landscape + a rotation flag; ffmpeg applies it when decoding
  const rot = Number(v.side_data_list?.find((d) => d.rotation != null)?.rotation ?? v.tags?.rotate ?? 0);
  const swap = Math.abs(rot) % 180 === 90;
  const width = swap ? v.height : v.width, height = swap ? v.width : v.height;
  const duration = Number(v.duration || j.format.duration || 0);
  const frames = Number(v.nb_frames) || Math.round(duration * fps);
  return { width, height, fps, fpsStr, duration, frames, rotation: rot, codec: v.codec_name, audio: a ? a.codec_name : null };
}

// ---------- render job ----------
function workerPool(n, workerData) {
  const workers = [], idle = [], queue = [], waiting = new Map();
  const next = (w) => {
    const t = queue.shift();
    if (!t) { idle.push(w); return; }
    waiting.set(t.idx, t);
    w.postMessage({ idx: t.idx, buf: t.buf.buffer }, [t.buf.buffer]);
  };
  for (let i = 0; i < n; i++) {
    const w = new Worker(new URL('./worker.mjs', import.meta.url), { workerData });
    w.on('message', (m) => {
      const t = waiting.get(m.idx); waiting.delete(m.idx);
      if (m.error) t.reject(new Error(m.error)); else t.resolve(m);
      next(w);
    });
    w.on('error', (err) => { for (const t of waiting.values()) t.reject(err); });
    workers.push(w); idle.push(w);
  }
  return {
    run(idx, buf) {
      return new Promise((resolve, reject) => {
        queue.push({ idx, buf, resolve, reject });
        if (idle.length) next(idle.pop());
      });
    },
    close: () => Promise.all(workers.map((w) => w.terminate())),
  };
}

async function* readFrames(stream, size) {
  let buf = new Uint8Array(size), off = 0;
  for await (const chunk of stream) {
    let p = 0;
    while (p < chunk.length) {
      const n = Math.min(size - off, chunk.length - p);
      buf.set(chunk.subarray(p, p + n), off);
      off += n; p += n;
      if (off === size) { yield buf; buf = new Uint8Array(size); off = 0; }
    }
  }
}

const tail = (s) => s.slice(-1500);
const safe = (s) => String(s).replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').slice(0, 60) || 'video';

async function renderJob(job) {
  const { file, info } = job.upload;
  const S = job.settings;
  const story = S.format === 'story';
  const OW = story ? 1080 : info.width, OH = story ? 1920 : info.height;
  const frameBytes = info.width * info.height * 4;
  const big = info.width * info.height > 4e6;
  const n = Math.max(1, Math.min(os.cpus().length - 1, big ? 6 : 12));

  const filters = S.order.filter((id) => S.on[id]).join('+') || 'original';
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
  const name = `${safe(job.upload.name)}-${filters}${story ? '-story' : ''}-${stamp}.mp4`;
  const tmp = path.join(OUTPUT, `.${name}.part.mp4`);

  // audio: copy it untouched when MP4 can hold it, otherwise high-bitrate AAC
  const audioArgs = !info.audio ? [] : ['aac', 'mp3', 'alac'].includes(info.audio) ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '320k'];

  const dec = spawn('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v:0', '-vf', `scale=${info.width}:${info.height}`,
    '-r', info.fpsStr, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const enc = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${OW}x${OH}`, '-r', info.fpsStr, '-i', '-',
    '-i', file, '-map', '0:v:0', '-map', '1:a:0?', '-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', ...audioArgs, '-shortest', '-movflags', '+faststart', tmp],
  { stdio: ['pipe', 'ignore', 'pipe'] });
  let decErr = '', encErr = '';
  dec.stderr.on('data', (d) => (decErr = tail(decErr + d)));
  enc.stderr.on('data', (d) => (encErr = tail(encErr + d)));
  enc.stdin.on('error', () => {}); // reported through the exit code instead
  const encDone = once(enc, 'close');
  job.kill = () => { dec.kill('SIGKILL'); enc.kill('SIGKILL'); };

  const pool = workerPool(n, { S, W: info.width, H: info.height });
  const write = async (m) => {
    if (m.width !== OW || m.height !== OH) throw new Error(`frame size ${m.width}x${m.height}, expected ${OW}x${OH}`);
    if (!enc.stdin.write(Buffer.from(m.buf))) await once(enc.stdin, 'drain');
    job.done++;
  };
  job.started = Date.now();
  try {
    const pending = [];
    let idx = 0;
    for await (const frame of readFrames(dec.stdout, frameBytes)) {
      if (job.cancelled) break;
      const pr = pool.run(idx++, frame);
      pr.catch(() => {}); // a failure is rethrown when we await it in order; avoid unhandled-rejection crashes
      pending.push(pr);
      if (pending.length >= n + 2) await write(await pending.shift());
    }
    while (pending.length && !job.cancelled) await write(await pending.shift());
    enc.stdin.end();
    const [code] = await encDone;
    if (job.cancelled) throw new Error('cancelled');
    if (code !== 0) throw new Error(`ffmpeg encoder failed: ${encErr || code}`);
    if (job.done === 0) throw new Error(`no frames decoded: ${decErr}`);
    await fsp.rename(tmp, path.join(OUTPUT, name));
    Object.assign(job, { state: 'done', file: `/output/${encodeURIComponent(name)}`, name, seconds: (Date.now() - job.started) / 1000 });
  } catch (err) {
    job.kill();
    await fsp.rm(tmp, { force: true });
    Object.assign(job, { state: job.cancelled ? 'cancelled' : 'error', error: job.cancelled ? null : String(err.message || err) });
  } finally {
    await pool.close();
    running = null;
  }
}

// ---------- http ----------
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
async function readJson(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 1e6) throw new Error('body too large'); }
  return JSON.parse(s);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}`);
  try {
    if (req.method === 'POST' && url.pathname === '/api/upload') {
      const id = crypto.randomUUID();
      const name = url.searchParams.get('name') || 'video';
      const file = path.join(UPLOADS, id + (path.extname(name).toLowerCase().replace(/[^.\w]/g, '') || '.mp4'));
      const ws = fs.createWriteStream(file);
      req.pipe(ws);
      await once(ws, 'finish');
      const info = await probe(file);
      uploads.set(id, { file, name, info });
      return json(res, 200, { id, info });
    }
    if (req.method === 'POST' && url.pathname === '/api/render') {
      const { id, settings } = await readJson(req);
      const upload = uploads.get(id);
      if (!upload) return json(res, 404, { error: 'Upload not found (was the server restarted?). Load the video again.' });
      if (running) return json(res, 409, { error: 'A render is already running.' });
      const job = { id: crypto.randomUUID(), state: 'running', done: 0, total: upload.info.frames, upload, settings };
      jobs.set(job.id, job); running = job;
      renderJob(job);
      return json(res, 200, { job: job.id });
    }
    if (url.pathname === '/api/job') {
      const job = jobs.get(url.searchParams.get('id'));
      if (!job) return json(res, 404, { error: 'unknown job' });
      if (req.method === 'POST' && url.searchParams.get('cancel')) { job.cancelled = true; job.kill?.(); }
      const elapsed = job.started ? (Date.now() - job.started) / 1000 : 0;
      const fps = elapsed > 0 ? job.done / elapsed : 0;
      return json(res, 200, {
        state: job.state, done: job.done, total: job.total, fps,
        eta: fps > 0 ? Math.max(0, (job.total - job.done) / fps) : null,
        file: job.file, name: job.name, seconds: job.seconds, error: job.error,
      });
    }

    // static files
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT + path.sep) || rel.includes('/.') || rel.startsWith('/uploads')) return json(res, 403, { error: 'forbidden' });
    const st = await fsp.stat(file).catch(() => null);
    if (!st?.isFile()) return json(res, 404, { error: 'not found' });
    const headers = { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'cache-control': 'no-cache' };
    if (rel.startsWith('/output/')) headers['content-disposition'] = `attachment; filename="${path.basename(file).replace(/"/g, '')}"`;
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  } catch (err) {
    if (!res.headersSent) json(res, 500, { error: String(err.message || err) });
    else res.destroy();
  }
});

server.listen(PORT, HOST, () => console.log(`Glitch editor: http://${HOST}:${PORT}/  (renders go to ${path.relative(process.cwd(), OUTPUT) || OUTPUT})`));
