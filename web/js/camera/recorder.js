// Records the filtered camera video and the Bela input as two files that start at the same moment:
//   <name>-video.mp4|webm  (MediaRecorder on the processed camera canvas, native processing resolution)
//   <name>-audio.wav       (raw Bela input 0, 32-bit float mono, lossless)
const VIDEO_TYPES = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

export class Recorder {
  constructor({ canvas, getSampleRate, onState }) {
    this.canvas = canvas;          // the camera's processed canvas
    this.getSampleRate = getSampleRate;
    this.onState = onState;        // (recording: boolean, seconds: number) -> void
    this.recording = false;
    this._timer = null;
  }

  start() {
    if (this.recording) return;
    const type = VIDEO_TYPES.find((t) => window.MediaRecorder?.isTypeSupported(t));
    if (!type) { alert('This browser cannot record canvas video (MediaRecorder missing).'); return; }
    this.type = type;
    this.name = `mavis-${stamp(new Date())}`;
    this.chunks = [];
    this.audio = [];
    this.audioLen = 0;
    this.sampleRate = this.getSampleRate();
    const stream = this.canvas.captureStream(30);
    this.mr = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8e6 });
    this.mr.ondataavailable = (e) => { if (e.data.size) this.chunks.push(e.data); };
    this.mr.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const ext = type.startsWith('video/mp4') ? 'mp4' : 'webm';
      download(new Blob(this.chunks, { type: type.split(';')[0] }), `${this.name}-video.${ext}`);
      this.chunks = [];
    };
    this.mr.start(1000);           // 1 s chunks so a long take doesn't sit in one buffer
    this.t0 = performance.now();
    this.recording = true;
    this._timer = setInterval(() => this.onState?.(true, this.seconds()), 250);
    this.onState?.(true, 0);
  }

  stop() {
    if (!this.recording) return;
    this.recording = false;
    clearInterval(this._timer);
    this.mr.stop();
    download(wav(this.audio, this.audioLen, this.sampleRate), `${this.name}-audio.wav`);
    this.audio = [];
    this.onState?.(false, 0);
  }

  toggle() { this.recording ? this.stop() : this.start(); }

  // Called with every block from the Bela (copy: the block's buffer is reused by the socket).
  addAudio(block) {
    if (!this.recording) return;
    this.audio.push(Float32Array.from(block));
    this.audioLen += block.length;
  }

  seconds() { return this.recording ? (performance.now() - this.t0) / 1000 : 0; }
}

// 32-bit float mono WAV (WAVE_FORMAT_IEEE_FLOAT = 3).
export function wav(blocks, len, sampleRate) {
  const header = new ArrayBuffer(44), v = new DataView(header);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  const bytes = len * 4;
  str(0, 'RIFF'); v.setUint32(4, 36 + bytes, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 3, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 32, true);
  str(36, 'data'); v.setUint32(40, bytes, true);
  return new Blob([header, ...blocks], { type: 'audio/wav' });
}

function stamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
