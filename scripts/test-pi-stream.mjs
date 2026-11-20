// Measures the Pi camera's MJPEG stream (rpicam-vid --listen -o tcp://0.0.0.0:<port>).
// Splits JPEG frames (FFD8..FFD9), prints fps / frame size / bandwidth / frame gaps,
// and saves frame #60 as pi-frame.jpg in <outDir>.
// Usage: node scripts/test-pi-stream.mjs <pi-host> [port=8888] [seconds=8] [outDir=.]
import net from 'node:net';
import fs from 'node:fs';
const host = process.argv[2];
if (!host) { console.log('Usage: node scripts/test-pi-stream.mjs <pi-host> [port] [seconds] [outDir]'); process.exit(1); }
const port = +(process.argv[3] || 8888), secs = +(process.argv[4] || 8), outDir = process.argv[5] || '.';
const t0 = performance.now();
let buf = Buffer.alloc(0), frames = [], bytes = 0, firstAt = null, saved = 0;
const sock = net.connect(port, host);
sock.setTimeout(5000, () => { console.log('timeout: no data'); process.exit(1); });
sock.on('error', (e) => { console.log('error:', e.message); process.exit(1); });
sock.on('data', (d) => {
  bytes += d.length;
  buf = Buffer.concat([buf, d]);
  for (;;) {
    const s = buf.indexOf(Buffer.from([0xff, 0xd8]));
    if (s < 0) { buf = Buffer.alloc(0); break; }
    const e = buf.indexOf(Buffer.from([0xff, 0xd9]), s + 2);
    if (e < 0) { buf = buf.subarray(s); break; }
    const jpg = buf.subarray(s, e + 2);
    const now = performance.now();
    if (firstAt === null) firstAt = now - t0;
    frames.push({ t: now, size: jpg.length });
    if (frames.length === 60 && !saved) { fs.writeFileSync(`${outDir}/pi-frame.jpg`, jpg); saved = 1; }
    buf = buf.subarray(e + 2);
  }
});
setTimeout(() => {
  sock.destroy();
  const n = frames.length;
  if (n < 2) { console.log('frames:', n); process.exit(0); }
  const dur = (frames[n - 1].t - frames[0].t) / 1000;
  const gaps = frames.slice(1).map((f, i) => f.t - frames[i].t).sort((a, b) => a - b);
  const sizes = frames.map((f) => f.size).sort((a, b) => a - b);
  console.log({
    firstFrameMs: Math.round(firstAt), frames: n, fps: +((n - 1) / dur).toFixed(1),
    frameKB: { median: +(sizes[n >> 1] / 1024).toFixed(1), max: +(sizes[n - 1] / 1024).toFixed(1) },
    MBps: +(bytes / 1048576 / ((performance.now() - t0) / 1000)).toFixed(2),
    gapMs: { median: +gaps[gaps.length >> 1].toFixed(1), p95: +gaps[Math.floor(gaps.length * 0.95)].toFixed(1), max: +gaps[gaps.length - 1].toFixed(1) },
  });
}, secs * 1000);
