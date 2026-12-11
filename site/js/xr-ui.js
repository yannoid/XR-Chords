// Floating menu panel for the immersive session, drawn on a canvas texture.
// Works with controllers and with hand tracking (pinch = select) through the WebXR target ray.
import * as THREE from 'three';

const W = 1200, H = 560;          // canvas pixels
const PW = 0.5, PH = PW * H / W;  // panel size in meters

export class XRPanel {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = W; this.canvas.height = H;
    this.g = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(PW, PH),
      new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide }),
    );
    this.mesh.renderOrder = 20;
    this.buttons = [];
    this.hover = new Map();           // controller index -> button id
    this.state = {};
    this.placed = false;
    this._offSince = 0;
    this.onAction = null;
    this.raycaster = new THREE.Raycaster();
    this._dirty = true;
  }

  /** Places the panel in front of the viewer, slightly below eye level. */
  placeInFront(viewer) {
    const pos = new THREE.Vector3().setFromMatrixPosition(viewer);
    const fwd = new THREE.Vector3(0, 0, -1).transformDirection(viewer);
    fwd.y = 0; if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1); fwd.normalize();
    this.mesh.position.copy(pos).addScaledVector(fwd, 0.6).add(new THREE.Vector3(0, -0.1, 0));
    this.mesh.lookAt(pos.x, this.mesh.position.y + 0.08, pos.z);
    this.placed = true;
  }

  /** Brings the panel back if it stayed far out of view (yaw) for a while. */
  lazyFollow(viewer, now) {
    if (!this.placed) { this.placeInFront(viewer); return; }
    const head = new THREE.Vector3().setFromMatrixPosition(viewer);
    const fwd = new THREE.Vector3(0, 0, -1).transformDirection(viewer); fwd.y = 0; fwd.normalize();
    const to = new THREE.Vector3().subVectors(this.mesh.position, head); to.y = 0; to.normalize();
    const off = fwd.dot(to) < Math.cos(THREE.MathUtils.degToRad(75));
    if (!off) { this._offSince = 0; return; }
    if (!this._offSince) this._offSince = now;
    if (now - this._offSince > 3000) { this.placeInFront(viewer); this._offSince = 0; }
  }

  setState(s) {
    const key = JSON.stringify(s, (k, v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v));
    if (key !== this._lastKey) { this._lastKey = key; this.state = s; this._dirty = true; }
  }

  /** Ray from a controller (THREE.Object3D target ray) -> button id under it. */
  pick(controller) {
    const m = controller.matrixWorld;
    const origin = new THREE.Vector3().setFromMatrixPosition(m);
    const dir = new THREE.Vector3(0, 0, -1).transformDirection(m);
    this.raycaster.set(origin, dir);
    const hit = this.raycaster.intersectObject(this.mesh, false)[0];
    if (!hit || !hit.uv) return { hit: null, id: null };
    const px = hit.uv.x * W, py = (1 - hit.uv.y) * H;
    const b = this.buttons.find((b) => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h);
    return { hit, id: b ? b.id : '__panel' };
  }

  setHover(index, id) {
    if (this.hover.get(index) !== id) { this.hover.set(index, id); this._dirty = true; }
  }

  click(id) { if (id && id !== '__panel') this.onAction?.(id); }

  _btn(id, x, y, w, h, label, { on = false, accent = false, small = false } = {}) {
    const g = this.g;
    const hovered = [...this.hover.values()].includes(id);
    this.buttons.push({ id, x, y, w, h });
    g.fillStyle = accent ? (hovered ? '#ffd84a' : '#f2c230') : on ? (hovered ? '#3fe08f' : '#24b870') : (hovered ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.14)');
    g.beginPath(); g.roundRect(x, y, w, h, 16); g.fill();
    g.fillStyle = accent ? '#1a1300' : '#fff';
    g.font = `${small ? 600 : 700} ${small ? 28 : 34}px system-ui, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(label, x + w / 2, y + h / 2 + 1);
  }

  _text(t, x, y, { size = 28, color = '#fff', weight = 500, align = 'left' } = {}) {
    const g = this.g;
    g.font = `${weight} ${size}px system-ui, sans-serif`;
    g.fillStyle = color; g.textAlign = align; g.textBaseline = 'alphabetic';
    g.fillText(t, x, y);
  }

  redraw() {
    const g = this.g, s = this.state;
    this.buttons = [];
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(14,16,28,0.9)';
    g.beginPath(); g.roundRect(0, 0, W, H, 36); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = 3; g.stroke();

    this._text('ChordXR', 36, 64, { size: 44, weight: 800 });
    this._btn('exit', W - 170, 22, 140, 60, 'Quitter', { small: true });
    // QR status: the only thing worth knowing
    g.fillStyle = s.tracking ? '#24b870' : '#b8862a';
    g.beginPath(); g.roundRect(250, 26, 560, 54, 27); g.fill();
    this._text(s.tracking ? 'QR vu ✓' : s.qrMessage || 'Vise ton QR code', 530, 64, { size: 30, weight: 800, align: 'center', color: '#fff' });

    if (s.tunerOn) { this._drawTuner(s); return; }

    // Song + tuner
    this._btn('song', 36, 110, 830, 70, `♪ ${s.songTitle || ''}   ▸`, { small: true });
    this._btn('tuner', 882, 110, 282, 70, 'Accordeur', { small: true });

    // Transport
    const y0 = 200;
    this._btn('restart', 36, y0, 170, 90, '⏮ Début');
    this._btn('play', 222, y0, 300, 90, s.playing ? '⏸ Pause' : '▶ Jouer', { accent: true });
    this._btn('slower', 540, y0, 90, 90, '−');
    this._text(`${Math.round((s.rate || 1) * 100)} %`, 700, y0 + 60, { size: 38, weight: 800, align: 'center' });
    this._btn('faster', 770, y0, 90, 90, '+');
    this._btn('loop', 878, y0, 286, 90, 'Boucle', { on: s.loop });

    // Progress
    const py = y0 + 112;
    g.fillStyle = 'rgba(255,255,255,0.15)'; g.beginPath(); g.roundRect(36, py, 1128, 14, 7); g.fill();
    g.fillStyle = '#f2c230'; g.beginPath(); g.roundRect(36, py, Math.max(14, 1128 * (s.progress || 0)), 14, 7); g.fill();
    this._text(s.message || s.sectionName || '', 36, py + 52, { size: 28, color: s.message ? '#ffd84a' : '#cfd3ff', weight: 600 });
    this._text(s.timeText || '', 1164, py + 52, { size: 28, color: '#cfd3ff', weight: 600, align: 'right' });

    // Options
    const y1 = py + 84;
    this._btn('guide', 36, y1, 270, 76, 'Guide audio', { on: s.guideAudio, small: true });
    this._btn('metro', 322, y1, 270, 76, 'Métronome', { on: s.metronome, small: true });
    this._btn('fireworks', 608, y1, 270, 76, 'Étincelles', { on: s.fireworks, small: true });
    this._btn('place', 894, y1, 270, 76, 'Sans QR : test', { small: true, on: s.manual });
  }

  _drawTuner(s) {
    const g = this.g, r = s.tuner;
    this._btn('tuner', 36, 110, 260, 70, '◂ Retour', { small: true });
    // microphone level: tells "nothing reaches the mic" apart from "heard but not recognized"
    this._text('micro', 330, 156, { size: 26, color: '#aab', weight: 600 });
    g.fillStyle = 'rgba(255,255,255,0.12)'; g.beginPath(); g.roundRect(420, 130, 744, 30, 15); g.fill();
    const lv = Math.max(0, Math.min(1, s.tunerLevel || 0));
    g.fillStyle = lv > 0.85 ? '#ff6b6b' : lv > 0.25 ? '#3fe08f' : '#ffd84a';
    g.beginPath(); g.roundRect(420, 130, Math.max(30, 744 * lv), 30, 15); g.fill();
    if (s.tunerError) { this._text(s.tunerError, 600, 320, { size: 32, color: '#ff6b6b', weight: 700, align: 'center' }); return; }
    if (!r) {
      this._text('Joue une corde à vide, laisse-la sonner', 600, 300, { size: 38, color: '#cfd3ff', weight: 700, align: 'center' });
      this._text(lv < 0.04 ? 'Le micro n\'entend presque rien : vérifie qu\'il n\'est pas coupé dans le casque' : 'Accordage standard : Mi La Ré Sol Si Mi', 600, 360, { size: 26, color: lv < 0.04 ? '#ffd84a' : '#aab', weight: 600, align: 'center' });
      return;
    }
    const col = '#' + r.color.toString(16).padStart(6, '0');
    // string badge
    g.fillStyle = col; g.beginPath(); g.arc(110, 290, 62, 0, Math.PI * 2); g.fill();
    this._text(String(r.string.s), 110, 312, { size: 64, weight: 900, color: '#111', align: 'center' });
    this._text(`${r.string.name} (${r.string.note})`, 200, 278, { size: 46, weight: 800, color: col });
    this._text(`entendu : ${r.noteName} · ${r.freq.toFixed(1).replace('.', ',')} Hz`, 200, 328, { size: 30, weight: 600, color: '#cfd3ff' });
    // gauge -50..+50 cents
    const x0 = 120, x1 = 1080, y = 420, cx = (x0 + x1) / 2, k = (x1 - x0) / 100;
    g.fillStyle = 'rgba(63,224,143,0.35)'; g.fillRect(cx - 5 * k, y - 30, 10 * k, 60);
    g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
    for (let c = -50; c <= 50; c += 10) { g.beginPath(); g.moveTo(cx + c * k, y - (c === 0 ? 26 : 14)); g.lineTo(cx + c * k, y + (c === 0 ? 26 : 14)); g.stroke(); }
    const cents = Math.max(-50, Math.min(50, r.cents));
    const ok = Math.abs(r.cents) <= 5;
    g.fillStyle = ok ? '#3fe08f' : '#ffd84a';
    g.beginPath(); g.moveTo(cx + cents * k, y - 40); g.lineTo(cx + cents * k - 16, y - 70); g.lineTo(cx + cents * k + 16, y - 70); g.closePath(); g.fill();
    g.fillRect(cx + cents * k - 4, y - 40, 8, 80);
    const hint = ok ? 'Juste ✓' : r.cents < 0 ? `Trop bas de ${Math.round(-r.cents)} cents : serre la corde` : `Trop haut de ${Math.round(r.cents)} cents : desserre la corde`;
    this._text(hint, 600, 520, { size: 36, weight: 800, color: ok ? '#3fe08f' : '#ffd84a', align: 'center' });
  }

  update() {
    if (!this._dirty) return;
    this._dirty = false;
    this.redraw();
    this.texture.needsUpdate = true;
  }
}
