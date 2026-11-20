// Fixed-size sample store addressed by absolute sample index (0 = first sample ever received).
export class RingBuffer {
  constructor(capacity) {
    this.capacity = capacity;
    this.data = new Float32Array(capacity);
    this.written = 0; // total samples ever pushed = index of the next sample
  }

  get oldest() { return Math.max(0, this.written - this.capacity); }

  push(samples) {
    const cap = this.capacity;
    let src = samples.length > cap ? samples.subarray(samples.length - cap) : samples;
    this.written += samples.length - src.length;
    let w = this.written % cap;
    let i = 0;
    while (i < src.length) {
      const n = Math.min(src.length - i, cap - w);
      this.data.set(src.subarray(i, i + n), w);
      i += n;
      w = (w + n) % cap;
    }
    this.written += src.length;
  }

  // Sample at absolute index i (0 if not available).
  get(i) {
    return i >= this.oldest && i < this.written ? this.data[i % this.capacity] : 0;
  }

  // Copy [start, start + len) into out. Missing samples become 0.
  read(start, len, out = new Float32Array(len)) {
    const lo = this.oldest, hi = this.written, cap = this.capacity, d = this.data;
    for (let k = 0; k < len; k++) {
      const i = start + k;
      out[k] = i >= lo && i < hi ? d[i % cap] : 0;
    }
    return out;
  }

  // Min/max of [start, end) — used for drawing one pixel column.
  minMax(start, end) {
    const lo = Math.max(start, this.oldest), hi = Math.min(end, this.written);
    if (hi <= lo) return null;
    const cap = this.capacity, d = this.data;
    let mn = Infinity, mx = -Infinity;
    for (let i = lo; i < hi; i++) {
      const v = d[i % cap];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    return [mn, mx];
  }
}
