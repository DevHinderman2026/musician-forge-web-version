// The rhythm players' shared core, ported line by line from players.py
// (Windows 0.9.13, commit 2b3faea): players and styles, settings, the meter
// and bars, swing, velocity, the drum style tables, the groove of one bar,
// hi-hat builds, fills and where they start. Every random draw happens in
// the same order as in Python, from the same seeds, so the notes match.

import { PyRandom, pyRound, pyRound3, pyMod } from './pyrandom.js';
import { seed as seedOf, pieceSeed, steadySeed } from './seed.js';
import * as pv from './variations.js';
import { LIVE_DRUMMER_STYLES } from './pieces.js';
import { scalePitchClasses } from './theory.js';
import * as S from '../song.js';

export const PPQ = 960;
export const STEP = PPQ / 4; // a sixteenth note
export const MAX_BARS = 9999;
export const GROUP_ELECTRONIC = 'Electronic', GROUP_ACOUSTIC = 'Acoustic', GROUP_PERCUSSION = 'Percussion';

// ---- players and styles --------------------------------------------------------
function style(key, name, description, patch, group = '', swing = 0, follow = 'chords') { return { key, name, description, patch, group, swing, follow }; }
function player(key, name, role, styles) {
  return { key, name, role, styles, title: `${name}, ${role}`, style(k) { return styles.find((s) => s.key === k) || styles[0]; } };
}
export const FORGE_DUBSTEP_KIT = [128, 100, 'Forge Dubstep Kit'];
export const FORGE_HOUSE_KIT = [128, 101, 'Forge House Kit'];
export const FORGE_TRAP_KIT = [128, 102, 'Forge Trap Kit'];
export const FORGE_808 = [100, 38, 'Forge 808 Sub'];
export const GUITAR_PACK_1 = [40, 0, 'FSBS Electric Guitar Distorted 1'];
export const GUITAR_PACK_2 = [41, 0, 'FSBS Electric Guitar Distorted 2'];
export const STAND_IN_GUITAR = [0, 30, 'Distortion Guitar'];

export const ANVIL = player('anvil', 'Anvil', 'drums', [
  style('dubstep', 'Dubstep', 'Half time at full weight: the kick on one, a huge snare on three, busy hats.', FORGE_DUBSTEP_KIT, GROUP_ELECTRONIC, 0, 'none'),
  style('house', 'House', 'Four on the floor, claps on two and four, open hats on the offbeats, a shaker.', FORGE_HOUSE_KIT, GROUP_ELECTRONIC, 30, 'none'),
  style('trap', 'Trap', 'Half time with syncopated kicks, crisp claps and hi-hat rolls in 32nds and triplets.', FORGE_TRAP_KIT, GROUP_ELECTRONIC, 0, 'none'),
  style('rock', 'Rock', 'A straight rock beat: kick on one and three, snare on two and four, eighth hats.', [128, 8, 'Room'], GROUP_ACOUSTIC, 0, 'none'),
  style('hard_rock', 'Hard rock', 'Big and driving: pushed kicks, open hats and crashes on the downbeats.', [128, 16, 'Power'], GROUP_ACOUSTIC, 0, 'none'),
  style('metal', 'Metal', 'Double kick in eighths and sixteenths, a solid backbeat, china and crash accents.', [128, 16, 'Power'], GROUP_ACOUSTIC, 0, 'none'),
  style('jazz', 'Jazz', 'Swinging ride cymbal, hi-hat on two and four, feathered kick and comping snare.', [128, 32, 'Jazz'], GROUP_ACOUSTIC, 60, 'none'),
  style('funk', 'Funk', 'Syncopated sixteenth-note kicks, ghost notes on the snare, tight sixteenth hats.', [128, 2, 'Standard 3'], GROUP_ACOUSTIC, 15, 'none'),
  style('pop', 'Pop', 'A clean, steady pop beat with eighth hats and a tambourine when it builds.', [128, 0, 'Standard 1'], GROUP_ACOUSTIC, 0, 'none'),
  style('hand_percussion', 'Hand percussion', 'Congas, bongos and claves in a Latin-flavoured groove.', [128, 0, 'Standard 1'], GROUP_PERCUSSION, 10, 'none'),
  style('shakers', 'Shakers and tambourine', 'A shaker in sixteenths and a tambourine on the backbeat.', [128, 0, 'Standard 1'], GROUP_PERCUSSION, 10, 'none'),
]);
export const BELLOWS = player('bellows', 'Bellows', 'bass', [
  style('eighths', 'Driving eighths', "Steady eighth notes on the chord's root, with octave jumps as it gets more complex.", [0, 34, 'Pick Bass']),
  style('roots', 'Root notes', "Long notes on the chord's root: simple and solid.", [0, 33, 'Finger Bass']),
  style('funk', 'Funk', 'Syncopated sixteenths, octave pops and ghost notes.', [0, 36, 'Slap Bass 1'], '', 15),
  style('walking', 'Walking', 'A jazz walking line in quarter notes that leads into each new chord.', [0, 32, 'Acoustic Bass'], '', 60),
  style('dubstep', 'Dubstep sub', 'Deep sub-bass in half time, with drops to the low octave.', FORGE_808),
  style('house', 'House offbeat', 'Short offbeat notes that bounce against a four-on-the-floor kick.', [0, 38, 'Synth Bass 1'], '', 30),
  style('trap', 'Trap 808', 'Long 808 notes on syncopated hits, following the chords.', FORGE_808),
  style('metal', 'Metal gallop', 'Low root notes in gallops and sixteenth chugs, locked with the guitar.', [0, 34, 'Pick Bass']),
]);
export const EMBER = player('ember', 'Ember', 'keys', [
  style('block', 'Block chords', 'Full chords on the downbeats, with the root in the left hand.', [0, 0, 'Grand Piano']),
  style('pulse', 'Pop pulse', 'Chords pulsing in eighth notes.', [0, 0, 'Grand Piano']),
  style('arpeggio', 'Ballad arpeggio', 'Broken chords flowing up, up and down, or in waves.', [0, 0, 'Grand Piano']),
  style('comping', 'Jazz comping', 'Short, syncopated chords with sevenths and ninths.', [0, 4, 'Electric Piano 1'], '', 60),
  style('stabs', 'Funk and house stabs', 'Short offbeat chord stabs.', [0, 4, 'Electric Piano 1'], '', 20),
]);
export const SPARK = player('spark', 'Spark', 'synth', [
  style('pad', 'Pad', 'Sustained chords that change smoothly.', [0, 89, 'Warm Pad']),
  style('arp_up', 'Arpeggio up', 'Chord notes climbing in eighths, or sixteenths from Complexity 40.', [0, 81, 'Saw Lead']),
  style('arp_updown', 'Arpeggio up and down', 'Chord notes climbing and falling.', [0, 80, 'Square Lead']),
  style('pluck', 'Pluck sequence', 'A rhythmic pluck pattern on the chord notes.', [0, 81, 'Saw Lead']),
  style('gate', 'Trance gate', 'The chord chopped into a sixteenth-note rhythm.', [0, 90, 'Polysynth']),
  style('stabs', 'Dubstep stabs', 'Hard, syncopated chord stabs.', [0, 81, 'Saw Lead']),
]);
export const HAMMER = player('hammer', 'Hammer', 'guitar', [
  style('chugs', 'Power chord chugs', 'Tight, muted power chords in sixteenths, accented on the beat.', GUITAR_PACK_1),
  style('gallop', 'Metal gallop', 'An eighth and two sixteenths on every beat.', GUITAR_PACK_1),
  style('hard_rock', 'Hard rock riff', 'Power chords in eighths, ringing on the big beats, with pickups.', GUITAR_PACK_2),
  style('palm_eighths', 'Muted eighths', 'Steady muted eighth notes on the root power chord.', GUITAR_PACK_2),
  style('strum', 'Rock strum', 'Full chords strummed down and up.', GUITAR_PACK_2),
  style('arpeggio', 'Picked chords', 'Chord notes picked one at a time.', GUITAR_PACK_2),
]);
export const PLAYERS = { anvil: ANVIL, bellows: BELLOWS, ember: EMBER, spark: SPARK, hammer: HAMMER };
export const PLAYER_ORDER = ['anvil', 'bellows', 'ember', 'spark', 'hammer'];

export const DEFAULTS = { intensity: 60, complexity: 40, fills: 40, fill_complexity: 50, follow_amount: 70, sensitivity: 50, variation: 1, performance: 1, play_after_reforge: true };
export const SETTING_RANGES = { intensity: [0, 100], complexity: [0, 100], fills: [0, 100], fill_complexity: [0, 100], swing: [0, 100], follow_amount: [0, 100], sensitivity: [0, 100] };
export const MAX_PERFORMANCE = 2 ** 53 - 1;
// The rules a region plays by. 8: from Windows 0.9.12 (the drummer's fills keep every beat, flams on the beats and
// the eighth notes only, Follow locks to every hit of a sparse riff). 9: from Windows 0.9.13 (the grooves that played
// the same at every Complexity get busier, the fills are built the ways drummers build them). New regions get 9.
export const RULES = 9;
export const NEWER_RULES = 999; // the highest rules number taken for a newer version's (a larger one is damage: 1)
export const rules4 = (s) => (s.rules ?? 1) >= 4;
export const rules5 = (s) => (s.rules ?? 1) >= 5;
export const rules6 = (s) => (s.rules ?? 1) >= 6;
export const rules7 = (s) => (s.rules ?? 1) >= 7;
export const rules8 = (s) => (s.rules ?? 1) >= 8;
export const rules9 = (s) => (s.rules ?? 1) >= 9;
export const newRules = (s) => (s.rules ?? 1) >= 2;
export const rules3 = (s) => (s.rules ?? 1) >= 3;
// A region changed by hand plays by today's rules. (Web projects start at the newest rules, so nothing older needs converting.)
export function toTodaysRules(settings) {
  settings.rules = RULES;
  const hat = settings.pieces && settings.pieces.hat;
  if (hat && typeof hat === 'object') { delete hat.open_busy; delete hat.old_steps; delete hat.old_bars; delete hat.old_off; }
  return settings;
}

// Reforge's own random number: never the same sequence twice.
export function randomPerformance(current = null) {
  for (;;) {
    const a = new Uint32Array(2); crypto.getRandomValues(a);
    const n = 1 + ((a[0] * 2 ** 21 + (a[1] >>> 11)) % MAX_PERFORMANCE);
    if (n !== current) return n;
  }
}

export function styleLabel(p, st) { return st.group ? `${st.group}: ${st.name}` : st.name; }

// Metal and hard rock drummers start at full Intensity (Windows 0.9.15; Russell, 16 Nov 2026: "every region that's
// created, intensity should always start out at 100% intensity"). A region made with one of these styles, or changed
// to one, gets Intensity 100 and intensity_auto (the 100 was Musician Forge's, not the user's); changed to another
// style with that 100 untouched, it goes back to 60. Moving Intensity by hand takes intensity_auto away. Regions
// saved before keep the Intensity they have.
export const LOUD_DRUM_STYLES = ['metal', 'hard_rock'];
export const LOUD_INTENSITY = 100;
export function startsLoud(playerKey, styleKey) { return playerKey === 'anvil' && LOUD_DRUM_STYLES.includes(styleKey); }

