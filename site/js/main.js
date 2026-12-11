// ChordXR: print a QR code, load a song, aim your guitar.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadSettings, saveSettings, resetSettings, applyGuitar, GUITARS } from './settings.js';
import { GuitarRig } from './guitar-rig.js';
import { GuitarTracker, cameraToViewer } from './tracker.js';
import { CameraFeed, PoseHistory } from './camera.js';
import { loadSong, SongPlayer } from './song.js';
import { GuideAudio } from './audio.js';
import { XRPanel } from './xr-ui.js';
import { nextRoi } from './roi.js';
import { Tuner } from './tuner.js';
import { STRING_COLORS } from './settings.js';

const SONGS = [
  { id: 'knockin', url: 'songs/knockin.json', label: "Bob Dylan · Knockin' on Heaven's Door (accords G D Am C)" },
  { id: 'teen-spirit', url: 'songs/teen-spirit.json', label: 'Nirvana · Smells Like Teen Spirit (riff en accords de puissance)' },
];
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
const tuner = new Tuner();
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

const grid = new THREE.GridHelper(6, 24, 0x6d665e, 0x7a736a);
scene.add(grid);

const rig = new GuitarRig();
rig.build(settings);
scene.add(rig.root);
panel.mesh.visible = false;
scene.add(panel.mesh);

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

// ---------------------------------------------------------------- controllers / hands (XR)
let lastViewer = null;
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
  c.addEventListener('connected', (e) => { c.userData.inputSource = e.data; });
  c.addEventListener('disconnected', () => { c.userData.inputSource = null; });
  c.addEventListener('selectstart', () => {
    if (!renderer.xr.isPresenting) return;
    const { id } = panel.pick(c);
    if (id) { try { c.userData.inputSource?.gamepad?.hapticActuators?.[0]?.pulse(0.4, 25); } catch { /* no haptics */ } panel.click(id); }
  });
  c.addEventListener('squeezestart', () => { if (lastViewer) panel.placeInFront(lastViewer); });
  scene.add(c);
  return c;
});

// ---------------------------------------------------------------- panel actions
function applySettingChange(key) {
  saveSettings(settings);
  if (['scaleLength', 'fretCount', 'railHeight', 'guitar'].includes(key)) rig.build(settings);
  if (key === 'showStrings') rig.setShowStrings(settings.showStrings);
  tracker.refresh(settings);
  syncForm();
}

panel.onAction = (id) => {
  const toggle = (k) => { settings[k] = !settings[k]; applySettingChange(k); };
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
    case 'song': {
      const i = SONGS.findIndex((s) => s.id === settings.songId);
      selectSong(SONGS[(i + 1) % SONGS.length].id);
      break;
    }
    case 'tuner': toggleTuner(); break;
    case 'guide': toggle('guideAudio'); break;
    case 'metro': toggle('metronome'); break;
    case 'fireworks': toggle('fireworks'); break;
    case 'place':
      if (tracker.mode === 'manual') tracker.reset();
      else if (lastViewer) tracker.placeInFront(lastViewer, settings);
      break;
    case 'exit': renderer.xr.getSession()?.end(); break;
  }
  updatePanelState(true);
};

