// Music theory (theory.py): note names, the 15 scales Windows offers, key
// signatures and the chords of a key, named as there. Middle C (note 60) is C3.

export const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
export const SPOKEN_SHARP = ['C', 'C sharp', 'D', 'D sharp', 'E', 'F', 'F sharp', 'G', 'G sharp', 'A', 'A sharp', 'B'];
export const SPOKEN_FLAT = ['C', 'D flat', 'D', 'E flat', 'E', 'F', 'G flat', 'G', 'A flat', 'A', 'B flat', 'B'];
// Root notes offered when choosing a key. Where both spellings are common, both are given; the key's own name
// then uses whichever its key signature needs (D flat major, but C sharp minor).
export const TONIC_NAMES = ['C', 'C sharp or D flat', 'D', 'E flat or D sharp', 'E', 'F', 'F sharp or G flat', 'G', 'A flat or G sharp', 'A', 'B flat', 'B'];
export const MIDDLE_C = 60;
const OCTAVE_OFFSET = -2; // note 60 is in octave 3

export const SCALES = [
  ['Major', 'major', [0, 2, 4, 5, 7, 9, 11]],
  ['Natural Minor', 'minor', [0, 2, 3, 5, 7, 8, 10]],
  ['Harmonic Minor', 'harmonic minor', [0, 2, 3, 5, 7, 8, 11]],
  ['Melodic Minor', 'melodic minor', [0, 2, 3, 5, 7, 9, 11]],
  ['Dorian', 'Dorian', [0, 2, 3, 5, 7, 9, 10]],
  ['Phrygian', 'Phrygian', [0, 1, 3, 5, 7, 8, 10]],
  ['Phrygian Dominant', 'Phrygian dominant', [0, 1, 4, 5, 7, 8, 10]],
  ['Lydian', 'Lydian', [0, 2, 4, 6, 7, 9, 11]],
  ['Mixolydian', 'Mixolydian', [0, 2, 4, 5, 7, 9, 10]],
  ['Locrian', 'Locrian', [0, 1, 3, 5, 6, 8, 10]],
  ['Hungarian Minor', 'Hungarian minor', [0, 2, 3, 6, 7, 8, 11]],
  ['Minor Pentatonic', 'minor pentatonic', [0, 3, 5, 7, 10]],
  ['Major Pentatonic', 'major pentatonic', [0, 2, 4, 7, 9]],
  ['Blues', 'blues', [0, 3, 5, 6, 7, 10]],
  ['Chromatic', 'chromatic', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]],
];
export const SCALE_NAMES = SCALES.map((s) => s[0]);
const INFO = Object.fromEntries(SCALES.map((s) => [s[0], s]));

// Where each scale sits inside its parent major scale, for the key signature.
const PARENT_OFFSET = { Major: 0, Dorian: 2, Phrygian: 4, Lydian: 5, Mixolydian: 7, 'Natural Minor': 9, Locrian: 11, 'Harmonic Minor': 9, 'Melodic Minor': 9, 'Hungarian Minor': 9, 'Phrygian Dominant': 4, 'Major Pentatonic': 0, 'Minor Pentatonic': 9, Blues: 9, Chromatic: 0 };
const MINOR_LIKE = new Set(['Natural Minor', 'Harmonic Minor', 'Melodic Minor', 'Dorian', 'Phrygian', 'Phrygian Dominant', 'Locrian', 'Hungarian Minor', 'Minor Pentatonic', 'Blues']);
const MAJOR_ACCIDENTALS = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 };

export function scaleIntervals(scale) { return (INFO[scale] || INFO.Major)[2]; }
export function scaleWord(scale) { return (INFO[scale] || INFO.Major)[1]; }
export function scalePitchClasses(tonic, scale) { return new Set(scaleIntervals(scale).map((i) => (tonic + i) % 12)); }
export function isMinorLike(scale) { return MINOR_LIKE.has(scale); }

const mod12 = (n) => ((Math.trunc(n) % 12) + 12) % 12;

// Sharps (positive) or flats (negative) in the key, and the words for them.
export function accidentals(tonic, scale) {
  const parent = mod12(tonic - (PARENT_OFFSET[scale] ?? 0));
  const count = MAJOR_ACCIDENTALS[parent] ?? 0;
  // E flat minor (6 flats) is written far more often than D sharp minor (6 sharps)
  return count === 6 && isMinorLike(scale) ? -6 : count;
}
export function accidentalsWords(tonic, scale) {
  const n = accidentals(tonic, scale);
  if (n === 0) return 'no sharps or flats';
  return `${Math.abs(n)} ${n > 0 ? 'sharp' : 'flat'}${Math.abs(n) === 1 ? '' : 's'}`;
}
export function keyPrefersFlats(tonic, scale) { return accidentals(tonic, scale) < 0; }
// The key's root, spelled to match its key signature: "D flat" in D flat major, "C sharp" in C sharp minor.
export function tonicName(tonic, scale) { return (keyPrefersFlats(tonic, scale) ? SPOKEN_FLAT : SPOKEN_SHARP)[mod12(tonic)]; }
// "A minor", "E Phrygian".
export function keyName(tonic, scale) { return `${tonicName(tonic, scale)} ${scaleWord(scale)}`; }