export function newSettings(playerKey, styleKey = null) {
  const p = PLAYERS[playerKey];
  const st = styleKey ? p.style(styleKey) : p.styles[0];
  const settings = {
    player: p.key, style: st.key, swing: st.swing, swing_note: naturalSwingNote(p.key, st.key), follow: st.follow, follow_track: null,
    ...DEFAULTS,
  };
  if (startsLoud(p.key, st.key)) { settings.intensity = LOUD_INTENSITY; settings.intensity_auto = true; }
  settings.rules = RULES; settings.pieces = {};
  return settings;
}

// A drummer region's style has just changed from oldStyle (settings has the new one): Intensity 100 for metal and
// hard rock, and back to 60 when leaving them with that 100 untouched (Windows 0.9.15, intensity_after_style_change).
// Changes settings; returns what to say (" Intensity 100." or " Intensity back to 60.") or ''.
export function intensityAfterStyleChange(settings, oldStyle) {
  if (settings.player !== 'anvil' || settings.style === oldStyle) return '';
  if (startsLoud('anvil', settings.style)) {
    if (settings.intensity === LOUD_INTENSITY) return ''; // already 100: the user's own 100 stays theirs, an automatic one stays automatic
    settings.intensity = LOUD_INTENSITY; settings.intensity_auto = true;
    return ` Intensity ${LOUD_INTENSITY}.`;
  }
  if (startsLoud('anvil', oldStyle) && settings.intensity_auto && settings.intensity === LOUD_INTENSITY) {
    delete settings.intensity_auto;
    settings.intensity = DEFAULTS.intensity;
    return ` Intensity back to ${DEFAULTS.intensity}.`;
  }
  delete settings.intensity_auto;
  return '';
}

