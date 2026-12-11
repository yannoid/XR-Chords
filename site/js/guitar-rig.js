// The mixed-reality overlay drawn on the real guitar, in the guitar frame G
// (origin at the nut, x towards the bridge, y out of the fretboard, z towards the low E).
//
//   - colored string lines and a color legend at the nut
//   - fret lines and fret numbers along the neck
//   - one "rail" rising from each fret: notes fall down the rail of the fret to play
//   - note bars colored by string (open strings = long bar across the neck, muted = gray)
//   - fingering ghosts (finger numbers on the fretboard) and the chord name
//   - impact rings and small fireworks when a note reaches the fretboard
import * as THREE from 'three';
import { STRING_COLORS } from './settings.js';

const NUT_SPAN = 0.0355;    // m between the outer strings at the nut
const BRIDGE_SPAN = 0.0525; // m between the outer strings at the saddles

const unitBox = new THREE.BoxGeometry(1, 1, 1);

export function makeTextTexture(text, { color = '#fff', bg = null, font = 'bold 96px system-ui, sans-serif', w = 256, h = 128, stroke = 'rgba(0,0,0,0.85)' } = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  if (bg) {
    g.fillStyle = bg;
    const r = h * 0.3;
    g.beginPath(); g.roundRect(4, 4, w - 8, h - 8, r); g.fill();
  }
  g.font = font; g.textAlign = 'center'; g.textBaseline = 'middle';
  if (stroke) { g.lineWidth = 10; g.strokeStyle = stroke; g.strokeText(text, w / 2, h / 2 + 4); }
  g.fillStyle = color; g.fillText(text, w / 2, h / 2 + 4);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function sprite(tex, height, aspect = 2) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false }));
  s.scale.set(height * aspect, height, 1);
  s.renderOrder = 10;
  return s;
}

