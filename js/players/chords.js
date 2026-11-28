// The chord track as the players read it (chords.py and the span helpers of
// players.py): which chord plays at every point, with the key's own chord
// where the chord track is empty.

import { scaleIntervals, scalePitchClasses, chordScale, diatonicChords, SPOKEN_FLAT, SPOKEN_SHARP, FLAT_NAMES, SHARP_NAMES } from './theory.js';
import { STEP } from './core.js';

export const QUALITIES = [
  ['major', 'major', '', [0, 4, 7]], ['minor', 'minor', 'm', [0, 3, 7]], ['7', 'seven', '7', [0, 4, 7, 10]], ['maj7', 'major seven', 'maj7', [0, 4, 7, 11]],
  ['m7', 'minor seven', 'm7', [0, 3, 7, 10]], ['sus2', 'suspended second', 'sus2', [0, 2, 7]], ['sus4', 'suspended fourth', 'sus4', [0, 5, 7]],
  ['dim', 'diminished', 'dim', [0, 3, 6]], ['m7b5', 'half diminished', 'm7b5', [0, 3, 6, 10]], ['dim7', 'diminished seven', 'dim7', [0, 3, 6, 9]],
  ['aug', 'augmented', 'aug', [0, 4, 8]], ['6', 'six', '6', [0, 4, 7, 9]], ['m6', 'minor six', 'm6', [0, 3, 7, 9]], ['add9', 'add nine', 'add9', [0, 4, 7, 14]],
  ['5', 'power chord (root and fifth)', '5', [0, 7]], ['mmaj7', 'minor major seven', 'mMaj7', [0, 3, 7, 11]], ['maj7#5', 'augmented major seven', 'maj7#5', [0, 4, 8, 11]],
];
export const QUALITY_KEYS = QUALITIES.map((q) => q[0]);
const BY_KEY = Object.fromEntries(QUALITIES.map((q) => [q[0], q]));
const BY_INTERVALS = Object.fromEntries(QUALITIES.map((q) => [q[3].join(','), q[0]]));

export function change(tick, root, quality = 'major', bass = null) { return { tick, root: ((root % 12) + 12) % 12, quality: BY_KEY[quality] ? quality : 'major', bass: bass === null || bass === undefined ? null : ((bass % 12) + 12) % 12 }; }
export function fromList(raw) { return change(Math.trunc(raw[0]), Math.trunc(raw[1]), raw.length > 2 ? String(raw[2]) : 'major', raw.length > 3 && raw[3] !== null && raw[3] !== undefined ? Math.trunc(raw[3]) : null); }
export function intervals(c) { return (BY_KEY[c.quality] || BY_KEY.major)[3]; }
export function pitchClasses(c) { const s = new Set(intervals(c).map((i) => (c.root + i) % 12)); if (c.bass !== null) s.add(c.bass % 12); return s; }
export function bassClass(c) { return c.bass === null ? c.root : c.bass % 12; }
export function qualityOf(ints) { return BY_INTERVALS[ints.join(',')] || 'major'; }
export function spokenQuality(quality) { return (BY_KEY[quality] || BY_KEY.major)[1]; }
export function symbol(quality) { return (BY_KEY[quality] || BY_KEY.major)[2]; }
// The Chord type choices: "seven, written 7".
export function qualityChoices() { return QUALITIES.map((q) => [q[0], q[2] ? `${q[1]}, written ${q[2]}` : q[1]]); }

// "A minor", "C major with E in the bass", "B flat seven".
export function name(c, flats = false) {
  const names = flats ? SPOKEN_FLAT : SPOKEN_SHARP;
  let text = `${names[c.root]} ${spokenQuality(c.quality)}`;
  if (c.bass !== null && c.bass !== undefined && c.bass % 12 !== c.root) text += ` with ${names[c.bass % 12]} in the bass`;
  return text;
}
// "Am", "C/E", "Bb7".
export function shortName(c, flats = false) {
  const names = flats ? FLAT_NAMES : SHARP_NAMES;
  let text = names[c.root] + symbol(c.quality);
  if (c.bass !== null && c.bass !== undefined && c.bass % 12 !== c.root) text += `/${names[c.bass % 12]}`;
  return text;
}

export function sortChanges(changes) { const m = new Map(); for (const c of changes) m.set(Math.trunc(c.tick), c); return [...m.keys()].sort((a, b) => a - b).map((t) => m.get(t)); }
export function chordAt(changes, tick) { let found = null; for (const c of changes) { if (c.tick <= tick) found = c; else break; } return found; }