function whole(value, low, high, dflt) {
  const n = typeof value === 'number' ? Math.trunc(value) : parseInt(value, 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(low, Math.min(high, n));
}

// Valid settings from a project file (clean_settings). Pieces are cleaned by
// the pieces module when it is ported; until then they are kept as given.
export function cleanSettings(raw, cleanPieces = (pk, pieces) => (pieces && typeof pieces === 'object' ? pieces : {})) {
  if (!raw || typeof raw !== 'object' || typeof raw.player !== 'string' || !PLAYERS[raw.player]) return null;
  const p = PLAYERS[raw.player];
  const settings = newSettings(p.key, p.styles.some((s) => s.key === raw.style) ? raw.style : null);
  for (const [key, [low, high]] of Object.entries(SETTING_RANGES)) if (key in raw) settings[key] = whole(raw[key], low, high, settings[key]);
  // (Windows 0.9.15) kept only while it is true and Intensity is still the 100 it gave: a region saved before has none
  delete settings.intensity_auto;
  if (raw.intensity_auto === true && settings.intensity === LOUD_INTENSITY) settings.intensity_auto = true;
  if ('performance' in raw) {
    settings.performance = whole(raw.performance, 1, MAX_PERFORMANCE, 1);
    settings.variation = whole(raw.variation ?? 1, 1, variationCount(settings), 1);
  } else {
    settings.performance = whole(raw.variation ?? 1, 1, MAX_PERFORMANCE, 1);
    settings.variation = 1;
  }
  if (SWING_NOTES.includes(raw.swing_note)) settings.swing_note = raw.swing_note;
  if (['chords', 'track', 'none'].includes(raw.follow)) settings.follow = raw.follow;
  if (Number.isInteger(raw.follow_track)) settings.follow_track = raw.follow_track;
  settings.play_after_reforge = raw.play_after_reforge === undefined ? true : !!raw.play_after_reforge;
  const rules = raw.rules;
  settings.rules = Number.isInteger(rules) && rules >= 1 && rules <= RULES ? rules : 1;
  // a region made by a newer version, under rules this one does not have yet: the newest it has are the nearest to
  // what was made (Windows 0.9.13; until then it fell back to the oldest, rules 1)
  if (Number.isInteger(rules) && rules > RULES && rules <= NEWER_RULES) settings.rules = RULES;
  settings.pieces = cleanPieces(p.key, raw.pieces);
  const feel = raw.feel_from;
  if (Array.isArray(feel) && (feel.length === 2 || feel.length === 3) && Number.isInteger(feel[0]) && Number.isInteger(feel[1]) && feel[0] >= 0 && feel[0] < FEEL_LIMIT && Math.abs(feel[1]) < FEEL_LIMIT) {
    const tempos = feel.length === 3 ? cleanFeelTempos(feel[2]) : null;
    if (feel.length === 2 || tempos) settings.feel_from = [feel[0], feel[1], ...(tempos ? [tempos] : [])];
  }
  return settings;
}
export function variationCount(settings) { return pv.count(settings.player, settings.style); }
export function describeVariation(settings, number = null) {
  const n = number === null ? settings.variation : number;
  return `Variation ${n} of ${variationCount(settings)}: ${pv.description(settings.player, settings.style, n)}`;
}
export function describeSettings(settings) { const p = PLAYERS[settings.player]; return `${p.title}, ${p.style(settings.style).name}`; }

// ---- the inputs ---------------------------------------------------------------
export function Hit(tick, weight, low = 0.0) { return { tick, weight, low }; }
export const CHORD_TICKS = 100; // notes this close (under a tenth of a beat) are one chord or strum (a six-string strum spreads over 70)
export function hitsFromNotes(notes, start, end, timeline) {
  const byTick = new Map();
  for (const n of notes) if (start <= n.tick && n.tick < end) { if (!byTick.has(n.tick)) byTick.set(n.tick, []); byTick.get(n.tick).push(n); }
  const hits = [];
  for (const tick of [...byTick.keys()].sort((a, b) => a - b)) {
    const group = byTick.get(tick);
    const loud = Math.max(...group.map((n) => n.velocity)) / 127.0;
    const low = Math.max(0.0, Math.min(1.0, (72 - Math.min(...group.map((n) => n.pitch))) / 36.0));
    const bar = timeline.tickToBar(tick);
    const beatTicks = timeline.ticksPerBeat(bar);
    const onBeat = pyMod(tick - timeline.barToTick(bar), beatTicks) === 0 ? 1.0 : 0.0;
    const weight = Math.min(1.0, 0.55 * loud + 0.25 * low + 0.2 * onBeat + 0.05 * (group.length - 1));
    hits.push(Hit(tick, weight, low));
  }
  return hits;
}
export function hitsTogether(hits) {
  const groups = [];
  for (const hit of [...hits].sort((a, b) => a.tick - b.tick)) {
    if (groups.length && hit.tick - groups[groups.length - 1][0].tick <= CHORD_TICKS) groups[groups.length - 1].push(hit);
    else groups.push([hit]);
  }
  return groups.map((group) => {
    let strongest = group[0];
    for (const h of group) if (h.weight > strongest.weight || (h.weight === strongest.weight && h.tick < strongest.tick)) strongest = h;
    return Hit(strongest.tick, strongest.weight, Math.max(...group.map((h) => h.low)));
  });
}
export function accents(hits) {
  if (!hits.length) return [];
  const weights = hits.map((h) => h.weight).sort((a, b) => a - b);
  const middle = weights[Math.floor(weights.length / 2)];
  return hits.filter((h) => h.weight >= Math.min(middle, 0.75));
}

// The hits of the followed part a player locks to (players.py, _followed). Rules 8 (Windows 0.9.12), bar by bar: in
// a bar where the followed part has fewer hits than eighth notes, every one of them, the syncopated ones too; in a
// busier bar its stronger half: the stronger hits first, and of hits as strong as each other those on the beats,
// then those on the eighth notes, so a part in sixteenth notes is followed on its eighth notes and a part in eighth
// notes on its beats. Until then (accents) the hits as strong as the middle one of the whole region.
export function followed(hits, barList, settings) {
  if (!rules8(settings) || !hits.length || !barList.length) return accents(hits);
  const starts = barList.map((bar) => bar.start);
  const inBars = new Map();
  for (const hit of hits) {
    let lo = 0, hi = starts.length; // bisect_right
    while (lo < hi) { const mid = (lo + hi) >> 1; if (hit.tick < starts[mid]) hi = mid; else lo = mid + 1; }
    const k = Math.max(0, lo - 1);
    if (!inBars.has(k)) inBars.set(k, []);
    inBars.get(k).push(hit);
  }
  const kept = new Set();
  for (const [k, found] of inBars) {
    const bar = barList[k];
    if (found.length * 2 < bar.steps) { for (const hit of found) kept.add(hit); continue; }
    const place = (hit) => { // 2 on a beat, 1 on an eighth note, 0 between
      const step = (hit.tick - bar.start) / STEP;
      const whole = pyRound(step);
      if (Math.abs(step - whole) * STEP > 30 || !(whole >= 0 && whole < bar.steps)) return 0;
      const inBeat = bar.map[whole] % 4;
      return inBeat === 0 ? 2 : (inBeat === 2 ? 1 : 0);
    };
    const ranked = found.map((hit) => ({ hit, weight: pyRound3(hit.weight), place: place(hit) })).sort((a, b) => (b.weight - a.weight) || (b.place - a.place) || (a.hit.tick - b.hit.tick));
    for (const r of ranked.slice(0, Math.floor((found.length + 1) / 2))) kept.add(r.hit);
  }
  return hits.filter((hit) => kept.has(hit));
}

// ---- seeded choices ----------------------------------------------------------
export const seed = seedOf;
export { pieceSeed, steadySeed };
export function rngFor(settings, index) { return new PyRandom(seedOf(settings, index)); }

// ---- the meter ----------------------------------------------------------------
export function pulseLengths(numerator, denominator, steps) {
  let lengths = [];
  if (denominator <= 4) lengths = new Array(Math.floor(steps / 4)).fill(4);
  else if (denominator === 8) {
    if (numerator % 3 === 0) lengths = new Array(numerator / 3).fill(6);
    else if (numerator === 1) lengths = [2];
    else lengths = numerator % 2 ? [...new Array(Math.floor((numerator - 3) / 2)).fill(4), 6] : new Array(Math.floor(numerator / 2)).fill(4);
  } else if (denominator === 16) {
    lengths = new Array(Math.floor(numerator / 4)).fill(4);
    const rest = numerator % 4;
    if (rest === 1 && lengths.length) lengths[lengths.length - 1] += 1;
    else if (rest) lengths.push(rest);
  }
  if (!lengths.length || lengths.reduce((a, b) => a + b, 0) !== steps) lengths = [steps];
  return lengths;
}
export function pulseRoles(count) {
  if (count === 1) return [1];
  if (count === 2) return [1, 2];
  if (count === 3) return [1, 2, 4];
  const out = [1];
  for (let i = 0; i < count - 2; i++) out.push(i % 2 === 0 ? 2 : 3);
  out.push(4);
  return out;
}
export function inside(t, length) {
  if (length === 4) return t;
  if (length === 2) return [0, 2][t];
  if (length % 2 === 0) return t === 0 ? 0 : (t % 2 === 0 ? 2 : (t < length / 2.0 ? 1 : 3));
  return Math.min(3, pyRound(t * 4.0 / length));
}

export class Bar {
  constructor(number, start, end, steps, beatSteps, index, phrasePosition, lastInRegion, meter = [4, 4]) {
    this.number = number; this.start = start; this.end = end; this.steps = steps; this.index = index;
    this.phrase_position = phrasePosition; this.last_in_region = lastInRegion;
    this.tempo = null; this.key_notes = null;
    this.crash_step = index === 0 ? 0 : null;
    this.pattern_index = index;
    this.meter = [meter[0], meter[1]];
    const lengths = pulseLengths(meter[0], meter[1], steps);
    const starts = lengths.map((_, i) => lengths.slice(0, i).reduce((a, b) => a + b, 0));
    this.pulses = starts.map((s, i) => [s, lengths[i]]);
    this.beats = new Set(starts);
    const roles = pulseRoles(lengths.length);
    this.map = new Array(steps).fill(0);
    this.pulses.forEach(([first, length], i) => { for (let t = 0; t < length; t++) if (first + t < steps) this.map[first + t] = (roles[i] - 1) * 4 + inside(t, length); });
    this.beat_steps = new Set(lengths).size === 1 ? lengths[0] : beatSteps;
    if (starts.length > 1) {
      let best = null;
      for (const st of starts.slice(1)) { if (best === null || Math.abs(st - steps / 2.0) < Math.abs(best - steps / 2.0) || (Math.abs(st - steps / 2.0) === Math.abs(best - steps / 2.0) && st > best)) best = st; }
      this.half = best;
    } else this.half = Math.max(1, Math.floor(steps / 2));
  }
  pulseAt(step) { let found = this.pulses[0]; for (const p of this.pulses) if (p[0] <= step) found = p; return found; }
  nextBeat(step) { for (const [first] of this.pulses) if (first > step) return first; return this.steps; }
  copy() { const b = Object.create(Bar.prototype); Object.assign(b, this); return b; }
}

// A timeline over the web song model, with the Windows Timeline's calls.
export function timelineOf(song) {
  const tl = {
    tempos: song.timeline.tempos.map((t) => ({ bar: t.bar, beat: t.beat, bpm: t.bpm })),
    tickToBar: (tick) => S.positionAt(song, tick).bar,
    barToTick: (bar) => S.barStartTick(song, bar),
    ticksPerBar: (bar) => S.ticksPerBar(S.timeSigAt(song, bar)),
    ticksPerBeat: (bar) => S.ticksPerBeat(S.timeSigAt(song, bar)),
    timeSignatureAtBar: (bar) => { const s = S.timeSigAt(song, bar); return { numerator: s.num, denominator: s.den }; },
    keyAtBar: (bar) => S.keyAt(song, bar),
    tempoAtTick: (tick) => S.tempoAt(song, tick),
    positionToTick: (bar, beat) => pyRound(S.barStartTick(song, bar) + (beat - 1) * S.ticksPerBeat(S.timeSigAt(song, bar))),
  };
  return tl;
}

export function fastestTempo(timeline, start, end) {
  let fastest = timeline.tempoAtTick(start);
  for (const change of timeline.tempos) {
    const tick = timeline.positionToTick(change.bar, change.beat);
    if (start < tick && tick < end) fastest = Math.max(fastest, change.bpm);
  }
  return fastest;
}
export function bars(timeline, start, end) {
  const out = [];
  let number = timeline.tickToBar(start), index = 0;
  for (;;) {
    const barStart = Math.max(start, timeline.barToTick(number));
    const barEnd = Math.min(end, timeline.barToTick(number + 1));
    if (barStart >= end) break;
    const full = timeline.ticksPerBar(number);
    const steps = Math.max(1, Math.floor(full / STEP));
    const beatSteps = Math.max(1, Math.floor(timeline.ticksPerBeat(number) / STEP));
    const sig = timeline.timeSignatureAtBar(number);
    const bar = new Bar(number, timeline.barToTick(number), barEnd, steps, beatSteps, index, 0, false, [sig.numerator, sig.denominator]);
    bar.tempo = fastestTempo(timeline, barStart, barEnd);
    const key = timeline.keyAtBar(number);
    bar.key_notes = scalePitchClasses(key.tonic, key.scale);
    out.push(bar);
    number++; index++;
    if (number > MAX_BARS + 1) break;
  }
  if (out.length) out[out.length - 1].last_in_region = true;
  for (const bar of out) bar.phrase_position = bar.index % 4;
  return out;
}

// ---- swing -----------------------------------------------------------------
const EIGHTH_SWING = new Set(['anvil/rock', 'anvil/hard_rock', 'anvil/jazz', 'anvil/pop', 'bellows/eighths', 'bellows/roots', 'bellows/walking', 'ember/block', 'ember/pulse', 'ember/arpeggio', 'ember/comping', 'spark/pad', 'hammer/hard_rock', 'hammer/palm_eighths', 'hammer/arpeggio']);
export const SWING_NOTES = ['eighth', 'sixteenth'];
export const SWING_NOTE_NAMES = { eighth: 'Eighth notes', sixteenth: 'Sixteenth notes' };
export function naturalSwingNote(playerKey, styleKey) { return EIGHTH_SWING.has(`${playerKey}/${styleKey}`) ? 'eighth' : 'sixteenth'; }
export function swingGrid(settings) {
  let note = settings.swing_note;
  if (!SWING_NOTES.includes(note)) note = naturalSwingNote(settings.player, settings.style);
  return note === 'eighth' ? 4 : 2;
}
export const TRIPLET_LOCK_FROM = 30;
export function swingTick(bar, step, swing, grid) {
  const tick = bar.start + pyRound(step * STEP);
  if (step !== Math.trunc(step) || swing <= 0) return tick;
  if (grid === 4 && bar.pulseAt(Math.trunc(step))[1] !== 4) return tick;
  return swung(tick, bar.start, swing, grid);
}
export function tripletLock(items, bar, swing, grid, voice, stays = null) {
  if (grid !== 4 || swing < TRIPLET_LOCK_FROM) return items;
  const taken = new Set(items.filter((it) => it[0] === Math.trunc(it[0])).map((it) => `${Math.trunc(it[0])}|${voice(it)}`));
  const kept = [];
  for (let item of items) {
    const step = item[0];
    if (step === Math.trunc(step) && step >= 0 && step < bar.steps && !(stays !== null && stays(item))) {
      const [first, length] = bar.pulseAt(Math.trunc(step));
      if (length === 4 && Math.trunc(step) - first === 3) {
        const target = first + 2;
        if (taken.has(`${target}|${voice(item)}`)) continue;
        taken.add(`${target}|${voice(item)}`);
        item = [target, ...item.slice(1)];
      }
    }
    kept.push(item);
  }
  return kept;
}
export function swung(tick, barStart, swing, grid = 2) {
  if (swing <= 0) return tick;
  const span = grid * STEP;
  const position = tick - barStart;
  const start = position - pyMod(position, span);
  const inside_ = position - start;
  const half = span / 2.0;
  const late = half + span * 0.25 * swing / 100.0;
  const moved = inside_ < half ? inside_ * late / half : late + (inside_ - half) * (span - late) / half;
  return barStart + start + pyRound(moved);
}
export function velocity(base, intensity, rng, spread = 8) {
  const scale = 0.5 + 0.75 * intensity / 100.0;
  return Math.max(1, Math.min(127, pyRound(base * scale + rng.uniform(-spread, spread))));
}

// ---- drums -----------------------------------------------------------------------
export const { KICK, KICK2, SNARE, SNARE2, CLAP, RIM, HAT, PEDAL, OPEN_HAT, TOM_HIGH, TOM_MID, TOM_LOW, TOM_FLOOR, CRASH, CRASH2, RIDE, RIDE_BELL, CHINA, SPLASH, TAMBOURINE, COWBELL, SHAKER, MARACAS, CONGA_MUTE, CONGA_OPEN, CONGA_LOW, BONGO_HIGH, BONGO_LOW, CLAVES, FORGE_SHAKER, FORGE_IMPACT, FORGE_RISER } = pv;

// For each style: rows [voice, 16 probabilities for one 4/4 bar, velocity, scaled], in Python's order.
const R = (voice, pattern, vel, scaled) => [voice, pattern, vel, scaled];
export const DRUM_STYLES = {
  dubstep: [
    R(KICK, [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, .25, 0, 0, 0, .15, 0], 118, 'c'),
    R(SNARE, [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0], 120, ''),
    R(CLAP, [0, 0, 0, 0, 0, 0, 0, 0, .6, 0, 0, 0, 0, 0, 0, 0], 100, 'i'),
    R(HAT, [1, .5, 1, .5, 1, .5, 1, .5, 1, .5, 1, .5, 1, .5, 1, .5], 80, 'i'),
    R(OPEN_HAT, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, .35, 0], 85, 'i'),
    R(FORGE_SHAKER, [.4, .4, .4, .4, .4, .4, .4, .4, .4, .4, .4, .4, .4, .4, .4, .4], 60, 'c'),
  ],
  house: [
    R(KICK, [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, .2], 115, ''),
    R(CLAP, [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], 105, ''),
    R(OPEN_HAT, [0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0], 90, ''),
    R(HAT, [.7, .5, 0, .5, .7, .5, 0, .5, .7, .5, 0, .5, .7, .5, 0, .5], 65, 'i'),
    R(FORGE_SHAKER, [.6, .6, .6, .6, .6, .6, .6, .6, .6, .6, .6, .6, .6, .6, .6, .6], 55, 'c'),
    R(RIM, [0, 0, 0, .3, 0, 0, 0, 0, 0, .3, 0, 0, 0, 0, 0, .2], 70, 'c'),
  ],
  trap: [
    R(KICK, [1, 0, 0, .25, 0, 0, .3, .45, 0, 0, .4, 0, 0, .2, 0, 0], 118, 'c'),
    R(CLAP, [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0], 112, ''),
    R(SNARE, [0, 0, 0, 0, 0, 0, 0, 0, .7, 0, 0, 0, 0, 0, 0, .15], 100, 'c'),
    R(HAT, [1, .55, 1, .55, 1, .55, 1, .55, 1, .55, 1, .55, 1, .55, 1, .55], 82, 'i'),
    R(OPEN_HAT, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, .25, 0], 80, 'i'),
  ],
  rock: [
    R(KICK, [1, 0, 0, 0, 0, 0, .2, 0, 1, 0, .3, 0, 0, 0, 0, 0], 112, 'c'),
    R(SNARE, [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], 112, ''),
    R(HAT, [1, .2, 1, .2, 1, .2, 1, .2, 1, .2, 1, .2, 1, .2, 1, .2], 85, 'i'),
    R(OPEN_HAT, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, .2, 0], 90, 'i'),
  ],
  hard_rock: [
    R(KICK, [1, 0, 0, 0, 0, 0, .5, 0, 1, 0, .6, 0, 0, 0, .2, 0], 118, 'c'),
    R(SNARE, [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], 120, ''),
    R(OPEN_HAT, [.9, 0, .9, 0, .9, 0, .9, 0, .9, 0, .9, 0, .9, 0, .9, 0], 92, ''),
    R(HAT, [0, .3, 0, .3, 0, .3, 0, .3, 0, .3, 0, .3, 0, .3, 0, .3], 70, 'i'),
  ],
  metal: [
    R(KICK, [1, .5, 1, .5, 1, .5, 1, .5, 1, .5, 1, .5, 1, .5, 1, .5], 115, 'i'),
    R(SNARE, [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], 122, ''),
    R(HAT, [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0], 88, ''),
    R(CHINA, [0, 0, 0, 0, .2, 0, 0, 0, 0, 0, 0, 0, .2, 0, 0, 0], 100, 'c'),
  ],
  jazz: [
    R(RIDE, [1, 0, 0, 0, 1, 0, .9, 0, 1, 0, 0, 0, 1, 0, .9, 0], 82, ''),
    R(PEDAL, [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], 70, ''),
    R(KICK, [.45, 0, 0, 0, .45, 0, 0, 0, .45, 0, 0, 0, .45, 0, 0, .15], 45, 'c'),
    R(SNARE, [0, 0, .1, 0, 0, 0, .2, 0, 0, 0, .15, 0, 0, 0, .2, 0], 52, 'c'),
  ],
  funk: [
    R(KICK, [1, 0, 0, .35, 0, 0, .4, .3, 0, 0, .75, 0, 0, .25, 0, 0], 112, 'c'),
    R(SNARE, [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], 115, ''),
    R(HAT, [1, .8, 1, .8, 1, .8, 1, .8, 1, .8, 1, .8, 1, .8, 1, .8], 78, 'i'),
    R(OPEN_HAT, [0, 0, 0, 0, 0, 0, 0, .3, 0, 0, 0, 0, 0, 0, 0, .3], 85, 'c'),
  ],
  pop: [
    R(KICK, [1, 0, 0, 0, 0, 0, .3, 0, 1, 0, .25, 0, 0, 0, 0, 0], 108, 'c'),
    R(SNARE, [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], 108, ''),
    R(HAT, [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0], 80, ''),
    R(TAMBOURINE, [0, .4, 0, .4, .8, .4, 0, .4, 0, .4, 0, .4, .8, .4, 0, .4], 70, 'i'),
  ],
  hand_percussion: [
    R(CONGA_MUTE, [.8, 0, 0, 0, .8, 0, 0, 0, .8, 0, 0, 0, .8, 0, 0, 0], 80, ''),
    R(CONGA_OPEN, [0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1], 95, ''),
    R(CONGA_LOW, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, .5, 0, 0, 0, 0], 95, 'c'),
    R(BONGO_HIGH, [.9, .5, .9, .5, .9, .5, .9, .5, .9, .5, .9, .5, .9, .5, .9, .5], 70, 'i'),
    R(BONGO_LOW, [0, 0, 0, .4, 0, 0, 0, .4, 0, 0, 0, .4, 0, 0, 0, .4], 75, 'c'),
    R(CLAVES, [1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0], 85, ''),
  ],
  shakers: [
    R(SHAKER, [.9, .7, 1, .7, .9, .7, 1, .7, .9, .7, 1, .7, .9, .7, 1, .7], 70, ''),
    R(TAMBOURINE, [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0], 95, ''),
    R(MARACAS, [0, .5, 0, .5, 0, .5, 0, .5, 0, .5, 0, .5, 0, .5, 0, .5], 60, 'i'),
    R(COWBELL, [.3, 0, 0, 0, 0, 0, 0, 0, .3, 0, 0, 0, 0, 0, 0, 0], 70, 'c'),
  ],
};
export const FORGE_STYLES = new Set(['dubstep', 'house', 'trap']);
export const ACCENT_STEPS = { 0: 1.0, 8: 0.9, 4: 0.85, 12: 0.85 };

