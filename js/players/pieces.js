// The pieces of a rhythm player (player_pieces.py): Anvil's ten kit pieces
// and the other players' one part, each with settings of their own. This is
// the data and the cleaning; drums.js applies the settings while it plays.
// Tables and rows are ordered lists [voice, 16 chances, loudness, scaled],
// as Python keeps them in order, and that order decides the random draws.
//
// Left out on purpose (decided 25 October 2026): everything for regions saved
// by Windows before 0.9.8 (rules 1 to 3), since no web project can hold one.

import * as pv from './variations.js';
import * as km from '../keyboardmap.js';
import { substitutes } from '../drummap.js';
const { KICK, KICK2, SNARE, SNARE2, CLAP, RIM, HAT, PEDAL, OPEN_HAT, TOM_HIGH, TOM_MID, TOM_LOW, TOM_FLOOR, CRASH, CRASH2, RIDE, RIDE_BELL, CHINA, SPLASH, TAMBOURINE, COWBELL, SHAKER, MARACAS, CONGA_MUTE, CONGA_OPEN, CONGA_LOW, BONGO_HIGH, BONGO_LOW, CLAVES } = pv;

export const RIDE2 = 59;
export const MAX_STEP_BARS = 4;
export const MAX_STEPS_IN_BAR = 32 * 16 / 1; // the sixteenths in the longest bar (32/1)

const piece = (key, name, voices, kind = '') => ({ key, name, voices, kind });
export const DRUM_PIECES = [
  piece('kick', 'Kick', [KICK, KICK2], 'kick'),
  piece('snare', 'Snare', [SNARE, SNARE2], 'snare'),
  piece('clap', 'Clap or rim', [CLAP, RIM]),
  piece('hat', 'Hi-hat', [HAT, OPEN_HAT], 'hat'),
  piece('pedal', 'Hi-hat pedal', [PEDAL], 'pedal'),
  piece('toms', 'Toms', [TOM_FLOOR, TOM_LOW, TOM_MID, TOM_HIGH], 'toms'),
  piece('crash', 'Crash cymbals', [CRASH, CRASH2, SPLASH, CHINA], 'crash'),
  piece('ride', 'Ride', [RIDE, RIDE_BELL, RIDE2], 'ride'),
  piece('hand_drums', 'Congas and bongos', [CONGA_OPEN, CONGA_MUTE, CONGA_LOW, BONGO_HIGH, BONGO_LOW]),
  piece('percussion', 'Shaker, tambourine, cowbell and claves', [SHAKER, TAMBOURINE, COWBELL, MARACAS, CLAVES]),
];
export const PART = piece('part', 'Part', [], 'part');
export const PIECE_BY_KEY = Object.fromEntries([...DRUM_PIECES, PART].map((p) => [p.key, p]));
export const VOICE_PIECE = {};
for (const p of DRUM_PIECES) for (const v of p.voices) VOICE_PIECE[v] = p.key;

export const NOTE_NAMES = { 35: 'second kick', 40: 'second snare', 59: 'second ride', 60: 'high bongo', 61: 'low bongo', 62: 'muted high conga', 63: 'open high conga', 64: 'low conga', 70: 'maracas', 75: 'claves', 82: 'shaker' };

