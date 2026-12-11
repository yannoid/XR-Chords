// Passthrough camera access (Quest Browser exposes the headset cameras through getUserMedia,
// not through the WebXR camera-access module) and the frame pump to the QR worker.
import * as THREE from 'three';

export class CameraFeed {
  constructor() {
    this.stream = null;
    this.track = null;
    this.label = '';
    this.side = 'left';           // which passthrough camera we got
    this.width = 0;
    this.height = 0;
    this.status = 'off';          // off | starting | on | error
    this.error = '';
    this.worker = null;
    this.workerReady = false;
    this.busy = false;
    this.frameId = 0;
    this.onResult = null;         // (result) => void
    this.roiProvider = null;      // () => { x, y, w, h, scale } | null
    this.latestThumb = null;
    this.stats = { framesIn: 0, detections: 0, lastMs: 0, fps: 0, decodeHz: 0 };
    this._fpsWindow = [];
    this._video = null;
    this._reader = null;
    this._lastThumbT = 0;
  }

  /** Asks for the camera. Must be called from a user gesture the first time. */
  async start() {
    if (this.status === 'on' || this.status === 'starting') return;
    this.status = 'starting';
    this.error = '';
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('getUserMedia indisponible (HTTPS requis)');
      const base = { width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: 30, max: 30 } };
      let stream = await navigator.mediaDevices.getUserMedia({ video: { ...base, facingMode: { ideal: 'environment' } }, audio: false });
      // On Quest, labels look like "camera 1, facing back" (left) and "camera 2, facing back" (right).
      // Prefer the left one: the default camera model below describes it.
      try {
        const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
        const current = stream.getVideoTracks()[0]?.label || '';
        const left = devices.find((d) => /camera 1/i.test(d.label) && /back/i.test(d.label));
        if (left && !/camera 1/i.test(current)) {
          stream.getTracks().forEach((t) => t.stop());
          stream = await navigator.mediaDevices.getUserMedia({ video: { ...base, deviceId: { exact: left.deviceId } }, audio: false });
        }
      } catch { /* keep the first stream */ }
      this.stream = stream;
      this.track = stream.getVideoTracks()[0];
      this.label = this.track.label || 'caméra';
      this.side = /camera 2/i.test(this.label) ? 'right' : 'left';
      const st = this.track.getSettings();
      this.width = st.width || 1280;
      this.height = st.height || 960;
      this._startWorker();
      this._startPump();
      this.status = 'on';
    } catch (e) {
      this.status = 'error';
      this.error = e?.name === 'NotAllowedError'
        ? 'Caméra refusée : autorise « Caméras du casque » pour le navigateur'
        : String(e?.message || e);
      throw e;
    }
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this._reader?.cancel().catch(() => {});
    this._reader = null;
    if (this._video) { this._video.srcObject = null; this._video = null; }
    this.stream = null; this.track = null;
    this.status = 'off';
  }

  /** Pinhole intrinsics of the current stream, scaled from the 1728 px sensor. */
  intrinsics(settings) {
    const f = settings.focalPx1728 * (this.width / 1728);
    return { fx: f, fy: f, cx: this.width / 2, cy: this.height / 2 };
  }

  _startWorker() {
    if (this.worker) return;
    this.worker = new Worker(new URL('./qr-worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev) => {
      const m = ev.data;
      if (m.type === 'ready') { this.workerReady = true; return; }
      if (m.type === 'error') { console.warn('[qr-worker]', m.message); this.busy = false; return; }
      if (m.type === 'result') {
        this.busy = false;
        this.stats.lastMs = m.ms;
        this.stats.detections += m.codes.length;
        const now = performance.now();
        this._fpsWindow.push(now);
        while (this._fpsWindow.length && now - this._fpsWindow[0] > 2000) this._fpsWindow.shift();
        this.stats.decodeHz = this._fpsWindow.length / 2;
        if (m.thumb) { this.latestThumb?.close?.(); this.latestThumb = m.thumb; }
        this.onResult?.(m);
      }
    };
  }

  _send(frame, t) {
    this.frameId++;
    // Every other frame: an upscaled crop around where the small neck sticker should be
    // (measured: x2 crop reads a 40 mm code at 90 cm where the full frame fails).
    const roi = this.frameId % 2 === 0 ? (this.roiProvider?.() || null) : null;
    const thumb = !roi && t - this._lastThumbT > 400;
    if (thumb) this._lastThumbT = t;
    this.busy = true;
    this.worker.postMessage({ type: 'frame', id: this.frameId, t, frame, thumb, roi }, [frame]);
  }

  _startPump() {
    this.stats.framesIn = 0;
    // Preferred path: MediaStreamTrackProcessor gives us frames as soon as they are captured,
    // independently of the page's (paused) rendering while the immersive session runs.
    if ('MediaStreamTrackProcessor' in window) {
      try {
        const processor = new window.MediaStreamTrackProcessor({ track: this.track });
        const reader = processor.readable.getReader();
        this._reader = reader;
        const pump = async () => {
          while (this._reader === reader) {
            const { value: frame, done } = await reader.read();
            if (done || !frame) break;
            this.stats.framesIn++;
            if (this.busy || !this.workerReady) { frame.close(); continue; }
            this._send(frame, performance.now());
          }
        };
        pump().catch((e) => console.warn('camera pump stopped', e));
        return;
      } catch (e) {
        console.warn('MediaStreamTrackProcessor failed, falling back to <video>', e);
      }
    }
    // Fallback: a hidden video element polled from the render loop (see poll()).
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.autoplay = true;
    v.srcObject = this.stream;
    v.play().catch(() => {});
    this._video = v;
  }

  /** Called every rendered frame; only used by the <video> fallback. */
  poll() {
    const v = this._video;
    if (!v || this.busy || !this.workerReady || v.readyState < 2) return;
    this.busy = true;
    const t = performance.now();
    createImageBitmap(v).then((bmp) => { this.stats.framesIn++; this._send(bmp, t); }, () => { this.busy = false; });
  }
}

/** Ring buffer of viewer poses, to know where the head was when a camera frame was taken. */
export class PoseHistory {
  constructor(size = 180) {
    this.size = size;
    this.items = [];
    this._a = new THREE.Vector3(); this._b = new THREE.Vector3();
    this._qa = new THREE.Quaternion(); this._qb = new THREE.Quaternion();
    this._s = new THREE.Vector3();
  }
  push(t, matrixArray) {
    const m = new THREE.Matrix4().fromArray(matrixArray);
    this.items.push({ t, m });
    if (this.items.length > this.size) this.items.shift();
  }
  /** Interpolated viewer matrix at time t (ms, performance.now clock). */
  at(t, out = new THREE.Matrix4()) {
    const it = this.items;
    if (!it.length) return null;
    if (t <= it[0].t) return out.copy(it[0].m);
    if (t >= it[it.length - 1].t) return out.copy(it[it.length - 1].m);
    let i = it.length - 1;
    while (i > 0 && it[i - 1].t > t) i--;
    const A = it[i - 1], B = it[i];
    const k = (t - A.t) / Math.max(1e-6, B.t - A.t);
    A.m.decompose(this._a, this._qa, this._s);
    B.m.decompose(this._b, this._qb, this._s);
    this._a.lerp(this._b, k);
    this._qa.slerp(this._qb, k);
    return out.compose(this._a, this._qa, this._s.set(1, 1, 1));
  }
}