// where a hit came from
export const GROOVE = 'groove', GHOST = 'ghost', ROW_GHOST = 'row ghost', ROLL = 'roll', BLAST = 'blast', FILL = 'fill', ACCENT = 'accent', CHORD_KICK = 'chord', FOLLOWED = 'follow', HAND = 'hand', CHOKE = 'choke';

// A table is an ordered list of rows; this applies a variation's overrides
// as Python's dict update does (an existing voice keeps its place, a new
// one goes last, None removes it).
export function tableWith(base, overrides) {
  const rows = base.map((r) => r.slice());
  for (const o of overrides) {
    const i = rows.findIndex((r) => r[0] === o[0]);
    if (o[1] === null) { if (i >= 0) rows.splice(i, 1); }
    else if (i >= 0) rows[i] = [o[0], o[1], o[2], o[3]];
    else rows.push([o[0], o[1], o[2], o[3]]);
  }
  return rows;
}
export function tableSum(row) { return row[1].reduce((a, b) => a + b, 0); }

// The hits a drum table plays in one bar: [step, note, velocity, origin].
export function tableHits(bar, table, settings, rng, complexity = null) {
  const c = complexity === null ? settings.complexity / 100.0 : complexity;
  const hits = [];
  for (const [note, pattern, vel, scaledIn] of table) {
    const origin = scaledIn.includes('g') ? ROW_GHOST : GROOVE;
    const scaled = scaledIn.replace(/g/g, '');
    for (let step = 0; step < bar.steps; step++) {
      const place = bar.map[step];
      let p = pattern[place];
      if (p <= 0) continue;
      if (p >= 1.0) { /* the backbone: always played */ }
      else if (scaled === 'i') p = p * (0.35 + 1.1 * c);
      else if (scaled === 'c') p = p * (0.25 + 1.3 * c);
      if (p < 1.0 && rng.random() >= p) continue;
      const accent = place in ACCENT_STEPS ? ACCENT_STEPS[place] : (place % 2 === 0 ? 0.82 : 0.7);
      hits.push([step, note, velocity(vel * accent, settings.intensity, rng), origin]);
    }
  }
  return hits;
}

// One piece's own Complexity on the hits its rows play (rows: that piece's rows, in order).
// soft: rules 9, the snare (Windows 0.9.13): the notes it adds are between the beats only and a good deal softer than
// the backbeat, as a drummer fills in around it. Until then the Snare's own Complexity at 100 put a snare as loud as
// the backbeat on nearly every eighth note, the other beats too, so no backbeat was left to hear.
export function pieceDensity(bar, hits, rows, busy, rng, intensity, kick = false, soft = false) {
  const amount = (busy - 50) / 50.0;
  if (amount === 0 || !rows.length) return hits;
  const placeOf = (step) => (step >= 0 && step < bar.map.length ? bar.map[step] : step);
  if (amount < 0) {
    const kept = [];
    for (const hit of hits) {
      const step = hit[0];
      if (step !== Math.trunc(step)) continue;
      const place = placeOf(Math.trunc(step));
      let drop;
      if (place % 4 === 0) drop = 0.0;
      else if (place % 2 === 1) drop = Math.min(1.0, -amount * 1.6);
      else drop = Math.max(0.0, -amount * 1.6 - 0.6);
      if (drop <= 0 || rng.random() >= drop) kept.push(hit);
    }
    return kept;
  }
  let best = rows[0];
  for (const r of rows) if (tableSum(r) > tableSum(best)) best = r;
  const [note, pattern, vel] = best;
  if (Math.max(...pattern) <= 0) return hits;
  const taken = new Set(hits.map((h) => Math.trunc(h[0])));
  const added = [];
  for (let step = 0; step < bar.steps; step++) {
    if (taken.has(step)) continue;
    const place = placeOf(step);
    if (soft && place % 4 === 0) continue; // (the beats are the backbeat's: none added there)
    const chance = place % 2 === 0 ? amount * (kick ? 0.6 : 0.9) : Math.max(0.0, amount - (kick ? 0.5 : 0.35)) * (kick ? 0.4 : 0.7);
    if (chance > 0 && rng.random() < chance) {
      const accent = (place % 2 === 0 ? 0.82 : 0.7) * (soft ? SOFTER_THAN_THE_BACKBEAT : 1.0);
      added.push([step, note, velocity(vel * accent, intensity, rng, soft ? 4 : 8), GROOVE]);
    }
  }
  return hits.concat(added);
}

export const BUSIER_RAMP = 0.2; // rules 9: a note a groove adds comes in over this much of the Complexity slider
export const SOFTER_THAN_THE_BACKBEAT = 0.55; // rules 9: how loud the notes the Snare's own Complexity adds are, against it

// Rules 9 (Windows 0.9.13): the notes a groove adds as Complexity rises (variations.js, BUSIER; extras: its entries
// for the voices wanted). Each note has a Complexity where it starts to come in; from BUSIER_RAMP above that it
// always plays, and in between it plays in some bars. The choice for each step is made once for the performance
// (steadySeed), so raising Complexity only ever adds notes. Returns [[step, note, velocity, GROOVE or ROW_GHOST]].
export function busierHits(bar, extras, settings, complexity = null) {
  const c = complexity === null ? settings.complexity / 100.0 : complexity;
  const hits = [];
  for (const [voice, vel, places, marks] of extras) {
    const rng = new PyRandom(steadySeed(settings, ['busier', voice, bar.index]));
    for (let step = 0; step < bar.steps; step++) {
      const draw = rng.random();
      let wobble = rng.uniform(-8, 8); // (drawn for every step: see above)
      const place = bar.map[step];
      const entry = places[place];
      if (entry === undefined) continue;
      // (its own loudness against the row's, held closer to it than the rows' notes are, so a note meant to be
      // softer than the backbeat always is; else the step's accent, as the rows are played, tableHits)
      let start, loud;
      if (Array.isArray(entry)) { start = entry[0]; loud = entry[1]; wobble /= 2.0; }
      else { start = entry; loud = place in ACCENT_STEPS ? ACCENT_STEPS[place] : (place % 2 === 0 ? 0.82 : 0.7); }
      if (c <= start || draw >= (c - start) / BUSIER_RAMP) continue;
      const scale = 0.5 + 0.75 * settings.intensity / 100.0; // (as velocity() plays it)
      hits.push([step, voice, Math.max(1, Math.min(127, pyRound(vel * loud * scale + wobble))), marks.includes('g') ? ROW_GHOST : GROOVE]);
    }
  }
  return hits;
}
// Rules 9, a linear groove (LINEAR): a note the groove adds takes the hi-hat's place on its step, so still no two of
// the kit play at the same moment.
export function linearGivesWay(hits, added) {
  const steps = new Set(added.map((h) => h[0]));
  return hits.filter((h) => !((h[1] === HAT || h[1] === OPEN_HAT) && h[3] === GROOVE && steps.has(h[0])));
}

