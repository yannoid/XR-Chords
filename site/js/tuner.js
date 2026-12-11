// Guitar tuner: microphone -> YIN pitch detection -> nearest string of the standard tuning.

export const STANDARD = [
  { s: 6, name: 'Mi grave', note: 'E2', freq: 82.41 },
  { s: 5, name: 'La', note: 'A2', freq: 110.0 },
  { s: 4, name: 'Ré', note: 'D3', freq: 146.83 },
  { s: 3, name: 'Sol', note: 'G3', freq: 196.0 },
  { s: 2, name: 'Si', note: 'B3', freq: 246.94 },
  { s: 1, name: 'Mi aigu', note: 'E4', freq: 329.63 },
];
const NOTE_NAMES = ['Do', 'Do#', 'Ré', 'Ré#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];

/**
 * YIN fundamental frequency estimator (de Cheveigné & Kawahara 2002).
 * @returns {{freq:number, clarity:number}|null}
 */
export function yin(buf, sampleRate, minHz = 60, maxHz = 1000, threshold = 0.12) {
  const tauMin = Math.max(2, Math.floor(sampleRate / maxHz));
  const tauMax = Math.min(Math.floor(buf.length / 2), Math.ceil(sampleRate / minHz));
  const W = buf.length - tauMax;
  if (W < 64) return null;
  const d = new Float32Array(tauMax + 1);
  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0;
    for (let i = 0; i < W; i++) { const x = buf[i] - buf[i + tau]; sum += x * x; }
    d[tau] = sum;
  }
  // cumulative mean normalized difference
  let running = 0;
  const cmnd = new Float32Array(tauMax + 1);
  cmnd[0] = 1;
  for (let tau = 1; tau <= tauMax; tau++) { running += d[tau]; cmnd[tau] = running > 0 ? d[tau] * tau / running : 1; }
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (cmnd[t] < threshold) { while (t + 1 <= tauMax && cmnd[t + 1] < cmnd[t]) t++; tau = t; break; }
  }
  if (tau < 0) return null;
  // parabolic interpolation on the raw difference function (the normalized one is skewed)
  const a = d[tau - 1], b = d[tau], c = tau + 1 <= tauMax ? d[tau + 1] : d[tau];
  const den = a + c - 2 * b;
  const shift = den > 0 ? Math.max(-1, Math.min(1, (a - c) / (2 * den))) : 0;
  return { freq: sampleRate / (tau + shift), clarity: 1 - cmnd[tau] };
}

/** Nearest string of the standard tuning and the offset in cents. */
export function analyse(freq) {
  let best = STANDARD[0], bestCents = Infinity;
  for (const st of STANDARD) {
    const c = 1200 * Math.log2(freq / st.freq);
    if (Math.abs(c) < Math.abs(bestCents)) { best = st; bestCents = c; }
  }
  const midi = 69 + 12 * Math.log2(freq / 440);
  const noteName = NOTE_NAMES[((Math.round(midi) % 12) + 12) % 12];
  return { string: best, cents: bestCents, noteName, freq };
}

export class Tuner {
  constructor() {
    this.active = false;
    this.error = '';
    this.reading = null;      // { string, cents, noteName, freq } smoothed
    this._history = [];
    this._stream = null;
  }

  /** Must be called from a user gesture the first time (microphone permission). */
  async start(ctx) {
    if (this.active) return;
    this.error = '';
    try {
      this._stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (e) {
      this.error = e?.name === 'NotAllowedError' ? 'Micro refusé : autorise le micro pour le navigateur' : 'Micro indisponible';
      throw e;
    }
    this.ctx = ctx;
    this._src = ctx.createMediaStreamSource(this._stream);
    this._an = ctx.createAnalyser();
    this._an.fftSize = 2048; // ~43 ms at 48 kHz: more than two periods of the low E
    this._src.connect(this._an); // not connected to the speakers: no feedback
    this._buf = new Float32Array(this._an.fftSize);
    this.active = true;
    this.reading = null; this._history = [];
  }

  stop() {
    this.active = false;
    try { this._src?.disconnect(); } catch { /* ignore */ }
    this._stream?.getTracks().forEach((t) => t.stop());
    this._stream = null; this.reading = null;
  }

  /** Call regularly (each frame). Returns the smoothed reading or null when silent. */
  update() {
    if (!this.active) return null;
    this._an.getFloatTimeDomainData(this._buf);
    let rms = 0;
    for (let i = 0; i < this._buf.length; i++) rms += this._buf[i] * this._buf[i];
    rms = Math.sqrt(rms / this._buf.length);
    const r = rms > 0.008 ? yin(this._buf, this.ctx.sampleRate) : null;
    if (!r || r.clarity < 0.85) {
      if (this._history.length) this._history.shift();
      if (!this._history.length) this.reading = null;
      return this.reading;
    }
    this._history.push(r.freq);
    if (this._history.length > 7) this._history.shift();
    const sorted = [...this._history].sort((a, b) => a - b);
    this.reading = analyse(sorted[sorted.length >> 1]); // median: steady needle
    return this.reading;
  }
}
