// Planar pose estimation of a square marker from its 4 image corners.
// Pure math, no dependencies: usable in the page, in a worker and in Node tests.
//
// Conventions
//   Image pixels: x right, y down.
//   Camera frame (OpenCV): x right, y down, z forward.
//   Marker frame: origin at the marker center, X right and Y up along the printed
//   code, Z out of the printed face (towards whoever looks at it).
//   Corner order (as zxing reports them): topLeft, topRight, bottomRight, bottomLeft.

/** Solves A x = b for a small dense system (Gaussian elimination, partial pivoting). */
function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/** Homography (row-major 3x3, h33 = 1) mapping src [X, Y] to dst [u, v], from 4 pairs. */
export function homography4(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [X, Y] = src[i], [u, v] = dst[i];
    A.push([X, Y, 1, 0, 0, 0, -u * X, -u * Y]); b.push(u);
    A.push([0, 0, 0, X, Y, 1, -v * X, -v * Y]); b.push(v);
  }
  const h = solveLinear(A, b);
  return h ? [...h, 1] : null;
}

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const normalize = (a) => scale(a, 1 / (norm(a) || 1));

/** Rotation matrix (columns c0, c1, c2) from a rotation vector (Rodrigues). */
function rodrigues(w) {
  const th = norm(w);
  if (th < 1e-12) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const k = scale(w, 1 / th), c = Math.cos(th), s = Math.sin(th), C = 1 - c;
  const [x, y, z] = k;
  // returned as columns
  return [
    [c + x * x * C, y * x * C + z * s, z * x * C - y * s],
    [x * y * C - z * s, c + y * y * C, z * y * C + x * s],
    [x * z * C + y * s, y * z * C - x * s, c + z * z * C],
  ];
}

/** Multiplies two rotations given as column arrays: returns A * B. */
function mulR(A, B) {
  const col = (v) => add(add(scale(A[0], v[0]), scale(A[1], v[1])), scale(A[2], v[2]));
  return [col(B[0]), col(B[1]), col(B[2])];
}

function project(R, t, P, K) {
  // P is a point in the marker plane [X, Y, 0]
  const pc = add(add(scale(R[0], P[0]), scale(R[1], P[1])), t);
  return [K.fx * pc[0] / pc[2] + K.cx, K.fy * pc[1] / pc[2] + K.cy];
}

/**
 * Estimates the pose of a square marker of edge `size` (meters).
 * @param {{x:number,y:number}[]} corners  [topLeft, topRight, bottomRight, bottomLeft] in pixels
 * @param {number} size  marker edge in meters (the code itself, without the quiet zone)
 * @param {{fx:number,fy:number,cx:number,cy:number}} K  pinhole intrinsics in pixels
 * @returns {{R:number[][], t:number[], err:number}|null}  R as columns (marker axes in the
 *   OpenCV camera frame), t the marker center in the camera frame, err the RMS reprojection
 *   error in pixels.
 */
export function solveSquarePose(corners, size, K) {
  const h = size / 2;
  const model = [[-h, h], [h, h], [h, -h], [-h, -h]];
  const img = corners.map((p) => [(p.x - K.cx) / K.fx, (p.y - K.cy) / K.fy]);
  const H = homography4(model, img);
  if (!H) return null;
  const h1 = [H[0], H[3], H[6]], h2 = [H[1], H[4], H[7]], h3 = [H[2], H[5], H[8]];
  const lambda = 2 / (norm(h1) + norm(h2));
  let r1 = scale(h1, lambda), r2 = scale(h2, lambda), t = scale(h3, lambda);
  if (t[2] < 0) { r1 = scale(r1, -1); r2 = scale(r2, -1); t = scale(t, -1); }
  // Symmetric orthonormalisation of (r1, r2) in their common plane.
  const n = normalize(cross(r1, r2));
  const p = normalize(add(r1, r2));
  const q = normalize(cross(n, p));
  r1 = scale(sub(p, q), Math.SQRT1_2);
  r2 = scale(add(p, q), Math.SQRT1_2);
  const R = [r1, r2, cross(r1, r2)];
  return refinePose(R, t, corners, model, K);
}

/**
 * Same as solveSquarePose but also returns the second solution of the planar ambiguity
 * (small markers seen from afar can be explained almost equally well by a normal mirrored
 * around the line of sight). Sorted by reprojection error, best first.
 */
export function solveSquarePoses(corners, size, K) {
  const first = solveSquarePose(corners, size, K);
  if (!first) return [];
  const h = size / 2;
  const model = [[-h, h], [h, h], [h, -h], [-h, -h]];
  const v = normalize(first.t);
  const n = first.R[2];
  const n2 = normalize(sub(scale(v, 2 * dot(v, n)), n)); // n mirrored around the view ray
  const axis = cross(n, n2);
  const s = norm(axis);
  if (s < 1e-4) return [first];
  const ang = Math.atan2(s, dot(n, n2));
  const Rflip = mulR(rodrigues(scale(axis, ang / s)), first.R);
  const second = refinePose(Rflip, [...first.t], corners, model, K);
  const out = [first];
  if (second && dot(second.R[2], first.R[2]) < 0.9995) out.push(second);
  return out.sort((a, b) => a.err - b.err);
}

