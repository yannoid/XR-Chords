// Single-sticker tracking: one QR ("CORPS") flat on the guitar top, on the low E side, right
// next to the end of the fretboard. Each detection refines the sticker pose (the longer the
// guitar stays still, the more detections are averaged); the guitar frame follows from it.
//
// Guitar frame G (what the overlay is drawn in):
//   origin = middle of the nut at string height
//   x = along the strings, nut -> bridge
//   y = fretboard normal (out of the fretboard: the rails rise along it)
//   z = x × y (for a right-handed guitar: towards the low E string, i.e. towards the player)
import * as THREE from 'three';
import { solveSquarePoses, poseToGLMatrix, parsePayload } from './pose.js';

const _m = new THREE.Matrix4(), _s = new THREE.Vector3();

/** Pose of the passthrough camera in the viewer (head) frame, from the settings. */
export function cameraToViewer(settings, side, out = new THREE.Matrix4()) {
  return out.compose(
    new THREE.Vector3(Math.abs(settings.camOffset[0]) * (side === 'right' ? 1 : -1), settings.camOffset[1], settings.camOffset[2]),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(settings.camPitchDeg)),
    new THREE.Vector3(1, 1, 1),
  );
}

/**
 * Sticker pose filter. While the sticker stays put, measurements are averaged with a weight
 * of 1/(n+1), so the estimate gets more and more precise; when it clearly moves, the history
 * is dropped and the filter follows quickly.
 */
class StickerFilter {
  constructor() {
    this.pos = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.valid = false;
    this.n = 0;            // consistent detections averaged so far
    this.size = 0;
    this.lastSeen = -1e9;
    this.count = 0;
  }
  normal(out = new THREE.Vector3()) { return out.set(0, 0, 1).applyQuaternion(this.quat); }
  matrix(out = new THREE.Matrix4()) { return out.compose(this.pos, this.quat, _s.set(1, 1, 1)); }
  /** @returns false when the measurement was held back as a probable outlier */
  update(pos, quat) {
    if (!this.valid) { this.pos.copy(pos); this.quat.copy(quat); this.valid = true; this.n = 1; this._suspects = []; return true; }
    const d = this.pos.distanceTo(pos), a = this.quat.angleTo(quat);
    // A measurement far from a well-established estimate is only believed if the next ones
    // agree with it (the guitar really moved); a single wild one is ignored.
    if (this.n >= 4 && (d > 0.06 || a > THREE.MathUtils.degToRad(20))) {
      const s = this._suspects;
      if (s.length && (s[s.length - 1].pos.distanceTo(pos) > 0.04 || s[s.length - 1].quat.angleTo(quat) > THREE.MathUtils.degToRad(12))) s.length = 0;
      s.push({ pos: pos.clone(), quat: quat.clone() });
      if (s.length < 3) return false;
      this.pos.copy(pos); this.quat.copy(quat); this.n = 1; s.length = 0;
      return true;
    }
    this._suspects.length = 0;
    // 0 = within noise, 1 = the guitar really moved
    const motion = Math.max(THREE.MathUtils.clamp((d - 0.004) / 0.02, 0, 1), THREE.MathUtils.clamp((a - 0.03) / 0.12, 0, 1));
    if (motion > 0) this.n = Math.max(1, Math.floor(this.n * (1 - motion)));
    const k = Math.max(1 / (this.n + 1), 0.04, 0.85 * motion);
    this.pos.lerp(pos, k);
    this.quat.slerp(quat, k);
    this.n = Math.min(this.n + 1, 60);
    return true;
  }
}

export class GuitarTracker {
  constructor() {
    this.sticker = new StickerFilter();
    this.axis = null;                     // which sticker axis points to the headstock: 0..3
    this._axisVotes = 0;
    this.mode = 'none';                   // none | qr | manual
    this.guitar = new THREE.Matrix4();    // world <- G, target
    this.display = new THREE.Matrix4();   // world <- G, eased for rendering
    this.displayValid = false;
  }

  get hasGuitar() { return this.mode === 'manual' || (this.mode === 'qr' && this.sticker.valid); }

