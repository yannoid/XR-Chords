// User settings, kept in localStorage.
const KEY = 'chordxr.settings.v2';

// Guitar geometry presets. The single QR sticker ("CORPS") lies flat on the top, on the low E
// side, right next to the end of the fretboard, its center level with `stickerFret`.
export const GUITARS = {
  lp: { label: 'Les Paul / SG (628 mm, manche incliné)', scaleLength: 0.628, neckAngleDeg: 4, stringHeight: 0.014 },
  strat: { label: 'Stratocaster / Telecaster (648 mm, manche droit)', scaleLength: 0.648, neckAngleDeg: 0, stringHeight: 0.010 },
};

export const DEFAULTS = {
  // Guitar (values measured on a Les Paul with the sticker at fret 20)
  guitar: 'lp',
  scaleLength: 0.628,      // m, nut -> saddles
  neckAngleDeg: 4,         // strings rise from the nut towards the bridge, relative to the top
  stringHeight: 0.014,     // m, strings above the top at the sticker
  stickerFret: 20,         // the sticker center is level with this fret
  stickerLateral: 0.044,   // m, from the sticker center to the middle of the strings
  lefty: false,            // right-handed guitar: fretting hand on the neck = left hand
  fretCount: 15,

  // Passthrough camera model (Quest 3 / 3S factory values)
  focalPx1728: 1170,
  camOffset: [-0.032, -0.013, -0.075],
  camPitchDeg: -6,
  latencyMs: 90,

  // Game
  playbackRate: 0.7,
  noteSpeed: 0.45,         // m/s along the rails
  railHeight: 1.5,         // m: notes are visible ~3.3 s before they must be played
  chordLeadSec: 3,         // the next chord's fingering shows up this long before the change
  guideAudio: true,
  metronome: true,
  fireworks: true,
  showStrings: true,
  songId: 'knockin',
};

// Strings are numbered like on a tab: 1 = high e ... 6 = low E (red, closest to the player).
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
    // display timing is not a user setting: always take the current defaults
    for (const k of ['noteSpeed', 'railHeight', 'chordLeadSec']) delete saved[k];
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

/** Applies a guitar preset to the settings. */
export function applyGuitar(s, id) {
  const g = GUITARS[id] || GUITARS.lp;
  s.guitar = id in GUITARS ? id : 'lp';
  s.scaleLength = g.scaleLength;
  s.neckAngleDeg = g.neckAngleDeg;
  s.stringHeight = g.stringHeight;
  return s;
}