// ---------------------------------------------------------------- tuner
async function toggleTuner() {
  if (tuner.active || tunerShown) {
    tuner.stop(); tuner.error = ''; tunerShown = false;
    rig.setTunerString(null); renderTunerDom(); updatePanelState(true);
    return;
  }
  player.pause();
  audio.resume();
  try { await tuner.start(audio.ctx); } catch { /* error shown on the panel / page */ }
  tunerShown = true;
  renderTunerDom();
  updatePanelState(true);
}
let tunerShown = false, tunerFrame = 0;
function updateTuner() {
  if (!tuner.active) return;
  if (++tunerFrame % 2) return; // ~40 analyses per second are plenty
  const r = tuner.update();
  rig.setTunerString(r ? r.string.s : null);
  if (tunerFrame % 6 === 0) renderTunerDom();
}
function tunerState() {
  const r = tuner.reading;
  return {
    tunerOn: tunerShown && (tuner.active || !!tuner.error),
    tunerError: tuner.error,
    tunerLevel: Math.round(tuner.level * 20) / 20,
    tuner: r ? { string: r.string, cents: r.cents, noteName: r.noteName, freq: r.freq, color: STRING_COLORS[r.string.s] } : null,
  };
}
function renderTunerDom() {
  const btn = $('#tuner-btn'), out = $('#tuner-out');
  btn.textContent = tuner.active ? 'Arrêter l\'accordeur' : 'Démarrer l\'accordeur';
  if (tuner.error) { out.innerHTML = `<span style="color:#ff6b6b">${tuner.error}</span>`; return; }
  if (!tuner.active) { out.textContent = ''; return; }
  const lv = tuner.level;
  const meter = `<div class="tuner-meter" title="niveau du micro"><span>micro</span><b style="width:${Math.max(3, lv * 100).toFixed(0)}%;background:${lv > 0.85 ? '#ff6b6b' : lv > 0.25 ? '#3fe08f' : '#ffd84a'}"></b></div>`;
  const r = tuner.reading;
  if (!r) {
    out.innerHTML = meter + `<div>Joue une corde à vide et laisse-la sonner.</div>` +
      (lv < 0.04 ? `<div class="muted">Le micro n'entend presque rien : vérifie qu'il n'est pas coupé.</div>` : '');
    return;
  }
  const col = '#' + STRING_COLORS[r.string.s].toString(16).padStart(6, '0');
  const ok = Math.abs(r.cents) <= 5;
  const pos = 50 + Math.max(-50, Math.min(50, r.cents));
  out.innerHTML = meter + `<div class="tuner-line"><b style="color:${col}">${r.string.s} · ${r.string.name} (${r.string.note})</b> <span class="muted">entendu ${r.noteName}, ${r.freq.toFixed(1).replace('.', ',')} Hz</span></div>
    <div class="tuner-gauge"><i class="ok"></i><i class="needle" style="left:${pos}%;background:${ok ? '#3fe08f' : '#ffd84a'}"></i></div>
    <div style="color:${ok ? '#3fe08f' : '#ffd84a'};font-weight:800">${ok ? 'Juste ✓' : r.cents < 0 ? `Trop bas de ${Math.round(-r.cents)} cents : serre la corde` : `Trop haut de ${Math.round(r.cents)} cents : desserre la corde`}</div>`;
}

// ---------------------------------------------------------------- status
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
  const tracking = tracker.mode === 'qr' && now - tracker.sticker.lastSeen < 1500;
  let message = '';
  if (cam.status === 'error') message = cam.error;
  else if (t < 0 && player.playing) message = `Prépare-toi… ${Math.ceil(-t / song.beat)}`;
  panel.setState({
    songTitle: song ? `${song.artist} · ${song.title}` : '',
    tracking,
    qrMessage: tracker.mode === 'manual' ? 'Guitare de test (sans QR)' : tracker.mode === 'qr' ? 'QR perdu : manche figé' : 'Vise ton QR code',
    message,
    playing: player.playing, rate: player.rate, loop: player.loop,
    progress: song ? Math.max(0, t) / song.duration : 0,
    sectionName: sec ? sec.name : '',
    timeText: song ? `${fmtTime(t)} / ${fmtTime(song.duration)}` : '',
    guideAudio: settings.guideAudio, metronome: settings.metronome, fireworks: settings.fireworks,
    manual: tracker.mode === 'manual',
    ...tunerState(),
  });
  $('#hud-time').textContent = song ? `${sec ? sec.name + ' · ' : ''}${fmtTime(t)} / ${fmtTime(song.duration)}` : '';
  $('#btn-play').textContent = player.playing ? '⏸ Pause' : '▶ Jouer';
}

// ---------------------------------------------------------------- camera results
const pending = [];
cam.onResult = (m) => pending.push(m);

// Full frame or upscaled crop for the next camera frame (see roi.js).
cam.roiProvider = (i) => {
  if (!cam.width) return null;
  const camFromWorld = lastViewer ? new THREE.Matrix4().multiplyMatrices(lastViewer, cameraToViewer(settings, cam.side)).invert() : null;
  return nextRoi(i, tracker.sticker, camFromWorld, cam.intrinsics(settings), cam.width, cam.height, performance.now());
};

