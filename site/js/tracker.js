// Fuses QR sticker detections into two smoothed anchors (neck + body) and a guitar frame.
//
// Guitar frame G (what the overlay is drawn in):
//   origin = center of the nut at string height
//   x = along the strings, nut -> bridge
//   y = fretboard normal (out of the fretboard: the rails rise along it)
//   z = x × y (for a right-handed guitar this points towards the low E string)
import * as THREE from 'three';
import { solveSquarePoses, poseToGLMatrix, parsePayload } from './pose.js';

const CAL_KEY = 'chordxr.calibration.v1';

/** Pose of the passthrough camera in the viewer (head) frame, from the settings. */
export function cameraToViewer(settings, side, out = new THREE.Matrix4()) {
  return out.compose(
    new THREE.Vector3(Math.abs(settings.camOffset[0]) * (side === 'right' ? 1 : -1), settings.camOffset[1], settings.camOffset[2]),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(settings.camPitchDeg)),
    new THREE.Vector3(1, 1, 1),
  );
}
const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _m3 = new THREE.Matrix4();
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion();

class Anchor {
  constructor(role) {
    this.role = role;
    this.pos = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.valid = false;
    this.lastSeen = -1e9;     // ms, last real detection
    this.lastUpdate = -1e9;   // ms, last update (real or predicted from the other sticker)
    this.seenCount = 0;
    this.size = 0;
    this.lastErr = 0;
  }
  normal(out = new THREE.Vector3()) { return out.set(0, 0, 1).applyQuaternion(this.quat); }
  matrix(out = new THREE.Matrix4()) { return out.compose(this.pos, this.quat, _v2.set(1, 1, 1)); }
  /** Moves the anchor towards a measured pose ("lerp" each time the sticker is seen again). */
  blend(pos, quat, alpha) {
    if (!this.valid) { this.pos.copy(pos); this.quat.copy(quat); this.valid = true; return; }
    const d = this.pos.distanceTo(pos), a = this.quat.angleTo(quat);
    // Adaptive lerp: tiny differences are measurement noise (slow, steady), bigger ones mean
    // the guitar really moved (catch up quickly instead of trailing behind).
    const kp = THREE.MathUtils.clamp(alpha + (d - 0.003) / 0.015, alpha, 0.9);
    const kq = THREE.MathUtils.clamp(alpha + (a - 0.02) / 0.1, alpha, 0.9);
    this.pos.lerp(pos, kp);
    this.quat.slerp(quat, kq);
  }
}

export class GuitarTracker {
  constructor() {
    this.neck = new Anchor('neck');
    this.body = new Anchor('body');
    this.linkValid = false;               // pose of the body sticker in the neck sticker frame
    this.linkPos = new THREE.Vector3();
    this.linkQuat = new THREE.Quaternion();
    this.linkCount = 0;
    this.mode = 'none';                   // none | qr | manual
    this.guitar = new THREE.Matrix4();    // world <- G, target
    this.display = new THREE.Matrix4();   // world <- G, eased for rendering
    this.displayValid = false;
    this.calibration = this._loadCalibration(); // custom sticker placement learnt with the controller
    this.lastMarkers = [];                // for debug drawing: [{role, matrix, size}]
  }

  get hasGuitar() { return this.mode === 'manual' || (this.mode === 'qr' && this.neck.valid && this.body.valid); }

  /** Both stickers tracked but the placement needs the one-time calibration first. */
  needsCalibration(settings) { return this.neck.valid && this.body.valid && !this.calibration && settings.placement !== 'flat'; }

  reset() {
    this.neck = new Anchor('neck');
    this.body = new Anchor('body');
    this.linkValid = false; this.linkCount = 0;
    this.mode = 'none'; this.displayValid = false;
  }