export const LINEAR = new Set(['funk/2']);
export function linear(settings) { return rules3(settings) && LINEAR.has(`${settings.style}/${settings.variation ?? 1}`); }

// One bar of the style's groove, with the style's own touches.
export function drumBar(bar, styleKey, table, settings, rng) {
  const complexity = settings.complexity / 100.0;
  let hits = tableHits(bar, table, settings, rng);
  const r3 = rules3(settings);
  if (rules9(settings)) { // what this groove adds as Complexity rises (BUSIER)
    const added = busierHits(bar, pv.busier(styleKey, settings.variation ?? 1), settings);
    if (added.length && linear(settings)) hits = linearGivesWay(hits, added);
    hits = hits.concat(added);
  }
  const taken = new Set();
  if (r3) { const lin = linear(settings); for (const h of hits) if ([SNARE, SNARE2, RIM].includes(h[1]) || lin) taken.add(Math.trunc(h[0])); }
  if (['funk', 'rock', 'pop', 'hard_rock', 'jazz'].includes(styleKey)) {
    for (let step = 0; step < bar.steps; step++) {
      if ([1, 3].includes(bar.map[step] % 4) && rng.random() < 0.18 * complexity) {
        const vel = velocity(34, newRules(settings) ? settings.intensity : 50, rng, 6);
        if (!taken.has(step)) hits.push([step, SNARE, vel, GHOST]);
      }
    }
  }
  if (styleKey === 'trap' && rng.random() < 0.25 + 0.6 * complexity) {
    const where = bar.steps >= 16 ? rng.choice([6, 14]) : Math.max(0, bar.steps - 2);
    const kind = rng.choice(['32nds', 'triplets']);
    hits = hits.filter((h) => !(h[1] === HAT && where <= h[0] && h[0] < where + 2));
    const count = kind === '32nds' ? 4 : 3;
    for (let k = 0; k < count; k++) hits.push([where + k * 2.0 / count, HAT, velocity(70 + 6 * k, settings.intensity, rng), ROLL]);
  }
  if (styleKey === 'metal' && complexity > 0.85 && !(r3 && pv.drumOverrides(styleKey, settings.variation ?? 1).some((o) => o[0] === SNARE))) {
    const blasts = [];
    for (let s = 0; s < bar.steps; s += 2) blasts.push([s, SNARE, velocity(100, settings.intensity, rng), BLAST]);
    hits = hits.filter((h) => h[1] !== SNARE).concat(blasts);
  }
  return hits;
}

export const HAT_BUILD_STYLES = ['rock', 'hard_rock', 'metal', 'funk', 'pop', 'house', 'trap', 'dubstep'];
export const BUILD_RISE = 20, BUILD_BARS = 2, BUILD_HALF_FROM = 0.4, BUILD_OPEN_FROM = 0.8;
export function buildHits(places, intensity, rng) {
  const out = [];
  for (const [step, through, gap] of places) {
    const vel = velocity(45 + 80 * through, intensity, rng, 4);
    if (through < BUILD_HALF_FROM) out.push([step, HAT, vel, FILL]);
    else if (through < BUILD_OPEN_FROM) {
      out.push([step, OPEN_HAT, Math.max(1, Math.trunc(vel * 0.85)), FILL]);
      const closes = step + gap / 2.0;
      out.push([closes, PEDAL, 1, CHOKE]);
    } else out.push([step, OPEN_HAT, vel, FILL]);
  }
  return out;
}
export const HAT_ACCENTS = [[1.0, 1.0, 1.0, 1.0], [1.0, 0.8, 0.9, 0.8], [0.85, 0.8, 1.0, 0.8], [1.0, 0.75, 0.75, 0.75], [0.9, 0.85, 0.95, 0.85]];
export function drumIntensity(intensity) { return (0.4 * intensity - 10.0) / 0.75; }

export const FILL_STEPS = [[100, 1], [70, 2], [40, 4], [1, 8]];
export function fillEvery(amount) { for (const [lowest, every] of FILL_STEPS) if (amount >= lowest) return every; return null; }
export function fillChance(bar, amount) { const every = fillEvery(pyRound(amount * 100)); return every && (bar.index + 1) % every === 0 ? 1.0 : 0.0; }
export function playedSteps(bar) { return Math.max(1, Math.min(bar.steps, Math.ceil((bar.end - bar.start) / STEP))); }
export function playedBar(bar) { const top = playedSteps(bar); if (top === bar.steps) return bar; const b = bar.copy(); b.steps = top; return b; }
export function beatNearest(bar, place, top = null) {
  top = top === null ? bar.steps : top;
  const starts = bar.pulses.map((p) => p[0]).filter((f) => f < top);
  if (!starts.length) starts.push(0);
  let best = starts[0];
  for (const f of starts) if (Math.abs(f - place) < Math.abs(best - place) || (Math.abs(f - place) === Math.abs(best - place) && f < best)) best = f;
  return best;
}
export function fillStart(bar, size, rng, r3 = false) {
  const first = rng.random(), second = rng.random();
  if (r3) {
    const top = playedSteps(bar);
    const last = Math.max(...bar.pulses.filter(([start]) => start < top).map(([start]) => start));
    let start;
    if (size < 0.25) start = last;
    else if (size <= 0.6) { start = beatNearest(bar, top / 2.0, top); if (second < 0.4) start = Math.max(start, beatNearest(bar, top * 3 / 4.0, top)); }
    else start = first < (size - 0.6) / 0.4 ? 0 : beatNearest(bar, top / 2.0, top);
    return Math.max(0, Math.min(top - 1, start));
  }
  let start;
  if (size < 0.25) start = bar.steps - (bar.pulses.length ? bar.pulses[bar.pulses.length - 1][1] : 4);
  else if (size <= 0.6) start = Math.floor(bar.steps / 2) + (second < 0.4 ? Math.floor(bar.steps / 4) : 0);
  else start = first < (size - 0.6) / 0.4 ? 0 : Math.floor(bar.steps / 2);
  return Math.max(0, Math.min(bar.steps - 2, start));
}
export const NO_FILL_STYLES = new Set(['spark/pad']);
export function hasFills(settings) { return !NO_FILL_STYLES.has(`${settings.player}/${settings.style}`); }
export function melodicFillChance(bar, amount) { return fillChance(bar, amount); }

export function performanceTouches(bar, hits, acc, pickups, rng, intensity, lin = false) {
  const out = [];
  const taken = new Set(hits.map((h) => `${Math.trunc(h[0])}|${h[1]}`));
  const busy = lin ? new Set(hits.map((h) => Math.trunc(h[0]))) : new Set();
  for (const h of hits) {
    if (h[1] === HAT && h[3] === GROOVE && h[0] === Math.trunc(h[0])) {
      const place = Math.trunc(h[0]) < bar.map.length ? bar.map[Math.trunc(h[0])] : Math.trunc(h[0]);
      out.push([h[0], h[1], Math.max(1, pyRound(h[2] * acc[place % 4])), h[3]]);
    } else out.push(h);
  }
  if (pickups) {
    for (let step = 1; step < bar.steps; step++) {
      const place = step < bar.map.length ? bar.map[step] : step;
      if (place % 4 === 3 && !taken.has(`${step}|${KICK}`) && rng.random() < pickups && !busy.has(step)) out.push([step, KICK, velocity(78, intensity, rng), GROOVE]);
    }
  }
  return out;
}

const range = (a, b) => { const o = []; for (let i = a; i < b; i++) o.push(i); return o; };

export function drumFill(bar, styleKey, settings, rng, startStep) {
  const steps = range(startStep, bar.steps);
  const intensity = settings.intensity;
  const size = (settings.fill_complexity ?? 50) / 100.0;
  const hits = [];
  let kind;
  if (['dubstep', 'trap', 'house'].includes(styleKey)) kind = rng.choice(['snare roll', 'snare roll', 'triplet roll', 'stutter', 'clap roll']);
  else if (['hand_percussion', 'shakers'].includes(styleKey)) kind = 'congas';
  else if (styleKey === 'jazz') kind = rng.choice(['snare comp', 'toms', 'snare comp']);
  else kind = rng.choice(['toms', 'snare and toms', 'snare roll', 'toms up', 'flams', 'kick and snare', 'alternating']);
  const toms = [TOM_HIGH, TOM_MID, TOM_LOW, TOM_FLOOR];
  const n = steps.length, mx = Math.max(1, n);
  if (kind === 'snare roll' || kind === 'clap roll') {
    const sound = styleKey === 'house' || kind === 'clap roll' ? CLAP : SNARE;
    const doubles = size <= 0.6 ? 4 : 8;
    steps.forEach((step, i) => {
      hits.push([step, sound, velocity(60 + 50 * i / mx, intensity, rng)]);
      if (n - i <= doubles && rng.random() < size) hits.push([step + 0.5, sound, velocity(70 + 40 * i / mx, intensity, rng)]);
    });
  } else if (kind === 'triplet roll') {
    const count = Math.floor(n * 3 / 4) || 1;
    for (let i = 0; i < count * 2; i++) hits.push([startStep + i * n / (count * 2), SNARE, velocity(65 + 40 * i / (2 * count), intensity, rng)]);
  } else if (kind === 'stutter') {
    const third = Math.max(1, Math.floor(n / 3));
    steps.forEach((step, i) => {
      const rise = i / mx;
      if (i < third && i % 2) return;
      hits.push([step, SNARE, velocity(60 + 55 * rise, intensity, rng)]);
      if (i >= 2 * third && rng.random() < 0.5 + size / 2) hits.push([step + 0.5, SNARE, velocity(65 + 55 * rise, intensity, rng)]);
    });
  } else if (kind === 'congas') {
    const drums = [CONGA_OPEN, CONGA_MUTE, CONGA_LOW, BONGO_HIGH, BONGO_LOW];
    for (const step of steps) if (rng.random() < 0.6 + 0.4 * size || step === steps[n - 1]) hits.push([step, rng.choice(drums), velocity(90, intensity, rng)]);
  } else if (kind === 'snare comp') {
    for (const step of steps) if (rng.random() < size) hits.push([step, SNARE, velocity(70, intensity, rng)]);
  } else if (kind === 'flams') {
    steps.forEach((step, i) => {
      if (i % 2 && rng.random() > size) return;
      const note = i < Math.floor(n / 2) ? SNARE : toms[Math.min(3, Math.trunc(i * 4 / mx))];
      hits.push([step > 0 ? step - 0.25 : step, note, velocity(50, intensity, rng)]);
      hits.push([step, note, velocity(100, intensity, rng)]);
    });
  } else if (kind === 'kick and snare') {
    steps.forEach((step, i) => {
      if (i % 2 && rng.random() > size) return;
      const loud = 75 + 45 * i / mx;
      hits.push([step, SNARE, velocity(loud, intensity, rng)]);
      hits.push([step, KICK, velocity(loud, intensity, rng)]);
    });
  } else if (kind === 'alternating') {
    steps.forEach((step, i) => {
      if (rng.random() > 0.55 + 0.6 * size && step !== steps[n - 1]) return;
      const note = i % 2 === 0 ? SNARE : toms[Math.min(3, Math.trunc(i * 4 / mx))];
      hits.push([step, note, velocity(90, intensity, rng)]);
    });
  } else {
    const order = kind === 'toms up' ? [...toms].reverse() : toms;
    steps.forEach((step, i) => {
      const note = kind === 'snare and toms' && i < Math.floor(n / 2) ? SNARE : order[Math.min(order.length - 1, Math.trunc(i * order.length / mx))];
      if (rng.random() < 0.55 + 0.6 * size || step === steps[n - 1]) hits.push([step, note, velocity(95, intensity, rng)]);
    });
  }
  if (!['congas', 'snare comp', 'kick and snare'].includes(kind) && ['rock', 'hard_rock', 'metal'].includes(styleKey) && n) hits.push([steps[n - 1], KICK, velocity(110, intensity, rng)]);
  return hits;
}
export const MACHINE_CRASH_ONLY = ['dubstep', 'trap'];

