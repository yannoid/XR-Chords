// Where to look in the next camera frame. Small codes far away are only readable in an
// upscaled crop (measured: x2 reads about twice as far), so:
//   - while the sticker is tracked: an x2 crop around its predicted position on most frames,
//     the full frame once in a while;
//   - while searching: the full frame every other frame, and in between x2 crops that sweep
//     the lower and middle part of the image (where the guitar is).

const TILES = [
  [0.25, 0.45], [0.0, 0.45], [0.5, 0.45],
  [0.25, 0.2], [0.0, 0.2], [0.5, 0.2],
];

/**
 * @param i            frame counter
 * @param sticker      tracker.sticker ({ valid, pos, size, lastSeen })
 * @param camFromWorld THREE.Matrix4 (current camera pose, inverted), or null
 * @param K            intrinsics, W/H image size, now (ms)
 * @returns {{x,y,w,h,scale}|null} null = full frame
 */
export function nextRoi(i, sticker, camFromWorld, K, W, H, now) {
  const tracked = sticker.valid && now - sticker.lastSeen < 1500;
  if (tracked && camFromWorld) {
    if (i % 4 === 0) return null;
    const p = sticker.pos.clone().applyMatrix4(camFromWorld); // GL camera frame: looking down -z
    if (p.z < -0.08) {
      const z = -p.z, u = K.fx * p.x / z + K.cx, v = -K.fy * p.y / z + K.cy;
      const side = Math.max(240, 3.5 * K.fx * (sticker.size * 1.3) / z);
      if (u > -side / 4 && u < W + side / 4 && v > -side / 4 && v < H + side / 4) {
        return { x: u - side / 2, y: v - side / 2, w: side, h: side, scale: side > 640 ? 1 : 2 };
      }
    }
  }
  if (i % 2 === 0) return null;
  const [tx, ty] = TILES[(i >> 1) % TILES.length];
  return { x: tx * W, y: ty * H, w: W * 0.5, h: H * 0.5, scale: 2 };
}