  /**
   * Feeds one processed camera frame.
   * @param codes   [{ text, corners }] from the worker
   * @param K       intrinsics in pixels
   * @param viewer  THREE.Matrix4, world <- viewer at capture time
   * @param settings user settings
   * @param side    'left' | 'right' passthrough camera
   */
  addDetections(codes, K, viewer, settings, side, now) {
    const worldFromCam = new THREE.Matrix4().multiplyMatrices(viewer, cameraToViewer(settings, side, _m3));
    const meas = {};
    this.lastMarkers = [];
    // Body sticker first: it is the larger, closer one, so its normal is the most reliable prior.
    const parsed = codes.map((c) => ({ c, info: parsePayload(c.text) })).filter((x) => x.info)
      .sort((a, b) => (a.info.role === 'body' ? -1 : 1) - (b.info.role === 'body' ? -1 : 1));
    for (const { c, info } of parsed) {
      const cands = solveSquarePoses(c.corners, info.size, K);
      if (!cands.length) continue;
      const worlds = cands.map((p) => ({ err: p.err, m: new THREE.Matrix4().multiplyMatrices(worldFromCam, _m.fromArray(poseToGLMatrix(p))) }));
      // Planar ambiguity: pick the candidate whose normal agrees with what we already know.
      const prior = this._priorNormal(info.role);
      let pick = worlds[0];
      if (prior && worlds.length > 1) {
        const nz = (w) => _v.setFromMatrixColumn(w.m, 2).normalize().dot(prior);
        const alt = worlds[1];
        if (nz(alt) > nz(pick) + 0.05 && alt.err < pick.err * 3 + 0.5) pick = alt;
      }
      const pos = new THREE.Vector3(), quat = new THREE.Quaternion();
      pick.m.decompose(pos, quat, _v2);
      // Keep the sticker that looks the most reliable if the same role appears twice.
      if (!meas[info.role] || pick.err < meas[info.role].err) meas[info.role] = { pos, quat, err: pick.err, size: info.size };
      this.lastMarkers.push({ role: info.role, matrix: pick.m, size: info.size });
    }
    if (!meas.neck && !meas.body) return;
    const alpha = settings.smoothing;
    const both = meas.neck && meas.body;

    if (both) {
      // Learn the rigid link between the two stickers (they are both glued on the guitar).
      const n = _m.compose(meas.neck.pos, meas.neck.quat, _v2.set(1, 1, 1));
      const b = _m2.compose(meas.body.pos, meas.body.quat, _v2.set(1, 1, 1));
      const rel = n.clone().invert().multiply(b);
      const rp = new THREE.Vector3(), rq = new THREE.Quaternion();
      rel.decompose(rp, rq, _v2);
      if (!this.linkValid) { this.linkPos.copy(rp); this.linkQuat.copy(rq); this.linkValid = true; }
      else { this.linkPos.lerp(rp, 0.2); this.linkQuat.slerp(rq, 0.2); }
      this.linkCount++;
    }
    for (const role of ['neck', 'body']) {
      const m = meas[role];
      if (!m) continue;
      const a = this[role];
      a.blend(m.pos, m.quat, alpha);
      a.lastSeen = a.lastUpdate = now; a.seenCount++; a.size = m.size; a.lastErr = m.err;
    }
    // Only one sticker visible: move the other one rigidly with it (once the link is known).
    if (!both && this.linkValid && this.linkCount >= 3) {
      const seen = meas.neck ? 'neck' : 'body', other = meas.neck ? 'body' : 'neck';
      const S = _m.compose(meas[seen].pos, meas[seen].quat, _v2.set(1, 1, 1));
      const L = _m2.compose(this.linkPos, this.linkQuat, _v2.set(1, 1, 1));
      const O = seen === 'neck' ? S.multiply(L) : S.multiply(L.invert());
      const p = new THREE.Vector3(), q = new THREE.Quaternion();
      O.decompose(p, q, _v2);
      this[other].blend(p, q, alpha);
      this[other].lastUpdate = now;
    }
    if (this.neck.valid && this.body.valid && this._computeGuitar(settings)) this.mode = 'qr';
  }

  _priorNormal(role) {
    // Each sticker trusts its own history: the neck sticker may be flat on the headstock or
    // on a little flag facing the player, so it cannot borrow the body normal.
    const a = this[role];
    return a.valid ? a.normal() : null;
  }