// ---- the fills of rules 8 and 9 (Windows 0.9.12 and 0.9.13) -----------------------------------------------------
// Rules 8: until then a fill left each sixteenth out by chance, the beat it started on too, so a fill could come in
// late with the backbeat gone, or skip a beat in its middle; its flams could come on every sixteenth, which no
// drummer can play; and its thirty-second notes were doubled hits scattered one by one. Now a fill is a rhythm
// first, made beat by beat (fillRhythm): every beat of it is struck, and Fill complexity decides how full each beat
// is (the beat alone, eighth notes, three notes, sixteenths), fuller towards the end.
export const FLAM_MS = 28.0; // a flam's grace note is struck this long before its stroke, at every tempo
export const FLAMS_ON_EIGHTHS_UP_TO = 150; // beats a minute: faster than this a drummer flams the beats only
export const RUFF_UP_TO = 140; // beats a minute: faster than this a drummer's fill has no thirty-second notes
export const FILL_SIXTEENTHS_UP_TO = 200; // beats a minute: faster than this it has no beat of four sixteenths either
export const FILL_LEAN = { metal: 0.15, hard_rock: 0.05, pop: -0.05 }; // how much fuller (or sparser) a style's fills are

// The sixteenths of a beat `length` sixteenths long that a fill strikes. level 0: the beat alone; 1: its eighth
// notes; 2: three notes in a beat of four (by `pick`, 0 to 1), in a longer beat its eighth notes and the sixteenth
// before the next beat; 3: every sixteenth. triplets: the triplet feel of eighth swing, where a beat of four holds
// three notes: levels 2 and 3 are that triplet.
export function cell(length, level, pick, triplets = false) {
  if (level <= 0 || length <= 1) return [0];
  const eighths = range(0, length).filter((o) => o % 2 === 0);
  if (level === 1) return eighths;
  if (triplets && length === 4) return [0, 1, 2];
  if (level === 2 && length > 2) {
    if (length === 4) return pick < 0.6 ? [0, 2, 3] : [0, 1, 2];
    const lastBetween = Math.max(...range(1, length).filter((o) => o % 2 === 1));
    return [...new Set([...eighths, lastBetween])].sort((a, b) => a - b);
  }
  return range(0, length);
}

// The rhythm of a fill from sixteenth `start` to the end of the bar, beat by beat: [[step, how far through the fill
// it is from 0 to 1, where in its beat: 0 on the beat, 2 on an eighth note, 1 on a sixteenth between]]. The first
// sixteenth of every beat is struck, so a fill starts where it starts and never loses a beat.
export function fillRhythm(bar, start, size, rng, lean = 0.0, most = 3, triplets = false) {
  const top = bar.steps;
  let beats = [];
  for (const [first, length] of bar.pulses) {
    const low = Math.max(first, start), high = Math.min(first + length, top);
    if (low < high) beats.push([low, high - low]);
  }
  if (!beats.length) beats = [[start, Math.max(1, top - start)]];
  // each fill a little fuller or sparser than the last; not at Fill complexity 0 or 100, the sparsest and the fullest
  const sway = rng.uniform(-0.1, 0.1) * (1.0 - Math.abs(2.0 * size - 1.0));
  const span = Math.max(1, top - start);
  const rhythm = [];
  beats.forEach(([first, length], k) => {
    const drive = 0.75 * size + 0.35 * (k + 1) / beats.length + lean + sway;
    let level = drive < 0.3 ? 0 : (drive < 0.55 ? 1 : (drive < 0.8 ? 2 : 3));
    if (k === beats.length - 1) level = Math.max(level, 1);
    const pick = rng.random(); // (drawn for every beat, so the beats after it stay as they are)
    for (const offset of cell(length, Math.min(level, most), pick, triplets)) rhythm.push([first + offset, (first + offset - start) / span, offset === 0 ? 0 : (offset % 2 === 0 ? 2 : 1)]);
  });
  return rhythm;
}

// Rules 8: a fill from startStep to the end of the bar. A drummer's fill (not a drum machine's) keeps to what two
// hands can play at the bar's tempo: flams on the beats and, up to FLAMS_ON_EIGHTHS_UP_TO, the eighth notes, each
// grace note FLAM_MS before its stroke; thirty-second notes only in a snare roll, as a ruff into the next bar.
export function drumFill8(bar, styleKey, settings, rng, startStep) {
  const steps = range(startStep, bar.steps);
  if (!steps.length) return [];
  const intensity = settings.intensity;
  const size = (settings.fill_complexity ?? 50) / 100.0;
  const tempo = bar.tempo || 120.0;
  const live = LIVE_DRUMMER_STYLES.includes(styleKey);
  const triplets = swingGrid(settings) === 4 && settings.swing >= TRIPLET_LOCK_FROM;
  const n = steps.length, span = n;
  const hits = [];
  let kind;
  if (['dubstep', 'trap', 'house'].includes(styleKey)) kind = rng.choice(['snare roll', 'snare roll', 'triplet roll', 'stutter', 'clap roll']);
  else if (['hand_percussion', 'shakers'].includes(styleKey)) kind = 'congas';
  else if (styleKey === 'jazz') kind = rng.choice(['snare comp', 'toms', 'snare comp']);
  else kind = rng.choice(['toms', 'snare and toms', 'snare roll', 'toms up', 'flams', 'kick and snare', 'alternating']);
  const toms = [TOM_HIGH, TOM_MID, TOM_LOW, TOM_FLOOR];
  const hit = (step, note, loud, spread = 3) => { hits.push([step, note, velocity(loud, intensity, rng, spread)]); };
  // the drum machines' rolls: every sixteenth, as before; the doubled hits are the roll's last steps, in a row
  if ((kind === 'snare roll' || kind === 'clap roll') && !live) {
    const sound = styleKey === 'house' || kind === 'clap roll' ? CLAP : SNARE;
    const doubled = pyRound(size * (size <= 0.6 ? 4 : 8));
    steps.forEach((step, i) => {
      const rise = i / span;
      hit(step, sound, 60 + 50 * rise, 4);
      if (n - i <= doubled) hit(step + 0.5, sound, 70 + 40 * rise, 4);
    });
    return hits;
  }
  if (kind === 'triplet roll') {
    const count = Math.floor(n * 3 / 4) || 1;
    for (let i = 0; i < count * 2; i++) hit(startStep + i * n / (count * 2), SNARE, 65 + 40 * i / (2.0 * count), 4);
    return hits;
  }
  if (kind === 'stutter') { // eighths, then sixteenths, then thirty-seconds, rising
    const third = Math.max(1, Math.floor(n / 3));
    const doubled = pyRound((0.5 + size / 2.0) * third);
    steps.forEach((step, i) => {
      const rise = i / span;
      if (i < third && i % 2) return;
      hit(step, SNARE, 60 + 55 * rise, 4);
      if (n - i <= doubled) hit(step + 0.5, SNARE, 65 + 55 * rise, 4);
    });
    return hits;
  }
  if (kind === 'snare comp') { // jazz comping: syncopated by nature, as before
    for (const step of steps) if (rng.random() < size) hit(step, SNARE, 70, 8);
    return hits;
  }
  let most = live && tempo > FILL_SIXTEENTHS_UP_TO ? 2 : 3;
  if (kind === 'flams') most = 1; // a flam takes both hands: on the eighth notes at most
  const rhythm = fillRhythm(bar, startStep, size, rng, FILL_LEAN[styleKey] ?? 0.0, most, triplets);
  if (kind === 'congas') {
    const drums = [CONGA_OPEN, CONGA_MUTE, CONGA_LOW, BONGO_HIGH, BONGO_LOW];
    for (const [step, , place] of rhythm) hit(step, rng.choice(drums), place === 0 ? 92 : 86, 5);
    return hits;
  }
  rhythm.forEach(([step, through, place], k) => {
    const accent = place === 0 ? 1.0 : (place === 2 ? 0.92 : 0.85);
    const swell = 0.9 + 0.18 * through; // a little louder as it goes
    if (kind === 'snare roll') hit(step, SNARE, (62 + 48 * through) * (place === 0 ? 1.0 : 0.94));
    else if (kind === 'kick and snare') { const loud = 78 + 42 * through; hit(step, SNARE, loud); hit(step, KICK, loud); } // unison hits that climb
    else if (kind === 'flams') { // a soft grace note just before the stroke
      const note = through < 0.5 ? SNARE : toms[Math.min(3, Math.trunc(through * 4))];
      const loud = 100 * (0.92 + 0.12 * through);
      if (step > 0 && (place === 0 || tempo <= FLAMS_ON_EIGHTHS_UP_TO)) {
        const gap = Math.max(0.1, Math.min(0.4, FLAM_MS / 1000.0 * tempo / 60.0 * PPQ / STEP)); // in sixteenths
        hit(step - gap, note, loud * 0.45);
      }
      hit(step, note, loud);
    } else if (kind === 'alternating') hit(step, k % 2 === 0 ? SNARE : toms[Math.min(3, Math.trunc(through * 4))], 94 * accent * swell); // snare and a tom in turn, the tom moving down
    else {
      const order = kind === 'toms up' ? [...toms].reverse() : toms;
      const note = kind === 'snare and toms' && through < 0.5 ? SNARE : order[Math.min(3, Math.trunc(through * 4))];
      hit(step, note, 96 * accent * swell);
    }
  });
  if (kind === 'snare roll' && live && !triplets && tempo <= RUFF_UP_TO && size >= 0.6) {
    // a ruff into the next bar: the roll's last sixteenths in thirty-second notes, every one of them struck
    const struck = new Set(rhythm.map((r) => r[0]));
    for (let step = Math.max(startStep, bar.steps - (size >= 0.85 ? 4 : 2)); step < bar.steps; step++) {
      const loud = 62 + 48 * (step - startStep) / span;
      if (!struck.has(step)) hit(step, SNARE, loud * 0.94);
      hit(step + 0.5, SNARE, loud * 0.9);
    }
  }
  if (['rock', 'hard_rock', 'metal'].includes(styleKey) && kind !== 'kick and snare' && hits.length) {
    // the kick lands with the fill's last stroke (it was always on the bar's last sixteenth, struck or not)
    const last = Math.max(...hits.filter((h) => h[0] === Math.trunc(h[0])).map((h) => Math.trunc(h[0])));
    hits.push([last, KICK, velocity(110, intensity, rng)]);
  }
  return hits;
}

