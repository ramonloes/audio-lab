// Render worker: receives raw RGBA frames, runs the same pipeline as the page, sends the result back.
import { parentPort, workerData } from 'node:worker_threads';
import { renderFrame } from './lib/fx.js';

const { S, W, H } = workerData;

parentPort.on('message', ({ idx, buf }) => {
  try {
    const out = renderFrame({ width: W, height: H, data: new Uint8ClampedArray(buf) }, S, { frame: idx });
    const data = out.data.byteOffset === 0 && out.data.byteLength === out.data.buffer.byteLength
      ? out.data : new Uint8ClampedArray(out.data); // make sure we transfer exactly this frame
    parentPort.postMessage({ idx, buf: data.buffer, width: out.width, height: out.height }, [data.buffer]);
  } catch (err) {
    parentPort.postMessage({ idx, error: String(err?.stack || err) });
  }
});
