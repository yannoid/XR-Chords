// ChordXR: print QR codes, load a song, aim your guitar.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadSettings, saveSettings, resetSettings, DEFAULTS } from './settings.js';
import { GuitarRig } from './guitar-rig.js';
import { GuitarTracker, cameraToViewer } from './tracker.js';
import { CameraFeed, PoseHistory } from './camera.js';
import { loadSong, SongPlayer } from './song.js';
import { GuideAudio } from './audio.js';
import { XRPanel } from './xr-ui.js';

const SONGS = { 'teen-spirit': 'songs/teen-spirit.json' };
const RATES = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5];

const $ = (sel) => document.querySelector(sel);
const settings = loadSettings();
const audio = new GuideAudio();
const player = new SongPlayer(audio);
player.rate = settings.playbackRate;
const tracker = new GuitarTracker();
const history = new PoseHistory();
const cam = new CameraFeed();
const panel = new XRPanel();
let song = null;

// ---------------------------------------------------------------- scene
const container = $('#viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const previewBg = new THREE.Color(0x8d857b); // warm "room" tone, like passthrough
scene.background = previewBg;
scene.add(new THREE.HemisphereLight(0xffffff, 0x334, 2.2));
const sun = new THREE.DirectionalLight(0xffffff, 1.5); sun.position.set(1, 3, 2); scene.add(sun);

const camera3 = new THREE.PerspectiveCamera(52, 1, 0.01, 50);
camera3.position.set(0.0, 1.6, 0.0);
const orbit = new OrbitControls(camera3, renderer.domElement);
orbit.target.set(-0.3, 1.13, -0.38);
orbit.enableDamping = true;
orbit.update();

// Floor grid + "room" hint for the desktop preview only
const grid = new THREE.GridHelper(6, 24, 0x6d665e, 0x7a736a);
scene.add(grid);

const rig = new GuitarRig();
rig.build(settings);
scene.add(rig.root);
panel.mesh.visible = false;
scene.add(panel.mesh);

// Debug gizmos for the two anchors (square outline at the detected sticker pose)
function makeGizmo(color) {
  const g = new THREE.Group();
  g.matrixAutoUpdate = false;
  const sq = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-0.5, 0.5, 0), new THREE.Vector3(0.5, 0.5, 0), new THREE.Vector3(0.5, -0.5, 0), new THREE.Vector3(-0.5, -0.5, 0)]),
    new THREE.LineBasicMaterial({ color, transparent: true }),
  );
  const n = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, 1.2)]), sq.material);
  g.add(sq, n);
  g.visible = false;
  scene.add(g);
  return g;
}
const gizmos = { neck: makeGizmo(0x3dff8a), body: makeGizmo(0x3dd5ff) };

// ---------------------------------------------------------------- desktop preview placement
const previewViewer = new THREE.Matrix4().setPosition(0, 1.6, 0);
function placePreview() {
  tracker.reset();
  tracker.placeInFront(previewViewer, settings);
}
placePreview();

function resize() {
  const w = container.clientWidth, h = container.clientHeight;
  renderer.setSize(w, h, false);
  camera3.aspect = w / Math.max(1, h);
  camera3.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(container);
resize();

// ---------------------------------------------------------------- controllers (XR)
const controllers = [0, 1].map((i) => {
  const c = renderer.xr.getController(i);
  c.userData.index = i;
  const ray = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]),
    new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 }),
  );
  ray.scale.z = 0.4;
  c.add(ray);
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.006, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffd84a, depthTest: false }));
  dot.renderOrder = 30;
  dot.visible = false;
  scene.add(dot);
  c.userData.ray = ray; c.userData.dot = dot;
  c.addEventListener('connected', (e) => { c.userData.inputSource = e.data; ray.visible = e.data.targetRayMode === 'tracked-pointer' || e.data.hand != null; });
  c.addEventListener('disconnected', () => { c.userData.inputSource = null; });
  c.addEventListener('selectstart', () => onSelect(c));
  c.addEventListener('squeezestart', () => { if (lastViewer) panel.placeInFront(lastViewer); });
  scene.add(c);
  return c;
});

function haptic(c) {
  try { c.userData.inputSource?.gamepad?.hapticActuators?.[0]?.pulse(0.4, 25); } catch { /* no haptics */ }
}