// Rules 9 (Windows 0.9.13): the rock, hard rock, metal, funk and pop drummers' fills are built the ways drummers
// build them (the rhythm is still fillRhythm's, every beat struck):
// - the snare and the toms together: the snare first and then down the toms ("around"), two strokes on the snare
//   and two on a tom ("pairs"), a snare accent leading three strokes on a tom ("anchor"), three on the snare and one
//   on a tom ("tail"), the two in turn ("turns"), or a shape chosen beat by beat ("mixed"). The toms alone only as a
//   short fill (up to two beats, below Fill complexity 75);
// - both hands together on the snare and a tom, with the kick between ("both hands");
// - the hands and the feet in turn ("hand and foot");
// - flams on the snare with the kick after each ("flams"), and a flam on the first stroke of other fills now and then;
// - a stop break ("stop"): the groove stops, its kick too, for big hits with silence between them, and the crash
//   lands on the next bar; three times as likely in the last bar of a section or of the region;
// - the cymbal kept going ("cymbals"): one hand plays the snare on the beats and the other the china or crash on the
//   offbeats with the kick.
// Jazz, the drum machines and the hand percussion play their fills as before (drumFill8).
export const FILL_KINDS_9 = {
  metal: { around: 3, pairs: 3, anchor: 3, tail: 2, turns: 2, mixed: 3, 'both hands': 3, 'hand and foot': 4, flams: 4, stop: 3, 'snare roll': 2, cymbals: 3, toms: 2, 'kick and snare': 1 },
  hard_rock: { around: 3, pairs: 3, anchor: 3, tail: 2, turns: 2, mixed: 3, 'both hands': 3, 'hand and foot': 2, flams: 4, stop: 3, 'snare roll': 2, cymbals: 2, toms: 2, 'kick and snare': 1 },
  rock: { around: 3, pairs: 2, anchor: 3, tail: 2, turns: 2, mixed: 2, 'both hands': 1, 'hand and foot': 1, flams: 2, stop: 2, 'snare roll': 2, cymbals: 1, toms: 2, 'kick and snare': 1 },
  funk: { around: 2, pairs: 2, anchor: 3, tail: 2, turns: 2, mixed: 2, 'hand and foot': 2, flams: 1, stop: 1, 'snare roll': 2, toms: 1, 'kick and snare': 1 },
  pop: { around: 3, pairs: 2, anchor: 2, tail: 2, turns: 1, mixed: 1, flams: 1, stop: 1, 'snare roll': 2, toms: 2, 'kick and snare': 1 },
};
export const FILL_SHAPES = { pairs: 'SSTT', anchor: 'STTT', tail: 'SSST', turns: 'STST' }; // one beat: snare or a tom
export const FILL_OWN_FEET = ['both hands', 'hand and foot', 'flams', 'stop', 'cymbals', 'kick and snare']; // they play the kick
export const FIRST_FLAM = { metal: 0.45, hard_rock: 0.45, rock: 0.25, funk: 0.1, pop: 0.1 }; // a flam opens other fills
export const STOP_AT_SECTION_END = 3.0; // how much likelier a stop break is in the last bar of a section or of the region
export const TOM_RUN_BELOW = 0.75; // Fill complexity (0 to 1) from which no fill is the toms alone
export const KICK_DOUBLES_UP_TO = { metal: null, hard_rock: 150, rock: 120, funk: 110, pop: 110 };

// Whether this style's drummer plays two kicks a sixteenth apart in a fill at this tempo: the metal drummer has two
// pedals; the others one, which doubles only up to KICK_DOUBLES_UP_TO beats a minute.
export function kickDoubles(styleKey, tempo) {
  const limit = styleKey in KICK_DOUBLES_UP_TO ? KICK_DOUBLES_UP_TO[styleKey] : 110;
  return limit === null || tempo <= limit;
}

// Rules 9: [the cymbal a fill plays with the free hand, whether the groove keeps time on it], from the rows the
// Crash cymbals play in the groove: the china where the groove has one, else the crash; it keeps time where one of
// them has a hit on every beat (metal's thrash and breakdown, or a Pattern of your own).
export function fillCymbal(rows) {
  const rowOf = (voice) => rows.find((r) => r[0] === voice);
  const keeper = [CHINA, CRASH, CRASH2, SPLASH].find((voice) => { const r = rowOf(voice); return !!r && [0, 4, 8, 12].every((place) => r[1][place] >= 1.0); });
  if (keeper !== undefined) return [keeper, true];
  return [rowOf(CHINA) ? CHINA : CRASH, false];
}