function processDetections(now) {
  while (pending.length) {
    const m = pending.shift();
    if (!m.codes.length) continue;
    const viewer = history.at(m.t - settings.latencyMs);
    if (!viewer) continue;
    tracker.addDetections(m.codes, cam.intrinsics(settings), viewer, settings, cam.side, now);
  }
}

// ---------------------------------------------------------------- main loop
let lastT = performance.now();
const _vm = new THREE.Matrix4();

renderer.setAnimationLoop((time, frame) => {
  const now = performance.now();
  const dt = Math.min(0.1, (now - lastT) / 1000);
  lastT = now;
  const presenting = renderer.xr.isPresenting;

  if (presenting && frame) {
    const vp = frame.getViewerPose(renderer.xr.getReferenceSpace());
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
        else c.userData.ray.scale.z = 0.4;
      }
    }
  } else {
    orbit.update();
  }

  const show = tracker.updateDisplay(dt);
  rig.root.visible = show;
  if (show) rig.setPose(tracker.display, settings.lefty);
  rig.virtualGuitar.visible = tracker.mode === 'manual';

  updateTuner();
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
    try { await cam.start(); } catch { /* the session still works with the test guitar */ }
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
  panel.placed = false;
  panel.mesh.visible = true;
  scene.background = null;
  grid.visible = false;
  await renderer.xr.setSession(session);
  document.body.classList.add('in-xr');
  xrStatus.textContent = 'Session en cours dans le casque.';
}

function onSessionEnd() {
  player.pause();
  if (tuner.active) { tuner.stop(); rig.setTunerString(null); renderTunerDom(); }
  tunerShown = false;
  cam.stop();
  panel.mesh.visible = false;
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
$('#tuner-btn').addEventListener('click', toggleTuner);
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

const guitarSel = $('#opt-guitar');
for (const [id, g] of Object.entries(GUITARS)) guitarSel.add(new Option(g.label, id));
guitarSel.addEventListener('change', () => { applyGuitar(settings, guitarSel.value); applySettingChange('guitar'); placePreview(); });

// Advanced geometry (only if the overlay does not sit on the real strings)
const GEO = [
  ['#geo-fret', 'stickerFret', 1],
  ['#geo-lateral', 'stickerLateral', 1000],
  ['#geo-height', 'stringHeight', 1000],
  ['#geo-angle', 'neckAngleDeg', 1],
  ['#geo-scale', 'scaleLength', 1000],
];
for (const [sel, key, k] of GEO) {
  $(sel).addEventListener('change', (e) => {
    const v = parseFloat(e.target.value);
    if (Number.isFinite(v)) { settings[key] = v / k; applySettingChange(key === 'scaleLength' ? 'scaleLength' : key); if (key === 'scaleLength') placePreview(); }
  });
}

$('#opt-reset').addEventListener('click', () => {
  Object.assign(settings, resetSettings());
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
  guitarSel.value = settings.guitar;
  for (const [sel, key, k] of GEO) $(sel).value = +(settings[key] * k).toFixed(1);
  rateSel.value = String(settings.playbackRate);
  $('#song').value = settings.songId;
}

const songSel = $('#song');
for (const s of SONGS) songSel.add(new Option(s.label, s.id));
songSel.addEventListener('change', () => selectSong(songSel.value));

async function selectSong(id) {
  const entry = SONGS.find((s) => s.id === id) || SONGS[0];
  settings.songId = entry.id; saveSettings(settings);
  songSel.value = entry.id;
  song = await loadSong(entry.url);
  player.setSong(song);
  $('#song-info').textContent = `${song.arrangement} · ${song.bpm} BPM · ${Math.round(song.duration)} s à 100 %`;
  updatePanelState(true);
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
syncForm();
showHeadsetQR();
checkXR();
selectSong(settings.songId).catch((e) => { $('#song-info').textContent = 'Erreur de chargement : ' + e.message; });
// handy for debugging from the console
Object.assign(window, { chordxr: { settings, tracker, cam, player, rig, renderer, scene, camera: camera3, panel, song: () => song } });
