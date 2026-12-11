// User settings, kept in localStorage so the headset remembers the fine tuning.
const KEY = 'chordxr.settings.v1';

export const DEFAULTS = {
  // Guitar
  placement: 'edge',       // 'edge': stickers on the edge (tranche) facing the eyes, one-time calibration
                           // 'flat': stickers flat on the string axis, no calibration
  scaleLength: 0.648,      // m, nut -> saddles (Fender 648, Gibson 628, PRS 635, classique 650)
  nutOffset: 0.035,        // m, from the neck sticker center to the nut, towards the bridge
  neckLateral: 0.0,        // m, neck sticker center offset across the neck (+ = towards high e)
  stringHeight: 0.006,     // m, strings above the sticker surfaces
  lefty: false,
  fretCount: 15,

  // Passthrough camera model (Quest 3 / 3S factory values, see README)
  focalPx1728: 1170,       // fx in pixels on the 1728 px wide sensor
  camOffset: [-0.032, -0.013, -0.075], // left camera relative to the viewer (m, x right, y up, z back)
  camPitchDeg: -6,         // cameras look slightly down
  latencyMs: 90,           // camera capture -> frame read

  // Tracking
  smoothing: 0.3,          // lerp factor applied each time a sticker is seen again (0..1)

  // Game
  playbackRate: 0.7,
  noteSpeed: 0.5,          // m/s along the rails
  railHeight: 1.1,         // m
  guideAudio: true,
  metronome: true,
  fireworks: true,
  showStrings: true,
  showDebug: true,
  songId: 'teen-spirit',
};

// Strings are numbered like on a tab: 1 = high e ... 6 = low E.
export const STRING_COLORS = {
  1: 0xb04dff, // e  violet
  2: 0x2fd86b, // B  vert
  3: 0xff8a1f, // G  orange
  4: 0x2f7bff, // D  bleu
  5: 0xffd21f, // A  jaune
  6: 0xff3b3b, // E  rouge
};
export const STRING_NAMES = { 1: 'e', 2: 'B', 3: 'G', 4: 'D', 5: 'A', 6: 'E' };

export function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { ...structuredClone(DEFAULTS), ...saved };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

export function saveSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode */ }
}

export function resetSettings() {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
  return structuredClone(DEFAULTS);
}