// The tonic chord of a key: a triad on the tonic from the key's seven-note scale.
export function tonicChord(tonic, scale) {
  const first = diatonicChords(tonic, scale)[0];
  return { root: first.root, quality: qualityOf(first.intervals) };
}
function keyChords(timeline, start, end) {
  const result = [];
  let position = start;
  while (position < end) {
    const bar = timeline.tickToBar(position);
    const stop = Math.min(end, timeline.barToTick(bar + 1));
    const key = timeline.keyAtBar(bar);
    const tonic = tonicChord(key.tonic, key.scale);
    result.push([position, stop, change(position, tonic.root, tonic.quality)]);
    position = stop;
  }
  return result;
}

// [(from tick, to tick, change)] covering start..end (chords.py, spans).
export function spans(changes, start, end, timeline = null) {
  const result = [];
  let current = chordAt(changes, start);
  let position = start;
  const upcoming = changes.filter((c) => start < c.tick && c.tick < end);
  for (const c of [...upcoming, null]) {
    const stop = c !== null ? c.tick : end;
    if (stop > position) {
      if (current === null && timeline !== null) result.push(...keyChords(timeline, position, stop));
      else if (current !== null) result.push([position, stop, current]);
    }
    if (c !== null) { current = c; position = c.tick; }
  }
  return result;
}

export function sameChord(a, b) { return a.root % 12 === b.root % 12 && a.quality === b.quality && a.bass === b.bass; }

// Rules 3: the spans where the chord really changes.
export function changesOnly(chordSpans) {
  const out = [];
  let before = null;
  for (const span of chordSpans) {
    const c = `${span[2].root % 12}|${span[2].quality}|${span[2].bass}`;
    if (c !== before) out.push(span);
    before = c;
  }
  return out;
}

function barFinder(bars) {
  const starts = bars.map((b) => b.start);
  let inOrder = true;
  for (let i = 1; i < bars.length; i++) if (!(bars[i - 1].start <= bars[i].start && bars[i - 1].end <= bars[i].start)) inOrder = false;
  if (inOrder) return (tick) => { let k = -1; for (let i = 0; i < starts.length; i++) if (starts[i] <= tick) k = i; return k >= 0 && tick < bars[k].end ? bars[k] : null; };
  return (tick) => bars.find((b) => b.start <= tick && tick < b.end) || null;
}

// Rules 4: every chord change after the region's start moved up to the next sixteenth of its bar.
export function changesOnTheGrid(chordSpans, bars) {
  if (chordSpans.length < 2) return chordSpans;
  const starts = [chordSpans[0][0]];
  const barAt = barFinder(bars);
  for (const [start0] of chordSpans.slice(1)) {
    let start = start0;
    const bar = barAt(start);
    if (bar !== null) start = Math.min(bar.end, bar.start + STEP * Math.ceil((start - bar.start) / STEP));
    starts.push(start);
  }
  const end = chordSpans[chordSpans.length - 1][1];
  const out = [];
  chordSpans.forEach(([, , c], k) => {
    const start = starts[k];
    const stop = k + 1 < starts.length ? starts[k + 1] : end;
    if (stop > start && start < end) {
      if (out.length && out[out.length - 1][1] > start) out[out.length - 1] = [out[out.length - 1][0], start, out[out.length - 1][2]];
      out.push([start, Math.min(stop, end), c]);
    }
  });
  for (let k = 0; k < out.length - 1; k++) out[k] = [out[k][0], out[k + 1][0], out[k][2]];
  return out;
}

// The spans starting from low to high, both included (spans are in order of their starts).
export function spansFrom(chordSpans, low, high) { return chordSpans.filter((s) => s[0] >= low && s[0] <= high); }

// ---------------------------------------------------------------------------
// Progressions, built from the key at each bar
// ---------------------------------------------------------------------------
// [name, degrees: 1 to 7 of the key]
export const PROGRESSIONS = [
  ['Pop: one, five, six, four (I V vi IV)', [1, 5, 6, 4]],
  ['Ballad: six, four, one, five (vi IV I V)', [6, 4, 1, 5]],
  ['Fifties: one, six, four, five (I vi IV V)', [1, 6, 4, 5]],
  ['Rock: one, four, five, four (I IV V IV)', [1, 4, 5, 4]],
  ['Minor epic: one, six, three, seven (i VI III VII)', [1, 6, 3, 7]],
  ['Dark minor: one, six, seven, one (i VI VII i)', [1, 6, 7, 1]],
  ['Twelve-bar blues (I I I I IV IV I I V IV I V)', [1, 1, 1, 1, 4, 4, 1, 1, 5, 4, 1, 5]],
  ['Jazz two, five, one (ii V I I)', [2, 5, 1, 1]],
  ["One chord: the key's own chord", [1]],
];

