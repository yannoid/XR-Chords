// Guide audio: plucked strings (Karplus-Strong, rendered once per pitch), muted strums
// and a metronome. No recorded music is used.
import { freqOf } from './song.js';

export class GuideAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.cleanBus = null;
    this.driveBus = null;
    this.cache = new Map();
    this.active = new Set();
    this.volume = 0.7;
  }

  /** Must be called from a user gesture at least once. */
  resume() {
    if (!this.ctx) this._init();
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }

  _init() {
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4;
    this.master.connect(comp).connect(ctx.destination);
    this.cleanBus = ctx.createGain();
    this.cleanBus.gain.value = 0.9;
    this.cleanBus.connect(this.master);
    // A small crunch for the "saturé" sections.
    const pre = ctx.createGain(); pre.gain.value = 4;
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) { const x = (i / (curve.length - 1)) * 2 - 1; curve[i] = Math.tanh(2.5 * x); }
    shaper.curve = curve; shaper.oversample = '2x';
    const tone = ctx.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = 3200;
    const post = ctx.createGain(); post.gain.value = 0.32;
    pre.connect(shaper).connect(tone).connect(post).connect(this.master);
    this.driveBus = pre;
  }

  _buffer(midi) {
    if (this.cache.has(midi)) return this.cache.get(midi);
    const ctx = this.ctx, sr = ctx.sampleRate;
    const len = Math.floor(sr * 2.2);
    const buf = ctx.createBuffer(1, len, sr);
    const y = buf.getChannelData(0);
    // Karplus-Strong with an exact fractional loop delay: the two-tap average adds half a
    // sample, so the loop delay is D + 0.5 = one period (measured in tune to 0.1 cent).
    const D = sr / freqOf(midi) - 0.5;
    const L = Math.ceil(D) + 2;
    let prev = 0;
    for (let i = 0; i < L; i++) { // pick noise, slightly low-passed
      const r = Math.random() * 2 - 1; prev = prev * 0.5 + r * 0.5; y[i] = prev;
    }
    const decay = 0.996 - Math.min(0.006, midi * 0.00004);
    const at = (t) => { const i0 = Math.floor(t), fr = t - i0; return y[i0] * (1 - fr) + y[i0 + 1] * fr; };
    for (let i = L; i < len; i++) y[i] = decay * 0.5 * (at(i - D) + at(i - D - 1));
    this.cache.set(midi, buf);
    return buf;
  }

  pluck(midi, when, dur, drive = false) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this._buffer(midi);
    const g = ctx.createGain();
    const t0 = Math.max(when, ctx.currentTime);
    const end = t0 + Math.min(dur, 2.0);
    g.gain.setValueAtTime(drive ? 0.5 : 0.42, t0);
    g.gain.setTargetAtTime(0, end, 0.05);
    src.connect(g).connect(drive ? this.driveBus : this.cleanBus);
    src.start(t0);
    src.stop(end + 0.4);
    this._track(src);
  }

  mute(when) {
    if (!this.ctx) return;
    const ctx = this.ctx, sr = ctx.sampleRate;
    const len = Math.floor(sr * 0.07);
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sr * 0.012));
    const src = ctx.createBufferSource(); src.buffer = buf;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.8;
    const g = ctx.createGain(); g.gain.value = 0.55;
    src.connect(f).connect(g).connect(this.master);
    src.start(Math.max(when, ctx.currentTime));
    this._track(src);
  }

  click(when, accent) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = accent ? 1760 : 1175;
    const t0 = Math.max(when, ctx.currentTime);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(accent ? 0.35 : 0.2, t0 + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.06);
    o.connect(g).connect(this.master);
    o.start(t0); o.stop(t0 + 0.08);
    this._track(o);
  }

  _track(node) {
    this.active.add(node);
    node.onended = () => this.active.delete(node);
  }

  stopAll() {
    for (const n of this.active) { try { n.stop(); } catch { /* already stopped */ } }
    this.active.clear();
  }
}