export const WHEN = [['start_and_fills', 'where the region starts and after fills'], ['fills', 'after fills only'], ['sections', 'at the start of each section and after fills'], ['every_2', 'every 2 bars'], ['every_4', 'every 4 bars'], ['every_8', 'every 8 bars'], ['accents', "on the followed track's strongest hits"], ['never', 'never (only where the pattern has them)']];
export const WHICH = [['crash1', [CRASH]], ['crash2', [CRASH2]], ['alternate', [CRASH, CRASH2]], ['splash', [SPLASH]], ['china', [CHINA]]];
export const RIM_AT = 20;
export const HALF_OPEN_FROM = 70, OPEN_FROM = 85;
export const OPENNESS = [['intensity', `by intensity (closed, half open from ${HALF_OPEN_FROM}, open from ${OPEN_FROM})`], ['closed', 'closed'], ['half', 'half open'], ['open', 'open']];
export const RIM_CHOICES = [['intensity', `by intensity (a rim click at Intensity ${RIM_AT} or below)`], ['always', 'always a rim click (cross-stick)'], ['never', 'never (always the snare)']];
export const RIDE_SOUNDS = [['ride', 'the ride', RIDE], ['bell', 'the ride bell', RIDE_BELL], ['second', 'the second ride', RIDE2]];
export const TIME = [['normal', 'normal time'], ['half', 'half time'], ['double', 'double time']];
export const LIVE_DRUMMER_STYLES = ['rock', 'hard_rock', 'metal', 'jazz', 'funk', 'pop'];
export const SIXTEENTHS_UP_TO = { ride: [120, null] };
export function sixteenthsUpTo(pieceKey, styleKey) {
  const limit = SIXTEENTHS_UP_TO[pieceKey];
  if (!limit || (limit[1] !== null && !limit[1].includes(styleKey))) return null;
  return limit[0];
}
export function tooFastForSixteenths(pieceKey, styleKey, tempo) {
  const limit = sixteenthsUpTo(pieceKey, styleKey);
  return limit !== null && tempo !== null && tempo !== undefined && tempo > limit;
}
export function rowsHaveSixteenths(rows) {
  const places = new Set();
  for (const r of rows) r[1].forEach((chance, place) => { if (chance > 0) places.add(place); });
  for (const place of places) if (place % 2 === 1 && (places.has(((place - 1) % 16 + 16) % 16) || places.has((place + 1) % 16))) return true;
  return false;
}
export function tempoWords(limit) { return `eighth notes above ${limit} beats a minute`; }
export const GHOSTS = [['style', 'ghost notes as the style plays them'], ['none', 'no ghost notes'], ['more', 'more ghost notes']];
export const LENGTHS = [['short', 'short notes'], ['normal', 'normal notes'], ['long', 'long notes']];
export const LEVEL_DEFAULT = 50;
export const BUSY_DEFAULT = 50;
export const DRUM_DEFAULTS = { on: true, pattern: 'style', busy: BUSY_DEFAULT, level: LEVEL_DEFAULT, time: 'normal', ghosts: 'style', ghost_level: LEVEL_DEFAULT, rim: 'intensity', openness: 'intensity', open_offbeats: false, in_fills: true, when: 'start_and_fills', which: 'crash1', bell: false, ride_sound: 'ride', off_for: '', open_level: -1, open_busy: -1, old_off: '', old_steps: '', old_bars: null, auto: false, steps: null };
export const PART_DEFAULTS = { pattern: 'style', chords: true, octave: 0, length: 'normal', root_only: false, passing: false, busy: BUSY_DEFAULT, level: LEVEL_DEFAULT, steps: null };
export const RANGES = { busy: [0, 100], level: [0, 100], ghost_level: [0, 100], octave: [-2, 2] };
export const CHOICES = { time: TIME, ghosts: GHOSTS, openness: OPENNESS, when: WHEN, which: WHICH.map(([k]) => [k, k]), length: LENGTHS, rim: RIM_CHOICES, ride_sound: RIDE_SOUNDS.map(([k, w]) => [k, w]) };
export const EXTRAS = { kick: ['time'], snare: ['time', 'ghosts', 'ghost_level', 'rim'], hat: ['openness', 'open_offbeats', 'off_for', 'open_level', 'open_busy', 'old_off', 'old_steps', 'old_bars'], toms: ['in_fills', 'off_for'], crash: ['when', 'which', 'off_for'], ride: ['ride_sound', 'bell', 'off_for'] };
export const TURN_KEYS = ['off_for', 'open_level', 'open_busy', 'old_off', 'old_steps', 'old_bars', 'auto'];
export const COMMON = ['on', 'pattern', 'busy', 'level', 'steps', 'auto'];
export const PART_KEYS = ['pattern', 'chords', 'octave', 'length', 'root_only', 'passing', 'busy', 'level', 'steps'];

export function levelVelocity(velocity, level) {
  if (level === LEVEL_DEFAULT) return velocity;
  if (level <= 0) return null;
  return Math.max(1, Math.min(127, pyRound(velocity * level / LEVEL_DEFAULT)));
}
function pyRound(x) { const f = Math.floor(x), d = x - f; if (d > 0.5) return f + 1; if (d < 0.5) return f; return f % 2 === 0 ? f : f + 1; }

export const OLD_OPEN_HAT = 'old_open_hat';
export function cleanKitLevels(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const cleaned = {};
  for (const p of DRUM_PIECES) {
    let value = raw[p.key];
    if (typeof value === 'boolean' || typeof value !== 'number' || !Number.isFinite(value)) continue;
    value = Math.max(0, Math.min(100, Math.trunc(value)));
    if (value !== LEVEL_DEFAULT) cleaned[p.key] = value;
  }
  const v = raw[OLD_OPEN_HAT];
  if (typeof v === 'number' && Number.isFinite(v)) cleaned[OLD_OPEN_HAT] = Math.max(0, Math.min(100, Math.trunc(v)));
  return cleaned;
}
export function visibleKitLevels(levels) { const out = {}; for (const [k, v] of Object.entries(levels || {})) if (k !== OLD_OPEN_HAT) out[k] = v; return out; }

export const TAKES_TURNS = { ride: ['hat'], hat: ['ride'] };
export const TURN_NAMES = { ride: 'ride', hat: 'hi-hat', pedal: 'hi-hat pedal', crash: 'crash', toms: 'toms' };
// The Toms take the hand that keeps time (Windows 0.9.13): on a drummer a real drummer plays, the Toms turned on turn
// off the cymbal that keeps time, marked off for the toms ("off_for"), and the Toms turned off again give it back.
// The other way round too: a cymbal that starts keeping time turns the Toms off, marked off for it.
export const TOMS_TAKE_TURNS_WITH = ['hat', 'ride', 'crash'];
// what a piece's "off_for" may say: the piece keeping time in its place
export const OFF_FOR = { hat: ['ride', 'hat', 'crash', 'toms'], ride: ['ride', 'hat', 'crash', 'toms'], crash: ['ride', 'hat', 'toms'], toms: ['hat', 'ride', 'crash'] };
export const KEEPS_TIME_WORDS = { crash: 'the crash cymbals keep time', toms: 'the toms keep time' };
// The cymbals a hand keeps time on (Windows 0.9.12): a change of style or variation puts these three back to what the
// new groove plays (turns.js, turnsAfterAChange).
export const CYMBALS = ['hat', 'ride', 'crash'];
export const CRASH_GIVES_WAY_TO = ['hat', 'ride'];
export const TURN_PHRASES = ['Ride on, hi-hat off', 'Hi-hat on, ride off', 'Ride off, hi-hat on', 'Hi-hat off, ride on'];
export const HAT_RHYTHM = 'h:';
export const PEDAL_STYLES = ['jazz', 'funk', 'pop'];

