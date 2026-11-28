// The one function: perform(settings, start, end, timeline, chords, ...)
// gives the notes a rhythm player plays (players.py, perform and _humanize).
// The drummer is in drums.js; the bass, keys, synth and guitar in melodic.js.

import { PyRandom, pyRound, pyMod } from './pyrandom.js';
import { blake2b } from './seed.js';
import * as C from './core.js';
import * as pp from './pieces.js';
import * as pv from './variations.js';
import { performDrums } from './drums.js';
import { spans as chordSpansOf, changesOnTheGrid } from './chords.js';
import { performMelodic, chordAfterTheRegion, carriedIntoRegion, oneAtATime } from './melodic.js';

const { PPQ, STEP } = C;
const { SNARE, SNARE2, CLAP, RIM, HAT, OPEN_HAT, PEDAL, KICK, RIDE, RIDE_BELL } = pv;
const RIDE2 = pp.RIDE2;

export const DRIFT_MS = 4.0;
export const GRACE_TICKS = Math.floor(STEP * 45 / 100); // rules 8: the same drum struck again this soon is a flam's grace note and its stroke
export const CHORD_TICKS = 100;
const SNARES = [SNARE, SNARE2, CLAP, RIM];
const RIDES = [RIDE, RIDE_BELL, RIDE2];
// A feel: jitter in ms, pocket {sounds: [least, most]}, roll in ms. Each
// pocket entry keeps the Python tuple's text form, which decides the order of
// the random draws (sorted by str(item) in Python).
const pk = (sounds, span) => ({ sounds, span, text: `(${intTuple(sounds)}, ${floatTuple(span)})` });
function intTuple(items) { return `(${items.join(', ')}${items.length === 1 ? ',' : ''})`; }
function floatTuple(items) { return `(${items.map((x) => (Number.isInteger(x) ? `${x}.0` : String(x))).join(', ')}${items.length === 1 ? ',' : ''})`; }
export const HUMAN_FEEL = {
  'anvil/rock': { jitter: 4.0, pocket: [pk(SNARES, [3.0, 9.0]), pk([HAT, OPEN_HAT, ...RIDES], [-2.0, 1.0])] },
  'anvil/hard_rock': { jitter: 3.5, pocket: [pk(SNARES, [2.0, 7.0]), pk([HAT, OPEN_HAT, ...RIDES], [-2.0, 1.0])] },
  'anvil/metal': { jitter: 2.5, pocket: [pk(SNARES, [0.0, 3.0])] },
  'anvil/pop': { jitter: 3.5, pocket: [pk(SNARES, [2.0, 8.0]), pk([HAT, OPEN_HAT, ...RIDES], [-2.0, 1.0])] },
  'anvil/funk': { jitter: 3.0, pocket: [pk(SNARES, [0.0, 4.0]), pk([HAT, OPEN_HAT], [-1.5, 1.5])] },
  'anvil/jazz': { jitter: 5.0, pocket: [pk(RIDES, [-4.0, 0.0]), pk([...SNARES, KICK], [0.0, 6.0])] },
  'anvil/hand_percussion': { jitter: 4.5, pocket: [] },
  'anvil/shakers': { jitter: 4.0, pocket: [] },
  bellows: { jitter: 4.0, pocket: [pk(['all'], [0.0, 5.0])] },
  ember: { jitter: 4.0, pocket: [pk(['all'], [-2.0, 3.0])], roll: 6.0 },
  hammer: { jitter: 3.5, pocket: [pk(['all'], [-1.0, 3.0])] },
};
// A one-item pocket key is the string itself in Python ("all"), not a tuple.
for (const feel of Object.values(HUMAN_FEEL)) for (const p of feel.pocket) if (p.sounds.length === 1 && p.sounds[0] === 'all') p.text = `('all', ${floatTuple(p.span)})`;

export function humanFeel(settings) { return HUMAN_FEEL[`${settings.player}/${settings.style}`] || HUMAN_FEEL[settings.player] || null; }
export function feelOrigin(settings, start) { const f = settings.feel_from; return f ? [f[0], f[1]] : [start, 0]; }
export function feelTempos(settings) { const f = settings.feel_from; return f && f.length > 2 ? f[2] : null; }

export function cleanSettings(raw) { return C.cleanSettings(raw, pp.cleanPieces); }

