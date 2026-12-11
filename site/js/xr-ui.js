// Floating menu panel for the immersive session, drawn on a canvas texture.
// Works with controllers and with hand tracking (pinch = select) through the WebXR target ray.
import * as THREE from 'three';

const W = 1200, H = 760;          // canvas pixels
const PW = 0.56, PH = PW * H / W; // panel size in meters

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
      new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.mesh.renderOrder = 20;
    this.mesh.material.depthTest = false;
    this.buttons = [];
    this.hover = new Map();           // controller index -> button id
    this.page = 'main';
    this.state = {};
    this.thumb = null;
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
    this.mesh.position.copy(pos).addScaledVector(fwd, 0.62).add(new THREE.Vector3(0, -0.12, 0));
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

  setState(s) { this.state = s; this._dirty = true; }
  setThumb(bmp) { this.thumb = bmp; this._dirty = true; }

  /** Ray from a controller (THREE.Object3D target ray) -> button id under it. */
  pick(controller) {
    const m = controller.matrixWorld;
    const origin = new THREE.Vector3().setFromMatrixPosition(m);
    const dir = new THREE.Vector3(0, 0, -1).transformDirection(m);
    this.raycaster.set(origin, dir);
    const hit = this.raycaster.intersectObject(this.mesh, false)[0];
    if (!hit || !hit.uv) return { hit: null, id: null };
    const px = hit.uv.x * W, py = (1 - hit.uv.y) * H;
    const b = this.buttons.find((b) => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h && !b.disabled);
    return { hit, id: b ? b.id : '__panel' };
  }

  setHover(index, id) {
    if (this.hover.get(index) !== id) { this.hover.set(index, id); this._dirty = true; }
  }

  click(id) { if (id && id !== '__panel') this.onAction?.(id); }

  // ---------- drawing ----------
  _btn(id, x, y, w, h, label, { on = false, accent = false, small = false, disabled = false } = {}) {
    const g = this.g;
    const hovered = [...this.hover.values()].includes(id);
    this.buttons.push({ id, x, y, w, h, disabled });
    g.fillStyle = disabled ? 'rgba(255,255,255,0.05)' : accent ? (hovered ? '#ffd84a' : '#f2c230') : on ? (hovered ? '#3fe08f' : '#24b870') : (hovered ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.14)');
    g.beginPath(); g.roundRect(x, y, w, h, 16); g.fill();
    g.fillStyle = accent ? '#1a1300' : disabled ? 'rgba(255,255,255,0.3)' : '#fff';
    g.font = `${small ? 600 : 700} ${small ? 26 : 32}px system-ui, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(label, x + w / 2, y + h / 2 + 1);
  }

  _text(t, x, y, { size = 28, color = '#fff', weight = 500, align = 'left' } = {}) {
    const g = this.g;
    g.font = `${weight} ${size}px system-ui, sans-serif`;
    g.fillStyle = color; g.textAlign = align; g.textBaseline = 'alphabetic';
    g.fillText(t, x, y);
  }

  redraw(force = false) {
    if (!this._dirty && !force) return;
    this._dirty = false;
    const g = this.g, s = this.state;
    this.buttons = [];
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(14,16,28,0.9)';
    g.beginPath(); g.roundRect(0, 0, W, H, 36); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = 3; g.stroke();

    this._text('ChordXR', 36, 62, { size: 44, weight: 800 });
    this._text(s.songTitle || '', 250, 60, { size: 28, color: '#cfd3ff', weight: 600 });
    this._text(s.message || '', 36, 104, { size: 25, color: s.messageColor || '#ffd84a', weight: 600 });
    this._btn('exit', W - 170, 22, 140, 60, 'Quitter', { small: true });

    if (this.page === 'fine') this._drawFine(s); else this._drawMain(s);
  }

  _drawMain(s) {
    const y0 = 130;
    // Transport
    this._btn('restart', 36, y0, 150, 84, '⏮ Début');
    this._btn('play', 200, y0, 250, 84, s.playing ? '⏸ Pause' : '▶ Jouer', { accent: true });
    this._btn('slower', 466, y0, 84, 84, '−');
    this._text(`${Math.round((s.rate || 1) * 100)} %`, 600, y0 + 56, { size: 34, weight: 800, align: 'center' });
    this._btn('faster', 652, y0, 84, 84, '+');
    this._btn('loop', 752, y0, 150, 84, 'Boucle', { on: s.loop });
    // progress
    const px = 36, pw = 866, py = y0 + 104;
    const g = this.g;
    g.fillStyle = 'rgba(255,255,255,0.15)'; g.beginPath(); g.roundRect(px, py, pw, 14, 7); g.fill();
    g.fillStyle = '#f2c230'; g.beginPath(); g.roundRect(px, py, Math.max(14, pw * (s.progress || 0)), 14, 7); g.fill();
    this._text(s.sectionName || '', px, py + 48, { size: 26, color: '#cfd3ff', weight: 600 });
    this._text(s.timeText || '', px + pw, py + 48, { size: 26, color: '#cfd3ff', weight: 600, align: 'right' });

    // Toggles
    const y1 = y0 + 180;
    this._btn('guide', 36, y1, 200, 70, 'Guide audio', { on: s.guideAudio, small: true });
    this._btn('metro', 248, y1, 200, 70, 'Métronome', { on: s.metronome, small: true });
    this._btn('fireworks', 460, y1, 200, 70, 'Étincelles', { on: s.fireworks, small: true });
    this._btn('strings', 672, y1, 230, 70, 'Cordes colorées', { on: s.showStrings, small: true });

    // Placement
    const y2 = y1 + 92;
    this._btn('place', 36, y2, 270, 70, 'Placer devant moi', { small: true });
    this._btn('reanchor', 318, y2, 250, 70, 'Relancer le suivi', { small: true });
    this._btn('calibrate', 580, y2, 322, 70, s.calibrating ? `Étalonnage : ${s.calibrating}` : 'Étalonner (manette)', { small: true, on: !!s.calibrating });
    const y3 = y2 + 86;
    this._btn('fine', 36, y3, 270, 70, 'Réglages fins ▸', { small: true });
    this._btn('debug', 318, y3, 250, 70, 'Infos détection', { on: s.showDebug, small: true });
    this._btn('lefty', 580, y3, 322, 70, s.lefty ? 'Guitare gaucher' : 'Guitare droitier', { small: true });

    // Status + camera thumbnail
    const sx = 930, sy = 130;
    const g2 = this.g;
    let drawn = false;
    if (this.thumb && this.thumb.width) {
      try {
        const tw = 236, th = Math.round(tw * this.thumb.height / this.thumb.width);
        g2.drawImage(this.thumb, sx, sy, tw, th);
        g2.strokeStyle = 'rgba(255,255,255,0.4)'; g2.lineWidth = 2; g2.strokeRect(sx, sy, tw, th);
        drawn = true;
      } catch { /* bitmap already released */ }
    }
    if (!drawn) {
      g2.fillStyle = 'rgba(255,255,255,0.08)'; g2.fillRect(sx, sy, 236, 177);
      this._text('caméra', sx + 118, sy + 96, { size: 24, color: '#888', align: 'center' });
    }
    const lines = s.status || [];
    lines.forEach((l, i) => this._text(l.text, sx, sy + 214 + i * 34, { size: 21, color: l.color || '#dfe3ea', weight: 600 }));
  }

  _drawFine(s) {
    const rows = s.fineRows || [];
    this._btn('back', 36, 128, 200, 64, '◂ Retour', { small: true });
    this._btn('resetfine', 250, 128, 300, 64, 'Valeurs d\'usine', { small: true });
    this._btn('placement', 564, 128, 400, 64, s.placement === 'flat' ? 'Stickers : à plat (auto)' : 'Stickers : tranche (étalonnés)', { small: true, on: true });
    // two columns of 4 settings: label, then [−] value [+]
    rows.forEach((r, i) => {
      const x = i < 4 ? 36 : 620, y = 210 + (i % 4) * 118;
      this._text(r.label, x, y + 28, { size: 26, weight: 600, color: '#dfe3ea' });
      this._btn(`dec:${r.key}`, x, y + 42, 96, 62, '−');
      this._text(r.value, x + 270, y + 86, { size: 30, weight: 800, align: 'center' });
      this._btn(`inc:${r.key}`, x + 444, y + 42, 96, 62, '+');
    });
    this._text('Astuce : regarde les cordes colorées et ajuste jusqu\'à ce qu\'elles se superposent aux vraies cordes.', 36, H - 24, { size: 22, color: '#aab' });
  }

  update() {
    if (!this._dirty) return;
    this.redraw();
    this.texture.needsUpdate = true;
  }
}