// ---------------------------------------------------------------- calibration with the controller
const CAL_STEPS = ['sillet (centre)', 'chevalet (centre)', 'Mi grave, case 12'];
let calStep = -1;
let calPrompted = false;

function onSelect(c) {
  if (!renderer.xr.isPresenting) return;
  const { id } = panel.pick(c);
  if (id) { haptic(c); panel.click(id); return; }
  if (calStep >= 0) {
    haptic(c);
    const p = new THREE.Vector3().setFromMatrixPosition(c.matrixWorld);
    if (!tracker.addCalibrationPoint(calStep, p, settings)) {
      flash(`Le QR ${calStep === 0 ? 'manche' : 'corps'} n'est pas suivi : regarde-le puis recommence ce point`, '#ff6b6b');
      return;
    }
    calStep++;
    if (calStep >= CAL_STEPS.length) {
      flash('Étalonnage enregistré ✓ (gardé dans le casque)', '#3fe08f');
      calStep = -1;
    }
  }
}

// ---------------------------------------------------------------- panel actions
let flashMsg = null, flashUntil = 0, flashColor = '#ffd84a';
function flash(text, color = '#ffd84a') { flashMsg = text; flashColor = color; flashUntil = performance.now() + 3500; }

const FINE = [
  { key: 'latencyMs', label: 'Retard caméra', step: 10, min: 0, max: 300, fmt: (v) => `${v} ms` },
  { key: 'nutOffset', label: 'Sillet ↔ centre QR manche', step: 0.002, min: -0.2, max: 0.2, fmt: (v) => `${(v * 1000).toFixed(0)} mm` },
  { key: 'neckLateral', label: 'Décalage latéral QR manche', step: 0.002, min: -0.05, max: 0.05, fmt: (v) => `${(v * 1000).toFixed(0)} mm` },
  { key: 'stringHeight', label: 'Hauteur des cordes', step: 0.001, min: -0.03, max: 0.05, fmt: (v) => `${(v * 1000).toFixed(0)} mm` },
  { key: 'scaleLength', label: 'Diapason', step: 0.001, min: 0.4, max: 0.9, fmt: (v) => `${(v * 1000).toFixed(0)} mm` },
  { key: 'camPitchDeg', label: 'Inclinaison caméra', step: 0.5, min: -20, max: 10, fmt: (v) => `${v.toFixed(1)}°` },
  { key: 'focalPx1728', label: 'Focale caméra', step: 10, min: 900, max: 1500, fmt: (v) => `${v} px` },
  { key: 'smoothing', label: 'Lissage à chaque détection', step: 0.05, min: 0.05, max: 1, fmt: (v) => `${Math.round(v * 100)} %` },
];

function applySettingChange(key) {
  saveSettings(settings);
  if (key === 'scaleLength' || key === 'fretCount' || key === 'railHeight') rig.build(settings);
  if (key === 'showStrings') rig.setShowStrings(settings.showStrings);
  if (['nutOffset', 'neckLateral', 'stringHeight', 'lefty', 'placement'].includes(key) && tracker.mode !== 'manual' && tracker.neck.valid && tracker.body.valid) {
    tracker.mode = tracker._computeGuitar(settings) ? 'qr' : 'none';
  }
  syncForm();
}