export function humanize(notes, settings, timeline, start, end) {
  const feel = humanFeel(settings);
  if (!feel || !notes.length) return notes;
  const base = C.seed(settings, 'human');
  const [anchor, into] = feelOrigin(settings, start);
  const shift = anchor + into - start;
  const frozen = feelTempos(settings);
  const frozenAt = frozen ? frozen.map((f) => f[0]) : null;
  const choose = new PyRandom(base);
  const pocket = [...feel.pocket].sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0)).map((p) => ({ sounds: p.sounds, value: choose.uniform(p.span[0], p.span[1]) }));
  const walk = [0.0];
  const steps = new PyRandom(base + 1n);
  const driftAt = (beat) => { while (walk.length <= beat) walk.push(Math.max(-DRIFT_MS, Math.min(DRIFT_MS, walk[walk.length - 1] * 0.9 + steps.gauss(0.0, 0.8)))); return walk[beat]; };
  const enc = new TextEncoder();
  const prefix = base.toString();
  const own = (...place) => {
    const text = `(${place.join(', ')}${place.length === 1 ? ',' : ''})`;
    const d = blake2b(enc.encode(prefix + text), 16);
    let a = 0; for (let i = 0; i < 6; i++) a = a * 256 + d[i];
    let b = 0; for (let i = 6; i < 12; i++) b = b * 256 + d[i];
    let c = 0; for (let i = 12; i < 16; i++) c = c * 256 + d[i];
    const u1 = (a + 1) / (2 ** 48 + 1), u2 = b / 2 ** 48;
    return [Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2), c / 2 ** 32];
  };
  const ticksOf = (ms, tick) => {
    if (frozen) { let k = 0; for (let i = 0; i < frozenAt.length; i++) if (frozenAt[i] <= tick - anchor) k = i; return ms / 1000.0 * frozen[Math.max(0, k)][1] / 60.0 * PPQ; }
    return ms / 1000.0 * timeline.tempoAtTick(tick) / 60.0 * PPQ;
  };
  const limit = 2.5 * feel.jitter;
  const drums = settings.player === 'anvil';
  // rules 8: a flam's grace note moves with its stroke, so the flam stays as wide as it is played (each moved by its
  // own few milliseconds, a flam could close up to nothing or open to twice its width). A grace note: the same sound
  // struck again within GRACE_TICKS.
  const strokes = new Map();
  if (drums && C.rules8(settings)) {
    const last = new Map();
    for (const note of [...notes].sort((a, b) => b.tick - a.tick || b.pitch - a.pitch)) {
      const later = last.get(note.pitch);
      if (later !== undefined && later - note.tick > 0 && later - note.tick <= GRACE_TICKS) strokes.set(`${note.tick}|${note.pitch}`, later);
      last.set(note.pitch, note.tick);
    }
  }
  const groups = [];
  for (const note of [...notes].sort((a, b) => a.tick - b.tick || a.pitch - b.pitch)) {
    if (!drums && groups.length && note.tick - groups[groups.length - 1][0] <= CHORD_TICKS) groups[groups.length - 1][1].push(note);
    else groups.push([note.tick, [note]]);
  }
  let out = [];
  for (const [tick, together] of groups) {
    // (rules 8: a flam's grace note takes every number of its stroke's, its drift too; any other note its own)
    const at = strokes.size ? (strokes.get(`${tick}|${together[0].pitch}`) ?? tick) : tick;
    const drift = driftAt(Math.floor(Math.max(0, at - start + into) / PPQ));
    const shared = own(tick + shift)[0] * feel.jitter;
    let rolled = 0.0;
    together.forEach((note, k) => {
      let ms;
      if (drums) {
        ms = own(at + shift, note.pitch)[0] * feel.jitter;
        const late = pocket.find((p) => p.sounds.includes(note.pitch));
        ms += late ? late.value : 0.0;
      } else {
        if (k) rolled += own(tick + shift, note.pitch)[1] * (feel.roll || 0.0);
        const all = pocket.find((p) => p.sounds[0] === 'all');
        ms = shared + (all ? all.value : 0.0) + rolled;
      }
      ms = Math.max(-limit, Math.min(limit + 10.0, ms + drift));
      const moved = pyRound(note.tick + ticksOf(ms, Math.max(0, at + shift)));
      out.push({ tick: Math.max(start, Math.min(end - 1, moved)), length: note.length, pitch: note.pitch, velocity: note.velocity });
    });
  }
  if (drums) {
    const grid = [...notes].sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
    out = chokesAfterTheirHats(grid, eachSoundInOrder(grid, out, start, end));
  }
  return out.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
}