export function takesTurns(styleKey, pieceKey) { return LIVE_DRUMMER_STYLES.includes(styleKey) ? (TAKES_TURNS[pieceKey] || []) : []; }

export function pedalDefaultOn(styleKey, variation, baseTables, rules = null) {
  if (styleTable(styleKey, variation, baseTables).some((r) => r[0] === PEDAL)) return true;
  return PEDAL_STYLES.includes(styleKey) && (rules === null || rules >= 4);
}
export function pedalRows(settings, baseTables) {
  const table = styleTable(settings.style, settings.variation, baseTables);
  const rows = pieceRows(table, PIECE_BY_KEY.pedal);
  if (rows.length) return rows;
  const stored = ((settings.pieces || {}).pedal) || {};
  if (stored.on || pedalDefaultOn(settings.style, settings.variation, baseTables, settings.rules ?? 1)) return GENERIC.pedal[0][2].map((r) => r.slice());
  return [];
}
export function turnState(settings, pieceKey, hasGroove = true) { return pieceOn(settings, pieceKey, hasGroove) ? 'on' : 'off'; }

// What the hand plays on the hi-hat, as one row, or null when it plays none.
export function handHatRow(styleKey, variation, hatPattern, baseTables) {
  let rows = null;
  if (!hatPattern.startsWith(HAT_RHYTHM)) rows = drumPatternRows(styleKey, variation, 'hat', hatPattern, baseTables);
  const table = styleTable(styleKey, variation, baseTables);
  if (rows === null) rows = pieceRows(table, PIECE_BY_KEY.hat);
  const found = [rows.find((r) => r[0] === HAT), rows.find((r) => r[0] === OPEN_HAT)].filter((r) => r !== undefined);
  if (!found.length) return null;
  const chances = found[0][1].map((_, place) => Math.max(...found.map((r) => r[1][place])));
  let busiest = found[0];
  for (const r of found) if (sum(r[1]) > sum(busiest[1])) busiest = r;
  return [chances, busiest[2], busiest[3]];
}
const sum = (a) => a.reduce((x, y) => x + y, 0);
export function hatRhythmRows(styleKey, variation, hatPattern, baseTables) {
  const row = handHatRow(styleKey, variation, hatPattern, baseTables);
  return row === null ? GENERIC.ride[0][2].map((r) => r.slice()) : [[RIDE, row[0], row[1], row[2]]];
}

export const PART_SOUNDS = { bellows: ['root', 'third', 'fifth', 'octave', 'style'], ember: ['chord', 'root', 'third', 'fifth', 'octave', 'style'], spark: ['chord', 'root', 'third', 'fifth', 'octave', 'style'], hammer: ['power', 'strum', 'root', 'third', 'fifth', 'octave', 'style'] };
export const SOUND_NAMES = { chord: 'the chord', power: 'a power chord', strum: 'a strummed chord', root: 'the root', third: 'the third', fifth: 'the fifth', octave: 'the octave', style: 'as the style plays it' };

export function piecesFor(playerKey) { return playerKey === 'anvil' ? DRUM_PIECES : [PART]; }
export function busyComplexity(regionComplexity, busy) { return Math.max(0, Math.min(100, Math.trunc(regionComplexity) + 2 * (Math.trunc(busy) - BUSY_DEFAULT))); }
export function allowedKeys(p) { return p.kind === 'part' ? PART_KEYS : COMMON.concat(EXTRAS[p.kind] || []); }
export function defaultsFor(p) { return { ...(p.kind === 'part' ? PART_DEFAULTS : DRUM_DEFAULTS) }; }

// ---- cleaning what a project file holds ------------------------------------------
const toInt = (v) => { const n = typeof v === 'number' ? Math.trunc(v) : (typeof v === 'string' ? parseInt(v, 10) : NaN); return Number.isFinite(n) ? n : null; };

export function cleanValue(p, key, value, playerKey = null) {
  if (!allowedKeys(p).includes(key)) throw new Error(`${p.name} has no setting called ${key}`);
  if (key === 'rim' && typeof value === 'boolean') value = value ? 'always' : 'intensity';
  if (['on', 'open_offbeats', 'in_fills', 'bell', 'chords', 'root_only', 'passing', 'auto'].includes(key)) return !!value;
  // ("crash", Windows 0.9.12: a hi-hat or ride whose own pattern waits where the groove keeps time on the crash;
  // "toms", 0.9.13: a cymbal waiting while the Toms keep time, and the Toms waiting for a cymbal)
  if (key === 'off_for') return (OFF_FOR[p.key] || []).includes(value) ? value : '';
  if (key === 'old_off') return ['closed', 'closed_groove', 'open'].includes(value) ? value : '';
  if (key === 'old_steps') return ['hat', 'open', 'both'].includes(value) ? value : '';
  if (key === 'old_bars') {
    if (!Array.isArray(value) || value.length !== 2) return null;
    const bars = [toInt(value[0]), toInt(value[1])];
    return bars.every((b) => b !== null && b >= 1 && b <= MAX_STEP_BARS) ? bars : null;
  }
  if (key === 'open_level' || key === 'open_busy') { const n = toInt(value); return n === null ? -1 : Math.max(-1, Math.min(100, n)); }
  if (key in RANGES) { const [low, high] = RANGES[key]; const n = toInt(value); if (n === null) throw new Error(`${key} needs a whole number`); return Math.max(low, Math.min(high, n)); }
  if (key in CHOICES) { if (typeof value !== 'string' || !CHOICES[key].some((c) => c[0] === value)) throw new Error(`Unknown choice for ${key}`); return value; }
  if (key === 'pattern') { if (typeof value !== 'string' || !value || value.length > 40) throw new Error('Unknown pattern'); return value; }
  if (key === 'steps') return cleanSteps(p, value, playerKey);
  throw new Error(`Unknown setting ${key}`);
}

