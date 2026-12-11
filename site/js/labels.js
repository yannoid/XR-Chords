// The ChordXR sticker for a Niimbot (thermal) 50 x 30 mm label: one Micro QR M1 (11 x 11
// modules, the biggest modules that fit), modules a whole number of printer dots, the printed
// size of the code written in it ("02477" = 24.77 mm). Measured: readable up to 55 cm even
// seen at 65°, where a regular 21 x 21 QR on the same label drops out past 45°.

// Micro QR M1 matrices (generated with segno), one per printer resolution.
const M1 = {
  203: { payload: '02477', dots: 18, rows: ['11111110101', '10000010001', '10111010010', '10111010110', '10111010110', '10000010110', '11111110010', '00000000011', '11001011001', '00011001011', '11110111001'] },
  300: { payload: '02515', dots: 27, rows: ['11111110101', '10000010111', '10111010100', '10111010001', '10111010111', '10000010001', '11111110100', '00000000000', '11001110011', '01110111100', '10001110011'] },
};
const LABEL_W = 50, LABEL_H = 30, MARGIN = 1.5; // mm

const $ = (s) => document.querySelector(s);
const worker = new Worker(new URL('./qr-worker.js', import.meta.url), { type: 'module' });
let resolveNext = null;
const ready = new Promise((r) => { worker.onmessage = (e) => { if (e.data.type === 'ready') r(); else if (e.data.type === 'result') resolveNext?.(e.data); }; });
const decode = async (canvas) => { await ready; const bmp = await createImageBitmap(canvas); return new Promise((r) => { resolveNext = r; worker.postMessage({ type: 'frame', id: 1, t: 0, frame: bmp }, [bmp]); }); };

function draw(dpi, canvas) {
  const spec = M1[dpi];
  const dpmm = dpi / 25.4;
  const W = Math.round(LABEL_W * dpmm), H = Math.round(LABEL_H * dpmm), m = Math.round(MARGIN * dpmm);
  const n = spec.rows.length, d = spec.dots, code = n * d;
  const codeMm = parseInt(spec.payload, 10) / 100;
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  // code on the left, one module of printed white plus the unprintable margin around it
  const ox = m + Math.max(0, d - m), oy = Math.floor((H - code) / 2);
  g.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (spec.rows[r][c] === '1') g.fillRect(ox + c * d, oy + r * d, d, d);
  // text strip on the right, one module away from the code
  const tx0 = ox + code + d + 2, tw = W - tx0 - m, cx = tx0 + tw / 2, cy = H / 2;
  const fs = Math.min(H / 4.4, tw / 4.4);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `900 ${Math.round(fs * 1.05)}px system-ui, sans-serif`; g.fillText('CORPS', cx, cy - fs * 1.15);
  g.font = `700 ${Math.round(fs * 0.8)}px system-ui, sans-serif`; g.fillText(`${codeMm.toFixed(2).replace('.', ',')} mm`, cx, cy);
  g.font = `600 ${Math.round(fs * 0.62)}px system-ui, sans-serif`; g.fillText('ChordXR', cx, cy + fs * 1.0);
  return { W, H, d, dpmm, codeMm, payload: spec.payload };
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
  const dpi = +$('#dpi').value;
  const box = $('#body-box');
  const canvas = box.querySelector('canvas'), info = box.querySelector('.info'), check = box.querySelector('.check');
  const L = draw(dpi, canvas);
  canvas.style.width = `${LABEL_W * 4}px`;
  info.innerHTML = `<b>Micro QR ${L.payload}</b> · code ${L.codeMm.toFixed(2).replace('.', ',')} mm · module ${L.d} points (${(L.d / L.dpmm).toFixed(2).replace('.', ',')} mm) · image ${L.W} × ${L.H} px`;
  Object.assign(state, { canvas, dpi, name: `chordxr-corps-50x30mm-${dpi}dpi.png` });
  check.textContent = 'vérification…'; check.className = 'check';
  const res = await decode(canvas);
  const ok = res.codes.some((c) => c.text === L.payload);
  check.textContent = ok ? 'relu par zxing ✓' : 'NON relu';
  check.className = 'check ' + (ok ? 'ok' : 'bad');
}

async function download() {
  if (!state.canvas) return;
  const blob = await pngWithDpi(state.canvas, state.dpi);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = state.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

$('#dpi').addEventListener('change', render);
$('#dl-body').onclick = download;
render();
window.__labels = state;
