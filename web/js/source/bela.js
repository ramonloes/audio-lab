// WebSocket client for bela/render.cpp.
// Control socket: JSON {event:"connection", sampleRate, blockSize}.
// Data socket: binary frames [uint32 seq][float32 x blockSize].
export class BelaStream {
  constructor({ host, port = 5555, onFormat, onSamples, onStatus }) {
    this.host = host;
    this.port = port;
    this.onFormat = onFormat;
    this.onSamples = onSamples;
    this.onStatus = onStatus;
    this.lastSeq = -1;
    this.dropped = 0;
    this.connected = false;
    this._timer = null;
  }

  start() {
    this.stop();
    this._closing = false;
    const base = `ws://${this.host}:${this.port}`;
    this.onStatus?.('connecting');

    this.ctrl = new WebSocket(`${base}/scope_control`);
    this.ctrl.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.event === 'connection') this.onFormat?.(msg);
      } catch { /* ignore */ }
    };

    this.data = new WebSocket(`${base}/scope_data`);
    this.data.binaryType = 'arraybuffer';
    this.data.onopen = () => { this.connected = true; this.lastSeq = -1; this.onStatus?.('connected'); };
    this.data.onmessage = (e) => {
      const buf = e.data;
      if (!(buf instanceof ArrayBuffer) || buf.byteLength < 8) return;
      const seq = new DataView(buf).getUint32(0, true);
      if (this.lastSeq >= 0 && seq !== ((this.lastSeq + 1) >>> 0)) this.dropped += (seq - this.lastSeq - 1) >>> 0;
      this.lastSeq = seq;
      this.onSamples?.(new Float32Array(buf, 4));
    };
    const retry = () => {
      if (this._closing) return;
      this.connected = false;
      this.onStatus?.('disconnected');
      clearTimeout(this._timer);
      this._timer = setTimeout(() => this.start(), 2000);
    };
    this.data.onclose = retry;
    this.data.onerror = () => this.data.close();
  }

  stop() {
    this._closing = true;
    clearTimeout(this._timer);
    for (const s of [this.ctrl, this.data]) {
      if (s) { s.onclose = null; s.onerror = null; try { s.close(); } catch { /* ignore */ } }
    }
    this.ctrl = this.data = null;
    this.connected = false;
  }
}
