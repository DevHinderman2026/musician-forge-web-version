// The melodic rhythm players: Bellows (bass), Ember (keys), Spark (synth) and
// Hammer (guitar). A line-by-line port of players.py's melodic half (the
// chords-to-notes helpers, _style_rhythm, _pitches and _perform_melodic), so
// the same settings give the same notes as on Windows, note for note
// (tools/players-check checks it).
//
// An event is [step, length in steps, accent, role] (a hand-made step adds
// its own loudness); a note is { tick, length, pitch, velocity }.

import { PyRandom, pyRound, pyMod } from './pyrandom.js';
import * as C from './core.js';
import * as pp from './pieces.js';
import * as pv from './variations.js';
import * as Ch from './chords.js';

const { STEP } = C;
const note = (tick, length, pitch, velocity) => ({ tick, length, pitch, velocity });

// ---- pitches: chords to notes ------------------------------------------------------
// The lowest note with pitch class pc at or above low (wrapping down if it passes high).
export function inRange(pc, low, high) {
  let n = low + pyMod(pc - low, 12);
  while (n > high) n -= 12;
  return n;
}
// The chord playing at a tick (the last span's when the tick is in none), and the next chord to start after it.
export function chordAt(spans, tick) {
  for (const [start, end, change] of spans) if (start <= tick && tick < end) return change;
  return spans.length ? spans[spans.length - 1][2] : Ch.change(0, 0);
}
export function nextChord(spans, tick) {
  for (const [start, , change] of spans) if (start > tick) return change;
  return null;
}
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
// The place of the first number greater than x in a sorted list (Python's bisect_right).
function firstAfter(sorted, x) { let lo = 0, hi = sorted.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] <= x) lo = mid + 1; else hi = mid; } return lo; }
const sortedNumbers = (list) => [...list].sort((a, b) => a - b);