/** Box mesh stretched between two points. */
function segment(a, b, thickness, material) {
  const m = new THREE.Mesh(unitBox, material);
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  m.position.copy(a).addScaledVector(dir, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  m.scale.set(thickness, len, thickness);
  return m;
}

export class GuitarRig {
  constructor() {
    this.root = new THREE.Group();
    this.root.matrixAutoUpdate = false;
    this.static = new THREE.Group();
    this.dynamic = new THREE.Group();
    this.root.add(this.static, this.dynamic);
    this.virtualGuitar = null;
    this.L = 0.648;
    this.fretCount = 15;
    this._mirror = new THREE.Matrix4().makeScale(1, 1, -1);
    this._prevSongT = null;
    this._buildPools();
  }

  fretX(n) { return this.L * (1 - Math.pow(2, -n / 12)); }
  /** Where the finger goes for fret f (just behind the fret wire). */
  noteX(f) { return f <= 0 ? 0 : this.fretX(f - 1) + 0.62 * (this.fretX(f) - this.fretX(f - 1)); }
  stringZ(s, x) {
    const span = NUT_SPAN + (BRIDGE_SPAN - NUT_SPAN) * Math.min(1, Math.max(0, x / this.L));
    return (s - 3.5) * (span / 5);
  }
  edgeZ(x) { return this.stringZ(6, x) + 0.006; }

  /** World <- G, mirrored for left-handed guitars. */
  setPose(matrix, lefty) {
    this.root.matrix.copy(matrix);
    if (lefty) this.root.matrix.multiply(this._mirror);
    this.root.matrixWorldNeedsUpdate = true;
  }

  /** (Re)builds everything that only depends on the settings. */
  build(settings) {
    this.L = settings.scaleLength;
    this.fretCount = settings.fretCount;
    this.railHeight = settings.railHeight;
    for (const c of [...this.static.children]) {
      this.static.remove(c);
      c.traverse?.((o) => { if (o.material && o.material !== this._railMat) { o.material.map?.dispose(); o.material.dispose(); } });
    }
    const S = this.static;
    const last = this.fretX(this.fretCount);

    // Strings
    this.stringsGroup = new THREE.Group();
    this.stringMeshes = {};
    for (let s = 1; s <= 6; s++) {
      const mat = new THREE.MeshBasicMaterial({ color: STRING_COLORS[s], transparent: true, opacity: 0.45, depthWrite: false });
      const a = new THREE.Vector3(0, 0, this.stringZ(s, 0));
      const b = new THREE.Vector3(this.L, 0, this.stringZ(s, this.L));
      const m = segment(a, b, 0.0011 + (s - 1) * 0.00012, mat);
      m.userData.baseScale = m.scale.clone();
      this.stringMeshes[s] = m;
      this.stringsGroup.add(m);
    }
    this._showStrings = settings.showStrings;
    this.stringsGroup.visible = settings.showStrings;
    this.setTunerString(this._tunerString ?? null);
    S.add(this.stringsGroup);

    // Color legend at the nut (short bright strokes pointing to the headstock)
    for (let s = 1; s <= 6; s++) {
      const mat = new THREE.MeshBasicMaterial({ color: STRING_COLORS[s] });
      const z = this.stringZ(s, 0);
      S.add(segment(new THREE.Vector3(-0.05, 0.004, z), new THREE.Vector3(-0.004, 0.004, z), 0.0028, mat));
    }
    const white = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 });
    S.add(segment(new THREE.Vector3(0, 0.002, this.stringZ(1, 0) - 0.005), new THREE.Vector3(0, 0.002, this.stringZ(6, 0) + 0.005), 0.003, white));

    // Frets + numbers
    const fretMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthWrite: false });
    for (let n = 1; n <= this.fretCount; n++) {
      const x = this.fretX(n);
      S.add(segment(new THREE.Vector3(x, 0.001, this.stringZ(1, x) - 0.004), new THREE.Vector3(x, 0.001, this.stringZ(6, x) + 0.004), 0.0012, fretMat));
      const xm = (this.fretX(n - 1) + x) / 2;
      const num = sprite(makeTextTexture(String(n), { w: 128, h: 128, font: 'bold 92px system-ui, sans-serif' }), 0.011, 1);
      num.position.set(xm, 0.004, this.edgeZ(xm) + 0.012);
      S.add(num);
    }

    // Rails: one per fret (and the nut), rising along the fretboard normal.
    this._railMat ??= new THREE.MeshBasicMaterial({ color: 0x0b0b0b, transparent: true, opacity: 0.82, depthWrite: false });
    for (let n = 0; n <= this.fretCount; n++) {
      const x = this.fretX(n);
      const z = this.edgeZ(x);
      S.add(segment(new THREE.Vector3(x, 0, z), new THREE.Vector3(x, this.railHeight, z), n === 0 ? 0.0025 : 0.0016, this._railMat));
    }
    // A faint glowing line where the notes land (the "now" line on the low E edge)
    const landMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25, depthWrite: false });
    S.add(segment(new THREE.Vector3(0, 0, this.edgeZ(0)), new THREE.Vector3(last, 0, this.edgeZ(last)), 0.0015, landMat));

    if (this.virtualGuitar) { this.root.remove(this.virtualGuitar); this.virtualGuitar = null; }
    this.virtualGuitar = this._makeVirtualGuitar();
    this.virtualGuitar.visible = false;
    this.root.add(this.virtualGuitar);
  }

  setShowStrings(v) { this._showStrings = v; if (this.stringsGroup) this.stringsGroup.visible = v || this._tunerString != null; }

  /** Tuner: light up the string being tuned (null = normal display). */
  setTunerString(s) {
    if (s === this._tunerString && this._tunerApplied) return;
    this._tunerString = s; this._tunerApplied = true;
    if (!this.stringMeshes) return;
    for (const [k, m] of Object.entries(this.stringMeshes)) {
      const on = s != null && +k === s;
      m.material.opacity = s == null ? 0.45 : on ? 1 : 0.12;
      m.scale.copy(m.userData.baseScale);
      if (on) { m.scale.x *= 3; m.scale.z *= 3; }
    }
    this.stringsGroup.visible = this._showStrings || s != null;
  }

  _makeVirtualGuitar() {
    const g = new THREE.Group();
    const wood = new THREE.MeshStandardMaterial({ color: 0x6b4226, roughness: 0.7, transparent: true, opacity: 0.55 });
    const board = new THREE.MeshStandardMaterial({ color: 0x2a1a10, roughness: 0.8, transparent: true, opacity: 0.6 });
    const body = new THREE.MeshStandardMaterial({ color: 0x9c1f1f, roughness: 0.4, metalness: 0.1, transparent: true, opacity: 0.5 });
    const neckEnd = this.fretX(21);
    const neck = new THREE.Mesh(unitBox, board);
    neck.scale.set(neckEnd + 0.01, 0.006, 0.05);
    neck.position.set(neckEnd / 2 - 0.005, -0.006, 0);
    const neckBack = new THREE.Mesh(unitBox, wood);
    neckBack.scale.set(neckEnd, 0.018, 0.052);
    neckBack.position.set(neckEnd / 2, -0.018, 0);
    const head = new THREE.Mesh(unitBox, wood);
    head.scale.set(0.18, 0.014, 0.075);
    head.position.set(-0.095, -0.012, 0.01);
    const shape = new THREE.Shape();
    shape.absellipse(0, 0, 0.2, 0.165, 0, Math.PI * 2);
    const bodyMesh = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.045, bevelEnabled: false }), body);
    bodyMesh.rotation.x = Math.PI / 2;
    bodyMesh.position.set(this.L - 0.06, -0.012, 0);
    g.add(neck, neckBack, head, bodyMesh);
    return g;
  }

  _buildPools() {
    this.notePool = [];
    for (let i = 0; i < 180; i++) {
      const m = new THREE.Mesh(unitBox, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }));
      m.visible = false; m.renderOrder = 5;
      this.dynamic.add(m); this.notePool.push(m);
    }
    this.ringGeo = new THREE.RingGeometry(0.004, 0.0075, 32).rotateX(-Math.PI / 2);
    this.rings = [];
    for (let i = 0; i < 24; i++) {
      const m = new THREE.Mesh(this.ringGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      m.visible = false; m.userData.age = 1; m.renderOrder = 6;
      this.dynamic.add(m); this.rings.push(m);
    }
    // Fingering ghosts
    this.discGeo = new THREE.CircleGeometry(0.0062, 28).rotateX(-Math.PI / 2);
    this.fingerTex = [null, 1, 2, 3, 4].map((n) => n && makeTextTexture(String(n), { w: 128, h: 128, font: 'bold 100px system-ui, sans-serif', bg: 'rgba(255,255,255,0.95)', color: '#111', stroke: null }));
    this.ghosts = [];
    for (let i = 0; i < 8; i++) {
      const disc = new THREE.Mesh(this.discGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      const label = sprite(this.fingerTex[1], 0.012, 1);
      disc.visible = label.visible = false;
      disc.renderOrder = 7;
      this.dynamic.add(disc, label);
      this.ghosts.push({ disc, label });
    }
    this.chordTex = new Map();
    this.nameTex = new Map();
    this.chordLabels = [0, 1].map(() => { const s = sprite(makeTextTexture('', {}), 0.07, 0.8); s.visible = false; this.dynamic.add(s); return s; });
    // chord names travelling down the rails with their notes
    this.fallLabels = [0, 1, 2, 3, 4, 5].map(() => { const s = sprite(makeTextTexture('', {}), 0.05, 2); s.visible = false; this.dynamic.add(s); return s; });
    // Thin sustain tails behind the note heads
    this.tailPool = [];
    for (let i = 0; i < 120; i++) {
      const m = new THREE.Mesh(unitBox, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }));
      m.visible = false; m.renderOrder = 4;
      this.dynamic.add(m); this.tailPool.push(m);
    }
    // Fireworks
    this.bursts = [];
    for (let i = 0; i < 10; i++) {
      const n = 14;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      const pts = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.006, transparent: true, depthWrite: false, sizeAttenuation: true }));
      pts.visible = false; pts.frustumCulled = false;
      pts.userData = { age: 1, vel: new Float32Array(n * 3), origin: new THREE.Vector3() };
      this.dynamic.add(pts); this.bursts.push(pts);
    }
  }

  _nameTexture(name) {
    if (!this.nameTex.has(name)) this.nameTex.set(name, makeTextTexture(name, { bg: 'rgba(242,194,48,0.92)', color: '#1a1300', stroke: null, font: 'bold 84px system-ui, sans-serif' }));
    return this.nameTex.get(name);
  }

  /** Chord card: name + classic chord box (strings vertical, frets horizontal, finger numbers). */
  _chordTexture(name, shape) {
    if (this.chordTex.has(name)) return this.chordTex.get(name);
    const W = 256, H = 320;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(12,14,24,0.86)';
    g.beginPath(); g.roundRect(4, 4, W - 8, H - 8, 28); g.fill();
    g.fillStyle = '#fff'; g.font = 'bold 64px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(name, W / 2, 50);
    const frets = shape.map((n) => n.f).filter((f) => f > 0);
    // open position chords are drawn from the nut; higher shapes from their lowest fret
    const first = Math.max(...frets) <= 4 ? 1 : Math.min(...frets);
    const rows = Math.max(4, Math.max(...frets) - first + 1);
    const x0 = 48, x1 = W - 48, y0 = 100, y1 = H - 34;
    const sx = (x1 - x0) / 5, sy = (y1 - y0) / rows;
    g.strokeStyle = 'rgba(255,255,255,0.75)'; g.lineWidth = 3;
    for (let i = 0; i < 6; i++) { g.beginPath(); g.moveTo(x0 + i * sx, y0); g.lineTo(x0 + i * sx, y1); g.stroke(); }
    for (let r = 0; r <= rows; r++) { g.lineWidth = r === 0 && first === 1 ? 9 : 3; g.beginPath(); g.moveTo(x0, y0 + r * sy); g.lineTo(x1, y0 + r * sy); g.stroke(); }
    if (first > 1) { g.fillStyle = '#cfd3ff'; g.font = 'bold 30px system-ui'; g.textAlign = 'right'; g.fillText(String(first), x0 - 10, y0 + sy / 2); }
    const used = new Set(shape.map((n) => n.s));
    g.font = 'bold 26px system-ui'; g.textAlign = 'center';
    for (let s = 6; s >= 1; s--) {
      const x = x0 + (6 - s) * sx;
      if (!used.has(s)) { g.fillStyle = 'rgba(255,255,255,0.55)'; g.fillText('×', x, y0 - 16); }
    }
    for (const n of shape) {
      const x = x0 + (6 - n.s) * sx;
      if (n.f === 0) { g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.arc(x, y0 - 16, 9, 0, 7); g.stroke(); continue; }
      const y = y0 + (n.f - first + 0.5) * sy;
      g.fillStyle = '#' + STRING_COLORS[n.s].toString(16).padStart(6, '0');
      g.beginPath(); g.arc(x, y, 19, 0, Math.PI * 2); g.fill();
      if (n.finger) { g.fillStyle = '#111'; g.font = 'bold 26px system-ui'; g.fillText(String(n.finger), x, y + 1); }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    this.chordTex.set(name, tex);
    return tex;
  }

  _flash(x, z, color) {
    const r = this.rings.find((m) => m.userData.age >= 1) || this.rings[0];
    r.position.set(x, 0.002, z);
    r.material.color.setHex(color);
    r.userData.age = 0; r.visible = true;
  }

  _firework(x, z, color) {
    const b = this.bursts.find((p) => p.userData.age >= 1) || this.bursts[0];
    const pos = b.geometry.attributes.position.array, vel = b.userData.vel;
    for (let i = 0; i < pos.length; i += 3) {
      pos[i] = x; pos[i + 1] = 0.004; pos[i + 2] = z;
      const a = Math.random() * Math.PI * 2, sp = 0.15 + Math.random() * 0.25;
      vel[i] = Math.cos(a) * sp * 0.5; vel[i + 1] = 0.25 + Math.random() * 0.35; vel[i + 2] = Math.sin(a) * sp * 0.5;
    }
    b.geometry.attributes.position.needsUpdate = true;
    b.material.color.setHex(color);
    b.userData.age = 0; b.visible = true;
  }

  /**
   * @param song     compiled song (or null)
   * @param t        song time (s, score time)
   * @param rate     playback rate
   */
  update(song, t, rate, settings, dt) {
    const speed = settings.noteSpeed / Math.max(0.05, rate); // m per score-second
    const H = this.railHeight;
    let used = 0, usedTails = 0;
    const lastX = this.fretX(Math.min(12, this.fretCount));
    const prevT = this._prevSongT;
    const crossed = (nt) => prevT !== null && prevT < nt && nt <= t && t - prevT < 0.5;
    if (song) {
      const tMax = t + H / speed;
      for (const n of song.notes) {
        if (n.t > tMax) break;
        const tEnd = n.t + Math.max(0.05, n.d * 0.88);
        if (tEnd < t) continue;
        if (used >= this.notePool.length) break;
        const yStart = (n.t - t) * speed, yEnd = (tEnd - t) * speed;
        const y0 = Math.max(0, yStart), y1 = Math.min(H, yEnd);
        const m = this.notePool[used++];
        m.visible = true;
        const fade = Math.min(1, (H - y0) / 0.15);
        const active = yStart <= 0;
        const mat = m.material;
        if (n.muted) {
          const ss = n.strings.length ? n.strings : [4, 5, 6];
          const fmin = Math.min(...n.hand.map((h) => h.f).filter((f) => f > 0), 99);
          const x = fmin < 99 ? this.noteX(fmin) : this.noteX(1);
          const z0 = this.stringZ(Math.min(...ss), x), z1 = this.stringZ(Math.max(...ss), x);
          m.position.set(x, y0 + 0.004, (z0 + z1) / 2);
          m.scale.set(0.009, 0.006, Math.abs(z1 - z0) + 0.012);
          mat.color.setHex(0x9aa0a6);
          mat.opacity = 0.85 * fade;
          if (crossed(n.t)) this._flash(x, (z0 + z1) / 2, 0xcccccc);
        } else if (n.f === 0 && n.chord) {
          // open string inside a chord: short head falling on the nut lane, onto the color legend
          const x = -0.016, z = this.stringZ(n.s, 0);
          const headLen = Math.max(0.012, Math.min(0.04, y1 - y0));
          m.position.set(x, y0 + headLen / 2, z);
          m.scale.set(0.012, headLen, 0.0075);
          mat.color.setHex(STRING_COLORS[n.s]);
          if (active) mat.color.lerp(new THREE.Color(0xffffff), 0.35);
          mat.opacity = (active ? 1 : 0.95) * fade;
          if (crossed(n.t)) this._flash(x, z, STRING_COLORS[n.s]);
        } else if (n.f === 0) {
          const z = this.stringZ(n.s, lastX / 2);
          m.position.set(lastX / 2 + 0.005, y0 + 0.004, z);
          m.scale.set(lastX, 0.007, 0.006);
          mat.color.setHex(STRING_COLORS[n.s]);
          mat.opacity = (active ? 1 : 0.9) * fade;
          if (crossed(n.t)) this._flash(lastX / 2, z, STRING_COLORS[n.s]);
        } else {
          const x = this.noteX(n.f), z = this.stringZ(n.s, x);
          // Note head: a short bright block; long notes get a thin sustain tail above it.
          const HEAD = 0.05;
          const headLen = Math.max(0.012, Math.min(HEAD, y1 - y0));
          m.position.set(x, y0 + headLen / 2, z);
          m.scale.set(0.012, headLen, 0.0075);
          mat.color.setHex(STRING_COLORS[n.s]);
          if (active) mat.color.lerp(new THREE.Color(0xffffff), 0.35);
          mat.opacity = (active ? 1 : 0.95) * fade;
          if (y1 - y0 > HEAD + 0.01 && usedTails < this.tailPool.length) {
            const tail = this.tailPool[usedTails++];
            const ta = y0 + headLen, tb = y1;
            tail.visible = true;
            tail.position.set(x, (ta + tb) / 2, z);
            tail.scale.set(0.0035, tb - ta, 0.0035);
            tail.material.color.setHex(STRING_COLORS[n.s]);
            tail.material.opacity = 0.7 * fade;
          }
          if (crossed(n.t)) {
            this._flash(x, z, STRING_COLORS[n.s]);
            if (settings.fireworks && (!n.chord || n.finger === 1)) this._firework(x, z, STRING_COLORS[n.s]);
          }
        }
      }
    }
    for (let i = used; i < this.notePool.length; i++) this.notePool[i].visible = false;
    for (let i = usedTails; i < this.tailPool.length; i++) this.tailPool[i].visible = false;

    // Fingering, for anticipation:
    //  - current chord: colored discs where each finger goes (finger number above) + chord card;
    //  - next chord: its card is always shown above the current one (sharper as it gets closer),
    //    and its fingering ghost appears `chordLeadSec` (real seconds) before the change;
    //  - every chord change also has its name falling down the rails with its first strum.
    let gi = 0, li = 0, fi = 0;
    if (song) {
      const lead = (settings.chordLeadSec ?? 3) * rate;           // score seconds
      const cur = song.chords.find((c) => t >= c.t && t < c.t + c.d) || null;
      const next = song.chords.find((c) => c.t > t && c !== cur) || null;
      const minFret = (c) => Math.min(...c.shape.filter((n) => n.f > 0).map((n) => n.f), 99);
      const ghost = (c, strong) => {
        const order = c.shape.filter((n) => n.f > 0).sort((a, b) => b.s - a.s);
        order.forEach((n, k) => {
          if (gi >= this.ghosts.length) return;
          const g = this.ghosts[gi++];
          const x = this.noteX(n.f), z = this.stringZ(n.s, x);
          g.disc.position.set(x, 0.0015, z);
          g.disc.material.color.setHex(STRING_COLORS[n.s]);
          g.disc.material.opacity = strong ? 0.95 : 0.4;
          g.disc.visible = true;
          g.label.material.map = this.fingerTex[n.finger] || this.fingerTex[1];
          g.label.material.opacity = strong ? 1 : 0.5;
          g.label.position.set(x, 0.012 + k * 0.011, z);
          g.label.scale.setScalar(strong ? 0.011 : 0.009);
          g.label.visible = n.finger > 0;
        });
      };
      const card = (c, main, opacity) => {
        if (li >= this.chordLabels.length) return;
        const lab = this.chordLabels[li++];
        const mf = minFret(c), x = this.noteX(mf < 99 ? mf : 1);
        lab.material.map = this._chordTexture(c.name, c.shape);
        lab.material.opacity = opacity;
        const h = main ? 0.07 : 0.055;
        lab.scale.set(h * 0.8, h, 1);
        lab.position.set(x - 0.015, main ? 0.07 : 0.16, this.edgeZ(x) + 0.05);
        lab.visible = true;
      };
      if (cur) { ghost(cur, true); card(cur, true, 1); }
      if (next) {
        const until = next.t - t;                                   // score seconds before the change
        const k = THREE.MathUtils.clamp(1 - until / (lead * 2.5), 0, 1);
        if (until <= lead && (!cur || next.name !== cur.name)) ghost(next, !cur);
        card(next, !cur, cur ? 0.45 + 0.5 * k : 1);
      }
      // chord names falling with the first strum of each chord change
      const tMax = t + H / speed;
      for (const c of song.chords) {
        if (c.t <= t) continue;
        if (c.t > tMax || fi >= this.fallLabels.length) break;
        const y = (c.t - t) * speed;
        const mf = minFret(c), x = mf < 99 ? this.noteX(mf) : -0.016;
        const s = this.fallLabels[fi++];
        s.material.map = this._nameTexture(c.name);
        s.material.opacity = Math.min(1, (H - y) / 0.15);
        s.position.set(x, y + 0.045, this.edgeZ(x) + 0.04);
        s.visible = true;
      }
    }
    for (; gi < this.ghosts.length; gi++) { this.ghosts[gi].disc.visible = false; this.ghosts[gi].label.visible = false; }
    for (; li < this.chordLabels.length; li++) this.chordLabels[li].visible = false;
    for (; fi < this.fallLabels.length; fi++) this.fallLabels[fi].visible = false;

    // Effects
    for (const r of this.rings) {
      if (r.userData.age >= 1) { r.visible = false; continue; }
      r.userData.age += dt / 0.3;
      const k = r.userData.age;
      r.scale.setScalar(1 + k * 2.2);
      r.material.opacity = Math.max(0, 1 - k);
    }
    for (const b of this.bursts) {
      if (b.userData.age >= 1) { b.visible = false; continue; }
      b.userData.age += dt / 0.6;
      const pos = b.geometry.attributes.position.array, vel = b.userData.vel;
      for (let i = 0; i < pos.length; i += 3) {
        pos[i] += vel[i] * dt; pos[i + 1] += vel[i + 1] * dt; pos[i + 2] += vel[i + 2] * dt;
        vel[i + 1] -= 0.6 * dt;
      }
      b.geometry.attributes.position.needsUpdate = true;
      b.material.opacity = Math.max(0, 1 - b.userData.age);
    }
    this._prevSongT = t;
  }
}
