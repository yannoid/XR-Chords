// Label generator for thermal label printers (Niimbot B21 / B1 / D11...): one PNG per anchor,
// exactly the label size at the printer resolution, QR modules a whole number of dots,
// and the exact printed size written in the code ("CXR:N26.25").
import { makePayload, parsePayload } from './pose.js';

const PRESETS = [
  [50, 30], [40, 30], [40, 40], [50, 50], [40, 60], [50, 70], [50, 80], [40, 20], [30, 20], [30, 15], [15, 30],
];
const QZ = 1; // quiet zone in modules: the white label margin around it completes it

const $ = (s) => document.querySelector(s);
const worker = new Worker(new URL('./qr-worker.js', import.meta.url), { type: 'module' });
let resolveNext = null;
const ready = new Promise((r) => { worker.onmessage = (e) => { if (e.data.type === 'ready') r(); else if (e.data.type === 'result') resolveNext?.(e.data); }; });
const decode = async (canvas) => { await ready; const bmp = await createImageBitmap(canvas); return new Promise((r) => { resolveNext = r; worker.postMessage({ type: 'frame', id: 1, t: 0, frame: bmp }, [bmp]); }); };

for (const sel of ['#neck-size', '#body-size']) {
  const el = $(sel);
  for (const [w, h] of PRESETS) el.add(new Option(`${w} × ${h} mm`, `${w}x${h}`));
}
$('#neck-size').value = '50x30';
$('#body-size').value = '50x30';

/**
 * Biggest QR that fits the short side of the label. The unprintable label margin is white, so it
 * already counts as quiet zone: we only add printed white if margin + extra < QZ modules.
 */
function layout(role, wmm, hmm, dpi, margin) {
  const dpmm = dpi / 25.4;
  const W = Math.round(wmm * dpmm), H = Math.round(hmm * dpmm);
  const S = Math.min(W, H);
  const m = Math.round(margin * dpmm);
  let d = 0, extra = 0;
  for (let k = 2; k < 200; k++) {
    const ex = Math.max(0, QZ * k - m);
    if (21 * k + 2 * ex <= S - 2 * m) { d = k; extra = ex; } else break;
  }
  if (d < 3) return { error: 'Étiquette trop petite pour un QR lisible (module < 3 points).' };
  const codeMm = 21 * d / dpmm;
  const payload = makePayload(role, codeMm);
  return { W, H, d, m, extra, dpmm, codeMm: parsePayload(payload).size * 1000, payload, landscape: wmm >= hmm, margin };
}

function draw(role, L, canvas) {
  canvas.width = L.W; canvas.height = L.H;
  const g = canvas.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.fillStyle = '#fff'; g.fillRect(0, 0, L.W, L.H);
  const qr = window.qrcode(1, 'H');
  qr.addData(L.payload, 'Alphanumeric');
  qr.make();
  const n = qr.getModuleCount(); // 21
  const code = n * L.d;
  // QR on the left (landscape) or on top (portrait), centered across the short side
  const ox = L.landscape ? L.m + L.extra : Math.floor((L.W - code) / 2);
  const oy = L.landscape ? Math.floor((L.H - code) / 2) : L.m + L.extra;
  g.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) g.fillRect(ox + c * L.d, oy + r * L.d, L.d, L.d);
  // Small text in the remaining strip, kept one module away from the code
  const name = role === 'neck' ? 'MANCHE' : 'CORPS';
  const mmTxt = `${L.codeMm.toFixed(2).replace(/\.?0+$/, '').replace('.', ',')} mm`;
  const gap = L.d * QZ + 2;
  const tx0 = L.landscape ? ox + code + gap : 0, ty0 = L.landscape ? 0 : oy + code + gap;
  const tw = L.landscape ? L.W - tx0 - L.m : L.W, th = L.landscape ? L.H : L.H - ty0 - L.m;
  if (tw > 6 * L.dpmm && th > 5 * L.dpmm) {
    const fs = Math.min(th / 4.4, tw / 4.4);
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#000';
    const cx = tx0 + tw / 2, cy = ty0 + th / 2;
    g.font = `900 ${Math.round(fs * 1.05)}px system-ui, sans-serif`; g.fillText(name, cx, cy - fs * 1.15);
    g.font = `700 ${Math.round(fs * 0.8)}px system-ui, sans-serif`; g.fillText(mmTxt, cx, cy);
    g.font = `600 ${Math.round(fs * 0.62)}px system-ui, sans-serif`; g.fillText('ChordXR', cx, cy + fs * 1.0);
  }
  return canvas;
}

// --- PNG with its physical resolution (pHYs chunk), so printing apps keep the real size
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(bytes) { let c = 0xffffffff; for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
async function pngWithDpi(canvas, dpi) {
  const buf = new Uint8Array(await (await new Promise((r) => canvas.toBlob(r, 'image/png'))).arrayBuffer());
  const ppm = Math.round(dpi / 0.0254);
  const chunk = new Uint8Array(21);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9); chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  dv.setUint32(8, ppm); dv.setUint32(12, ppm); chunk[16] = 1;
  dv.setUint32(17, crc32(chunk.subarray(4, 17)));
  const out = new Uint8Array(buf.length + chunk.length);
  out.set(buf.subarray(0, 33)); out.set(chunk, 33); out.set(buf.subarray(33), 33 + chunk.length); // after IHDR
  return new Blob([out], { type: 'image/png' });
}

const state = {};
async function render() {
  const dpi = +$('#dpi').value, margin = +$('#margin').value;
  for (const role of ['neck', 'body']) {
    const [w, h] = $(`#${role}-size`).value.split('x').map(Number);
    const L = layout(role, w, h, dpi, margin);
    const box = $(`#${role}-box`);
    const info = box.querySelector('.info'), canvas = box.querySelector('canvas'), check = box.querySelector('.check');
    if (L.error) { info.textContent = L.error; canvas.width = canvas.height = 1; check.textContent = ''; state[role] = null; continue; }
    draw(role, L, canvas);
    canvas.style.width = `${w * 4}px`;
    const range = Math.round(L.codeMm * 2.2);
    info.innerHTML = `<b>${L.payload}</b> · code ${L.codeMm.toFixed(2).replace('.', ',')} mm · module ${L.d} points (${(L.d / L.dpmm).toFixed(2).replace('.', ',')} mm) · image ${L.W} × ${L.H} px · portée estimée ≈ ${range} cm`;
    state[role] = { canvas, L, name: `chordxr-${role === 'neck' ? 'manche' : 'corps'}-${w}x${h}mm-${dpi}dpi.png`, dpi };
    check.textContent = 'vérification…'; check.className = 'check';
    const res = await decode(canvas);
    const ok = res.codes.some((c) => c.text === L.payload);
    check.textContent = ok ? 'relu par zxing ✓' : 'NON relu : choisis une étiquette plus grande';
    check.className = 'check ' + (ok ? 'ok' : 'bad');
  }
}

async function download(role) {
  const s = state[role]; if (!s) return;
  const blob = await pngWithDpi(s.canvas, s.dpi);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = s.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

for (const id of ['#dpi', '#margin', '#neck-size', '#body-size']) $(id).addEventListener('change', render);
$('#dl-neck').onclick = () => download('neck');
$('#dl-body').onclick = () => download('body');
render();
window.__labels = state;
