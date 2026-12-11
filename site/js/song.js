// Song format "chordxr-song/1" and its compiler into timed note events.
//
// A bar is a list of tokens "<what>/<duration>":
//   F5/8      chord shape "F5" (from song.shapes) for an eighth note
//   x/8       muted strum (hand stays where the previous chord was)
//   -/4       rest
//   6:3/8     single note: string 6, fret 3 (optionally 6:3:1/8 to give the finger)
//   0:5/4     (string 5 open) -> "5:0/4"
// Durations: 1 whole, 2 half, 4 quarter, 8 eighth, 16 sixteenth, dotted with a trailing "." (4.)

export const OPEN_MIDI = { 1: 64, 2: 59, 3: 55, 4: 50, 5: 45, 6: 40 }; // standard tuning

function parseDuration(d) {
  const dotted = d.endsWith('.');
  const n = parseInt(d, 10);
  if (!n) throw new Error('durée invalide : ' + d);
  return (4 / n) * (dotted ? 1.5 : 1); // in beats (quarter notes)
}

/**
 * @returns {{ title, artist, bpm, beat, duration, notes: Note[], chords: Chord[], sections: {t, name, tone}[] , bars: number[] }}
 * Note  = { t, d, s, f, finger, chord, muted, tone }   (seconds, song time at 100 %)
 * Chord = { t, d, name, shape }
 */
export function compileSong(song) {
  const beat = 60 / song.bpm;
  const notes = [], chords = [], sections = [], bars = [];
  let tBeats = 0;
  let lastShape = null;
  for (const sec of song.sections) {
    const tone = sec.tone || 'clean';
    sections.push({ t: tBeats * beat, name: sec.name, tone });
    for (let r = 0; r < (sec.repeat || 1); r++) {
      for (const bar of sec.bars) {
        bars.push(tBeats * beat);
        for (const tok of bar.trim().split(/\s+/)) {
          const [what, dur] = tok.split('/');
          const d = parseDuration(dur || '4');
          const t = tBeats * beat, ds = d * beat;
          if (what === '-') {
            // the fretting hand stays on the chord during a rest
            const prev = chords[chords.length - 1];
            if (prev && Math.abs(prev.t + prev.d - t) < 1e-6) prev.d += ds;
          }
          else if (what === 'x') {
            const shape = lastShape || [];
            notes.push({ t, d: Math.min(ds, beat / 2), s: 0, f: 0, muted: true, strings: shape.map((n) => n.s), hand: shape, tone });
          } else if (/^\d:\d+(:\d)?$/.test(what)) {
            const [s, f, finger] = what.split(':').map(Number);
            notes.push({ t, d: ds, s, f, finger: finger || 0, tone });
          } else {
            const shape = song.shapes?.[what];
            if (!shape) throw new Error('accord inconnu : ' + what);
            lastShape = shape;
            const prev = chords[chords.length - 1];
            // Consecutive strums of the same chord are merged into one chord window (for the fingering ghost).
            if (prev && prev.name === what && Math.abs(prev.t + prev.d - t) < 1e-6) prev.d += ds;
            else chords.push({ t, d: ds, name: what, shape });
            for (const n of shape) notes.push({ t, d: ds, s: n.s, f: n.f, finger: n.finger || 0, chord: what, tone });
          }
          tBeats += d;
        }
      }
    }
  }
  // Muted strums keep the hand on the chord before them: extend that chord's window over them.
  for (const n of notes) if (n.muted) {
    const c = [...chords].reverse().find((c) => c.t <= n.t);
    if (c && c.t + c.d < n.t + n.d) c.d = n.t + n.d - c.t;
  }
  notes.sort((a, b) => a.t - b.t || a.s - b.s);
  return {
    id: song.id, title: song.title, artist: song.artist, arrangement: song.arrangement,
    bpm: song.bpm, beat, duration: tBeats * beat, notes, chords, sections, bars,
  };
}