export function cleanSteps(p, raw, playerKey = null) {
  if (raw === null || raw === undefined) return null;
  const bars = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.bars : null;
  if (!Array.isArray(bars) || !(bars.length >= 1 && bars.length <= MAX_STEP_BARS)) throw new Error(`Hand-made steps need 1 to ${MAX_STEP_BARS} bars`);
  const part = p.kind === 'part';
  const sounds = part ? (PART_SOUNDS[playerKey] || PART_SOUNDS.ember) : p.voices;
  const clean = [];
  for (const bar of bars) {
    const found = new Map();
    for (const item of (Array.isArray(bar) ? bar : [])) {
      if (!Array.isArray(item) || item.length < 3) continue;
      const step = toInt(item[0]), velocity = toInt(item[1]);
      let sound = item[2];
      if (step === null || velocity === null) continue;
      if (typeof sound === 'boolean' || !(typeof sound === 'string' || typeof sound === 'number')) continue;
      if (!part && typeof sound === 'number' && Number.isInteger(sound)) sound = Math.trunc(sound);
      if (!(step >= 0 && step < MAX_STEPS_IN_BAR) || !sounds.includes(sound)) continue;
      found.set(part ? String(step) : `${step}|${sound}`, [step, Math.max(1, Math.min(127, velocity)), sound]);
    }
    // sorted by (step, sound) as Python sorts the keys
    const entries = [...found.values()].sort((a, b) => a[0] - b[0] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
    clean.push(entries);
  }
  return { bars: clean };
}

export function cleanPieces(playerKey, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const cleaned = {};
  for (const p of piecesFor(playerKey)) {
    let stored = raw[p.key];
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) continue;
    if ('loudness' in stored) { stored = { ...stored }; const old = stored.loudness; delete stored.loudness; if (!('level' in stored)) stored.level = oldLoudnessToLevel(old); }
    if ('complexity' in stored) { stored = { ...stored }; const old = toInt(stored.complexity); delete stored.complexity; if (old !== null && !('busy' in stored)) stored.busy = BUSY_DEFAULT + pyRound(Math.max(-50, Math.min(50, old)) / 2.0); }
    const defaults = defaultsFor(p);
    const kept = {};
    for (const [key, value0] of Object.entries(stored)) {
      let value;
      try { value = cleanValue(p, key, value0, playerKey); } catch (e) { continue; }
      if (!sameValue(value, defaults[key]) || key === 'on') kept[key] = value;
    }
    if (Object.keys(kept).length) cleaned[p.key] = kept;
  }
  return cleaned;
}
function sameValue(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
export function oldLoudnessToLevel(value) { const v = Number(value); if (!Number.isFinite(v)) return LEVEL_DEFAULT; return Math.max(0, Math.min(100, pyRound(LEVEL_DEFAULT * (90 + v) / 90.0))); }

// ---- a piece's settings -------------------------------------------------------------
export function pieceSettings(settings, pieceKey) {
  const p = PIECE_BY_KEY[pieceKey];
  return { ...defaultsFor(p), ...(((settings.pieces || {})[pieceKey]) || {}) };
}
export function sameAsDefaults(full) {
  for (const [k, v] of Object.entries(DRUM_DEFAULTS)) if (!sameValue(full[k], v)) return false;
  return Object.keys(full).every((k) => k in DRUM_DEFAULTS);
}
export function pieceOn(settings, pieceKey, hasGroove = true) {
  const p = PIECE_BY_KEY[pieceKey];
  if (p.kind === 'part') return true;
  const stored = ((settings.pieces || {})[pieceKey]) || {};
  if ('on' in stored) return !!stored.on;
  if (pieceKey === 'pedal' && !hasGroove && (stored.pattern ?? 'style') === 'style' && !stored.steps && PEDAL_STYLES.includes(settings.style) && (settings.rules ?? 1) >= 4) return true;
  return !!(hasGroove || !['style', 'none'].includes(stored.pattern ?? 'style') || stored.steps || stored.ghosts === 'more');
}
export function handMade(settings) { const stored = settings.pieces || {}; return piecesFor(settings.player).filter((p) => (stored[p.key] || {}).steps); }

// ---- patterns ----------------------------------------------------------------------
function row(text) { return [...text].map((ch) => (ch === 'x' ? 1.0 : /\d/.test(ch) ? Number(ch) / 10.0 : 0.0)); }
const G = (key, words, rows) => [key, words, rows];
export const GENERIC = {
  kick: [G('four', 'four on the floor (every beat)', [[KICK, row('x...x...x...x...'), 112, '']]), G('one_three', 'one and three', [[KICK, row('x.......x.......'), 112, '']]), G('one', 'one only', [[KICK, row('x...............'), 115, '']]), G('half', 'one and the and of three (half time)', [[KICK, row('x.........x.....'), 115, '']]), G('push', 'one, the and of two, and three', [[KICK, row('x.....x.x.......'), 112, '']]), G('eighths', 'eighth notes (double kick)', [[KICK, row('x.x.x.x.x.x.x.x.'), 110, '']]), G('sixteenths', 'sixteenth notes (double kick)', [[KICK, row('xxxxxxxxxxxxxxxx'), 104, '']])],
  snare: [G('backbeat', 'two and four', [[SNARE, row('....x.......x...'), 112, '']]), G('three', 'three only (half time)', [[SNARE, row('........x.......'), 118, '']]), G('every_beat', 'every beat', [[SNARE, row('x...x...x...x...'), 106, '']]), G('offbeats', 'the and of every beat', [[SNARE, row('..x...x...x...x.'), 108, '']])],
  clap: [G('backbeat', 'a clap on two and four', [[CLAP, row('....x.......x...'), 105, '']]), G('three', 'a clap on three', [[CLAP, row('........x.......'), 110, '']]), G('offbeats', 'a clap on the and of every beat', [[CLAP, row('..x...x...x...x.'), 100, '']]), G('rim', 'a rim click on two and four', [[RIM, row('....x.......x...'), 82, '']])],
  hat: [G('eighths', 'eighth notes', [[HAT, row('x.x.x.x.x.x.x.x.'), 85, '']]), G('sixteenths', 'sixteenth notes', [[HAT, row('xxxxxxxxxxxxxxxx'), 76, '']]), G('quarters', 'every beat', [[HAT, row('x...x...x...x...'), 85, '']]), G('offbeats', 'the and of every beat', [[HAT, row('..x...x...x...x.'), 85, '']]), G('332', 'a three-three-two pattern', [[HAT, row('x..x..x.x..x..x.'), 84, '']]), G('disco', 'disco sixteenths (open on the and of each beat)', [[HAT, row('xxxxxxxxxxxxxxxx'), 74, '']]), G('open_offbeats', 'open on the and of every beat', [[OPEN_HAT, row('..x...x...x...x.'), 88, '']]), G('open_and_of_four', 'open on the and of four', [[OPEN_HAT, row('..............x.'), 88, '']]), G('open_quarters', 'open on every beat', [[OPEN_HAT, row('x...x...x...x...'), 90, '']]),
    // Windows 0.9.15 (Russell, 16 Nov 2026: "like the swing pattern on the ride"): the same one-hand rhythm on the closed hi-hat
    G('swing', 'the swing pattern', [[HAT, row('x...x.x.x...x.x.'), 82, '']])],
  pedal: [G('pedal', 'the foot pedal on two and four', [[PEDAL, row('....x.......x...'), 78, '']]), G('beats', 'the foot pedal on every beat', [[PEDAL, row('x...x...x...x...'), 72, '']]), G('one_three', 'the foot pedal on one and three', [[PEDAL, row('x.......x.......'), 76, '']])],
  toms: [G('floor_eighths', 'the floor tom in eighth notes', [[TOM_FLOOR, row('x.x.x.x.x.x.x.x.'), 80, '']]), G('floor_beats', 'the floor tom on every beat', [[TOM_FLOOR, row('x...x...x...x...'), 90, '']]), G('around', 'a groove around the toms', [[TOM_FLOOR, row('x.....x.........'), 100, ''], [TOM_LOW, row('...x......x.....'), 95, ''], [TOM_MID, row('........x....x..'), 90, '']])],
  crash: [G('beats', 'a crash on every beat', [[CRASH, row('x...x...x...x...'), 96, '']]), G('eighths', 'a crash in eighth notes (a wash)', [[CRASH, row('x.x.x.x.x.x.x.x.'), 88, '']]), G('one', 'a crash on one of every bar', [[CRASH, row('x...............'), 100, '']])],
  ride: [G('eighths', 'eighth notes', [[RIDE, row('x.x.x.x.x.x.x.x.'), 84, '']]), G('beats', 'every beat', [[RIDE, row('x...x...x...x...'), 86, '']]), G('sixteenths', 'sixteenth notes', [[RIDE, row('xxxxxxxxxxxxxxxx'), 76, '']]), G('swing', 'the swing pattern', [[RIDE, row('x...x.x.x...x.x.'), 82, '']]), G('bell', 'the bell on every beat', [[RIDE_BELL, row('x...x...x...x...'), 85, '']]),
    // Windows 0.9.15: the bell between the beats, one hand
    G('bell_offbeats', 'the bell on the and of every beat', [[RIDE_BELL, row('..x...x...x...x.'), 86, '']])],
  hand_drums: [G('tumbao', 'a conga tumbao', [[CONGA_MUTE, row('x...x...x...x...'), 80, ''], [CONGA_OPEN, row('......xx......xx'), 95, '']]), G('bongos', 'bongos in eighth notes', [[BONGO_HIGH, row('x.x.x.x.x.x.x.x.'), 72, ''], [BONGO_LOW, row('...x.......x....'), 75, '']])],
  percussion: [G('shaker', 'a shaker in sixteenths', [[SHAKER, row('xxxxxxxxxxxxxxxx'), 66, '']]), G('shaker8', 'a shaker in eighth notes', [[SHAKER, row('x.x.x.x.x.x.x.x.'), 70, '']]), G('tambourine', 'a tambourine on two and four', [[TAMBOURINE, row('....x.......x...'), 90, '']]), G('cowbell', 'a cowbell on every beat', [[COWBELL, row('x...x...x...x...'), 80, '']]), G('clave', 'son clave', [[CLAVES, row('x..x..x...x.x...'), 85, '']])],
};

export function number(text) { return /^\d{1,4}$/.test(text) ? Number(text) : null; }

export function kitVoices(p, kitNotes = null) { return p.voices.filter((v) => kitNotes === null || kitNotes.has(v)); }
export function whichChoices(kitNotes = null) { return WHICH.filter(([, notes]) => kitNotes === null || notes.every((n) => kitNotes.has(n))); }

// The drum table of a style's variation, in Python's dict order.
export function styleTable(styleKey, variation, baseTables) {
  const rows = baseTables[styleKey].map((r) => r.slice());
  for (const o of pv.drumOverrides(styleKey, variation)) {
    const i = rows.findIndex((r) => r[0] === o[0]);
    if (o[1] === null) { if (i >= 0) rows.splice(i, 1); }
    else if (i >= 0) rows[i] = [o[0], o[1], o[2], o[3]];
    else rows.push([o[0], o[1], o[2], o[3]]);
  }
  return rows;
}
export function pieceRows(table, p) { return table.filter((r) => VOICE_PIECE[r[0]] === p.key).map((r) => r.slice()); }
export function rowsKey(rows) { return JSON.stringify(rows.map((r) => [r[0], r[1], r[2]]).sort((a, b) => a[0] - b[0])); }
export function rowsByVoice(rows) { const m = new Map(); for (const r of rows) m.set(r[0], r); return m; }
// Python's dict update on rows: an existing voice keeps its place, a new one goes last.
export function rowsUpdate(rows, more) { for (const r of more) { const i = rows.findIndex((x) => x[0] === r[0]); if (i >= 0) rows[i] = r.slice(); else rows.push(r.slice()); } return rows; }

// [[key, words]] for a drum piece's Pattern list: the chosen variation's own first, then what the style's other
// variations play on this piece, on the ride the hi-hat's rhythm, then common patterns (only those the kit has the
// sounds for). Each rhythm is listed once, named with the kit's own names for its sounds. tempo: the region's fastest
// tempo; above the piece's limit (SIXTEENTHS_UP_TO) patterns with sixteenth notes are left out, except `chosen` (the
// pattern the piece has), which stays and says it plays eighth notes there.
export function drumPatternOptions(styleKey, variation, pieceKey, baseTables, kitProgram = null, kitNotes = null, tempo = null, chosen = null) {
  const p = PIECE_BY_KEY[pieceKey];
  const own = pieceRows(styleTable(styleKey, variation, baseTables), p);
  const fast = tooFastForSixteenths(pieceKey, styleKey, tempo);
  const limit = sixteenthsUpTo(pieceKey, styleKey);
  const playable = (rows, key = null) => { if (fast && rowsHaveSixteenths(rows) && key !== chosen) return false; return kitNotes === null || rows.every((r) => kitNotes.has(r[0])); };
  const wordsAtTempo = (words, rows) => words + (fast && rowsHaveSixteenths(rows) ? ` (${tempoWords(limit)})` : '');
  const options = [['style', wordsAtTempo(`As variation ${variation} plays it: ${own.length ? rowsWords(own, kitProgram) : 'off'}`, own)]];
  const seen = new Set([rowsKey(own)]);
  for (let n = 1; n <= pv.count('anvil', styleKey); n++) {
    if (n === variation) continue;
    const rows = pieceRows(styleTable(styleKey, n, baseTables), p);
    if (rows.length && !seen.has(rowsKey(rows)) && playable(rows, `v${n}`)) { seen.add(rowsKey(rows)); options.push([`v${n}`, wordsAtTempo(`Variation ${n}'s: ${rowsWords(rows, kitProgram)}`, rows)]); }
  }
  if (pieceKey === 'ride') {
    const hatHand = handHatRow(styleKey, variation, 'style', baseTables) !== null;
    const keys = hatHand || chosen === HAT_RHYTHM + 'style' ? [HAT_RHYTHM + 'style'] : [];
    if ((chosen || '').startsWith(HAT_RHYTHM) && !keys.includes(chosen)) keys.push(chosen);
    for (const key of keys) {
      const rows = hatRhythmRows(styleKey, variation, key.slice(HAT_RHYTHM.length), baseTables);
      if (key === chosen || (!seen.has(rowsKey(rows)) && playable(rows, key))) { seen.add(rowsKey(rows)); options.push([key, wordsAtTempo(`The hi-hat's ${key === HAT_RHYTHM + 'style' ? '' : 'chosen '}rhythm: ${rowsWords(rows, kitProgram)}`, rows)]); }
    }
  }
  if (own.length && chosen === 'none') options.push(['none', 'None in the groove' + (p.kind === 'toms' ? ' (fills only)' : '')]);
  for (const [key, words, rows] of (GENERIC[pieceKey] || [])) {
    if (!seen.has(rowsKey(rows)) && playable(rows, 'g:' + key)) { seen.add(rowsKey(rows)); options.push(['g:' + key, wordsAtTempo(words[0].toUpperCase() + words.slice(1), rows)]); }
  }
  return options;
}

// The rows a drum piece plays for a Pattern choice, or null for the variation's own.
export function drumPatternRows(styleKey, variation, pieceKey, pattern, baseTables) {
  const p = PIECE_BY_KEY[pieceKey];
  if (pattern === 'style') return null;
  if (pattern === 'none') return [];
  if (pattern.startsWith(HAT_RHYTHM) && pieceKey === 'ride') return hatRhythmRows(styleKey, variation, pattern.slice(HAT_RHYTHM.length), baseTables);
  if (pattern.includes('+') && pieceKey === 'hat') {
    const rows = [];
    for (const part of pattern.split('+')) {
      let found = drumPatternRows(styleKey, variation, pieceKey, part, baseTables);
      if (found === null) found = pieceRows(styleTable(styleKey, variation, baseTables), p);
      rowsUpdate(rows, found);
    }
    return rows;
  }
  if (pieceKey === 'hat' && (pattern.startsWith('c:') || pattern.startsWith('o:'))) {
    const voice = pattern[0] === 'c' ? HAT : OPEN_HAT;
    let rows = drumPatternRows(styleKey, variation, pieceKey, pattern.slice(2), baseTables);
    if (rows === null) rows = pieceRows(styleTable(styleKey, variation, baseTables), p);
    return rows.filter((r) => r[0] === voice);
  }
  if (pattern.startsWith('v') && number(pattern.slice(1)) !== null) {
    const n = Math.max(1, Math.min(pv.count('anvil', styleKey), number(pattern.slice(1))));
    return pieceRows(styleTable(styleKey, n, baseTables), p);
  }
  if (pattern.startsWith('g:')) {
    for (const [key, , rows] of (GENERIC[pieceKey] || [])) if (key === pattern.slice(2)) return rows.map((r) => r.slice());
  }
  return null;
}

// ---- a part's Pattern (the melodic players) --------------------------------------
// [[key, words]] for a part's Pattern list: the variation's own, the style's other variations, then
// the player's other styles' variations.
export function partPatternOptions(player, styleKey, variation) {
  const options = [['style', `As variation ${variation} plays it: ${pv.description(player.key, styleKey, variation)}`]];
  for (let number = 1; number <= pv.count(player.key, styleKey); number++) {
    if (number !== variation) options.push([`v${number}`, `Variation ${number}: ${pv.description(player.key, styleKey, number)}`]);
  }
  for (const style of player.styles) {
    if (style.key === styleKey) continue;
    for (let number = 1; number <= pv.count(player.key, style.key); number++) options.push([`s:${style.key}:${number}`, `${style.name}, variation ${number}: ${pv.description(player.key, style.key, number)}`]);
  }
  return options;
}
// [style, variation] whose rhythm a part plays for a Pattern choice.
export function partPattern(playerKey, styleKey, variation, pattern) {
  pattern = String(pattern);
  if (pattern.startsWith('v') && number(pattern.slice(1)) !== null) return [styleKey, Math.max(1, Math.min(pv.count(playerKey, styleKey), number(pattern.slice(1))))];
  if (pattern.startsWith('s:')) {
    const parts = pattern.split(':');
    if (parts.length === 3 && number(parts[2]) !== null && (pv.MELODIC[playerKey] || {})[parts[1]]) return [parts[1], Math.max(1, Math.min(pv.count(playerKey, parts[1]), number(parts[2])))];
  }
  return [styleKey, variation];
}

// ---- words ------------------------------------------------------------------------
// The Track settings slider's label for a kit piece's loudness: 'Ride loudness in percent (50 is as the drummer
// plays it, 100 the loudest, 0 silent)'.
export function kitLevelLabel(p) { return `${p.name} loudness in percent (50 is as the drummer plays it, 100 the loudest, 0 silent)`; }

// What a change to this piece did to the other pieces' turns, or '': 'hi-hat off', 'ride on'. before and after:
// { piece key: 'on' or 'off' } (turns.js, turnStates).
export function othersWords(pieceKey, before, after) {
  let keys = [...(TAKES_TURNS[pieceKey] || []), ...(CRASH_GIVES_WAY_TO.includes(pieceKey) ? ['crash'] : [])];
  if (pieceKey === 'crash') keys = [...CRASH_GIVES_WAY_TO]; // (the crash turned on or off by hand where it keeps time)
  if (pieceKey === 'toms') keys = [...TOMS_TAKE_TURNS_WITH]; // (the Toms take the hand that keeps time)
  else if (TOMS_TAKE_TURNS_WITH.includes(pieceKey)) keys.push('toms');
  return keys.filter((key) => key in before && before[key] !== after[key]).map((key) => `${TURN_NAMES[key]} ${after[key]}`).join(', ');
}
// What the windows say when a piece's turn changes another's, or null when it changes nothing (nor gives the ride a
// rhythm): 'Ride on, hi-hat off', "Ride on with the hi-hat's rhythm, hi-hat off", 'Ride off, hi-hat on'; only the
// other when the piece itself stayed on or off (a Pattern chosen: 'Ride off'). rhythm: what a ride or hi-hat with
// nothing of its own to play was given ("the hi-hat's rhythm", "the hi-hat's steps" or "eighth notes").
export function turnsWords(pieceKey, before, after, rhythm = null) {
  const others = othersWords(pieceKey, before, after);
  if (!others && !rhythm) return null;
  if (before[pieceKey] === after[pieceKey] && !rhythm) return others[0].toUpperCase() + others.slice(1);
  const main = `${PIECE_BY_KEY[pieceKey].name} ${after[pieceKey]}${rhythm ? ` with ${rhythm}` : ''}`;
  return [main, others].filter(Boolean).join(', ');
}

// The first count bars of hand-made steps (all of them for no count), or null for no steps.
export function firstBars(steps, count) { if (!steps || !count) return steps; return { bars: steps.bars.slice(0, count) }; }

export const BEAT_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen'];
// 'two', 'two and three', 'two, four and five': the beats of a bar, counted from one.
export function beatsWords(counts) {
  const names = counts.map((count) => (count <= BEAT_WORDS.length ? BEAT_WORDS[count - 1] : String(count)));
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
// 'one', 'the e of two', 'the and of two', 'the a of two' (sixteenths in a beat of four steps).
export function stepWords(step, beatSteps = 4) {
  step = Math.trunc(step);
  const beat = Math.floor(step / beatSteps), inside = step - beat * beatSteps;
  const name = beat < BEAT_WORDS.length ? BEAT_WORDS[beat] : String(beat + 1);
  if (inside === 0) return name;
  if (beatSteps === 4) return `the ${['e', 'and', 'a'][inside - 1]} of ${name}`;
  return `step ${inside + 1} of beat ${name}`;
}
export function joinWords(items) {
  items = [...items];
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
const NAMED_PLACES = new Map([
  [[...Array(16).keys()].join(), 'every sixteenth note'], [[0, 2, 4, 6, 8, 10, 12, 14].join(), 'every eighth note'],
  [[0, 4, 8, 12].join(), 'every beat'], [[2, 6, 10, 14].join(), 'the and of every beat'],
]);
// Where a 16-step row plays: 'on every eighth note', 'on one and three, sometimes on the and of three', 'now and
// then on every sixteenth note'.
export function positionsWords(chances) {
  const sure = [], maybe = [];
  chances.forEach((v, s) => { if (v >= 1.0) sure.push(s); else if (v > 0.0) maybe.push(s); });
  const where = (steps, others = false) => {
    if (NAMED_PLACES.has(steps.join())) return NAMED_PLACES.get(steps.join());
    if (steps.length > 6) return `${steps.length} ${others ? 'other ' : ''}sixteenth notes`;
    return joinWords(steps.map((s) => stepWords(s)));
  };
  if (sure.length && maybe.length) return `on ${where(sure)}, sometimes on ${where(maybe, true)}`;
  if (sure.length) return `on ${where(sure)}`;
  if (maybe.length) return `now and then on ${where(maybe)}`;
  return 'nowhere';
}
// A drum sound's name: the kit's own where it has one, then the names the Drum layout lacks, then the layout's.
export function noteName(note, kitProgram = null) {
  return (km.KIT_DRUM_NAMES[kitProgram] || {})[note] || NOTE_NAMES[note] || km.drumName(note);
}
// What a choice of sound says when the kit lacks it: '' when the kit has every one of `notes` (one note or several);
// else " (not in this kit, so the crash cymbal plays it)", the stand-in the engine plays instead (js/drummap.js), or
// " (not in this kit, so silent)" when there is none.
export function missingWords(notes, kitNotes = null, kitProgram = null) {
  notes = typeof notes === 'number' ? [notes] : [...notes];
  const lacking = notes.filter((n) => kitNotes !== null && !kitNotes.has(n));
  if (!lacking.length) return '';
  const standIns = substitutes(kitNotes);
  if (lacking.some((n) => !standIns.has(n))) return ' (not in this kit, so silent)';
  const names = [];
  for (const n of lacking) { const name = noteName(standIns.get(n), kitProgram); if (!names.includes(name)) names.push(name); }
  return ` (not in this kit, so the ${names.join(' and the ')} plays it)`;
}
// 'kick on one and three, sometimes on the and of three'
export function rowsWords(rows, kitProgram = null) { return rows.map((r) => `${noteName(r[0], kitProgram)} ${positionsWords(r[1])}`).join('; '); }
export function whichWords(which, kitProgram = null) {
  const notes = (WHICH.find(([key]) => key === which) || [null, [CRASH]])[1];
  return notes.map((n) => noteName(n, kitProgram)).join(' and ') + (notes.length > 1 ? ' in turn' : '');
}
export function choiceWords(key, value) { const found = CHOICES[key].find(([k]) => k === value); return found ? found[1] : value; }

// the styles that crash after their fills (not jazz and the hand percussion)
export const CRASH_AFTER_FILLS = ['dubstep', 'house', 'trap', 'rock', 'hard_rock', 'metal', 'funk', 'pop'];

// [[sound, words]] a step of this piece can play (for a drum piece, the sounds the kit has).
export function soundNames(p, playerKey, kitProgram = null, kitNotes = null) {
  if (p.kind === 'part') return (PART_SOUNDS[playerKey] || PART_SOUNDS.ember).map((sound) => [sound, SOUND_NAMES[sound]]);
  return kitVoices(p, kitNotes).map((v) => [v, noteName(v, kitProgram)]);
}