// ---- Note names -----------------------------------------------------------
export function noteOctave(midi) { return Math.floor(midi / 12) + OCTAVE_OFFSET; }
// "C#3", for files and small labels.
export function noteName(midi, flats = false) { return `${(flats ? FLAT_NAMES : SHARP_NAMES)[mod12(midi)]}${noteOctave(midi)}`; }
// "C sharp 3", as a screen reader should say it.
export function spokenNoteName(midi, flats = false) { return `${(flats ? SPOKEN_FLAT : SPOKEN_SHARP)[mod12(midi)]} ${noteOctave(midi)}`; }

const LETTERS = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const NOTE_RE = /^\s*([a-g])\s*(#|\u266f|b|\u266d|sharp|flat)?\s*(-?\d+)\s*$/i;
// "C#3", "Db 3", "c sharp 3" or "B flat -1" as a note number. Throws an Error whose message can be shown.
export function parseNoteName(text) {
  const match = NOTE_RE.exec(text || '');
  if (!match) throw new Error(`'${text}' is not a note name. Try something like C3, F sharp 2 or B flat 4.`);
  let pitchClass = LETTERS[match[1].toLowerCase()];
  if (match[2]) { const acc = match[2].toLowerCase(); pitchClass += acc === '#' || acc === '\u266f' || acc === 'sharp' ? 1 : -1; }
  const midi = (parseInt(match[3], 10) - OCTAVE_OFFSET) * 12 + pitchClass;
  if (!(midi >= 0 && midi <= 127)) throw new Error(`${String(text).trim()} is outside the playable range (C-2 to G8).`);
  return midi;
}
// The closest note in the scale (ties go down).
export function nearestScaleNote(midi, tonic, scale) {
  const pcs = scalePitchClasses(tonic, scale);
  for (let distance = 0; distance < 7; distance++) for (const candidate of [midi - distance, midi + distance]) if (candidate >= 0 && candidate <= 127 && pcs.has(mod12(candidate))) return candidate;
  return midi;
}

// ---- Chords of a key (the chord strips, the chord track, the rhythm players) ---
// A chord here is { root: pitch class, intervals: semitones above the root, flats: spell the root with a flat }.
export const MAJOR_TRIAD = [0, 4, 7];
export const MINOR_TRIAD = [0, 3, 7];
const CHORD_QUALITIES = { '0,4,7': ['', 'major'], '0,3,7': ['m', 'minor'], '0,3,6': ['dim', 'diminished'], '0,4,8': ['aug', 'augmented'], '0,4,6': ['(b5)', 'major flat five'], '0,2,7': ['sus2', 'suspended second'], '0,5,7': ['sus4', 'suspended fourth'] };

// The seven-note scale a key builds its chords from: pentatonic, blues and chromatic scales borrow major's or natural minor's.
export function chordScale(scale) { return scaleIntervals(scale).length === 7 ? scale : (isMinorLike(scale) ? 'Natural Minor' : 'Major'); }
// The 7 chords of a key: a triad on each scale note, from every other note of the scale.
export function diatonicChords(tonic, scale) {
  tonic = mod12(tonic);
  const flats = keyPrefersFlats(tonic, scale);
  const steps = scaleIntervals(chordScale(scale));
  const chords = [];
  for (let degree = 0; degree < 7; degree++) {
    const root = steps[degree];
    const third = steps[(degree + 2) % 7] + (degree + 2 >= 7 ? 12 : 0);
    const fifth = steps[(degree + 4) % 7] + (degree + 4 >= 7 ? 12 : 0);
    chords.push({ root: (tonic + root) % 12, intervals: [0, third - root, fifth - root], flats });
  }
  return chords;
}
// The 8 chord strips: the key's 7 chords, then one common borrowed chord. Major-type keys add the major chord on the
// lowered 7th (B flat in C major), minor-type keys the major chord on the 5th (E major in A minor); if the key
// already has that chord, the next most common one is used.
export function chordStripChords(tonic, scale) {
  tonic = mod12(tonic);
  const chords = diatonicChords(tonic, scale);
  const flats = keyPrefersFlats(tonic, scale);
  const candidates = isMinorLike(scale)
    ? [{ root: (tonic + 7) % 12, intervals: MAJOR_TRIAD, flats }, { root: (tonic + 5) % 12, intervals: MAJOR_TRIAD, flats }, { root: (tonic + 10) % 12, intervals: MAJOR_TRIAD, flats: true }]
    : [{ root: (tonic + 10) % 12, intervals: MAJOR_TRIAD, flats: true }, { root: (tonic + 5) % 12, intervals: MINOR_TRIAD, flats }, { root: (tonic + 3) % 12, intervals: MAJOR_TRIAD, flats: true }];
  const have = new Set(chords.map((c) => `${c.root}|${c.intervals.join(',')}`));
  for (const candidate of candidates) if (!have.has(`${candidate.root}|${candidate.intervals.join(',')}`)) return [...chords, candidate];
  return [...chords, chords[0]];
}
// "B flat major", "F sharp diminished" (short: "Bb", "F#dim").
export function chordName(chord, short = false) {
  const root = (short ? (chord.flats ? FLAT_NAMES : SHARP_NAMES) : (chord.flats ? SPOKEN_FLAT : SPOKEN_SHARP))[chord.root];
  const quality = CHORD_QUALITIES[chord.intervals.join(',')];
  if (!quality) { // an unusual chord from an exotic scale: name its notes
    const names = chord.flats ? SPOKEN_FLAT : SPOKEN_SHARP;
    return `${root} chord, ${chord.intervals.map((i) => names[(chord.root + i) % 12]).join(', ')}`;
  }
  return short ? root + quality[0] : `${root} ${quality[1]}`;
}