  _computeGuitar(settings) {
    const cal = this.calibration;
    if (cal) {
      // Custom placement: nut/bridge/low-E points stored in the stickers' own frames.
      const N = this.neck.matrix(new THREE.Matrix4()), B = this.body.matrix(new THREE.Matrix4());
      const nut = new THREE.Vector3().fromArray(cal.nutInNeck).applyMatrix4(N);
      const bridge = new THREE.Vector3().fromArray(cal.bridgeInBody).applyMatrix4(B);
      const lowE = new THREE.Vector3().fromArray(cal.lowEInBody).applyMatrix4(B);
      this._setFrame(nut, bridge, lowE, settings);
      return true;
    }
    // Stickers on the edge (or anywhere): nothing tells where the strings are until calibrated.
    if (settings.placement !== 'flat') return false;
    // Automatic placement (no calibration): the body sticker lies flat on the top, centered on
    // the string axis beyond the bridge, and gives the fretboard normal. The neck sticker is
    // centered on the axis near the nut; only its center is used, so it can be flat on the
    // headstock or on a small flag facing the player.
    const normal = this.body.normal(new THREE.Vector3());
    const planePoint = this.body.pos.clone().addScaledVector(normal, settings.stringHeight); // string plane
    const project = (p) => p.clone().addScaledVector(normal, -new THREE.Vector3().subVectors(p, planePoint).dot(normal));
    const cN = project(this.neck.pos), cB = project(this.body.pos);
    const axis = new THREE.Vector3().subVectors(cB, cN).normalize();
    const z = new THREE.Vector3().crossVectors(axis, normal).normalize();
    const nut = cN
      .addScaledVector(axis, settings.nutOffset)
      .addScaledVector(z, settings.neckLateral * (settings.lefty ? -1 : 1));
    const y = new THREE.Vector3().crossVectors(z, axis).normalize();
    this.guitar.makeBasis(axis, y, z).setPosition(nut);
    return true;
  }

  /** Builds G from three points (nut center, bridge center, a point on the low E string). */
  _setFrame(nut, bridge, lowE, settings) {
    const x = new THREE.Vector3().subVectors(bridge, nut).normalize();
    const side = new THREE.Vector3().subVectors(lowE, nut);
    side.addScaledVector(x, -side.dot(x)).normalize(); // towards low E
    // z must point towards low E for a right-handed guitar (and away for a lefty, mirrored later)
    const z = settings.lefty ? side.clone().negate() : side;
    const y = new THREE.Vector3().crossVectors(z, x).normalize();
    this.guitar.makeBasis(x, y, z).setPosition(nut);
  }

  /** Manual placement in front of the viewer (testing without stickers). */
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

  /**
   * Controller calibration, one point at a time (0 = nut center, 1 = bridge center,
   * 2 = low E string at the 12th fret). Each point is stored right away in the frame of the
   * sticker that will carry it, so the guitar may move between two touches.
   */
  addCalibrationPoint(i, worldPoint, settings) {
    const anchor = i === 0 ? this.neck : this.body;
    if (!anchor.valid) return false;
    const local = worldPoint.clone().applyMatrix4(anchor.matrix(new THREE.Matrix4()).invert()).toArray();
    this._cal = this._cal || {};
    this._cal[['nutInNeck', 'bridgeInBody', 'lowEInBody'][i]] = local;
    if (i === 2) {
      if (!this._cal.nutInNeck || !this._cal.bridgeInBody) return false;
      this.calibration = this._cal; this._cal = null;
      try { localStorage.setItem(CAL_KEY, JSON.stringify(this.calibration)); } catch { /* ignore */ }
      if (this.neck.valid && this.body.valid) { this._computeGuitar(settings); this.mode = 'qr'; }
    }
    return true;
  }

  /** All three points at once (same thing, used by the simulation). */
  calibrate(nut, bridge, lowE, settings) {
    if (!this.neck.valid || !this.body.valid) return false;
    return this.addCalibrationPoint(0, nut, settings) && this.addCalibrationPoint(1, bridge, settings) && this.addCalibrationPoint(2, lowE, settings);
  }

  clearCalibration() {
    this.calibration = null;
    try { localStorage.removeItem(CAL_KEY); } catch { /* ignore */ }
  }

  _loadCalibration() {
    try { return JSON.parse(localStorage.getItem(CAL_KEY) || 'null'); } catch { return null; }
  }

  /** Eases the rendered pose towards the latest estimate (removes 15 Hz stepping). */
  updateDisplay(dt) {
    if (!this.hasGuitar) return false;
    if (!this.displayValid) { this.display.copy(this.guitar); this.displayValid = true; return true; }
    const k = 1 - Math.exp(-dt / 0.04);
    const p1 = new THREE.Vector3(), q1 = new THREE.Quaternion(), p2 = new THREE.Vector3(), q2 = new THREE.Quaternion();
    this.display.decompose(p1, q1, _v2);
    this.guitar.decompose(p2, q2, _v2);
    p1.lerp(p2, k); q1.slerp(q2, k);
    this.display.compose(p1, q1, _v2.set(1, 1, 1));
    return true;
  }
}
