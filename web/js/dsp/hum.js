// Mains hum remover: a cascade of very narrow notches at f0, 2·f0, … up to maxHz.
// Notch width: 2 Hz up to 2 kHz, then 0.1 % of f (6 Hz at 6 kHz, 12 Hz at 12 kHz), because a mains drift of
// ±0.02 Hz moves harmonic k by ±0.02·k Hz. Only partials very close to a hum line are touched.
// Biquad notch from the RBJ Audio EQ Cookbook, Direct Form I in float64.
export const HUM_F0 = 60;        // mains frequency (Americas); 50 in Europe
export const HUM_MAX_HZ = 12000; // measured: hum lines stay ~15 dB above the floor up to 12 kHz (buzzy hum)
export const HUM_BW_HZ = 2;      // minimum -3 dB width of each notch

export class HumFilter {
  constructor(sampleRate, { f0 = HUM_F0, maxHz = HUM_MAX_HZ, bw = HUM_BW_HZ } = {}) {
    this.stages = [];
    for (let f = f0; f <= Math.min(maxHz, sampleRate * 0.45); f += f0) {
      const width = Math.max(bw, f * 0.001);
      const w0 = (2 * Math.PI * f) / sampleRate, alpha = Math.sin(w0) / (2 * (f / width)), cw = Math.cos(w0);
      const a0 = 1 + alpha;
      this.stages.push({ b0: 1 / a0, b1: (-2 * cw) / a0, b2: 1 / a0, a1: (-2 * cw) / a0, a2: (1 - alpha) / a0, x1: 0, x2: 0, y1: 0, y2: 0 });
    }
  }

  // Returns a new filtered Float32Array (input untouched, so raw audio can still be recorded).
  process(input) {
    const out = new Float32Array(input.length);
    for (let i = 0; i < input.length; i++) {
      let x = input[i];
      for (const s of this.stages) {
        const y = s.b0 * x + s.b1 * s.x1 + s.b2 * s.x2 - s.a1 * s.y1 - s.a2 * s.y2;
        s.x2 = s.x1; s.x1 = x; s.y2 = s.y1; s.y1 = y;
        x = y;
      }
      out[i] = x;
    }
    return out;
  }
}