function eachSoundInOrder(grid, moved, start, end) {
  const voices = new Map();
  grid.forEach((note, i) => { const v = note.pitch === OPEN_HAT ? HAT : note.pitch; if (!voices.has(v)) voices.set(v, []); voices.get(v).push(i); });
  const ticks = moved.map((n) => n.tick);
  for (const places of voices.values()) {
    const apart = places.map((p, k) => k > 0 && !(grid[p].tick === grid[places[k - 1]].tick && grid[p].pitch === grid[places[k - 1]].pitch));
    for (let k = 1; k < places.length; k++) if (apart[k] && ticks[places[k]] <= ticks[places[k - 1]]) ticks[places[k]] = ticks[places[k - 1]] + 1;
    for (let k = places.length - 1; k >= 0; k--) {
      if (ticks[places[k]] > end - 1) ticks[places[k]] = end - 1;
      if (k + 1 < places.length && apart[k + 1] && ticks[places[k]] >= ticks[places[k + 1]]) ticks[places[k]] = Math.max(start, ticks[places[k + 1]] - 1);
    }
  }
  return moved.map((n, i) => (n.tick === ticks[i] ? n : { tick: ticks[i], length: n.length, pitch: n.pitch, velocity: n.velocity }));
}
function chokesAfterTheirHats(grid, moved) {
  let lastOpen = null;
  const out = [];
  grid.forEach((before, i) => {
    let after = moved[i];
    if (before.pitch === OPEN_HAT) lastOpen = after.tick;
    else if (before.pitch === PEDAL && before.velocity === 1 && lastOpen !== null && after.tick <= lastOpen) after = { tick: lastOpen + 1, length: after.length, pitch: after.pitch, velocity: after.velocity };
    out.push(after);
  });
  return out;
}

export const CARRIED_AT_LEAST = STEP / 2;
function startingPartway(bars, start) {
  const first = Math.ceil((start - bars[0].start) / STEP);
  bars[0].crash_step = first < bars[0].steps ? first : null;
  if (bars[0].crash_step === null && bars.length > 1) bars[1].crash_step = 0;
  for (const bar of bars) bar.pattern_index = bar.index - 1;
}
export function wholeBars(timeline, start, end) {
  const bars = C.bars(timeline, start, end);
  if (bars.length > 1 && bars[0].start < start) return bars.slice(1);
  return bars;
}

// The notes a rhythm player plays in [start, end). Same inputs, same notes.
export function perform(settingsIn, start, end, timeline, chordChanges, followHits = null, sectionStarts = [], forSteps = false, nextIntensity = null, humanizeIt = false, kitLevels = null, leadInto = null) {
  const settings = cleanSettings(settingsIn) || C.newSettings('anvil');
  const bars = C.bars(timeline, start, end);
  const cut = C.rules3(settings) && bars.length && bars[0].start < start;
  if (cut) startingPartway(bars, start);
  const melodic = settings.player !== 'anvil';
  if (melodic && !pp.pieceSettings(settings, 'part').chords) chordChanges = []; // the part plays the key's own chord, not the chord track
  let chordSpans = chordSpansOf(chordChanges, start, end, timeline);
  if (melodic && C.rules4(settings)) {
    // rules 4: a chord change off the sixteenth grid is played from the next sixteenth, and the last bar
    // leads into the chord after the region (the drummer is not changed)
    if (cut) chordSpans = chordSpansOf(chordChanges, bars[0].start, end, timeline); // (the first bar's notes before the start are worked out from the chord playing there)
    chordSpans = chordAfterTheRegion(changesOnTheGrid(chordSpans, bars), chordChanges, end, leadInto === null ? end : leadInto, timeline);
  }
  const follow = settings.follow === 'track' && followHits !== null;
  const rngFor = (index) => new PyRandom(C.seed(settings, index));
  let hitsIn = (followHits || []).filter((h) => start <= h.tick && h.tick < end);
  if (C.rules6(settings)) hitsIn = C.hitsTogether(hitsIn);
  let [notes, fillBars, accentCount, matched] = melodic
    ? performMelodic(settings, bars, chordSpans, hitsIn, follow, rngFor, forSteps)
    : performDrums(settings, bars, chordSpans, hitsIn, follow, rngFor, sectionStarts, forSteps, nextIntensity, kitLevels);
  if (cut && melodic) notes = carriedIntoRegion(notes, start);
  notes = notes.filter((n) => start <= n.tick && n.tick < end);
  if (humanizeIt && !forSteps && C.newRules(settings)) notes = humanize(notes, settings, timeline, start, end);
  // rules 3: nothing rings past the region's end, after the human feel too
  if (C.rules3(settings) && melodic) notes = oneAtATime(notes, settings.player, end);
  return { notes, fill_bars: fillBars, accents: accentCount, matched, hits: hitsIn.length };
}
