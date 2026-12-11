// Web Worker: finds ChordXR QR stickers in camera frames with zxing-cpp (WebAssembly).
// Input : { type: 'frame', id, t, frame: VideoFrame | ImageBitmap, thumb: boolean }
// Output: { type: 'result', id, t, width, height, ms, codes: [{ text, corners }], thumb? }
import { prepareZXingModule, readBarcodes } from '../vendor/zxing/es/reader/index.js';

const wasmUrl = new URL('../vendor/zxing/reader/zxing_reader.wasm', import.meta.url).href;
const ready = prepareZXingModule({
  overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) },
  fireImmediately: true,
}).then(
  () => postMessage({ type: 'ready' }),
  (e) => postMessage({ type: 'error', message: 'zxing: ' + (e?.message || e) }),
);

const options = {
  formats: ['QRCode', 'MicroQRCode'],
  tryHarder: true,
  tryRotate: false,
  tryInvert: false,
  tryDownscale: true,
  maxNumberOfSymbols: 4,
};

let canvas = null, ctx = null;

function clampRoi(r, w, h) {
  const x = Math.max(0, Math.min(w - 16, Math.round(r.x)));
  const y = Math.max(0, Math.min(h - 16, Math.round(r.y)));
  const rw = Math.max(16, Math.min(w - x, Math.round(r.w)));
  const rh = Math.max(16, Math.min(h - y, Math.round(r.h)));
  const scale = Math.max(1, Math.min(3, r.scale || 2));
  return { x, y, w: rw, h: rh, scale };
}
let thumbCanvas = null, thumbCtx = null;

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.type !== 'frame') return;
  await ready;
  const src = msg.frame;
  const w = src.displayWidth || src.width, h = src.displayHeight || src.height;
  // Optional region of interest, upscaled: small/far codes get bigger modules for the detector.
  const roi = msg.roi ? clampRoi(msg.roi, w, h) : null;
  const cw = roi ? Math.round(roi.w * roi.scale) : w, ch = roi ? Math.round(roi.h * roi.scale) : h;
  if (!canvas || canvas.width !== cw || canvas.height !== ch) {
    canvas = new OffscreenCanvas(cw, ch);
    ctx = canvas.getContext('2d', { willReadFrequently: true });
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (roi) ctx.drawImage(src, roi.x, roi.y, roi.w, roi.h, 0, 0, cw, ch);
  else ctx.drawImage(src, 0, 0, w, h);
  src.close?.();
  const t0 = performance.now();
  let codes = [];
  try {
    const img = ctx.getImageData(0, 0, cw, ch);
    const results = await readBarcodes(img, msg.formats ? { ...options, formats: msg.formats } : options);
    const back = roi ? (p) => ({ x: p.x / roi.scale + roi.x, y: p.y / roi.scale + roi.y }) : (p) => ({ x: p.x, y: p.y });
    codes = results.filter((r) => r.isValid).map((r) => ({
      text: r.text,
      format: r.format,
      corners: [r.position.topLeft, r.position.topRight, r.position.bottomRight, r.position.bottomLeft].map(back),
    }));
  } catch (e) {
    postMessage({ type: 'error', message: String(e?.message || e) });
  }
  const ms = performance.now() - t0;
  const out = { type: 'result', id: msg.id, t: msg.t, width: w, height: h, ms, codes, roi };
  const transfer = [];
  if (msg.thumb && !roi) {
    const tw = 256, th = Math.round(256 * h / w);
    if (!thumbCanvas) { thumbCanvas = new OffscreenCanvas(tw, th); thumbCtx = thumbCanvas.getContext('2d'); }
    thumbCtx.drawImage(canvas, 0, 0, tw, th);
    thumbCtx.lineWidth = 3;
    for (const c of codes) {
      thumbCtx.strokeStyle = c.text.includes(':N') ? '#3dff8a' : '#3dd5ff';
      thumbCtx.beginPath();
      c.corners.forEach((p, i) => thumbCtx[i ? 'lineTo' : 'moveTo'](p.x * tw / w, p.y * th / h));
      thumbCtx.closePath(); thumbCtx.stroke();
    }
    out.thumb = thumbCanvas.transferToImageBitmap();
    transfer.push(out.thumb);
  }
  postMessage(out, transfer);
};
