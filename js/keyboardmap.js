// Musical typing: playing notes with the computer's keyboard (keyboard_map.py).
//
// Piano layout:
//     A S D F G H J K L ; '   white keys, starting at C
//     W E   T Y U   O P       black keys
//     Z / X                   octave down / up
//     C / V                   velocity down / up
//
// Scale layout: the home row plays the song's current scale, starting on the key's root note: A is the
// root, S the 2nd note of the scale, and so on. The top row (W E T Y U O P) carries on upward where the
// apostrophe leaves off. The scale follows key changes in the song, unless a scale is chosen in the
// keyboard controls (it then starts on the song key's root note).
//
// Chord strips layout: A S D F G H J K play eight chords, the key's seven chords and then a borrowed one,
// each with its root in the bass. Number keys 1 to 8 play just the bass note of each chord.
//
// Drum layout (used automatically when the track's instrument is a drum kit): each key plays a named drum.
//
// Keys are named here by the letter a US keyboard has in that place, as on Windows. The page reads keys by
// their place on the keyboard (KeyboardEvent.code), so the layouts keep their shape on every keyboard;
// CODE_CHARS turns a place into its letter here.

import * as T from './players/theory.js';
import * as Ch from './players/chords.js';

export const CODE_CHARS = {
  KeyA: 'a', KeyW: 'w', KeyS: 's', KeyE: 'e', KeyD: 'd', KeyF: 'f', KeyT: 't', KeyG: 'g', KeyY: 'y', KeyH: 'h', KeyU: 'u', KeyJ: 'j',
  KeyK: 'k', KeyO: 'o', KeyL: 'l', KeyP: 'p', Semicolon: ';', Quote: "'", KeyQ: 'q', KeyI: 'i',
  KeyZ: 'z', KeyX: 'x', KeyC: 'c', KeyV: 'v', KeyB: 'b',
  Digit1: '1', Digit2: '2', Digit3: '3', Digit4: '4', Digit5: '5', Digit6: '6', Digit7: '7', Digit8: '8',
};
export const CHAR_CODES = Object.fromEntries(Object.entries(CODE_CHARS).map(([code, char]) => [char, code]));

export const PIANO_KEYS = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14, p: 15, ';': 16, "'": 17 };
export const SCALE_KEYS = ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', ';', "'", 'w', 'e', 't', 'y', 'u', 'o', 'p'];

// key: [General MIDI drum note, spoken name]
export const DRUM_KEYS = {
  a: [36, 'kick'], s: [38, 'snare'], d: [42, 'closed hi-hat'], f: [46, 'open hi-hat'], g: [44, 'hi-hat pedal'], h: [45, 'low tom'],
  j: [48, 'middle tom'], k: [50, 'high tom'], l: [49, 'crash cymbal'], ';': [51, 'ride cymbal'], "'": [53, 'ride bell'],
  w: [37, 'side stick'], e: [40, 'second snare'], t: [41, 'floor tom'], y: [57, 'second crash cymbal'], u: [52, 'china cymbal'],
  o: [55, 'splash cymbal'], p: [39, 'hand clap'], q: [56, 'cowbell'], i: [54, 'tambourine'],
};
export const DRUM_NAMES = Object.fromEntries(Object.values(DRUM_KEYS).map(([note, name]) => [note, name]));

export const VELOCITY_STEPS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 127];
export const DEFAULT_VELOCITY = 100;
export const DEFAULT_BASE = T.MIDDLE_C; // the A key plays middle C (C3)
export const LOWEST_BASE = 0; // C-2
export const HIGHEST_BASE = 108; // C7: keeps the top keys at or below 127

export const MODE_PIANO = 'piano';
export const MODE_SCALE = 'scale';
export const MODE_CHORDS = 'chords';
export const MODES = [MODE_PIANO, MODE_SCALE, MODE_CHORDS]; // the order B cycles through
export const MODE_NAMES = { [MODE_PIANO]: 'Piano', [MODE_SCALE]: 'Scale', [MODE_CHORDS]: 'Chord strips' };

export const CHORD_KEYS = ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k']; // chord strips 1 to 8
export const BASS_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8']; // the bass note of each strip