// Chord tones from low to high, as a hand would play them: the inversion nearest the previous voicing
// (now and then the next nearest, which is what makes a reforged part voice its chords differently).
function voicing(change, low, high, extensions, previous = null, rng = null) {
  const intervals = [...Ch.intervals(change)];
  if (extensions >= 0.6 && intervals.length === 3 && (change.quality === 'major' || change.quality === 'minor')) intervals.push(14);
  if (extensions >= 0.8 && change.quality === 'major' && !intervals.includes(11)) intervals.push([0, 5].includes(change.root % 12) ? 11 : 10);
  const candidates = [];
  for (let base = low; base < low + 12; base++) {
    if (base % 12 !== change.root % 12) continue;
    for (let inversion = 0; inversion < intervals.length; inversion++) {
      const notes = sortedNumbers(intervals.map((iv, k) => base + iv + (k < inversion ? 12 : 0))).filter((n) => n <= high);
      if (notes.length >= Math.min(3, intervals.length)) candidates.push(notes);
    }
  }
  if (!candidates.length) {
    const root = inRange(change.root, low, high);
    return intervals.map((iv) => root + iv).filter((n) => n <= high + 12);
  }
  const centre = previous && previous.length ? mean(previous) : (low + high) / 2.0;
  const ranked = candidates.map((v, i) => [Math.abs(mean(v) - centre), i, v]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
  if (rng !== null && ranked.length > 1 && rng.random() < 0.3) return ranked[1];
  return ranked[0];
}
// Rules 3: the chord's intervals with the ninth and seventh Complexity adds, only where they are notes of the key.
function addedTones(change, extensions, keyNotes) {
  const intervals = [...Ch.intervals(change)];
  const inKey = (interval) => !keyNotes || !keyNotes.size || keyNotes.has((change.root + interval) % 12);
  if (extensions >= 0.6 && intervals.length === 3 && (change.quality === 'major' || change.quality === 'minor') && inKey(14)) intervals.push(14);
  if (extensions >= 0.8 && change.quality === 'major') {
    for (const seventh of [11, 10]) if (inKey(seventh)) { intervals.push(seventh); break; }
  }
  return intervals;
}
// Rules 3: every inversion inside the register, voicings with every chord tone first, then the added
// ninth and seventh; among those the inversion nearest the previous voicing (now and then the next nearest).
function voicingRules3(change, low, high, extensions, previous = null, rng = null, keyNotes = null) {
  const intervals = addedTones(change, extensions, keyNotes);
  const core = new Set(Ch.intervals(change).map((iv) => (change.root + iv) % 12));
  const wanted = new Set(intervals.map((iv) => (change.root + iv) % 12));
  const candidates = [], seen = new Set();
  for (let base = low - 24; base <= high; base++) {
    if (pyMod(base, 12) !== change.root % 12) continue;
    for (let inversion = 0; inversion < intervals.length; inversion++) {
      const notes = sortedNumbers(intervals.map((iv, k) => base + iv + (k < inversion ? 12 : 0))).filter((n) => low <= n && n <= high);
      const key = notes.join(',');
      if (notes.length >= Math.min(3, intervals.length) && !seen.has(key)) { seen.add(key); candidates.push(notes); }
    }
  }
  if (!candidates.length) {
    const root = inRange(change.root, low, high);
    return sortedNumbers(intervals.map((iv) => root + iv).filter((n) => n <= high + 12));
  }
  const centre = previous && previous.length ? mean(previous) : (low + high) / 2.0;
  const missing = (v) => {
    const found = new Set(v.map((n) => n % 12));
    let a = 0, b = 0;
    for (const pc of core) if (!found.has(pc)) a++;
    for (const pc of wanted) if (!found.has(pc)) b++;
    return [a, b];
  };
  const ranked = candidates.map((v, i) => [missing(v), Math.abs(mean(v) - centre), i, v])
    .sort((x, y) => x[0][0] - y[0][0] || x[0][1] - y[0][1] || x[1] - y[1] || x[2] - y[2]);
  const best = ranked.filter((x) => x[0][0] === ranked[0][0][0] && x[0][1] === ranked[0][0][1]).map((x) => x[3]);
  if (rng !== null && best.length > 1 && rng.random() < 0.3) return best[1];
  return best[0];
}
// The chord's fifth: the perfect fifth, or the chord's own.
function fifthOf(intervals) { return intervals.includes(7) ? 7 : (intervals.length > 2 ? intervals[2] : 7); }
// Root, fifth and octave. Rules 3: the chord's own fifth.
function powerChord(change, low = 40, high = 52, rules3 = false) {
  const root = inRange(change.root, low, high);
  return [root, root + (rules3 ? fifthOf(Ch.intervals(change)) : 7), root + 12];
}
// Up to six strings: root, fifth, octave, third, fifth, root (an open-position shape).
function guitarChord(change, low = 40, rules3 = false) {
  const root = inRange(change.root, low, low + 11);
  const intervals = Ch.intervals(change);
  const third = intervals.length > 1 ? intervals[1] : 4;
  const fifth = intervals.includes(7) ? 7 : (intervals.length > 2 ? intervals[2] : 7);
  let shape = [0, fifth, 12, 12 + third, 12 + fifth, 24];
  if (rules3) {
    if (intervals.length === 2) shape = [0, fifth, 12, 12 + fifth, 24];
    else if (intervals.length > 3) shape = [0, fifth, intervals[3], 12 + third, 12 + fifth, 24];
    shape = sortedNumbers(new Set(shape));
  }
  return shape.map((i) => root + i).filter((n) => n <= 79);
}

// ---- the styles' own rhythms -------------------------------------------------------
export const PICK_ORDERS = [[0, 2, 3, 4, 3, 2, 1, 2], [0, 3, 2, 4, 1, 3, 2, 4], [0, 1, 2, 3, 4, 3, 2, 1], [0, 2, 4, 3, 1, 2, 3, 4]];

// [[step, length in steps, accent 0 to 1, role]] for one bar. Complexity alone decides how many notes
// there are; intensity only how hard they are played.
export function styleRhythm(player, style, bar, settings, rng) {
  const steps = bar.steps, half = bar.half, place = bar.map;
  const onBeat = (s) => bar.beats.has(s);
  const c = settings.complexity / 100.0;
  const events = [];
  if (player === 'bellows') {
    if (style === 'roots') {
      events.push([0, c < 0.35 ? steps : half, 1.0, 'root']);
      if (c >= 0.35) events.push([half, steps - half, 0.85, rng.random() < c ? 'fifth' : 'root']);
    } else if (style === 'eighths') {
      for (let s = 0; s < steps; s += 2) {
        let role = 'root';
        if (place[s] % 4 === 2 && rng.random() < 0.6 * c) role = 'octave';
        if (s === steps - 2 && rng.random() < c) role = 'approach';
        events.push([s, 2, onBeat(s) ? 1.0 : 0.8, role]);
      }
    } else if (style === 'funk') {
      const pattern = [1, 0, 0, 0.5, 0, 0, 0.6, 0.4, 0, 0.3, 0.8, 0, 0, 0.5, 0, 0.4];
      for (let s = 0; s < steps; s++) {
        const p = pattern[place[s]] < 1 ? pattern[place[s]] * (0.6 + 0.8 * c) : 1.0;
        if (rng.random() < p) {
          const role = s ? rng.choice(['root', 'root', 'octave', 'fifth']) : 'root';
          events.push([s, s % 2 ? 1 : 2, onBeat(s) ? 1.0 : 0.7, role]);
        } else if (rng.random() < 0.15 * c) events.push([s, 1, 0.3, 'ghost']);
      }
    } else if (style === 'walking') {
      for (const [b, length] of bar.pulses) { // one note a beat: three in 3/4, two in 6/8
        const role = b === 0 ? 'root' : (b + length >= steps ? 'approach' : 'walk');
        events.push([b, length, b === 0 ? 0.9 : 0.75, role]);
        if (rng.random() < 0.15 * c && b + length < steps) events.push([b + length - 1, 1, 0.5, 'approach']);
      }
    } else if (style === 'dubstep') {
      events.push([0, half, 1.0, 'root']);
      if (rng.random() < 0.4 + 0.5 * c) {
        const at = half + (rng.random() < c ? 2 : 0);
        events.push([at, Math.max(1, steps - half - 2), 0.9, rng.choice(['root', 'low', 'fifth'])]);
      }
      if (c > 0.7) for (let s = half; s < steps; s++) if (rng.random() < 0.25 * c) events.push([s, 1, 0.8, 'root']);
    } else if (style === 'house') {
      for (const [b, length] of bar.pulses) { // the offbeat of every beat
        const s = length >= 4 ? b + Math.max(2, Math.floor(length / 4) * 2) : b + Math.floor(length / 2);
        if (s < steps) events.push([s, 1, 0.9, rng.random() < 0.4 * c ? 'octave' : 'root']);
      }
      if (rng.random() < 0.5 * c) events.push([steps - 1, 1, 0.7, 'approach']);
    } else if (style === 'trap') {
      let spots = [0];
      for (let s = 1; s < steps; s++) if ([3, 6, 7, 10, 11, 14].includes(place[s]) && rng.random() < 0.25 + 0.35 * c) spots.push(s);
      spots = sortedNumbers(new Set(spots));
      spots.forEach((s, k) => {
        const end = k + 1 < spots.length ? spots[k + 1] : steps;
        events.push([s, end - s, s === 0 ? 1.0 : 0.85, s ? rng.choice(['root', 'root', 'octave', 'fifth']) : 'root']);
      });
    } else if (style === 'metal') {
      const figures = { gallop: [[0, 2], [2, 1], [3, 1]], reverse: [[0, 1], [1, 1], [2, 2]], sixteenths: [[0, 1], [1, 1], [2, 1], [3, 1]], eighths: [[0, 2], [2, 2]] };
      const weights = ['gallop', 'gallop', 'reverse', ...(c > 0.6 ? ['sixteenths', 'sixteenths'] : ['eighths'])];
      for (const [b, size] of bar.pulses) {
        let figure;
        if (size === 4) figure = figures[rng.choice(weights)];
        else { figure = []; for (let o = 0; o < size; o += 2) figure.push([o, Math.min(2, size - o)]); } // a dotted beat: three eighths
        for (const [offset, length] of figure) {
          if (b + offset < steps) events.push([b + offset, length, offset === 0 ? 1.0 : 0.75, offset && rng.random() < 0.1 * c ? 'octave' : 'low']);
        }
      }
    }
  } else if (player === 'ember') {
    if (style === 'block') {
      events.push([0, c >= 0.35 ? half : steps, 1.0, 'chord']);
      if (c >= 0.35) {
        const second = half - (rng.random() < 0.35 * c ? 2 : 0); // sometimes pushed early
        events.push([second, steps - second, 0.85, 'chord']);
      }
      events.push([0, c < 0.35 ? steps : half, 0.9, 'left']);
      if (rng.random() < 0.3 * c) events.push([steps - 2, 2, 0.7, 'chord']);
    } else if (style === 'pulse') {
      const skip = c > 0.2 ? rng.choice([null, 6, 10, 14]) : null;
      for (let s = 0; s < steps; s += 2) {
        if (place[s] === skip) continue;
        events.push([s, 2, onBeat(s) ? 1.0 : (rng.random() < 0.3 ? 0.85 : 0.72), 'chord']);
      }
      if (c > 0.5) events.push([0, half, 0.8, 'left']);
    } else if (style === 'arpeggio') {
      const rate = c > 0.6 ? 1 : 2;
      const shape = rng.choice(['up', 'updown', 'skip', 'wave']);
      for (let k = 0, s = 0; s < steps; s += rate, k++) events.push([s, rate * 2, onBeat(s) ? 1.0 : 0.7, `${shape}:${k}`]);
      events.push([0, steps, 0.8, 'left']);
    } else if (style === 'comping') {
      let spots = [];
      for (let s = 0; s < steps; s++) if ([0, 3, 6, 8, 10, 14].includes(place[s]) && rng.random() < (s ? 0.35 + 0.5 * c : 0.6)) spots.push(s);
      if (!spots.length && C.rules9(settings)) {
        // rules 9 (Windows 0.9.13): no bar is left empty. At Complexity 0 one bar in twenty had no chord at all (each
        // place is a chance), so the keys dropped out for a whole bar, a chord change with it; now such a bar gets
        // one chord, on one of the style's own places
        const own = [];
        for (let s = 0; s < steps; s++) if ([0, 3, 6, 8, 10, 14].includes(place[s])) own.push(s);
        spots = [rng.choice(own.length ? own : [0])];
      }
      for (const s of spots) events.push([s, rng.choice([1, 2, 3]), 0.8, 'shell']);
    } else if (style === 'stabs') {
      for (let s = 0; s < steps; s++) {
        if (place[s] % 4 === 2 || (place[s] % 4 === 3 && rng.random() < 0.3 * c)) {
          if (rng.random() < 0.7 + 0.3 * c) events.push([s, 1, 0.9, 'chord']);
        }
      }
      if (!events.length && C.rules9(settings)) {
        // rules 9: no bar is left empty here either (one bar in eighty was, at Complexity 0): one stab, on one of
        // the offbeats
        const offbeats = [];
        for (let s = 0; s < steps; s++) if (place[s] % 4 === 2) offbeats.push(s);
        events.push([rng.choice(offbeats.length ? offbeats : [0]), 1, 0.9, 'chord']);
      }
    }
  } else if (player === 'spark') {
    if (style === 'pad') events.push([0, steps, 0.8, 'chord']);
    else if (style === 'arp_up' || style === 'arp_updown') {
      const rate = c >= 0.4 ? 1 : 2;
      const shape = style === 'arp_up' ? rng.choice(['up', 'up', 'skip', 'up3']) : rng.choice(['updown', 'updown', 'wave']);
      const start = rng.randrange(3);
      for (let k = 0, s = 0; s < steps; s += rate, k++) events.push([s, rate, onBeat(s) ? 1.0 : 0.75, `${shape}:${k + start}`]);
    } else if (style === 'pluck') {
      const pattern = [1, 0, 0.7, 1, 0, 0.7, 1, 0, 1, 0, 0.7, 1, 0, 0.7, 1, 0.5];
      for (let s = 0; s < steps; s++) {
        if (rng.random() < pattern[place[s]] * (0.6 + 0.6 * c)) events.push([s, 1, onBeat(s) ? 1.0 : 0.75, `pluck:${rng.randrange(8)}`]);
      }
    } else if (style === 'gate') {
      const gate = [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 1, 0];
      for (let s = 0; s < steps; s++) if (gate[place[s]] || rng.random() < 0.2 * c) events.push([s, 1, onBeat(s) ? 1.0 : 0.7, 'chord']);
    } else if (style === 'stabs') {
      for (let s = 0; s < steps; s++) {
        if (![0, 3, 6, 10, 11, 14].includes(place[s])) continue;
        if (s === 0 || rng.random() < 0.4 + 0.4 * c) events.push([s, s % 2 ? 1 : 2, 1.0, 'chord']);
      }
    }
  } else if (player === 'hammer') {
    if (style === 'chugs') {
      const rate = c >= 0.35 ? 1 : 2;
      for (let s = 0; s < steps; s += rate) {
        if (!onBeat(s) && rng.random() < 0.2 * c) continue; // a rest makes the riff
        events.push([s, rate, onBeat(s) ? 1.0 : 0.7, 'power']);
      }
    } else if (style === 'gallop') {
      const figures = [[[0, 2], [2, 1], [3, 1]], [[0, 2], [2, 1], [3, 1]], [[0, 1], [1, 1], [2, 2]], [[0, 2], [2, 2]]];
      for (const [b, size] of bar.pulses) {
        let figure = (b && rng.random() < 0.3 + 0.5 * c) ? rng.choice(figures) : figures[0];
        if (size !== 4) figure = [[0, 2], [2, 1], [3, 1], [4, 2]].slice(0, size < 6 ? 3 : 4); // a dotted beat: an eighth, two sixteenths and an eighth
        for (const [offset, length] of figure) {
          if (b + offset < steps) events.push([b + offset, length, offset === 0 ? 1.0 : 0.8, offset && rng.random() < 0.08 * c ? 'power_up' : 'power']);
        }
      }
    } else if (style === 'hard_rock') {
      const rings = [];
      for (let s = 0; s < steps; s += 2) {
        if (rings.includes(s) && C.rules3(settings)) continue; // rules 3: a ringing chord is not struck again an eighth later
        const ring = s === 0 || s === half;
        if (ring) rings.push(s + 2);
        events.push([s, ring ? 4 : 2, ring ? 1.0 : 0.75, 'power']);
      }
      if (rng.random() < c) events.push([steps - 1, 1, 0.8, 'power_up']);
    } else if (style === 'palm_eighths') {
      for (let s = 0; s < steps; s += 2) events.push([s, 1, onBeat(s) ? 0.95 : 0.75, 'power']);
    } else if (style === 'strum') {
      const pattern = { 0: 'down', 4: 'down', 6: 'up', 10: 'up', 12: 'down', 14: 'up' };
      for (let s = 0; s < steps; s++) {
        if (!(place[s] in pattern)) continue;
        const direction = pattern[place[s]];
        if (s === 0 || rng.random() < 0.6 + 0.4 * c) events.push([s, direction === 'up' ? 2 : 4, direction === 'down' ? 1.0 : 0.7, `strum_${direction}`]);
      }
    } else if (style === 'arpeggio') {
      const order = rng.randrange(PICK_ORDERS.length);
      for (let k = 0, s = 0; s < steps; s += 2, k++) events.push([s, 4, onBeat(s) ? 0.9 : 0.7, `pick:${k}:${order}`]);
    }
  }
  return events;
}

// The k-th note of an arpeggio shape over tones (low to high).
function arpNote(shape, k, tones) {
  const n = tones.length;
  if (shape === 'up' || shape === 'arp' || shape === 'pluck') return tones[k % n];
  if (shape === 'up3') return tones[(k * 2) % n];
  if (shape === 'skip') { const order = [0, 2, 1, 3, 2, 4, 3, 5]; return tones[order[k % order.length] % n]; }
  if (shape === 'wave') { const order = [0, 1, 2, 1, 2, 3, 2, 1]; return tones[order[k % order.length] % n]; }
  if (shape === 'alberti') { const order = [0, 2, 1, 2]; return tones[order[k % order.length] % n]; } // low, high, middle, high
  const cycle = [...tones, ...tones.slice(1, -1).reverse()]; // up and down
  return cycle[k % cycle.length];
}

export const PART_REGISTERS = { ember: [55, 76], spark: [60, 79], hammer: [40, 52] };
// Rules 3: the notes each instrument can play (the part's Octave setting folds back inside them).
export const INSTRUMENT_RANGE = { bellows: [23, 79], hammer: [35, 88], ember: [21, 108], spark: [21, 108] };

function fold(n, low, high) {
  while (n < low) n += 12;
  while (n > high) n -= 12;
  return n;
}
// Rules 4: the note of a bass fill run `left` notes before the coming root: the last a half step from
// it, each before that the next note of the key further away, so the run walks one way into the root.
function bassRun(target, left, up, keyNotes) {
  const any = !keyNotes || !keyNotes.size;
  const step = up ? -1 : 1;
  let n = target + step;
  for (let k = 0; k < left - 1; k++) {
    n += step;
    while (!any && !keyNotes.has(pyMod(n, 12))) n += step;
  }
  return n;
}
// The root, third, fifth or octave of a chord, from its root at or above low.
function chordTone(change, sound, low) {
  const intervals = Ch.intervals(change);
  const root = inRange(change.root, low, low + 11);
  const offset = { root: 0, third: intervals.length > 1 ? intervals[1] : 4, fifth: fifthOf(intervals), octave: 12 }[sound];
  return root + offset;
}
// Rules 3: jazz comping's shell voicings for each chord quality: [the notes above the root, the colour
// note Complexity adds above 60 or null]. "7?" is the major seventh where the key has it, else the flat
// seventh, else the sixth; "b7?" the flat seventh where the key has it, else the sixth; "9?" the ninth
// where the key has it.
const SHELLS = {
  major: [[4, '7?'], '9?'], minor: [[3, 'b7?'], '9?'], 7: [[4, 10], '9?'], maj7: [[4, 11], '9?'], m7: [[3, 10], '9?'], sus2: [[2, 7], 'b7?'], sus4: [[5, 10], '9?'],
  dim: [[3, 6], 'b7?'], m7b5: [[3, 6, 10], null], dim7: [[3, 6, 9], null], aug: [[4, 8], null], 6: [[4, 9], '9?'], m6: [[3, 9], '9?'], add9: [[4, 14], 7], 5: [[7, 12], null],
  mmaj7: [[3, 11], '9?'], 'maj7#5': [[4, 8, 11], null],
};
function shell(change, complexity, keyNotes) {
  const root = inRange(change.root, 48, 59);
  const inKey = (interval) => !keyNotes || !keyNotes.size || keyNotes.has((change.root + interval) % 12);
  const intervalOf = (choice) => {
    if (choice === '7?') { for (const iv of [11, 10]) if (inKey(iv)) return iv; return 9; }
    if (choice === 'b7?') return inKey(10) ? 10 : 9;
    if (choice === '9?') return inKey(14) ? 14 : null;
    return choice;
  };
  const [tones, colourChoice] = SHELLS[change.quality] || SHELLS.major;
  const notes = tones.map((t) => root + intervalOf(t));
  const colour = colourChoice !== null ? intervalOf(colourChoice) : null;
  if (complexity > 0.6 && colour !== null && !tones.includes(colour)) notes.push(root + colour);
  return sortedNumbers(new Set(notes));
}
const bassRegister = (settings) => (settings.style === 'dubstep' || settings.style === 'trap' ? [24, 40] : [28, 43]);

// The notes for a hand-made step of a part (pieces.js, PART_SOUNDS).
function stepPitches(player, sound, change, state, rng, settings) {
  if (player === 'bellows') {
    if (sound === 'fifth') {
      const [low, high] = bassRegister(settings);
      return [inRange((change.root + fifthOf(Ch.intervals(change))) % 12, low, high + 5)];
    }
    return pitches(player, sound, change, null, state, rng, settings);
  }
  if (sound === 'chord') return pitches(player, 'chord', change, null, state, rng, settings);
  if (sound === 'power') return powerChord(change, 40, 52, C.rules3(settings));
  if (sound === 'strum') return guitarChord(change, 40, C.rules3(settings));
  return [chordTone(change, sound, PART_REGISTERS[player][0])];
}

// The notes for one event, from the chord playing there. nextChange: the next chord change, however far
// off; ahead: the chords on the next beat (beat) and at the start of the next bar (bar), the key's notes
// (key) and more, for the variations' figures. state: the player's memory from note to note.
export function pitches(player, role, change, nextChange, state, rng, settings, ahead = null) {
  const c = settings.complexity / 100.0;
  ahead = ahead || {};
  const isNew = C.rules3(settings);
  if (role.startsWith('step:')) return stepPitches(player, role.slice(5), change, state, rng, settings);
  if (role === 'next') { change = ahead.bar || change; role = 'chord'; } // the next bar's chord, pushed in early
  if (role === 'passing') { // a passing note into the chord change a sixteenth later
    role = 'approach';
    if (isNew) nextChange = ahead.after || nextChange; // rules 3: into that chord change, not the one after it
  } else if (role === 'approach' && isNew) nextChange = ahead.beat || nextChange; // rules 3: into the chord on the next beat
  if (isNew && player === 'bellows' && ahead.change_here && (['fifth', 'third', 'walk', 'approach', 'lead'].includes(role) || role.startsWith('run:'))) role = 'root'; // a chord change starts on this note: the bass plays its root
  if (role.startsWith('run:') && player === 'bellows') {
    // rules 4: a fill run walks into the coming root
    const [low, high] = bassRegister(settings);
    const target = inRange(Ch.bassClass(ahead.bar || change), low, high);
    const left = parseInt(role.slice(4), 10);
    if (left >= (state.run_left || 0)) { // a new run: from below mostly, from above now and then
      let up = rng.random() < 0.7;
      let first = bassRun(target, left, up, ahead.key);
      if (!(low <= first && first <= high + 7)) { // the whole run inside the bass's range: from the other side
        const other = bassRun(target, left, !up, ahead.key);
        if (low <= other && other <= high + 7) { up = !up; first = other; }
      }
      state.run_up = up;
      state.run_shift = fold(first, low, high + 7) - first; // (failing both, the run an octave over)
    }
    state.run_left = left;
    const n = bassRun(target, left, state.run_up, ahead.key) + (state.run_shift || 0);
    return [fold(n, low, high + 7)];
  }
  if (role === 'lead') { // a half step from the note on the next beat, leading into it
    const targetChord = ahead.beat || change;
    if (player === 'bellows') {
      const [low, high] = bassRegister(settings);
      let target = inRange(Ch.bassClass(targetChord), low, high); // a root (or the next bar's first note)
      if (ahead.role === 'walk') { // the walking note that follows: chosen now, and played there
        const previous = state.bass ?? target;
        let options = Ch.intervals(targetChord).map((iv) => inRange((targetChord.root + iv) % 12, low, high + 7));
        options = options.concat(options.map((o) => o + 12).filter((o) => o <= high + 7));
        options = options.filter((o) => o !== previous);
        if (!options.length) options = [target];
        target = options.reduce((best, n) => (Math.abs(n - previous) < Math.abs(best - previous) ? n : best));
        state.walk_target = target;
      }
      const n = target + rng.choice([-1, 1]);
      return [isNew && n < low ? target + 1 : n]; // rules 3: never below the bass's lowest
    }
    const [low, high] = PART_REGISTERS[player];
    return [inRange(targetChord.root, low, high) + rng.choice([-1, 1])];
  }
  if (role === 'approach' && player !== 'bellows') {
    const [low, high] = PART_REGISTERS[player];
    return [inRange((nextChange || change).root, low, high) + rng.choice([-1, 1])];
  }
  if (player === 'bellows') {
    const [low, high] = bassRegister(settings);
    const root = inRange(Ch.bassClass(change), low, high);
    const walkTarget = state.walk_target ?? null; // set by an approach note just before (the figures)
    delete state.walk_target;
    if (role === 'low') {
      if (isNew) return [inRange(Ch.bassClass(change), low, low + 11)]; // rules 3: the style's lowest octave, the slash bass too
      return [inRange(change.root, 28, 39)];
    }
    if (role === 'octave') return [root + 12 <= high + 12 ? root + 12 : root];
    if (role === 'fifth') {
      const intervals = Ch.intervals(change);
      const fifth = isNew ? fifthOf(intervals) : (intervals.includes(7) ? 7 : intervals[intervals.length - 1]);
      return [inRange((change.root + fifth) % 12, low, high + 5)];
    }
    if (role === 'third') {
      const intervals = Ch.intervals(change);
      return [inRange((change.root + (intervals.length > 1 ? intervals[1] : 4)) % 12, low, high + 5)];
    }
    if (role === 'approach' && nextChange !== null && nextChange !== undefined) {
      const target = inRange(Ch.bassClass(nextChange), low, high);
      const n = target + rng.choice([-1, 1, -2]);
      return [isNew && n < low ? target + 1 : n]; // rules 3: a step above, not below the bass
    }
    if (role === 'walk') {
      if (walkTarget !== null) { state.bass = walkTarget; return [walkTarget]; }
      const tones = Ch.intervals(change).map((iv) => (change.root + iv) % 12);
      const previous = state.bass ?? root;
      let options = tones.map((pc) => inRange(pc, low, high + 7));
      options = options.concat(options.map((o) => o + 12).filter((o) => o <= high + 7));
      options = options.filter((o) => o !== previous);
      if (!options.length) options = [root];
      let best = null, bestKey = Infinity;
      for (const n of options) { const key = Math.abs(n - previous) + rng.random() * 3; if (key < bestKey) { bestKey = key; best = n; } }
      state.bass = best;
      return [best];
    }
    if (role === 'ghost') return [root];
    state.bass = root;
    return [root];
  }
  if (player === 'ember' || player === 'spark') {
    const [low, high] = player === 'ember' ? [55, 76] : [60, 79];
    if (role === 'left') return [inRange(Ch.bassClass(change), 36, 47)];
    let voiced;
    if (isNew) {
      // rules 3: one voicing for each chord, kept until the chord changes, with every chord tone
      const chord = `${change.root % 12}|${change.quality}|${change.bass}`;
      if (state.voiced === chord && state.voicing && state.voicing.length) voiced = state.voicing;
      else { voiced = voicingRules3(change, low, high, c, state.voicing ?? null, rng, ahead.key ?? null); state.voiced = chord; }
    } else voiced = voicing(change, low, high, c, state.voicing ?? null, rng);
    state.voicing = voiced;
    if (role === 'shell') {
      if (isNew) return shell(change, c, ahead.key ?? null);
      const intervals = Ch.intervals(change);
      const root = inRange(change.root, 48, 59);
      const third = root + (intervals.length > 1 ? intervals[1] : 4);
      const seventh = root + (['m7', '7', 'minor', 'm7b5'].includes(change.quality) ? 10 : 11);
      return [third, seventh, ...(c > 0.6 ? [seventh + 4] : [])];
    }
    if (role.includes(':')) {
      const parts = role.split(':'), shape = parts[0], k = parseInt(parts[1], 10);
      let tones = voiced.concat(voiced.map((n) => n + 12));
      if (isNew) tones = sortedNumbers(new Set(tones)); // rules 3: low to high, each note once
      return [arpNote(shape, k, tones)];
    }
    return voiced;
  }
  if (player === 'hammer') {
    if (role === 'power' || role === 'power_up') {
      const chord = powerChord(change, 40, 52, isNew);
      return role === 'power_up' ? chord.map((n) => n + 2) : chord;
    }
    if (role.startsWith('strum')) {
      const shape = guitarChord(change, 40, isNew);
      if (role.endsWith('down')) return shape;
      // an up strum, from the top string down: rules 3 the four highest strings
      return (isNew ? shape.slice(-4) : shape.slice(0, 4)).reverse();
    }
    if (role.startsWith('pick:')) {
      const shape = guitarChord(change, 40, isNew);
      const [, k, which] = role.split(':');
      const order = PICK_ORDERS[parseInt(which, 10) % PICK_ORDERS.length];
      return [shape[order[parseInt(k, 10) % order.length] % shape.length]];
    }
  }
  return [];
}

// ---- a bar's events, tidied ----------------------------------------------------------
// Rules 4: a span for the chord in effect where the region ends, when it is another chord, so the last
// bar leads into it. The span starts at the region's end, so nothing plays it.
export function chordAfterTheRegion(chordSpans, chordChanges, end, leadInto = null, timeline = null) {
  const tick = leadInto === null ? end : leadInto;
  let after = Ch.chordAt(chordChanges, tick);
  if (after === null && timeline !== null) {
    const there = Ch.spans(chordChanges, tick, tick + 1, timeline);
    after = there.length ? there[0][2] : null;
  }
  if (after === null || !chordSpans.length) return chordSpans;
  const last = chordSpans[chordSpans.length - 1][2];
  if (Ch.sameChord(after, last)) return chordSpans;
  return [...chordSpans, [end, end + STEP, after]];
}
// How many sixteenths before a chord change its passing note starts, and how long it lasts: one; two in
// a meter counted in threes (rules 7).
function leadIn(bar, threes = false) {
  const [numerator, denominator] = bar.meter || [4, 4];
  return threes && denominator === 8 && numerator % 3 === 0 ? 2 : 1;
}
// A short note into each chord change, a sixteenth before it (where nothing else starts).
function passingNotes(bar, events, chordSpans, threes = false) {
  const taken = new Set(events.map((e) => e[0]));
  const size = leadIn(bar, threes);
  const added = [];
  for (const [start] of Ch.spansFrom(chordSpans, bar.start, bar.end)) {
    if (bar.start < start && start <= bar.end && (start - bar.start) % STEP === 0) {
      const step = (start - bar.start) / STEP - size;
      let free;
      if (size === 1) free = !taken.has(step);
      else { free = true; for (const t of taken) if (step <= t && t < step + size) free = false; }
      if (step >= 0 && step < bar.steps && free) added.push([step, size, 0.7, 'passing']);
    }
  }
  return events.concat(added);
}
export const MAIN_SOUND = { bellows: 'root', ember: 'chord', spark: 'chord', hammer: 'power' };
// Rules 3: what Follow plays on each followed hit in the guitar styles that do not play power chords
const FOLLOW_SOUND = { strum: 'strum_down', arpeggio: 'pick:{}:0' };
// Rules 4: what a fill run plays, step by step, in those styles
const FILL_SOUND = { strum: ['strum_down', 'strum_up'], arpeggio: ['pick:{}:0'] };
// Rules 3: the roles struck again where the chord changes under a held note
const HELD_AGAIN = { chord: 'chord', left: 'left', shell: 'shell', power: 'power', power_up: 'power', strum_down: 'strum_down', strum_up: 'strum_down' };
const BASS_HELD = ['root', 'low', 'fifth', 'octave', 'walk', 'third'];
// Rules 7: the bass's own chord tones, which take the passing note's pitch on the last eighth before a chord change
const BASS_TONES = ['root', 'low', 'fifth', 'octave', 'third'];

// Rules 7: in a meter counted in threes, with passing notes on, where the bass's own chord tone already
// starts on the eighth before a chord change, that note becomes the passing note.
function theLastEighth(bar, events, chordSpans, handMade = new Set()) {
  if (leadIn(bar, true) !== 2) return events;
  const into = new Set();
  for (const [start] of Ch.spansFrom(chordSpans, bar.start, bar.end)) if (bar.start < start && start <= bar.end && (start - bar.start) % STEP === 0) into.add((start - bar.start) / STEP);
  const starts = events.map((e) => e[0]);
  return events.map((event) => {
    const step = event[0], length = event[1], role = event[3], change = step + 2;
    if (BASS_TONES.includes(role) && into.has(change) && !into.has(step) && !bar.beats.has(step) && !starts.some((other) => step < other && other < change) && !handMade.has(step)) {
      return [step, Math.min(length, 2), event[2], 'passing', ...event.slice(4)];
    }
    return event;
  });
}
// Rules 7: an arpeggio note of the keys or the synth, or a guitar's picked note: its pitch is worked out
// on the chord where it is played.
function picked(player, role) {
  if (player === 'hammer') return role.startsWith('pick:');
  return (player === 'ember' || player === 'spark') && role.includes(':') && !role.startsWith('step:');
}
// Rules 3: a held note or chord that the chord track changes under is cut where the chord changes and
// struck again on the new chord; the bass plays the new chord's root there. chordSpans: rules 6, the
// next bar's chord pushed in early is not cut where the chord changes to that very chord. arpeggios:
// rules 7, an arpeggio or picked note cut where the chord changes gives way to the new chord at once.
function struckAgainAtChanges(bar, events, changeTicks, player, chordSpans = null, arpeggios = false) {
  const changes = changeTicks.filter((t) => bar.start < t && t < bar.end && (t - bar.start) % STEP === 0).map((t) => (t - bar.start) / STEP).sort((a, b) => a - b);
  if (!changes.length) return events;
  let out = [];
  const again = [], pickedOnes = [];
  for (const event of events) {
    const step = event[0], length = event[1], role = event[3];
    let cuts = changes.filter((c) => step < c && c < step + length);
    if (cuts.length && role === 'next' && chordSpans !== null) {
      const coming = chordAt(chordSpans, bar.end);
      cuts = cuts.filter((c) => !Ch.sameChord(chordAt(chordSpans, bar.start + c * STEP), coming));
    }
    if (!cuts.length) { out.push(event); continue; }
    out.push([step, cuts[0] - step, ...event.slice(2)]);
    let sound = player === 'bellows' && BASS_HELD.includes(role) ? 'root' : (HELD_AGAIN[role] ?? null);
    if (role === 'next' && chordSpans !== null) sound = 'chord';
    const bounds = [...cuts, step + length];
    if (sound === null) {
      if (arpeggios && picked(player, role)) for (let k = 0; k + 1 < bounds.length; k++) pickedOnes.push([step, [bounds[k], bounds[k + 1] - bounds[k], ...event.slice(2)]]);
      continue; // a passing, approach or arpeggio note: the next one comes by itself
    }
    for (let k = 0; k + 1 < bounds.length; k++) again.push([bounds[k], bounds[k + 1] - bounds[k], event[2], sound]);
  }
  const kind = (role) => (role === 'left' ? 'left' : 'main');
  if (arpeggios) { // (rules 7: a passing note gives way to the chord struck again where it starts)
    const struck = new Set(again.filter((e) => kind(e[3]) === 'main').map((e) => e[0]));
    out = out.filter((e) => !(e[3] === 'passing' && struck.has(e[0])));
  }
  const starts = new Set(out.map((e) => `${e[0]}|${kind(e[3])}`));
  for (const event of again) {
    const key = `${event[0]}|${kind(event[3])}`;
    if (!starts.has(key)) { starts.add(key); out.push(event); }
  }
  if (pickedOnes.length) {
    const heard = sortedNumbers(new Set(out.filter((e) => kind(e[3]) === 'main').map((e) => e[0])));
    const latestFirst = pickedOnes.map((item, i) => [item, i]).sort((a, b) => b[0][0] - a[0][0] || a[1] - b[1]).map((x) => x[0]);
    for (const [, event] of latestFirst) {
      const at = event[0];
      if (starts.has(`${at}|main`)) continue; // the arpeggio's next note (or a later one cut there) starts there already
      const following = heard.find((s) => s > at);
      const end = following === undefined ? at + event[1] : Math.min(at + event[1], following);
      starts.add(`${at}|main`);
      out.push([at, end - at, ...event.slice(2)]);
    }
  }
  return out;
}
// Sorted, no two notes of the same pitch starting together.
export function tidy(notes) {
  const seen = new Map();
  for (const n of notes) {
    const key = `${n.tick}|${n.pitch}`;
    if (!seen.has(key) || n.velocity > seen.get(key).velocity) seen.set(key, n);
  }
  return [...seen.values()].sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
}
// Rules 3: a note ends where the same note is struck again (and, for the bass, where any next note
// starts), and nothing rings past `end` (the end of the region).
export function oneAtATime(notes, player, end = null) {
  const ordered = [...notes].sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
  const starts = sortedNumbers(new Set(ordered.map((n) => n.tick)));
  const following = new Map();
  const out = [];
  for (let i = ordered.length - 1; i >= 0; i--) {
    const n = ordered[i];
    let stop = n.tick + n.length;
    const again = following.get(n.pitch);
    if (again !== undefined && again < stop) stop = again;
    if (player === 'bellows') {
      const later = firstAfter(starts, n.tick); // the first start after this note's
      if (later < starts.length && starts[later] < stop) stop = starts[later];
    }
    if (end !== null) stop = Math.min(stop, end);
    following.set(n.pitch, n.tick); // (the notes come latest first)
    const length = Math.max(1, stop - n.tick);
    out.push(length === n.length ? n : note(n.tick, length, n.pitch, n.velocity));
  }
  return out.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
}
// Rules 3, on a melodic part's notes: a note stops where the chord changes to one without it, a note
// struck again stops where it is struck again, and the bass plays one note at a time.
function melodicRules3(notes, player, chordSpans) {
  const changes = Ch.changesOnly(chordSpans).map(([start, , change]) => [start, Ch.pitchClasses(change)]);
  const ticks = changes.map((c) => c[0]);
  const out = [];
  for (const n of notes) {
    let length = n.length;
    for (let k = firstAfter(ticks, n.tick); k < changes.length; k++) {
      const [tick, classes] = changes[k];
      if (tick >= n.tick + length) break;
      if (!classes.has(n.pitch % 12)) { length = tick - n.tick; break; }
    }
    out.push(length === n.length ? n : note(n.tick, length, n.pitch, n.velocity));
  }
  return oneAtATime(out, player);
}
// Rules 4: a hand-made step held across a chord change is cut there and struck again on the new chord,
// with its own sound and loudness.
function stepsStruckAgain(bar, made, chordSpans, notesOf, stepRng) {
  const changes = [];
  for (const [start] of Ch.spansFrom(chordSpans, bar.start, bar.end)) if (bar.start < start && start < bar.end && (start - bar.start) % STEP === 0) changes.push((start - bar.start) / STEP);
  changes.sort((a, b) => a - b);
  if (!changes.length) return made;
  const out = [];
  for (const [event, notes] of made) {
    const step = event[0], length = event[1], role = event[3];
    const cuts = changes.filter((c) => step < c && c < step + length);
    if (!cuts.length || !role.startsWith('step:')) { out.push([event, notes]); continue; }
    const bounds = [...cuts, step + length];
    const cutTick = bar.start + cuts[0] * STEP;
    out.push([[step, cuts[0] - step, ...event.slice(2)], notes.map((n) => (n.tick + n.length <= cutTick ? n : note(n.tick, Math.max(1, cutTick - n.tick), n.pitch, n.velocity)))]);
    for (let k = 0; k + 1 < bounds.length; k++) {
      const again = [bounds[k], bounds[k + 1] - bounds[k], ...event.slice(2)];
      out.push([again, notesOf(again, stepRng)]);
    }
  }
  return out;
}
// A part's hand-made steps in one bar. made: [[event, notes]], the bar as the style plays it. A step "as
// the style plays it" plays the style's own notes on that step, at the step's loudness (or, where the
// style plays nothing on it in this bar, the player's main sound); any other sound is worked out from
// the chord and lasts until the next step. A fill still takes over where its run starts, and with
// passing notes on, a short note still leads into each chord change where no step starts.
function partSteps(bar, made, steps, runStart, chordSpans, part, player, settings, notesOf, plain = null) {
  const pattern = steps.bars[pyMod(bar.pattern_index, steps.bars.length)];
  const limit = runStart === null ? bar.steps : runStart;
  const on = pattern.filter(([step]) => step < limit);
  const stepRng = new PyRandom(C.pieceSeed(settings, 'part', bar.index));
  let styleNotes = new Map();
  const passing = new Map();
  const put = (map, key, list) => { if (!map.has(key)) map.set(key, []); map.get(key).push(...list); };
  for (const [event, list] of made) {
    if (runStart !== null && event[0] >= runStart) continue;
    put(event[3] === 'passing' ? passing : styleNotes, pyRound(event[0]), list);
  }
  if (plain !== null) {
    styleNotes = new Map();
    for (const [event, list] of plain) if (event[3] !== 'passing' && (runStart === null || event[0] < runStart)) put(styleNotes, pyRound(event[0]), list);
  }
  let out = made.filter(([event]) => runStart !== null && event[0] >= runStart);
  on.forEach(([step, velocity, soundIn], k) => {
    const following = k + 1 < on.length ? on[k + 1][0] : limit;
    const found = styleNotes.get(step);
    if (soundIn === 'style' && found && found.length) {
      const top = Math.max(...found.map((n) => n.velocity));
      out.push([[step, 1, 1.0, 'step:style', velocity], found.map((n) => note(n.tick, n.length, n.pitch, Math.max(1, Math.min(127, pyRound(velocity * n.velocity / top)))))]);
      return;
    }
    const sound = soundIn === 'style' ? MAIN_SOUND[player] : soundIn;
    const event = [step, Math.max(1, following - step), 1.0, `step:${sound}`, velocity];
    out.push([event, notesOf(event, stepRng)]);
  });
  if (C.rules4(settings)) out = stepsStruckAgain(bar, out, chordSpans, notesOf, stepRng);
  if (part.passing) {
    const taken = out.map(([event]) => event);
    let added = passingNotes(bar, taken, chordSpans, C.rules7(settings)).slice(taken.length);
    // eighth swing's triplet feel, as on the style's own passing notes
    const locked = C.tripletLock(added.concat(taken.map((e) => [e[0], null])), bar, settings.swing, C.swingGrid(settings), () => null);
    added = locked.filter((e) => e.length > 2);
    for (const event of added) {
      const step = event[0];
      if (runStart !== null && step >= runStart) continue;
      const kept = passing.get(step);
      out.push([event, kept && kept.length ? kept : notesOf(event, stepRng)]);
    }
  }
  return out;
}

// ---- the performance -----------------------------------------------------------------
// forSteps: for the Step pattern view, the part as heard but with no fill runs, no swing and no passing notes.
// Returns [notes, the bars with a fill, how many accents were followed, how many hits were matched].
export function performMelodic(settingsIn, bars, chordSpans, hitsIn, follow, rngFor, forSteps = false) {
  let settings = settingsIn;
  const player = settings.player, style = settings.style;
  const part = pp.pieceSettings(settings, 'part');
  // the part's own Complexity, 0 to 100 (50: the player's Complexity)
  if (part.busy !== pp.BUSY_DEFAULT) settings = { ...settings, complexity: pp.busyComplexity(settings.complexity, part.busy) };
  const feel = new PyRandom(C.seed(settings, 'feel')); // this performance's own habits (Reforge changes them)
  const rulesNow = C.newRules(settings);
  const accentsHere = rulesNow ? feel.choice(C.HAT_ACCENTS) : C.HAT_ACCENTS[0];
  const octavePops = player === 'bellows' && rulesNow ? feel.choice([0.0, 0.06, 0.12]) : 0.0;
  let runEvery;
  if ((player === 'ember' || player === 'spark') && rulesNow) runEvery = settings.complexity >= 50 ? feel.choice([1, 2]) : 2;
  else runEvery = player === 'bellows' || player === 'hammer' ? 1 : 2;
  const [rhythmStyle, rhythmVariation] = pp.partPattern(player, style, settings.variation, part.pattern);
  const figure = pv.figure(player, rhythmStyle, rhythmVariation);
  const arpShape = player === 'spark' && rhythmStyle === 'arp_updown' ? 'updown' : 'up';
  const swing = forSteps ? 0 : settings.swing;
  const grid = C.swingGrid(settings);
  const fills = settings.fills / 100.0;
  const fillSize = (settings.fill_complexity ?? 50) / 100.0;
  const handMade = !forSteps ? part.steps : null;
  const isNew = C.rules3(settings), fourth = C.rules4(settings), seventh = C.rules7(settings);
  const changing = isNew ? Ch.changesOnly(chordSpans) : chordSpans; // (passing notes lead into these)
  const changeTicks = sortedNumbers(new Set(changing.map((span) => span[0]))); // rules 3: where the chord really changes
  const changeTickSet = new Set(changeTicks);
  let notes = [];
  const state = {}, stepState = {}; // (the hand-made steps have their own voice leading)
  const fillBars = [];
  const followed = follow ? C.followed(hitsIn, bars, settings) : [];
  const matched = new Set();
  let touch = null;

  // The notes of one event; nextRole: the role of the event after it (an approach note aims at a walking
  // note that follows it). plain: rules 7, a list that also gets the notes as the style plays them at the
  // part's Loudness 50, for the hand-made steps "as the style plays it".
  const eventNotes = (bar, event, rng, ownState, nextRole = 'root', plain = null) => {
    const [step, length, accent, role] = event;
    const tick = C.swingTick(bar, step, swing, grid);
    if (tick >= bar.end) return [];
    const change = chordAt(chordSpans, tick);
    const nextChange = nextChord(chordSpans, tick);
    const beatEnd = bar.start + bar.nextBeat(Math.trunc(step)) * STEP;
    const ahead = { beat: chordAt(chordSpans, Math.min(beatEnd, bar.end)), bar: chordAt(chordSpans, bar.end), role: nextRole };
    if (isNew) {
      const gridTick = bar.start + pyRound(step * STEP);
      ahead.key = bar.key_notes; ahead.change_here = changeTickSet.has(gridTick);
      if (role === 'passing') ahead.after = chordAt(chordSpans, Math.min(gridTick + STEP * leadIn(bar, seventh), bar.end)); // the chord change it leads into
    }
    let found = pitches(player, role, change, nextChange, ownState, rng, settings, ahead);
    if (part.root_only && found.length) {
      const lowest = Math.min(...found);
      const root = player === 'bellows' ? Ch.bassClass(change) : change.root;
      let below = lowest - pyMod(lowest - root, 12);
      if (isNew) {
        // rules 3: the root nearest the part's lowest note, never below the bass's range
        below = lowest - below > 6 ? below + 12 : below;
        if (player === 'bellows') { const floor = settings.style === 'dubstep' || settings.style === 'trap' ? 24 : 28; while (below < floor) below += 12; }
      }
      found = [below];
    }
    if (part.octave) {
      found = found.map((n) => n + 12 * part.octave);
      if (isNew) found = [...new Set(found.map((n) => fold(n, ...INSTRUMENT_RANGE[player])))]; // rules 3: folded back inside the instrument
    }
    let ticks;
    if (isNew) {
      // rules 3: a note ends where the swing puts the next step
      ticks = step + length < bar.steps ? Math.max(30, C.swingTick(bar, step + length, swing, grid) - tick) : Math.max(30, pyRound(bar.start + (step + length) * STEP) - tick);
    } else ticks = Math.max(30, Math.trunc(length * STEP));
    if (player === 'hammer' && ['chugs', 'gallop', 'palm_eighths'].includes(settings.style)) ticks = Math.max(40, Math.trunc(ticks * 0.55)); // muted: short and tight
    else if ((player === 'ember' || player === 'spark') && ['stabs', 'gate', 'pluck'].includes(settings.style)) ticks = Math.max(40, Math.trunc(ticks * 0.6));
    if (part.length === 'short') ticks = Math.max(30, Math.floor(ticks / 2));
    else if (part.length === 'long') ticks = Math.trunc(ticks * 1.6);
    ticks = Math.min(ticks, bar.end + 4 * STEP - tick);
    let loud = null, velocity;
    if (event.length > 4) velocity = event[4]; // a hand-made step: its own loudness
    else {
      let base = role !== 'ghost' ? 96 : 40;
      if (step === Math.trunc(step) && Math.trunc(step) < bar.map.length) base *= accentsHere[bar.map[Math.trunc(step)] % 4]; // this performance's accents
      velocity = C.velocity(base * accent, settings.intensity, rng);
      if (octavePops && role === 'root' && found.length && touch.random() < octavePops) {
        const up = found.map((n) => n + 12).filter((n) => n <= 127); // a bass octave pop now and then
        if (up.length) found = up;
      }
      loud = velocity; // (as the style plays it, at the part's Loudness 50)
      if (part.level !== pp.LEVEL_DEFAULT) velocity = pp.levelVelocity(velocity, part.level); // (null at loudness 0)
    }
    let spread = 0;
    if (role.startsWith('strum') || role === 'step:strum') spread = role.endsWith('down') || role === 'step:strum' ? 14 : 10;
    const struck = (howHard) => {
      const list = [];
      found.forEach((pitch, k) => { if (pitch >= 0 && pitch <= 127) list.push(note(tick + k * spread, ticks, pitch, Math.max(1, howHard - (spread ? k * 3 : 0)))); });
      return list;
    };
    if (plain !== null) plain.push(...struck(loud === null ? velocity : loud));
    return velocity === null ? [] : struck(velocity); // loudness 0: silent
  };

  for (const bar of bars) {
    const rng = rngFor(bar.index);
    touch = new PyRandom(C.seed(settings, ['touch', bar.index]));
    let events = figure
      ? pv.figureEvents(figure, bar.steps, bar.beat_steps, arpShape, bar.map, bar.beats, isNew ? bar.pulses : null)
      : styleRhythm(player, rhythmStyle, bar, settings, rng);
    let runStart = null;
    const top = isNew ? C.playedSteps(bar) : bar.steps; // rules 3: a run ends where the region does
    // a little fill at phrase ends: an extra run or pickup into the next bar
    let chance;
    if (rulesNow) chance = C.hasFills(settings) ? C.melodicFillChance(bar, fills) : 0.0;
    else chance = bar.phrase_position === 3 || bar.last_in_region ? fills * 0.8 : 0.0; // rules 1: a run at the ends of phrases only
    if (chance > 0 && rng.random() < chance) {
      // Fill complexity: a two-step pickup when small, the last beat in the middle, up to half the bar when big
      const pick = rng.random();
      let pulse = bar.pulses[bar.pulses.length - 1][1];
      let middle = Math.floor(bar.steps / 2);
      if (isNew) { // rules 3: from a beat, in the bar played
        const last = Math.max(...bar.pulses.filter(([first]) => first < top).map(([first]) => first));
        pulse = top - last; middle = C.beatNearest(bar, top / 2.0, top);
      }
      let start;
      if (!rulesNow) start = top - (pick < 0.6 ? pulse : 2);
      else if (fillSize < 0.25) start = top - 2;
      else if (fillSize <= 0.6) start = top - (pick < 0.6 ? pulse : 2);
      else start = pick < (fillSize - 0.6) / 0.4 ? middle : top - pulse;
      start = Math.max(0, Math.min(top - 1, start));
      fillBars.push(bar.number);
      if (!forSteps) {
        runStart = start;
        let every = runEvery;
        if (fourth) {
          // rules 4: a run is never thinner than the part it replaces
          const own = sortedNumbers(new Set(events.filter((e) => runStart <= e[0] && e[0] < top).map((e) => Math.trunc(e[0]))));
          if (own.some((b, i) => i > 0 && b - own[i - 1] === 1)) every = 1;
        }
        events = events.filter((e) => e[0] < runStart);
        let runSteps = [];
        for (let s = runStart; s < top; s += every) runSteps.push(s);
        if (fourth && swing >= C.TRIPLET_LOCK_FROM && grid === 4) {
          // rules 4: the triplet feel of eighth swing drops a run's note on the "a" of a beat where its "and" plays
          const all = new Set(runSteps);
          runSteps = runSteps.filter((s) => !(s % 4 === 3 && bar.pulseAt(s)[1] === 4 && all.has(s - 1)));
        }
        runSteps.forEach((s, k) => {
          let role;
          if (player === 'bellows') role = fourth ? `run:${runSteps.length - k}` : 'approach'; // rules 4: a run walking into the coming root
          else if (player === 'hammer') {
            // rules 4: a strummed or picked part's run is strums or picked notes, not power chords
            const sounds = fourth ? (FILL_SOUND[style] ?? null) : null;
            role = sounds ? sounds[k % sounds.length].replace('{}', String(s)) : 'power';
          } else role = `arp:${s}`;
          events.push([s, 1, 0.8, role]);
        });
      }
    }
    const inBar = follow ? hitsIn.filter((h) => bar.start <= h.tick && h.tick < bar.end) : [];
    // rules 7: a bar where the followed track plays nothing plays the style's own part, untouched
    if (follow && (inBar.length || !seventh)) {
      const amount = settings.follow_amount / 100.0;
      let rhythmHits = inBar;
      if (followed.length) { const strong = inBar.filter((h) => followed.includes(h)); if (strong.length) rhythmHits = strong; }
      const kept = [];
      for (const event of events) {
        const tick = bar.start + event[0] * STEP;
        const near = inBar.some((h) => Math.abs(h.tick - tick) <= Math.floor(STEP / 2));
        if (near || rng.random() >= amount) kept.push(event);
      }
      events = kept;
      let role = MAIN_SOUND[player];
      if (isNew && player === 'hammer' && style in FOLLOW_SOUND) role = FOLLOW_SOUND[style]; // rules 3: strummed or picked as the style plays
      rhythmHits.forEach((hit, k) => {
        if (rng.random() < amount) {
          const step = (hit.tick - bar.start) / STEP;
          const following = k + 1 < rhythmHits.length ? rhythmHits[k + 1].tick : bar.end;
          const length = Math.max(1.0, Math.min((following - hit.tick) / STEP, 8.0));
          events = events.filter((e) => Math.abs(e[0] - step) > 0.5);
          events.push([step, length, 0.6 + 0.4 * hit.weight, role.replace('{}', String(k))]);
          matched.add(hit.tick);
        }
      });
    }
    if (part.passing) events = passingNotes(bar, events, changing, seventh);
    events = C.tripletLock(events, bar, settings.swing, grid, () => null); // the Step view too
    if (isNew) events = struckAgainAtChanges(bar, events, changeTicks, player, C.rules6(settings) ? chordSpans : null, seventh);
    if (seventh && part.passing && player === 'bellows') {
      // (hand-made steps win: a step set by hand on that eighth stays as set)
      const mine = handMade ? new Set(handMade.bars[pyMod(bar.pattern_index, handMade.bars.length)].map(([step]) => step)) : new Set();
      events = theLastEighth(bar, events, changing, mine);
    }
    events = events.map((e, i) => [e, i]).sort((a, b) => a[0][0] - b[0][0] || a[1] - b[1]).map((x) => x[0]);
    // every event's notes, exactly as the style plays the bar (hand-made steps then choose from them)
    const plain = handMade && seventh && part.level <= 0 ? [] : null;
    let made = [];
    events.forEach((event, k) => {
      const own = plain === null ? null : [];
      made.push([event, eventNotes(bar, event, rng, state, k + 1 < events.length ? events[k + 1][3] : 'root', own)]);
      if (plain !== null) plain.push([event, own]);
    });
    if (handMade) made = partSteps(bar, made, handMade, runStart, changing, part, player, settings, (event, stepRng) => eventNotes(bar, event, stepRng, stepState), plain);
    for (const [event, list] of made) {
      if (forSteps && event[3] === 'passing') continue; // passing notes come back by themselves on hand-made steps
      notes.push(...list);
    }
  }
  if (isNew) notes = melodicRules3(tidy(notes), player, chordSpans);
  return [tidy(notes), fillBars, followed.length, matched.size];
}

// Rules 3, a melodic player's region starting partway through a bar: a note struck before the start
// that still sounds after it is heard from the start, shortened.
export const CARRIED_AT_LEAST = STEP / 2;
export function carriedIntoRegion(notes, start) {
  const struck = new Set(notes.filter((n) => n.tick === start).map((n) => n.pitch));
  const out = notes.filter((n) => n.tick >= start);
  const before = notes.map((n, i) => [n, i]).filter(([n]) => n.tick < start).sort((a, b) => b[0].tick - a[0].tick || a[1] - b[1]).map((x) => x[0]); // the latest strike first
  for (const n of before) {
    const left = n.tick + n.length - start;
    if (left >= CARRIED_AT_LEAST && !struck.has(n.pitch)) { struck.add(n.pitch); out.push(note(start, left, n.pitch, n.velocity)); }
  }
  return out.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
}