panel.onAction = (id) => {
  const toggle = (k) => { settings[k] = !settings[k]; applySettingChange(k); };
  if (id.startsWith('inc:') || id.startsWith('dec:')) {
    const key = id.slice(4), row = FINE.find((r) => r.key === key);
    const v = settings[key] + (id.startsWith('inc:') ? row.step : -row.step);
    settings[key] = Math.round(Math.min(row.max, Math.max(row.min, v)) * 1e6) / 1e6;
    applySettingChange(key);
    return;
  }
  switch (id) {
    case 'play': player.toggle(); break;
    case 'restart': player.restart(); break;
    case 'slower': case 'faster': {
      let i = RATES.findIndex((r) => Math.abs(r - player.rate) < 1e-6);
      if (i < 0) i = 2;
      i = Math.max(0, Math.min(RATES.length - 1, i + (id === 'faster' ? 1 : -1)));
      player.setRate(RATES[i]); settings.playbackRate = RATES[i]; applySettingChange('playbackRate');
      break;
    }
    case 'loop': player.loop = !player.loop; break;
    case 'guide': toggle('guideAudio'); break;
    case 'metro': toggle('metronome'); break;
    case 'fireworks': toggle('fireworks'); break;
    case 'strings': toggle('showStrings'); break;
    case 'debug': toggle('showDebug'); break;
    case 'lefty': toggle('lefty'); break;
    case 'placement':
      settings.placement = settings.placement === 'flat' ? 'edge' : 'flat';
      applySettingChange('placement');
      flash(settings.placement === 'flat' ? 'Stickers à plat sur l\'axe des cordes : calage automatique' : 'Stickers sur la tranche : étalonnage unique en 3 points');
      break;
    case 'place': if (lastViewer) { tracker.placeInFront(lastViewer, settings); flash('Guitare virtuelle placée devant toi'); } break;
    case 'reanchor': tracker.reset(); flash('Suivi relancé : vise les deux QR codes'); break;
    case 'calibrate':
      if (calStep >= 0) { calStep = -1; flash('Étalonnage annulé'); }
      else if (!(tracker.neck.valid && tracker.body.valid)) flash('Vise d\'abord les deux QR codes', '#ff6b6b');
      else calStep = 0;
      break;
    case 'fine': panel.page = 'fine'; break;
    case 'back': panel.page = 'main'; break;
    case 'resetfine':
      for (const r of FINE) settings[r.key] = structuredClone(DEFAULTS[r.key]);
      tracker.clearCalibration();
      applySettingChange('scaleLength');
      flash('Réglages fins et étalonnage remis à zéro');
      break;
    case 'exit': renderer.xr.getSession()?.end(); break;
  }
  updatePanelState(true);
};