export const OCTAVES = []; // -2 to 7
for (let o = T.noteOctave(LOWEST_BASE); o <= T.noteOctave(HIGHEST_BASE); o++) OCTAVES.push(o);
export const DRUM_OCTAVE_WORDS = 'The Drum layout does not use the octave'; // A is always the kick

// Musician Forge's own kits put different sounds on a few notes.
export const DUBSTEP_KIT_PROGRAM = 100;
export const HOUSE_KIT_PROGRAM = 101;
export const TRAP_KIT_PROGRAM = 102;
// The notes each of Musician Forge's own kits has (any other note is silent in it). Other kits have every drum note.
export const KIT_NOTES = {
  [DUBSTEP_KIT_PROGRAM]: new Set([35, 36, 37, 38, 39, 40, 41, 42, 44, 45, 46, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57]),
  [HOUSE_KIT_PROGRAM]: new Set([35, 36, 37, 38, 39, 40, 41, 42, 44, 45, 46, 48, 49, 50, 51, 53, 54, 56, 57]),
  [TRAP_KIT_PROGRAM]: new Set([35, 36, 37, 38, 39, 40, 41, 42, 44, 45, 46, 48, 49, 50, 51, 54, 56, 57]),
};
export const KIT_DRUM_NAMES = {
  [DUBSTEP_KIT_PROGRAM]: { 35: 'deep 808 kick', 37: 'rim snap', 40: 'clap snare', 52: 'impact', 54: 'shaker', 55: 'riser', 56: '808 cowbell', 57: 'reverse cymbal' },
  [HOUSE_KIT_PROGRAM]: { 35: 'soft kick', 54: 'shaker', 56: '808 cowbell' },
  [TRAP_KIT_PROGRAM]: { 35: '808 bass', 54: 'shaker', 56: '808 cowbell', 57: 'reverse cymbal' },
};

// Spoken name of a drum note; kitProgram picks a kit's own names where they differ.
export function drumName(note, kitProgram = null) {
  const special = KIT_DRUM_NAMES[kitProgram] || {};
  return special[note] || DRUM_NAMES[note] || `drum note ${T.noteName(note)}`;
}

// Turns key presses into notes.
export class MusicalTyping {
  constructor() {
    this.mode = MODE_PIANO;
    this.base = DEFAULT_BASE;
    this.velocity = DEFAULT_VELOCITY;
    this.scale = ''; // empty: follow the song's key; otherwise a scale name on the key's root note
    this.customStrips = null; // a function giving the song's own chord strips (or null: the key's)
  }

  // -- settings -------------------------------------------------------
  get octave() { return T.noteOctave(this.base); }
  octaveDown() { if (this.base - 12 >= LOWEST_BASE) { this.base -= 12; return true; } return false; }
  octaveUp() { if (this.base + 12 <= HIGHEST_BASE) { this.base += 12; return true; } return false; }
  velocityDown() { const lower = VELOCITY_STEPS.filter((v) => v < this.velocity); if (lower.length) { this.velocity = lower[lower.length - 1]; return true; } return false; }
  velocityUp() { const higher = VELOCITY_STEPS.filter((v) => v > this.velocity); if (higher.length) { this.velocity = higher[0]; return true; } return false; }
  // Octave of the A key (C3 is octave 3). Returns false if out of range.
  setOctave(octave) {
    const base = (Math.trunc(octave) + 2) * 12;
    if (!(base >= LOWEST_BASE && base <= HIGHEST_BASE)) return false;
    this.base = base;
    return true;
  }
  setVelocity(velocity) { this.velocity = Math.max(1, Math.min(127, Math.trunc(velocity))); }
  // B key: piano, then scale, then chord strips, then piano again.
  toggleMode() { this.mode = MODES.includes(this.mode) ? MODES[(MODES.indexOf(this.mode) + 1) % MODES.length] : MODE_PIANO; return this.mode; }