  reset() {
    this.sticker = new StickerFilter();
    this.axis = null; this._axisVotes = 0;
    this.mode = 'none'; this.displayValid = false;
  }

  /**
   * Feeds one processed camera frame.
   * @param codes   [{ text, corners }] from the worker
   * @param K       intrinsics in pixels
   * @param viewer  THREE.Matrix4, world <- viewer (head) at capture time
   */
  addDetections(codes, K, viewer, settings, side, now) {
    // The body sticker; a neck sticker from an earlier version is accepted if it is the only one.
    const found = codes.map((c) => ({ c, info: parsePayload(c.text, c.format) })).filter((x) => x.info)
      .sort((a, b) => (a.info.role === 'body' ? -1 : 1) - (b.info.role === 'body' ? -1 : 1))[0];
    if (!found) return false;
    const cands = solveSquarePoses(found.c.corners, found.info.size, K);
    if (!cands.length) return false;
    const worldFromCam = new THREE.Matrix4().multiplyMatrices(viewer, cameraToViewer(settings, side));
    const worlds = cands.map((p) => ({ err: p.err, m: new THREE.Matrix4().multiplyMatrices(worldFromCam, _m.fromArray(poseToGLMatrix(p))) }));
    // Planar ambiguity (a small flat code can be explained by two tilts mirrored around the line
    // of sight): a guitar top seen from above never faces the floor, so keep the solution whose
    // normal points up the most. This does not depend on history, so a wrong start cannot stick.
    let pick = worlds[0];
    if (worlds.length > 1) {
      const nrm = (w) => new THREE.Vector3().setFromMatrixColumn(w.m, 2).normalize();
      const [a, b] = worlds;
      if (nrm(a).angleTo(nrm(b)) > THREE.MathUtils.degToRad(8)) {
        const up = nrm(b).y > nrm(a).y ? b : a, other = up === a ? b : a;
        if (up.err < other.err * 3 + 0.5) pick = up;
      }
    }
    const pos = new THREE.Vector3(), quat = new THREE.Quaternion();
    pick.m.decompose(pos, quat, _s);
    this._lastRaw = new THREE.Vector3(0, 0, 1).applyQuaternion(quat); // diagnostics (simulation)
    if (!this.sticker.update(pos, quat)) return false;
    this.sticker.size = found.info.size;
    this.sticker.lastSeen = now;
    this.sticker.count++;
    this._chooseAxis(viewer, settings);
    this._computeGuitar(settings);
    this.mode = 'qr';
    return true;
  }

  /**
   * The label can be stuck in any of its 4 orientations: the sticker axis that points the most
   * towards the player's fretting-hand side (left for a right-handed guitar) is the headstock.
   */
  _chooseAxis(viewer, settings) {
    const R = this.sticker.matrix(new THREE.Matrix4());
    const X = new THREE.Vector3().setFromMatrixColumn(R, 0), Y = new THREE.Vector3().setFromMatrixColumn(R, 1);
    const n = new THREE.Vector3().setFromMatrixColumn(R, 2).normalize();
    const dirs = [X, Y, X.clone().negate(), Y.clone().negate()];
    // Two cues, both from the playing posture:
    //  - the strings are on the far side of the sticker from the eyes (it sits on the low E side,
    //    which faces the player): the axis towards the strings points away from the head;
    //  - the headstock is on the fretting-hand side (left for a right-handed guitar).
    const head = new THREE.Vector3().setFromMatrixPosition(viewer);
    const toEyes = head.sub(this.sticker.pos).normalize();
    const left = new THREE.Vector3().setFromMatrixColumn(viewer, 0).normalize().multiplyScalar(settings.lefty ? 1 : -1);
    const scores = dirs.map((d) => {
      // d = towards the headstock; then towards the strings = headstock × normal (righty), mirrored for a lefty
      const toStrings = new THREE.Vector3().crossVectors(d, n).multiplyScalar(settings.lefty ? -1 : 1);
      return -toStrings.dot(toEyes) + 0.5 * d.dot(left);
    });
    const best = scores.indexOf(Math.max(...scores));
    // free choice during the first detections, then a change needs several agreeing votes
    if (this.axis === null || this.sticker.count < 6) { this.axis = best; return; }
    if (best !== this.axis && scores[best] > scores[this.axis] + 0.3) {
      if (++this._axisVotes >= 5) { this.axis = best; this._axisVotes = 0; }
    } else this._axisVotes = 0;
  }