// ---------------------------------------------------------------- status texts
function ago(t, now) {
  if (t < 0) return 'jamais vu';
  const s = (now - t) / 1000;
  return s < 0.5 ? 'vu ✓' : `vu il y a ${s.toFixed(1).replace('.', ',')} s`;
}
function fmtTime(t) {
  const s = Math.max(0, t); const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

let lastPanelState = 0;
function updatePanelState(force = false) {
  const now = performance.now();
  if (!force && now - lastPanelState < 250) return;
  lastPanelState = now;
  const t = player.time;
  const sec = player.sectionAt(Math.max(0, t));
  let message = '', color = '#ffd84a';
  if (calStep >= 0) message = `Étalonnage ${calStep + 1}/3 : pose le bout de la manette sur le ${CAL_STEPS[calStep]} et appuie sur la gâchette`;
  else if (flashMsg && now < flashUntil) { message = flashMsg; color = flashColor; }
  else if (cam.status === 'error') { message = cam.error; color = '#ff6b6b'; }
  else if (tracker.needsCalibration(settings)) message = 'Les 2 QR sont vus : fais l\'étalonnage une fois (bouton « Étalonner »)';
  else if (!tracker.hasGuitar) message = 'Regarde ta guitare : les deux QR codes doivent être vus une fois';
  else if (t < 0) message = `Prépare-toi… ${Math.ceil(-t / song.beat)}`;
  else if (!player.playing) message = 'Prêt. Appuie sur Jouer (gâchette ou pincement)';
  const fresh = (a) => (a.lastSeen > 0 && now - a.lastSeen < 1000 ? '#3fe08f' : a.lastSeen > 0 ? '#ffb347' : '#ff6b6b');
  const status = [
    { text: cam.status === 'on' ? `Caméra ${cam.side === 'left' ? 'gauche' : 'droite'} ${cam.width}×${cam.height}` : `Caméra : ${cam.status === 'error' ? 'erreur' : cam.status === 'starting' ? 'démarrage' : 'coupée'}`, color: cam.status === 'on' ? '#dfe3ea' : '#ff6b6b' },
    { text: `Analyse ${cam.stats.decodeHz.toFixed(0)} img/s · ${cam.stats.lastMs.toFixed(0)} ms`, color: '#aab' },
    { text: `QR manche : ${ago(tracker.neck.lastSeen, now)}`, color: fresh(tracker.neck) },
    { text: `QR corps : ${ago(tracker.body.lastSeen, now)}`, color: fresh(tracker.body) },
    { text: `Mode : ${tracker.mode === 'manual' ? 'placement manuel' : tracker.mode === 'qr' ? (tracker.calibration ? 'QR + étalonnage' : 'QR à plat, auto') : tracker.needsCalibration(settings) ? 'étalonnage requis' : 'recherche…'}`, color: '#aab' },
  ];
  panel.setState({
    songTitle: song ? `${song.artist} · ${song.title}` : '',
    message, messageColor: color,
    playing: player.playing, rate: player.rate, loop: player.loop,
    progress: song ? Math.max(0, t) / song.duration : 0,
    sectionName: sec ? sec.name : '',
    timeText: song ? `${fmtTime(t)} / ${fmtTime(song.duration)}` : '',
    guideAudio: settings.guideAudio, metronome: settings.metronome, fireworks: settings.fireworks,
    showStrings: settings.showStrings, showDebug: settings.showDebug, lefty: settings.lefty,
    calibrating: calStep >= 0 ? `${calStep + 1}/3` : '',
    placement: settings.placement,
    status,
    fineRows: FINE.map((r) => ({ key: r.key, label: r.label, value: r.fmt(settings[r.key]) })),
  });
  // desktop HUD mirrors a few of these
  $('#hud-time').textContent = song ? `${sec ? sec.name + ' · ' : ''}${fmtTime(t)} / ${fmtTime(song.duration)}` : '';
  $('#btn-play').textContent = player.playing ? '⏸ Pause' : '▶ Jouer';
}

// ---------------------------------------------------------------- camera results
const pending = [];
cam.onResult = (m) => {
  pending.push(m);
  if (m.thumb) panel.setThumb(cam.latestThumb);
};
// Region for the upscaled detection pass: around the predicted neck sticker, or the image
// center until it has been found once (look at the headstock).
cam.roiProvider = () => {
  if (!lastViewer || !cam.width) return null;
  const W = cam.width, H = cam.height;
  const center = { x: W * 0.25, y: H * 0.22, w: W * 0.5, h: H * 0.5, scale: 2 };
  const a = tracker.neck;
  if (!a.valid || performance.now() - a.lastUpdate > 4000) return center;
  const K = cam.intrinsics(settings);
  const camFromWorld = new THREE.Matrix4().multiplyMatrices(lastViewer, cameraToViewer(settings, cam.side)).invert();
  const p = a.pos.clone().applyMatrix4(camFromWorld); // GL camera frame: looking down -z
  if (p.z > -0.08) return center;
  const z = -p.z, u = K.fx * p.x / z + K.cx, v = -K.fy * p.y / z + K.cy;
  const side = Math.max(220, 3.2 * K.fx * ((a.size || 0.04) * 29 / 21) / z);
  if (u < -side / 2 || u > W + side / 2 || v < -side / 2 || v > H + side / 2) return center;
  return { x: u - side / 2, y: v - side / 2, w: side, h: side, scale: side > 640 ? 1 : 2 };
};

function processDetections(now) {
  while (pending.length) {
    const m = pending.shift();
    if (!m.codes.length) continue;
    const viewer = history.at(m.t - settings.latencyMs);
    if (!viewer) continue;
    // (a manual placement is replaced as soon as both stickers have been seen)
    tracker.addDetections(m.codes, cam.intrinsics(settings), viewer, settings, cam.side, now);
  }
  // Stickers on the edge: the first time both are seen, start the one-time calibration by itself.
  if (calStep < 0 && !calPrompted && tracker.needsCalibration(settings)) { calStep = 0; calPrompted = true; }
}

function updateGizmos(now) {
  for (const role of ['neck', 'body']) {
    const a = tracker[role], g = gizmos[role];
    g.visible = renderer.xr.isPresenting && settings.showDebug && a.valid;
    if (!g.visible) continue;
    const s = a.size || 0.05;
    g.matrix.compose(a.pos, a.quat, new THREE.Vector3(s, s, s));
    g.children[0].material.opacity = now - a.lastSeen < 500 ? 1 : 0.35;
  }
}

// ---------------------------------------------------------------- main loop
let lastViewer = null;
let lastT = performance.now();
const _vm = new THREE.Matrix4();

renderer.setAnimationLoop((time, frame) => {
  const now = performance.now();
  const dt = Math.min(0.1, (now - lastT) / 1000);
  lastT = now;
  const presenting = renderer.xr.isPresenting;

  if (presenting && frame) {
    const ref = renderer.xr.getReferenceSpace();
    const vp = frame.getViewerPose(ref);
    if (vp) {
      history.push(frame.predictedDisplayTime ?? time, vp.transform.matrix);
      lastViewer = _vm.fromArray(vp.transform.matrix);
    }
    cam.poll();
    processDetections(now);
    if (lastViewer) {
      panel.lazyFollow(lastViewer, now);
      for (const c of controllers) {
        const { hit, id } = panel.pick(c);
        panel.setHover(c.userData.index, id && id !== '__panel' ? id : null);
        c.userData.dot.visible = !!hit;
        if (hit) { c.userData.dot.position.copy(hit.point); c.userData.ray.scale.z = hit.distance; }
        else c.userData.ray.scale.z = calStep >= 0 ? 0.05 : 0.4;
      }
    }
  } else {
    orbit.update();
  }

  const show = tracker.updateDisplay(dt);
  rig.root.visible = show;
  if (show) rig.setPose(tracker.display, settings.lefty);
  rig.virtualGuitar.visible = tracker.mode === 'manual';
  updateGizmos(now);

  player.tick(settings);
  rig.update(song, player.time, player.rate, settings, dt);

  updatePanelState();
  if (presenting) panel.update();
  renderer.render(scene, camera3);
});

// ---------------------------------------------------------------- WebXR session
const enterBtn = $('#enter-xr');
const xrStatus = $('#xr-status');
let arSupported = false;

async function checkXR() {
  if (!window.isSecureContext) { xrStatus.textContent = 'Page non sécurisée : le WebXR demande HTTPS.'; return; }
  if (!navigator.xr) { xrStatus.textContent = 'WebXR indisponible dans ce navigateur. Ouvre cette adresse dans le navigateur du Meta Quest.'; return; }
  try { arSupported = await navigator.xr.isSessionSupported('immersive-ar'); } catch { arSupported = false; }
  enterBtn.disabled = !arSupported;
  xrStatus.textContent = arSupported
    ? 'Prêt : la caméra du casque sera demandée au premier lancement (autorise « Caméras du casque »).'
    : 'Réalité mixte indisponible ici : ouvre chordxr.replics.fr dans le navigateur du Meta Quest 3 / 3S.';
}

async function cameraPermission() {
  try { return (await navigator.permissions.query({ name: 'camera' })).state; } catch { return 'unknown'; }
}

const sessionInit = { requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking'] };

async function enterXR() {
  if (renderer.xr.isPresenting) return;
  audio.resume();
  enterBtn.disabled = true;
  xrStatus.textContent = 'Démarrage…';
  let sessionPromise;
  const perm = await cameraPermission();
  if (perm === 'granted' || cam.status === 'on') {
    sessionPromise = navigator.xr.requestSession('immersive-ar', sessionInit);
    cam.start().catch(() => {});
  } else {
    xrStatus.textContent = 'Autorise la caméra du casque…';
    try { await cam.start(); } catch { /* the session still works in manual mode */ }
    sessionPromise = navigator.xr.requestSession('immersive-ar', sessionInit);
  }
  let session;
  try {
    session = await sessionPromise;
  } catch (e) {
    enterBtn.disabled = !arSupported;
    xrStatus.textContent = cam.status === 'on'
      ? 'Caméra autorisée ✓ Appuie encore une fois sur « Entrer en WebXR ».'
      : `Impossible de lancer la session XR : ${e.message || e}`;
    return;
  }
  session.addEventListener('end', onSessionEnd);
  tracker.reset();
  calPrompted = false;
  panel.placed = false;
  panel.page = 'main';
  panel.mesh.visible = true;
  scene.background = null;
  grid.visible = false;
  await renderer.xr.setSession(session);
  document.body.classList.add('in-xr');
  xrStatus.textContent = 'Session en cours dans le casque.';
}

function onSessionEnd() {
  player.pause();
  cam.stop();
  calStep = -1;
  panel.mesh.visible = false;
  for (const g of Object.values(gizmos)) g.visible = false;
  scene.background = previewBg;
  grid.visible = true;
  document.body.classList.remove('in-xr');
  placePreview();
  enterBtn.disabled = !arSupported;
  enterBtn.textContent = 'Relancer l\'expérience WebXR';
  xrStatus.textContent = 'Session terminée. Appuie pour relancer.';
}

enterBtn.addEventListener('click', enterXR);

// ---------------------------------------------------------------- desktop controls + form
$('#btn-play').addEventListener('click', () => { audio.resume(); player.toggle(); updatePanelState(true); });
$('#btn-restart').addEventListener('click', () => { audio.resume(); player.restart(); updatePanelState(true); });
const rateSel = $('#rate');
RATES.forEach((r) => rateSel.add(new Option(`${Math.round(r * 100)} %`, r)));
rateSel.addEventListener('change', () => { player.setRate(+rateSel.value); settings.playbackRate = +rateSel.value; saveSettings(settings); });

function bindCheck(id, key) {
  const el = $(id);
  el.addEventListener('change', () => { settings[key] = el.checked; applySettingChange(key); if (key === 'lefty') placePreview(); });
}
bindCheck('#opt-guide', 'guideAudio');
bindCheck('#opt-metro', 'metronome');
bindCheck('#opt-fireworks', 'fireworks');
bindCheck('#opt-strings', 'showStrings');
bindCheck('#opt-lefty', 'lefty');

$('#opt-scale').addEventListener('change', (e) => { settings.scaleLength = +e.target.value / 1000; applySettingChange('scaleLength'); placePreview(); });
$('#opt-placement').addEventListener('change', (e) => { settings.placement = e.target.value; applySettingChange('placement'); });
$('#opt-nut').addEventListener('change', (e) => { settings.nutOffset = +e.target.value / 1000; applySettingChange('nutOffset'); });
$('#opt-reset').addEventListener('click', () => {
  Object.assign(settings, resetSettings());
  tracker.clearCalibration();
  rig.build(settings);
  player.setRate(settings.playbackRate);
  syncForm(); placePreview();
});

function syncForm() {
  $('#opt-guide').checked = settings.guideAudio;
  $('#opt-metro').checked = settings.metronome;
  $('#opt-fireworks').checked = settings.fireworks;
  $('#opt-strings').checked = settings.showStrings;
  $('#opt-lefty').checked = settings.lefty;
  $('#opt-scale').value = Math.round(settings.scaleLength * 1000);
  $('#opt-placement').value = settings.placement;
  $('#opt-nut').value = Math.round(settings.nutOffset * 1000);
  rateSel.value = String(settings.playbackRate);
}

const songSel = $('#song');
songSel.addEventListener('change', async () => {
  settings.songId = songSel.value; saveSettings(settings);
  await selectSong(songSel.value);
});

async function selectSong(id) {
  song = await loadSong(SONGS[id] || SONGS['teen-spirit']);
  player.setSong(song);
  $('#song-info').textContent = `${song.arrangement} · ${song.bpm} BPM · ${song.chords.length} changements d'accords · ${Math.round(song.duration)} s à 100 %`;
  updatePanelState(true);
}

// ---------------------------------------------------------------- boot
// Developer mode: ?emulate loads Meta's WebXR emulator (IWER) to try the session on a desktop.
if (new URLSearchParams(location.search).has('emulate')) {
  try {
    const { XRDevice, metaQuest3 } = await import('https://cdn.jsdelivr.net/npm/iwer@2/+esm');
    const dev = new XRDevice(metaQuest3);
    dev.installRuntime({ forceInstall: true });
    window.xrDevice = dev;
  } catch (e) { console.warn('IWER indisponible', e); }
}
// On a computer or a phone (not a headset browser): show a QR code of this address to open it in the Quest.
function showHeadsetQR() {
  const isHeadset = /OculusBrowser|Quest|Pico|Wolvic|VR\b/i.test(navigator.userAgent);
  if (isHeadset || !window.qrcode) return;
  const url = location.origin + '/';
  const qr = window.qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 2} ${r + 2}h1v1h-1z`;
  $('#headset-qr').innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + 4} ${n + 4}" shape-rendering="crispEdges"><rect width="${n + 4}" height="${n + 4}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  $('#headset-url').textContent = url.replace(/^https?:\/\//, '').replace(/\/$/, '');
  $('#for-pc').hidden = false;
}

syncForm();
showHeadsetQR();
checkXR();
selectSong(settings.songId).catch((e) => { $('#song-info').textContent = 'Erreur de chargement : ' + e.message; });
// handy for debugging from the console
Object.assign(window, { chordxr: { settings, tracker, cam, player, rig, renderer, scene, camera: camera3, panel, song: () => song } });
