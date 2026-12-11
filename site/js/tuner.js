// Guitar tuner: microphone -> band-pass -> YIN pitch detection -> nearest string of the
// standard tuning. Tuned for quiet sources (an unplugged electric guitar heard by the headset
// microphones half a meter away): low level gate, automatic gain, best-period fallback.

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
 * Takes the first dip under `threshold`; if there is none (weak, noisy sound) it falls back to
 * the deepest dip. Also guards against octave-up errors when the fundamental is weak.
 * @returns {{freq:number, clarity:number}|null}
 */
export function yin(buf, sampleRate, minHz = 60, maxHz = 900, threshold = 0.15) {
  const tauMin = Math.max(2, Math.floor(sampleRate / maxHz));
  const tauMax = Math.min(Math.floor(buf.length / 2), Math.ceil(sampleRate / minHz));
  const W = buf.length - tauMax;
  if (W < 64) return null;
  const d = new Float32Array(tauMax + 2);
  for (let tau = 1; tau <= tauMax + 1 && tau < buf.length - W; tau++) {
    let sum = 0;
    for (let i = 0; i < W; i++) { const x = buf[i] - buf[i + tau]; sum += x * x; }
    d[tau] = sum;
  }
  // cumulative mean normalized difference
  let running = 0;
  const cmnd = new Float32Array(tauMax + 2);
  cmnd[0] = 1;
  for (let tau = 1; tau <= tauMax; tau++) { running += d[tau]; cmnd[tau] = running > 0 ? d[tau] * tau / running : 1; }
  const localMin = (t) => { while (t + 1 <= tauMax && cmnd[t + 1] < cmnd[t]) t++; return t; };
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) if (cmnd[t] < threshold) { tau = localMin(t); break; }
  if (tau < 0) { // no clear dip: deepest one
    let best = tauMin;
    for (let t = tauMin + 1; t <= tauMax; t++) if (cmnd[t] < cmnd[best]) best = t;
    tau = best;
  }
  // weak fundamental: a clearly deeper dip at twice the period means we found the octave above
  const t2 = 2 * tau;
  if (t2 + 2 <= tauMax) {
    let b = t2 - 2;
    for (let t = t2 - 2; t <= t2 + 2; t++) if (cmnd[t] < cmnd[b]) b = t;
    if (cmnd[b] < cmnd[tau] - 0.04) tau = localMin(b);
  }
  if (tau <= 1 || tau >= tauMax) return null;
  // parabolic interpolation on the raw difference function (the normalized one is skewed)
  const a = d[tau - 1], b = d[tau], c = d[tau + 1];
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
    this.level = 0;           // input level 0..1 (for the meter), from -70 dBFS to -10 dBFS
    this._history = [];
    this._stream = null;
  }

  /** Must be called from a user gesture the first time (microphone permission). */
  async start(ctx) {
    if (this.active) return;
    this.error = '';
    try {
      // Raw microphone: every "voice" processing (echo cancel, noise suppression, gain control)
      // is off, they treat a sustained guitar note as noise. Quiet sounds are handled below by an
      // adaptive level gate (pitch detection does not care about the volume).
      this._stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      });
    } catch (e) {
      this.error = e?.name === 'NotAllowedError' ? 'Micro refusé : autorise le micro pour le navigateur' : 'Micro indisponible';
      throw e;
    }
    this.ctx = ctx;
    if (ctx.state !== 'running') { try { await ctx.resume(); } catch { /* ignore */ } }
    this._src = ctx.createMediaStreamSource(this._stream);
    // Keep the guitar range only: below the low E rumble, above the high harmonics hiss.
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 60; hp.Q.value = 0.7;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1400; lp.Q.value = 0.7;
    this._an = ctx.createAnalyser();
    this._an.fftSize = 8192; // ~170 ms at 48 kHz: many periods, much better on weak sounds
    // Silent connection to the output so the browser always processes the branch (no feedback).
    this._mute = ctx.createGain(); this._mute.gain.value = 0;
    this._src.connect(hp).connect(lp).connect(this._an).connect(this._mute).connect(ctx.destination);
    this._nodes = [this._src, hp, lp, this._an, this._mute];
    this._buf = new Float32Array(this._an.fftSize);
    this._half = new Float32Array(this._an.fftSize / 2); // decimated by 2 (low-passed above)
    this.active = true;
    this.reading = null; this._history = []; this.level = 0;
  }

  stop() {
    this.active = false;
    for (const n of this._nodes || []) { try { n.disconnect(); } catch { /* ignore */ } }
    this._nodes = [];
    this._stream?.getTracks().forEach((t) => t.stop());
    this._stream = null; this.reading = null; this.level = 0;
  }

  /** True when the microphone seems to deliver nothing at all (muted headset microphone...). */
  get silent() { return this.active && this._peak !== undefined && this._peak < 1e-6; }

  /** Call regularly (each frame). Returns the smoothed reading or null when nothing is heard. */
  update() {
    if (!this.active) return null;
    const buf = this._buf;
    this._an.getFloatTimeDomainData(buf);
    let mean = 0, peak = 0;
    for (let i = 0; i < buf.length; i++) mean += buf[i];
    mean /= buf.length;
    let rms = 0;
    for (let i = 0; i < buf.length; i++) { buf[i] -= mean; rms += buf[i] * buf[i]; peak = Math.max(peak, Math.abs(buf[i])); }
    rms = Math.sqrt(rms / buf.length);
    this._peak = this._peak === undefined ? peak : Math.max(peak, this._peak * 0.98);
    // meter
    const db = 20 * Math.log10(rms + 1e-9);
    this.level = Math.max(0, Math.min(1, (db + 70) / 60));
    // Pitch detection does not care about the volume and pure noise is rejected by the
    // periodicity (clarity) test: only true silence is skipped.
    const loud = rms > 0.0002;
    let r = null;
    if (loud) {
      const h = this._half; // 2:1 decimation: 4x less work, guitar notes stay well below Nyquist
      for (let i = 0; i < h.length; i++) h[i] = 0.5 * (buf[2 * i] + buf[2 * i + 1]);
      r = yin(h, this.ctx.sampleRate / 2);
    }
    if (!r || r.clarity < 0.55 || r.freq < 65 || r.freq > 700) {
      if (this._history.length) this._history.shift();
      if (!this._history.length) this.reading = null;
      return this.reading;
    }
    this._history.push(r.freq);
    if (this._history.length > 5) this._history.shift();
    const sorted = [...this._history].sort((a, b) => a - b);
    this.reading = analyse(sorted[sorted.length >> 1]); // median: steady needle
    return this.reading;
  }
}