  _computeGuitar(settings) {
    const R = this.sticker.matrix(new THREE.Matrix4());
    const X = new THREE.Vector3().setFromMatrixColumn(R, 0), Y = new THREE.Vector3().setFromMatrixColumn(R, 1);
    const n0 = new THREE.Vector3().setFromMatrixColumn(R, 2).normalize();       // top normal
    const head = [X, Y, X.clone().negate(), Y.clone().negate()][this.axis ?? 0].normalize();
    const x0 = head.clone().negate();                                            // towards the bridge, along the top
    const z0 = new THREE.Vector3().crossVectors(x0, n0).normalize();             // low E side (high e for a lefty)
    const toStrings = z0.clone().multiplyScalar(settings.lefty ? 1 : -1);        // the sticker sits on the low E side
    // Neck angle: from the nut towards the bridge the strings rise relative to the top.
    const a = THREE.MathUtils.degToRad(settings.neckAngleDeg);
    const x = x0.clone().multiplyScalar(Math.cos(a)).addScaledVector(n0, Math.sin(a)).normalize();
    const y = n0.clone().multiplyScalar(Math.cos(a)).addScaledVector(x0, -Math.sin(a)).normalize();
    const z = new THREE.Vector3().crossVectors(x, y).normalize();
    // Middle of the strings above the sticker = position of fret `stickerFret` on the string axis.
    const p = this.sticker.pos.clone().addScaledVector(toStrings, settings.stickerLateral).addScaledVector(n0, settings.stringHeight);
    const fretX = settings.scaleLength * (1 - Math.pow(2, -settings.stickerFret / 12));
    const nut = p.addScaledVector(x, -fretX);
    this.guitar.makeBasis(x, y, z).setPosition(nut);
  }

  /** Recomputes the frame after a geometry setting changed. */
  refresh(settings) { if (this.sticker.valid && this.mode === 'qr') this._computeGuitar(settings); }

  /** Manual placement in front of the viewer (testing without the sticker). */
  placeInFront(viewer, settings) {
    const up = new THREE.Vector3(0, 1, 0);
    const head = new THREE.Vector3().setFromMatrixPosition(viewer);
    const fwd = new THREE.Vector3(0, 0, -1).transformDirection(viewer); fwd.y = 0; fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, up).normalize();
    const hand = settings.lefty ? -1 : 1;
    // Guitar held across the body: headstock on the fretting-hand side and a bit higher,
    // fretboard facing forward and tilted back a little so the player can see it.
    const nut = head.clone().addScaledVector(fwd, 0.34).addScaledVector(right, -0.5 * hand).addScaledVector(up, -0.42);
    const x = right.clone().multiplyScalar(hand).addScaledVector(up, -0.3).normalize();
    const y = fwd.clone().multiplyScalar(0.7).addScaledVector(up, 0.7);
    y.addScaledVector(x, -y.dot(x)).normalize();
    const z = new THREE.Vector3().crossVectors(x, y).normalize();
    this.guitar.makeBasis(x, y, z).setPosition(nut);
    this.mode = 'manual';
    this.displayValid = false;
  }

  /** Eases the rendered pose towards the latest estimate (removes the detection-rate stepping). */
  updateDisplay(dt) {
    if (!this.hasGuitar) return false;
    if (!this.displayValid) { this.display.copy(this.guitar); this.displayValid = true; return true; }
    const k = 1 - Math.exp(-dt / 0.05);
    const p1 = new THREE.Vector3(), q1 = new THREE.Quaternion(), p2 = new THREE.Vector3(), q2 = new THREE.Quaternion();
    this.display.decompose(p1, q1, _s);
    this.guitar.decompose(p2, q2, _s);
    p1.lerp(p2, k); q1.slerp(q2, k);
    this.display.compose(p1, q1, _s.set(1, 1, 1));
    return true;
  }
}