const pcSet = (root, ints) => new Set(ints.map((i) => (root + i) % 12));
const within = (a, b) => { for (const x of a) if (!b.has(x)) return false; return true; };
const sameSet = (a, b) => a.size === b.size && within(a, b);

// Chord changes for bars startBar .. endBar - 1 following a progression of scale degrees.
export function progressionChords(timeline, startBar, endBar, degrees, barsPerChord = 1, sevenths = false) {
  const changes = [];
  let index = 0, bar = startBar;
  while (bar < endBar) {
    const key = timeline.keyAtBar(bar);
    const degree = (((degrees[index % degrees.length] - 1) % 7) + 7) % 7;
    const chord = diatonicChords(key.tonic, key.scale)[degree];
    const scalePcs = scalePitchClasses(key.tonic, chordScale(key.scale));
    let [root, quality, bass] = inKeyChord(chord, scalePcs);
    if (sevenths) {
      const steps = scaleIntervals(chordScale(key.scale));
      [root, quality, bass] = inKeySeventh(chord, (key.tonic + steps[(degree + 6) % 7]) % 12, scalePcs, [root, quality, bass]);
    }
    changes.push(change(timeline.barToTick(bar), root, quality, bass));
    bar += barsPerChord;
    index += 1;
  }
  return changes;
}

// [root, chord type, bass or null] for a key's chord, with every note in the key. Most triads are a chord type of
// their own. A few in Hungarian minor are not (in C: D, F sharp, A flat and F sharp, A flat, C): the nearest chord
// type that holds all three notes and stays in the key is used, with the degree's own note in the bass (A flat
// half diminished over D, and A flat seven over F sharp).
export function inKeyChord(chord, scalePcs) {
  const known = BY_INTERVALS[chord.intervals.join(',')];
  if (known) return [chord.root, known, null];
  const triad = pcSet(chord.root, chord.intervals);
  let best = null;
  for (const [quality, , , ints] of QUALITIES) {
    for (let root = 0; root < 12; root++) {
      const notes = pcSet(root, ints);
      if (within(triad, notes) && within(notes, scalePcs) && (best === null || notes.size < best[0])) best = [notes.size, root, quality];
    }
  }
  if (best === null) return [chord.root, 'major', null]; // (no such scale today)
  return [best[1], best[2], chord.root % 12];
}

// Python orders its candidates as tuples: the numbers first, then the root, then the chord type's key as text.
function smallest(candidates) {
  let best = null;
  for (const c of candidates) {
    if (best === null) { best = c; continue; }
    let less = false, decided = false;
    for (let k = 0; k < c.rank.length && !decided; k++) if (c.rank[k] !== best.rank[k]) { less = c.rank[k] < best.rank[k]; decided = true; }
    if (!decided && c.entry[0] !== best.entry[0]) { less = c.entry[0] < best.entry[0]; decided = true; }
    if (!decided && c.entry[1] !== best.entry[1]) { less = c.entry[1] < best.entry[1]; decided = true; }
    if (less) best = c;
  }
  return best.entry;
}

// [root, chord type, bass or null] for a key's chord with its seventh: the triad plus the key's own note six steps
// above the root, with every note in the key. A chord type with exactly those four notes is used (on the degree's
// own root when one fits, else with that root in the bass). If no chord type has the four notes, the nearest in-key
// one is used: the one that holds the triad and the most of the four notes, on the degree's own root when possible,
// with the fewest extra notes. If nothing fits, the chord without its seventh is used.
export function inKeySeventh(chord, seventh, scalePcs, triad) {
  const ownRoot = chord.root % 12;
  const triadNotes = pcSet(ownRoot, chord.intervals);
  const four = new Set([...triadNotes, seventh % 12]);
  const entry = (root, quality) => [root, quality, root === ownRoot ? null : ownRoot];
  const exact = [], nearest = [];
  for (const [quality, , , ints] of QUALITIES) {
    for (let root = 0; root < 12; root++) {
      const notes = pcSet(root, ints);
      const heard = new Set([...notes, ownRoot]); // the degree's root is always heard, as the root or in the bass
      if (sameSet(notes, four)) exact.push({ rank: [root !== ownRoot ? 1 : 0], entry: entry(root, quality) });
      else if (within(triadNotes, heard) && within(notes, scalePcs)) {
        let shared = 0, extra = 0;
        for (const n of heard) { if (four.has(n)) shared++; else extra++; }
        nearest.push({ rank: [-shared, root !== ownRoot ? 1 : 0, extra], entry: entry(root, quality) });
      }
    }
  }
  if (exact.length) return smallest(exact);
  if (nearest.length) return smallest(nearest);
  return triad; // (no such scale today) the chord without its seventh
}