export async function loadSong(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('morceau introuvable : ' + url);
  return compileSong(await res.json());
}

export function midiOf(s, f) { return OPEN_MIDI[s] + f; }
export function freqOf(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }

/**
 * Song clock driven by the AudioContext clock (stable, independent of the frame rate).
 * songTime is in "score seconds" (at 100 % speed); real time runs `rate` times slower/faster.
 */
export class SongPlayer {
  constructor(audio) {
    this.audio = audio;
    this.song = null;
    this.rate = 0.7;
    this.playing = false;
    this.loop = true;
    this._t0 = 0;          // audio time when songTime == _s0
    this._s0 = 0;
    this._paused = 0;      // songTime while paused
    this._scheduledUntil = -Infinity;
    this.countInBeats = 4;
    this.onSection = null;
  }
  setSong(song) { this.song = song; this.stop(); }
  get now() { return this.audio.ctx ? this.audio.ctx.currentTime : performance.now() / 1000; }
  get time() { return this.playing ? this._s0 + (this.now - this._t0) * this.rate : this._paused; }

  play() {
    if (!this.song || this.playing) return;
    this.audio.resume();
    let start = this._paused;
    if (start <= 0 || start >= this.song.duration) start = -this.countInBeats * this.song.beat;
    this._s0 = start; this._t0 = this.now + 0.05;
    this._scheduledUntil = start - 1e-6;
    this.playing = true;
  }
  pause() { if (!this.playing) return; this._paused = this.time; this.playing = false; this.audio.stopAll(); }
  toggle() { this.playing ? this.pause() : this.play(); }
  stop() { this.playing = false; this._paused = 0; this.audio?.stopAll(); }
  restart() { this.stop(); this.play(); }
  seek(t) {
    const was = this.playing;
    this.playing = false; this.audio.stopAll();
    this._paused = Math.max(0, Math.min(t, this.song ? this.song.duration - 0.01 : 0));
    if (was) { this._s0 = this._paused; this._t0 = this.now + 0.05; this._scheduledUntil = this._paused - 1e-6; this.playing = true; }
  }
  setRate(r) {
    const t = this.time;
    this.rate = r;
    if (this.playing) { this._s0 = t; this._t0 = this.now; }
  }

  /** Schedules audio a little ahead of time. Call often (every frame). */
  tick(settings) {
    if (!this.playing || !this.song) return;
    const song = this.song;
    const t = this.time;
    if (t >= song.duration + 0.5) {
      if (this.loop) { this._paused = 0; this.playing = false; this.play(); }
      else { this.stop(); }
      return;
    }
    const horizon = t + 0.15 * this.rate;
    const toAudio = (st) => this._t0 + (st - this._s0) / this.rate;
    // metronome (also gives the count-in)
    if (settings.metronome || t < 0) {
      const b = song.beat;
      let k = Math.ceil(this._scheduledUntil / b - 1e-9);
      for (; k * b < horizon; k++) {
        if (k * b <= this._scheduledUntil) continue;
        this.audio.click(toAudio(k * b), ((k % 4) + 4) % 4 === 0);
      }
    }
    if (settings.guideAudio) {
      for (const n of song.notes) {
        if (n.t <= this._scheduledUntil) continue;
        if (n.t > horizon) break;
        // chords are strummed from the low string to the high one
        const when = toAudio(n.t) + (n.chord ? (6 - n.s) * 0.012 : 0);
        if (n.muted) this.audio.mute(when);
        else this.audio.pluck(midiOf(n.s, n.f), when, Math.max(0.12, n.d / this.rate), n.tone === 'drive');
      }
    }
    this._scheduledUntil = horizon;
  }

  sectionAt(t) {
    if (!this.song) return null;
    let cur = this.song.sections[0];
    for (const s of this.song.sections) if (s.t <= t) cur = s;
    return cur;
  }
}