  // "Octave 3, the A key plays C 3". Only the Piano layout's A key plays C: in the Scale layout it plays the
  // scale's root note, and in the Chord strips layout a chord with its bass an octave lower. In the lowest octave a
  // bass note would be below the lowest note, so the number keys play each chord's lowest note. drums: the Drum
  // layout, where the octave changes nothing (A is always the kick).
  describeOctave(drums = false) {
    if (drums) return `Octave ${this.octave}. ${DRUM_OCTAVE_WORDS}`;
    if (this.mode === MODE_SCALE) return `Octave ${this.octave}, the A key plays the scale's root note`;
    if (this.mode === MODE_CHORDS) {
      if (this.octave <= OCTAVES[0]) return `Octave ${this.octave}, the chords play in octave ${this.octave}, and the number keys play each chord's lowest note`;
      return `Octave ${this.octave}, the chords play in octave ${this.octave} with their bass notes in octave ${this.octave - 1}`;
    }
    return `Octave ${this.octave}, the A key plays ${T.spokenNoteName(this.base)}`;
  }

  // -- scales and chords ---------------------------------------------
  // The scale the keyboard plays: the chosen one, or the song key's own.
  scaleFor(key) { return T.SCALE_NAMES.includes(this.scale) ? this.scale : key.scale; }
  // The 8 chord strips: the ones you chose (the Chord strips window), or the song key's at the playhead.
  // One of your own carries its chord type and bass note along: { root, intervals, flats, bass, quality }.
  chordsFor(key) {
    const own = typeof this.customStrips === 'function' ? this.customStrips() : null;
    if (own && own.length) {
      const flats = key ? T.keyPrefersFlats(key.tonic, key.scale) : false;
      return own.map(([root, quality, bass]) => ({ root, intervals: Ch.intervals(Ch.change(0, root, quality)), flats, bass, quality, custom: true }));
    }
    return T.chordStripChords(key.tonic, this.scaleFor(key));
  }
  // A chord's notes: its root in the bass, then the chord inside the keyboard's octave. Keeping every chord in the
  // same octave makes moving between them smooth, the way chord strips sound.
  chordVoicing(chord) {
    const low = chord.bass === undefined ? null : chord.bass;
    const bass = this.base - 12 + ((low === null ? chord.root : low) % 12);
    const upper = chord.intervals.map((i) => this.base + ((chord.root + i) % 12)).sort((a, b) => a - b);
    return [bass, ...upper].filter((n) => n >= 0 && n <= 127);
  }

  // -- notes ------------------------------------------------------------
  // Every note a key plays (a chord strip plays several), or [] if it plays none. key: the song's key at the
  // playhead (needed for the scale and chord strips layouts).
  notesForKey(char, key = null, drums = false) {
    char = (char || '').toLowerCase();
    if (drums) { const entry = DRUM_KEYS[char]; return entry ? [entry[0]] : []; }
    let note;
    if (this.mode === MODE_CHORDS && key !== null) {
      if (CHORD_KEYS.includes(char)) return this.chordVoicing(this.chordsFor(key)[CHORD_KEYS.indexOf(char)]);
      if (BASS_KEYS.includes(char)) return this.chordVoicing(this.chordsFor(key)[BASS_KEYS.indexOf(char)]).slice(0, 1);
      return [];
    }
    if (this.mode === MODE_SCALE && key !== null) {
      if (!SCALE_KEYS.includes(char)) return [];
      const degree = SCALE_KEYS.indexOf(char);
      const intervals = T.scaleIntervals(this.scaleFor(key));
      const root = this.base + key.tonic;
      note = root + 12 * Math.floor(degree / intervals.length) + intervals[degree % intervals.length];
    } else {
      if (!(char in PIANO_KEYS)) return [];
      note = this.base + PIANO_KEYS[char];
    }
    return note >= 0 && note <= 127 ? [note] : [];
  }
  // The chord a chord-strip key or number key plays, or null.
  chordForKey(char, key) {
    char = (char || '').toLowerCase();
    if (this.mode !== MODE_CHORDS || key === null) return null;
    for (const keys of [CHORD_KEYS, BASS_KEYS]) if (keys.includes(char)) return this.chordsFor(key)[keys.indexOf(char)];
    return null;
  }
}