// Rules 9: a fill from startStep to the end of the bar. Returns [the hits [[step, note, velocity]], whether the fill
// plays the kick itself, so the groove's own kick stops where it starts]. endsSection: the bar is the last of a
// section or of the region. cymbal, keepsTime: fillCymbal.
export function drumFill9(bar, styleKey, settings, rng, startStep, endsSection = false, cymbal = CRASH, keepsTime = false) {
  const kinds = FILL_KINDS_9[styleKey];
  if (!kinds) return [drumFill8(bar, styleKey, settings, rng, startStep), false];
  if (startStep >= bar.steps) return [[], false];
  const intensity = settings.intensity;
  const size = (settings.fill_complexity ?? 50) / 100.0;
  const tempo = bar.tempo || 120.0;
  const triplets = swingGrid(settings) === 4 && settings.swing >= TRIPLET_LOCK_FROM;
  const doubles = kickDoubles(styleKey, tempo) && !triplets;
  const lean = FILL_LEAN[styleKey] ?? 0.0;
  const span = bar.steps - startStep;
  let beats = [];
  for (const [first, length] of bar.pulses) {
    const low = Math.max(first, startStep), high = Math.min(first + length, bar.steps);
    if (low < high) beats.push([low, high - low]);
  }
  if (!beats.length) beats = [[startStep, bar.steps - startStep]];
  const weights = { ...kinds };
  if (beats.length > 2 || size >= TOM_RUN_BELOW) delete weights.toms;
  if (endsSection) {
    weights.stop = (weights.stop ?? 0) * STOP_AT_SECTION_END;
    if ('both hands' in weights) weights['both hands'] *= 2;
  }
  if (size >= 0.75 && 'stop' in weights) weights.stop *= 0.5; // a big fill is more often a full one
  if (keepsTime && 'cymbals' in weights) weights.cymbals *= 2;
  const names = Object.keys(weights).sort();
  const kind = rng.choices1(names, names.map((name) => weights[name]));
  const toms = [TOM_HIGH, TOM_MID, TOM_LOW, TOM_FLOOR];
  const hits = [];
  const hit = (step, note, loud, spread = 3) => { hits.push([step, note, velocity(loud, intensity, rng, spread)]); };
  const flam = (step, note, loud) => { // a stroke with a soft grace note FLAM_MS before it (both hands)
    if (step > 0) {
      const gap = Math.max(0.1, Math.min(0.4, FLAM_MS / 1000.0 * tempo / 60.0 * PPQ / STEP)); // in sixteenths
      hit(step - gap, note, loud * 0.45);
    }
    hit(step, note, loud);
  };
  const both = (step, tom, loud) => { hit(step, SNARE, loud); hit(step, tom, loud * 0.96); }; // both hands together: the snare and a tom
  const tomAt = (through, up = false) => (up ? [...toms].reverse() : toms)[Math.min(3, Math.trunc(through * 4))];
  const swell = (through, place) => (place === 0 ? 1.0 : (place === 2 ? 0.92 : 0.85)) * (0.9 + 0.18 * through);
  const offsetInBeat = (step) => { const [first, length] = bar.pulseAt(Math.trunc(step)); return [Math.min(3, Math.floor((Math.trunc(step) - first) * 4 / Math.max(1, length))), first, length]; };
  const most = tempo > FILL_SIXTEENTHS_UP_TO ? 2 : 3;
  const freeHand = keepsTime && rng.random() < 0.5; // (drawn only where the groove keeps time on a cymbal, as on Windows)
  const firstFlam = rng.random() < (FIRST_FLAM[styleKey] ?? 0.1);

  if (kind === 'stop') {
    // a stop break: big hits with silence between them. Each beat before the last: both hands and the kick together
    // (from Fill complexity 50 the kick again on the "and"); the last beat: a flam on the snare and the kick after
    // it, or both hands and the kick after them, or both hands twice. The crash is the next bar's.
    const ending = rng.choice(['flam', 'flam', 'both and kick', 'both twice']);
    beats.forEach(([first, length], k) => {
      const through = (first - startStep) / span;
      const half = length >= 3 ? first + 2 : null; // the beat's second eighth note
      if (k < beats.length - 1) {
        both(first, TOM_FLOOR, 104 + 8 * through);
        hit(first, KICK, 108);
        if (size >= 0.5 && half !== null) hit(half, KICK, 100);
      } else if (ending === 'flam') {
        flam(first, SNARE, 112);
        if (half !== null) hit(half, KICK, 110);
      } else if (ending === 'both and kick') {
        both(first, TOM_FLOOR, 112);
        if (half !== null) hit(half, KICK, 110);
      } else {
        both(first, TOM_FLOOR, 108);
        if (half !== null) both(half, TOM_FLOOR, 114);
      }
    });
    return [hits, true];
  }

  if (kind === 'snare roll') {
    const rhythm = fillRhythm(bar, startStep, size, rng, lean, most, triplets);
    for (const [step, through, place] of rhythm) hit(step, SNARE, (62 + 48 * through) * (place === 0 ? 1.0 : 0.94));
    if (!triplets && tempo <= RUFF_UP_TO && size >= 0.6) {
      const struck = new Set(rhythm.map((r) => r[0]));
      for (let step = Math.max(startStep, bar.steps - (size >= 0.85 ? 4 : 2)); step < bar.steps; step++) {
        const loud = 62 + 48 * (step - startStep) / span;
        if (!struck.has(step)) hit(step, SNARE, loud * 0.94);
        hit(step + 0.5, SNARE, loud * 0.9);
      }
    }
  } else if (kind === 'kick and snare') { // unison hits that climb
    for (const [step, through] of fillRhythm(bar, startStep, size, rng, lean, most, triplets)) {
      hit(step, SNARE, 78 + 42 * through);
      hit(step, KICK, 78 + 42 * through);
    }
  } else if (kind === 'flams') {
    // flams on the snare, the kick after each one; from Fill complexity 75, up to FLAMS_ON_EIGHTHS_UP_TO, flams on
    // the eighth notes with the kick between them. The last beats' flams can move to the floor tom.
    const onEighths = size >= 0.75 && tempo <= FLAMS_ON_EIGHTHS_UP_TO;
    const toTheTom = rng.random() < 0.35;
    for (const [step, through, place] of fillRhythm(bar, startStep, size, rng, lean, onEighths ? 3 : 1, triplets)) {
      if (place === 0 || (place === 2 && onEighths)) flam(step, toTheTom && through >= 0.6 ? TOM_FLOOR : SNARE, 104 * (0.92 + 0.12 * through));
      else {
        hit(step, KICK, 104);
        if (freeHand && place === 2) hit(step, cymbal, 100);
      }
    }
  } else if (kind === 'both hands') {
    // both hands together on the snare and a tom, the kick between: on the beats, and from Fill complexity 80 on the
    // eighth notes too where the drummer's feet can play the sixteenths between
    const pair = rng.choice([null, null, TOM_FLOOR, TOM_LOW]); // (null: a tom further down as the fill goes on)
    const onEighths = size >= 0.8 && doubles;
    for (const [step, through, place] of fillRhythm(bar, startStep, size, rng, lean, onEighths ? 3 : 1, triplets)) {
      if (place === 0 || (place === 2 && onEighths)) both(step, pair || tomAt(through), 102 * (0.92 + 0.12 * through));
      else {
        hit(step, KICK, 104);
        if (freeHand && place === 2) hit(step, cymbal, 100);
      }
    }
  } else if (kind === 'cymbals') {
    // one hand on the snare, on the beats; the other keeps the cymbal going on the offbeats, with the kick; a
    // drummer with two pedals plays the sixteenths between on the kick
    for (const [step, through, place] of fillRhythm(bar, startStep, size, rng, lean, doubles && styleKey === 'metal' ? 3 : 1, triplets)) {
      if (place === 0) hit(step, SNARE, 104 * (0.92 + 0.12 * through));
      else if (place === 2) { hit(step, cymbal, 102); hit(step, KICK, 106); }
      else hit(step, KICK, 98);
    }
  } else if (kind === 'hand and foot') {
    // the hands and the feet in turn: two strokes of the hands and two of the kick in a beat of sixteenths (one kick
    // with one pedal: three strokes and a kick); in a thinner beat the hands first, the kick last
    const rhythm = fillRhythm(bar, startStep, size, rng, lean, most, triplets);
    const byBeat = new Map();
    for (const stroke of rhythm) { const first = bar.pulseAt(stroke[0])[0]; if (!byBeat.has(first)) byBeat.set(first, []); byBeat.get(first).push(stroke); }
    for (const strokes of byBeat.values()) {
      const feet = strokes.length < 2 ? 0 : (doubles && strokes.length >= 3 ? 2 : 1);
      const hands = strokes.length - feet;
      strokes.forEach(([step, through, place], k) => {
        if (k >= hands) hit(step, KICK, 104);
        else if (k === 0) hit(step, through < 0.67 ? SNARE : tomAt(through), 100 * swell(through, 0));
        else hit(step, through >= 0.34 ? tomAt(through) : SNARE, 96 * swell(through, place));
      });
    }
  } else {
    // the snare and the toms together (see above); the toms alone as a short fill
    const rhythm = fillRhythm(bar, startStep, size, rng, lean, most, triplets);
    const up = kind === 'toms' && rng.random() < 0.35;
    const plans = { 1: ['ST'], 2: ['S', 't'], 3: ['S', 'h', 'f'] };
    const plan = plans[beats.length] || [...new Array(Math.max(1, beats.length - 3)).fill('S'), 'h', 'm', 'f'];
    const shapes = beats.map(() => rng.choice(['SSTT', 'STTT', 'SSST', 'STST', 'SSSS']));
    // (the last beat leans on the toms; a one-beat fill has both in it)
    shapes[shapes.length - 1] = rng.choice(shapes.length > 1 ? ['STTT', 'TTTT', 'SSTT'] : ['STTT', 'SSTT', 'STST']);
    const oneTom = rng.choice([TOM_HIGH, TOM_LOW, TOM_FLOOR, TOM_FLOOR]);
    const starts = beats.map((b) => b[0]);
    const beatOf = (step) => Math.max(0, starts.filter((st) => st <= step).length - 1);
    const inBeat = new Map(); // how many strokes each beat of the fill has
    for (const [step] of rhythm) inBeat.set(beatOf(step), (inBeat.get(beatOf(step)) || 0) + 1);
    const seen = new Map();
    const zoneNotes = { S: SNARE, h: TOM_HIGH, m: TOM_LOW, f: TOM_FLOOR };
    rhythm.forEach(([step, through, place], k) => {
      const [offset] = offsetInBeat(step);
      const beat = beatOf(step);
      // where in a shape of four this stroke falls: the beat's first stroke takes the shape's first sound and its
      // last stroke the last, however many strokes the beat has
      const number = seen.get(beat) || 0;
      seen.set(beat, number + 1);
      const spot = inBeat.get(beat) > 1 ? pyRound(number * 3.0 / (inBeat.get(beat) - 1)) : 0;
      let note;
      if (kind === 'toms') note = tomAt(through, up);
      else if (kind === 'around') {
        const zone = plan[Math.min(beat, plan.length - 1)];
        note = zoneNotes[zone];
        if (zone === 'ST') note = offset < 2 ? SNARE : TOM_FLOOR;
        else if (zone === 't') note = offset < 2 ? TOM_HIGH : TOM_FLOOR;
      } else {
        const shape = kind === 'mixed' ? shapes[beat] : FILL_SHAPES[kind];
        // (the tom of a beat is one tom, from the high tom down to the floor tom beat by beat; a one-beat fill has
        // one tom, chosen for the fill)
        const tom = beats.length === 1 ? oneTom : toms[pyRound(beat * 3.0 / (beats.length - 1))];
        note = shape[spot] === 'S' ? SNARE : tom;
      }
      const loud = (note === SNARE && place === 0 ? 100 : 96) * swell(through, place);
      const flammed = k === 0 && firstFlam && place === 0 && step === Math.trunc(step) && (rhythm.length < 2 || rhythm[1][0] - step >= 2 || tempo <= FLAMS_ON_EIGHTHS_UP_TO);
      if (flammed) flam(step, note, Math.max(loud, 100));
      else hit(step, note, loud);
    });
  }
  if (!FILL_OWN_FEET.includes(kind) && ['rock', 'hard_rock', 'metal'].includes(styleKey) && hits.length) {
    // the kick lands with the fill's last stroke
    const last = Math.max(...hits.filter((h) => h[0] === Math.trunc(h[0])).map((h) => Math.trunc(h[0])));
    hits.push([last, KICK, velocity(110, intensity, rng)]);
  }
  return [hits, FILL_OWN_FEET.includes(kind)];
}

// Rules 8: a map from "place|sound" to the place of its stroke, for a fill's flam grace notes: a fill's hit between
// two sixteenths, less than half a sixteenth before a fill's hit of the same sound on the next sixteenth.
export function graces(hits) {
  const strokes = new Set(hits.filter((h) => h[3] === FILL && h[0] === Math.trunc(h[0])).map((h) => `${h[0]}|${h[1]}`));
  const found = new Map();
  for (const h of hits) {
    if (h[3] === FILL && h[0] !== Math.trunc(h[0])) {
      const stroke = Math.ceil(h[0]);
      if (stroke - h[0] < 0.5 && strokes.has(`${stroke}|${h[1]}`)) found.set(`${h[0]}|${h[1]}`, stroke);
    }
  }
  return found;
}

export function drumFillRules1(bar, styleKey, settings, rng, startStep) {
  const steps = range(startStep, bar.steps);
  const intensity = settings.intensity;
  const hits = [];
  let kind;
  if (['dubstep', 'trap', 'house'].includes(styleKey)) kind = rng.choice(['snare roll', 'snare roll', 'triplet roll']);
  else if (['hand_percussion', 'shakers'].includes(styleKey)) kind = 'congas';
  else if (styleKey === 'jazz') kind = rng.choice(['snare comp', 'toms']);
  else kind = rng.choice(['toms', 'snare and toms', 'snare roll']);
  const n = steps.length, mx = Math.max(1, n);
  if (kind === 'snare roll') {
    steps.forEach((step, i) => {
      hits.push([step, styleKey !== 'house' ? SNARE : CLAP, velocity(60 + 50 * i / mx, intensity, rng)]);
      if (n - i <= 4 && rng.random() < 0.5) hits.push([step + 0.5, SNARE, velocity(70 + 40 * i / mx, intensity, rng)]);
    });
  } else if (kind === 'triplet roll') {
    const count = Math.floor(n * 3 / 4) || 1;
    for (let i = 0; i < count * 2; i++) hits.push([startStep + i * n / (count * 2), SNARE, velocity(65 + 40 * i / (2 * count), intensity, rng)]);
  } else if (kind === 'congas') {
    const drums = [CONGA_OPEN, CONGA_MUTE, CONGA_LOW, BONGO_HIGH, BONGO_LOW];
    for (const step of steps) hits.push([step, rng.choice(drums), velocity(90, intensity, rng)]);
  } else if (kind === 'snare comp') {
    for (const step of steps) if (rng.random() < 0.5) hits.push([step, SNARE, velocity(70, intensity, rng)]);
  } else {
    const toms = [TOM_HIGH, TOM_MID, TOM_LOW, TOM_FLOOR];
    steps.forEach((step, i) => {
      const note = kind === 'snare and toms' && i < Math.floor(n / 2) ? SNARE : toms[Math.min(toms.length - 1, Math.trunc(i * toms.length / mx))];
      if (rng.random() < 0.85 || step === steps[n - 1]) hits.push([step, note, velocity(95, intensity, rng)]);
    });
    if (['rock', 'hard_rock', 'metal'].includes(styleKey) && n) hits.push([steps[n - 1], KICK, velocity(110, intensity, rng)]);
  }
  return hits;
}

// Human feel limits, used by clean_settings; the feel itself is a later stage.
export const FEEL_LIMIT = (MAX_BARS + 1) * 32 * 4 * PPQ;
export const FEEL_TEMPOS = 10000;
export function cleanFeelTempos(raw) {
  if (!Array.isArray(raw) || !(raw.length > 0 && raw.length <= FEEL_TEMPOS)) return null;
  const tempos = [];
  for (const entry of raw) {
    if (!Array.isArray(entry) || entry.length !== 2) return null;
    const [at, bpm] = entry;
    if (!Number.isInteger(at) || Math.abs(at) >= FEEL_LIMIT) return null;
    if (typeof bpm !== 'number' || !(bpm >= 20 && bpm <= 400)) return null;
    if (tempos.length && at <= tempos[tempos.length - 1][0]) return null;
    tempos.push([at, bpm]);
  }
  return tempos;
}
