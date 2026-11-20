// Live preview of the Pi camera in the browser.
// Connects to rpicam-vid's TCP MJPEG stream, splits JPEG frames and re-serves them as
// an HTTP multipart stream that any <img> can show.
// Usage: node scripts/pi-preview.mjs <pi-host> [piPort=8888] [httpPort=8091]
//        then open http://localhost:8091
import net from 'node:net';
import http from 'node:http';

const host = process.argv[2];
if (!host) { console.log('Usage: node scripts/pi-preview.mjs <pi-host> [piPort] [httpPort]'); process.exit(1); }
const piPort = +(process.argv[3] || 8888), httpPort = +(process.argv[4] || 8091);
const SOI = Buffer.from([0xff, 0xd8]), EOI = Buffer.from([0xff, 0xd9]);

const clients = new Set();
let frames = 0, lastFrames = 0, fps = 0, status = 'connecting';

function connect() {
  let buf = Buffer.alloc(0);
  const sock = net.connect(piPort, host, () => { status = 'connected'; console.log(`connected to ${host}:${piPort}`); });
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const s = buf.indexOf(SOI);
      if (s < 0) { buf = Buffer.alloc(0); break; }
      const e = buf.indexOf(EOI, s + 2);
      if (e < 0) { buf = buf.subarray(s); break; }
      const jpg = buf.subarray(s, e + 2);
      buf = buf.subarray(e + 2);
      frames++;
      for (const res of clients) {
        res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpg.length}\r\n\r\n`);
        res.write(jpg);
        res.write('\r\n');
      }
    }
  });
  const retry = () => { status = 'waiting for Pi'; setTimeout(connect, 2000); };
  sock.on('error', () => {});
  sock.on('close', retry);
}
connect();
setInterval(() => { fps = frames - lastFrames; lastFrames = frames; }, 1000);

const PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Pi camera preview</title>
<style>body{margin:0;background:#0d0f13;color:#d7dde5;font:13px -apple-system,sans-serif;display:grid;place-items:center;height:100vh}
img{max-width:95vw;max-height:85vh;border:1px solid #232933;border-radius:8px;background:#000}
#s{font-family:ui-monospace,Menlo,monospace;color:#5eead4;margin-top:10px}</style></head>
<body><div><img src="/stream"><div id="s">…</div></div>
<script>setInterval(async()=>{const r=await fetch('/stats');const j=await r.json();
document.getElementById('s').textContent=j.status+' · '+j.fps+' fps · '+j.frames+' frames';},1000)</script></body></html>`;

http.createServer((req, res) => {
  if (req.url === '/stream') {
    res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame', 'Cache-Control': 'no-store' });
    clients.add(res);
    req.on('close', () => clients.delete(res));
  } else if (req.url === '/stats') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status, fps, frames }));
  } else {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  }
}).listen(httpPort, '127.0.0.1', () => console.log(`preview: http://localhost:${httpPort}`));