// The Octave choice's items (and the Keyboard menu's Octave items), one for each of OCTAVES in order: what the
// octave means in this layout, in the words of describeOctave, made short.
export function octaveChoices(mode = MODE_PIANO, drums = false) {
  return OCTAVES.map((octave) => {
    let meaning;
    if (drums) meaning = 'the Drum layout does not use the octave';
    else if (mode === MODE_SCALE) meaning = "the A key plays the scale's root note";
    else if (mode === MODE_CHORDS) meaning = octave <= OCTAVES[0] ? `chords in octave ${octave}, number keys play the lowest note` : `chords in octave ${octave}, bass notes in octave ${octave - 1}`;
    else meaning = `the A key plays C ${octave}`;
    return `${octave} (${meaning})`;
  });
}

export function isNoteKey(char, drums = false, mode = MODE_PIANO) {
  char = (char || '').toLowerCase();
  if (drums) return char in DRUM_KEYS;
  if (mode === MODE_SCALE) return SCALE_KEYS.includes(char);
  if (mode === MODE_CHORDS) return CHORD_KEYS.includes(char) || BASS_KEYS.includes(char);
  return char in PIANO_KEYS;
}

// "C major", "A minor with E in the bass", "G suspended fourth".
export function stripName(chord) {
  if (chord.custom) return Ch.name(Ch.change(0, chord.root, chord.quality, chord.bass), chord.flats);
  return T.chordName(chord);
}

// "A: C major. S: D minor. ..." for the 8 strips, then their bass keys. lowest: the lowest octave, where the number
// keys play each chord's lowest note instead of a bass note below it.
export function describeChordStrips(chords, lowest = false) {
  const parts = CHORD_KEYS.map((char, i) => `${char.toUpperCase()}: ${stripName(chords[i])}`);
  return `${parts.join('. ')}. ${lowest ? "Number keys 1 to 8 play each chord's lowest note." : 'Number keys 1 to 8 play the bass notes of these chords.'}`;
}

const DRUM_ORDER = ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', ';', "'", 'q', 'w', 'e', 't', 'y', 'u', 'i', 'o', 'p'];
const KEY_WORDS = { ';': 'semicolon', "'": 'apostrophe' };
export const keyWord = (char) => KEY_WORDS[char] || char.toUpperCase();

// What the Drum layout plays, key by key, and the keys Musician Forge's own kits change: lines of text.
export function drumLayoutLines() {
  const lines = ['Drum layout. Each key plays one drum:'];
  for (const char of DRUM_ORDER) lines.push(`${keyWord(char)}: ${DRUM_KEYS[char][1]}`);
  for (const [title, program] of [['Forge Dubstep Kit', DUBSTEP_KIT_PROGRAM], ['Forge House Kit', HOUSE_KIT_PROGRAM], ['Forge Trap Kit', TRAP_KIT_PROGRAM]]) {
    const special = KIT_DRUM_NAMES[program];
    const changed = DRUM_ORDER.filter((char) => DRUM_KEYS[char][0] in special).map((char) => [char, special[DRUM_KEYS[char][0]]]);
    if (changed.length) {
      lines.push('');
      lines.push(`${title}, one of Musician Forge's own kits, plays different sounds on these keys:`);
      for (const [char, name] of changed) lines.push(`${keyWord(char)}: ${name}`);
    }
  }
  return lines;
}

// Text describing a layout, for the Help menu.
export function layoutHelp(drums = false, mode = MODE_PIANO) {
  if (drums) return drumLayoutLines().join('\n');
  if (mode === MODE_SCALE) {
    return "Scale layout. The home row plays the song's scale from its root note: A is the root, S is the second note, D the third, and so on through apostrophe. "
      + 'The top row W E T Y U O P continues upward from there. The scale follows key changes in the song, unless you choose a scale in the keyboard controls. Z and X change octave.';
  }
  if (mode === MODE_CHORDS) {
    return "Chord strips layout. A S D F G H J and K play eight chords: the seven chords of the song's key, then one borrowed chord (B flat in C major, E major in A minor). Each chord has its root in the bass. "
      + 'Number keys 1 to 8 play just the bass note of each chord. The chords follow key changes. Z and X change octave. C and V change velocity. Control+J says which chord is on each key.';
  }
  return 'Piano layout. A S D F G H J K L semicolon and apostrophe are white keys starting at C. W E T Y U O and P are the black keys above them. Z and X change octave. C and V change velocity.';
}