function refinePose(R, t, corners, model, K) {
  // Gauss-Newton refinement of the 6 pose parameters on the pixel reprojection error.
  const pts = corners.map((c) => [c.x, c.y]);
  const residuals = (R_, t_) => {
    const r = [];
    for (let i = 0; i < 4; i++) {
      const pr = project(R_, t_, model[i], K);
      r.push(pr[0] - pts[i][0], pr[1] - pts[i][1]);
    }
    return r;
  };
  for (let iter = 0; iter < 6; iter++) {
    const r0 = residuals(R, t);
    const J = r0.map(() => new Array(6).fill(0));
    const eps = [1e-6, 1e-6, 1e-6, 1e-6, 1e-6, 1e-6];
    for (let k = 0; k < 6; k++) {
      let Rk = R, tk = t;
      if (k < 3) { const w = [0, 0, 0]; w[k] = eps[k]; Rk = mulR(rodrigues(w), R); }
      else { tk = [...t]; tk[k - 3] += eps[k]; }
      const rk = residuals(Rk, tk);
      for (let i = 0; i < r0.length; i++) J[i][k] = (rk[i] - r0[i]) / eps[k];
    }
    // Normal equations (J^T J + mu I) d = -J^T r
    const JtJ = Array.from({ length: 6 }, () => new Array(6).fill(0));
    const Jtr = new Array(6).fill(0);
    for (let i = 0; i < r0.length; i++) {
      for (let a = 0; a < 6; a++) {
        Jtr[a] -= J[i][a] * r0[i];
        for (let b = 0; b < 6; b++) JtJ[a][b] += J[i][a] * J[i][b];
      }
    }
    for (let a = 0; a < 6; a++) JtJ[a][a] *= 1.0001;
    const d = solveLinear(JtJ, Jtr);
    if (!d) break;
    R = mulR(rodrigues([d[0], d[1], d[2]]), R);
    t = [t[0] + d[3], t[1] + d[4], t[2] + d[5]];
    if (Math.hypot(...d) < 1e-9) break;
  }
  if (!(t[2] > 0)) return null;
  const rf = residuals(R, t);
  const err = Math.sqrt(rf.reduce((s, v) => s + v * v, 0) / 4);
  return { R, t, err };
}

/**
 * Converts an OpenCV-frame pose into a WebXR/three.js camera-frame pose
 * (x right, y up, z backwards) as a column-major 4x4 array.
 */
export function poseToGLMatrix(pose) {
  const F = (v) => [v[0], -v[1], -v[2]];
  const [c0, c1, c2] = pose.R.map(F);
  const t = F(pose.t);
  return [
    c0[0], c0[1], c0[2], 0,
    c1[0], c1[1], c1[2], 0,
    c2[0], c2[1], c2[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

/**
 * Parses a ChordXR sticker payload: role + printed code edge in millimeters (decimals allowed,
 * for label printers whose dot pitch gives sizes like 26.25 mm).
 *   "CXR:N40" -> { role: 'neck', size: 0.040 }     "CXR:B26.25" -> { role: 'body', size: 0.02625 }
 */
export function parsePayload(text, format) {
  const t = (text || '').trim().toUpperCase();
  // Micro QR M1 label (11 x 11 modules, the most readable on a small label): 5 digits = code
  // edge in hundredths of a millimeter, e.g. "02477" -> 24.77 mm. Always the body sticker.
  if (/^\d{5}$/.test(t) && (!format || /micro/i.test(format))) {
    const mm = parseInt(t, 10) / 100;
    return mm >= 5 && mm <= 500 ? { role: 'body', size: mm / 1000 } : null;
  }
  const m = /^CXR:([NB])(\d{1,3}(?:\.\d{1,2})?)$/.exec(t);
  if (!m) return null;
  const mm = parseFloat(m[2]);
  if (!(mm >= 5 && mm <= 500)) return null;
  return { role: m[1] === 'N' ? 'neck' : 'body', size: mm / 1000 };
}

/** Builds the payload for a code of `mm` millimeters, within the 10 characters of a version 1-H QR. */
export function makePayload(role, mm) {
  let s = (Math.round(mm * 100) / 100).toFixed(2).replace(/\.?0+$/, '');
  let p = `CXR:${role === 'neck' ? 'N' : 'B'}${s}`;
  if (p.length > 10) { s = (Math.round(mm * 10) / 10).toFixed(1).replace(/\.0$/, ''); p = `CXR:${role === 'neck' ? 'N' : 'B'}${s}`; }
  return p;
}