// ---------------------------------------------------------------------------
// Working out chords from notes
// ---------------------------------------------------------------------------
const TEMPLATE_KEYS = new Set(['major', 'minor', '7', 'maj7', 'm7', 'dim', 'sus4', 'sus2', 'aug', '5', 'm7b5']);
const TEMPLATES = QUALITIES.filter((q) => TEMPLATE_KEYS.has(q[0])).map((q) => [q[0], q[3]]);

// The order Python (3.12 to 3.14) goes through a small set of pitch classes put in one after another, and its sum
// of decimal numbers (which carries the rounding error along). The scores below add the same numbers in the same
// order, so a chord that wins by a hair on Windows wins here too.
function pySetOrder(values) {
  const table = new Array(8).fill(null);
  let used = 0;
  for (const v of values) {
    let i = v & 7;
    for (;;) {
      if (table[i] === null) { table[i] = v; used++; break; }
      if (table[i] === v) break;
      i = (i * 5 + 1) & 7;
    }
    if (used * 5 >= 21) return [...new Set(values)].sort((a, b) => a - b); // five or more: a bigger table, in rising order
  }
  return table.filter((v) => v !== null);
}
function pySum(values) {
  if (!values.length) return 0;
  let result = 0 + values[0], c = 0;
  for (let k = 1; k < values.length; k++) {
    const x = values[k], t = result + x;
    if (Math.abs(result) >= Math.abs(x)) c += (result - t) + x; else c += (x - t) + result;
    result = t;
  }
  if (c && Number.isFinite(c)) result += c;
  return result;
}

// The chord that best explains the notes sounding between start and end, or null. Each note counts by how long it
// sounds there (and a little by how hard it was played); the lowest note counts extra as the likely root or bass.
// notes: [{ tick, length, pitch, velocity }].
export function detect(notes, start, end) {
  const weights = new Array(12).fill(0);
  let lowest = null;
  for (const note of notes) {
    const overlap = Math.min(end, note.tick + note.length) - Math.max(start, note.tick);
    if (overlap <= 0) continue;
    const weight = overlap * (0.6 + note.velocity / 254.0);
    weights[((note.pitch % 12) + 12) % 12] += weight;
    if (lowest === null || note.pitch < lowest[0]) lowest = [note.pitch, weight];
  }
  const total = pySum(weights);
  if (total <= 0) return null;
  let best = null;
  for (let root = 0; root < 12; root++) {
    for (const [quality, ints] of TEMPLATES) {
      const members = pySetOrder(ints.map((i) => (root + i) % 12));
      const inside = pySum(members.map((pc) => weights[pc]));
      const outside = total - inside;
      let missing = 0;
      for (const pc of members) if (weights[pc] <= 0) missing++;
      let score = inside - 1.2 * outside - 0.25 * missing * (total / Math.max(1, members.length));
      if (lowest !== null && ((lowest[0] % 12) + 12) % 12 === root) score += 0.15 * total;
      score -= 0.01 * total * ints.length; // simpler chords win ties
      if (best === null || score > best[0]) best = [score, root, quality];
    }
  }
  const [, root, quality] = best;
  const low = ((lowest[0] % 12) + 12) % 12;
  let bass = low !== root ? low : null;
  if (bass !== null && !pcSet(root, BY_KEY[quality][3]).has(bass)) bass = null; // a passing low note, not a chord's bass
  return change(start, root, quality, bass);
}

// Chord changes worked out from notes, one per bar ("bar"), half bar ("half") or beat ("beat"). Repeats of the
// same chord are merged.
export function chordsFromNotes(notes, timeline, start, end, step = 'bar') {
  const changes = [];
  let position = start;
  while (position < end) {
    const bar = timeline.tickToBar(position);
    const barEnd = timeline.barToTick(bar + 1);
    let length;
    if (step === 'beat') length = timeline.ticksPerBeat(bar);
    else if (step === 'half') length = Math.max(timeline.ticksPerBeat(bar), Math.floor((barEnd - timeline.barToTick(bar)) / 2));
    else length = barEnd - position;
    const stop = Math.min(end, barEnd, position + length);
    if (!(stop > position)) break; // (never on a real timeline)
    const found = detect(notes, position, stop);
    const last = changes[changes.length - 1];
    if (found !== null && !(last && last.root === found.root && last.quality === found.quality && last.bass === found.bass)) changes.push(found);
    position = stop;
  }
  return changes;
}
