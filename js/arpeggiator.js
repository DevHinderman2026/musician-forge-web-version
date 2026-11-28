// The arpeggiator: plays the notes you hold one at a time, in time with the song (arpeggiator.py).
//
// This file only decides which notes to play and how fast. The sound engine does the timing
// (js/engine/core.js), so the notes land exactly on the beat, and while recording, every note the
// arpeggiator plays is recorded into the track. It uses no imports, so the engine can use it too.

const PPQ = 960;

export const PATTERNS = ['Up', 'Down', 'Up and down', 'Down and up', 'As played', 'Random'];
// [name shown in the keyboard controls, ticks between notes]
export const RATES = [
  ['Quarter notes', PPQ], ['Eighth notes', PPQ / 2], ['Eighth-note triplets', PPQ / 3], ['Sixteenth notes', PPQ / 4],
  ['Sixteenth-note triplets', PPQ / 6], ['Thirty-second notes', PPQ / 8],
];
export const RATE_NAMES = RATES.map((r) => r[0]);
export const MAX_OCTAVES = 4;
export const GATE = 0.8; // each note lasts 80 percent of the step, so the rhythm stays clear
export const DEFAULT_PATTERN = 'Up';
export const DEFAULT_RATE = 'Sixteenth notes';
export const OCTAVE_CHOICES = ['1 octave', '2 octaves', '3 octaves', '4 octaves'];

// What the engine needs: { pattern, stepTicks, octaves, gate }, with anything unknown replaced by the defaults.
export function makeSettings(pattern = DEFAULT_PATTERN, rate = DEFAULT_RATE, octaves = 1) {
  if (!PATTERNS.includes(pattern)) pattern = DEFAULT_PATTERN;
  const found = RATES.find((r) => r[0] === rate) || RATES.find((r) => r[0] === DEFAULT_RATE);
  return { pattern, stepTicks: found[1], octaves: Math.max(1, Math.min(MAX_OCTAVES, Math.trunc(octaves) || 1)), gate: GATE };
}

// One full cycle of the arpeggio, from the notes held (in the order they were pressed). Random returns the notes
// it chooses from; the engine picks among them.
export function sequence(held, pattern, octaves = 1) {
  if (!held.length) return [];
  const base = pattern === 'As played' ? [...new Set(held)] : [...new Set(held)].sort((a, b) => a - b); // (As played keeps the playing order)
  const notes = [];
  for (let octave = 0; octave < Math.max(1, Math.trunc(octaves)); octave++) for (const n of base) if (n + 12 * octave >= 0 && n + 12 * octave <= 127) notes.push(n + 12 * octave);
  if (pattern === 'Down') return notes.reverse();
  if (pattern === 'Up and down') return [...notes, ...notes.slice(1, -1).reverse()]; // the top and bottom notes are not repeated
  if (pattern === 'Down and up') { const down = [...notes].reverse(); return [...down, ...down.slice(1, -1).reverse()]; }
  return notes; // Up, As played and Random
}

// Spoken summary, such as "up, sixteenth notes, 2 octaves".
export function describe(pattern, rate, octaves) {
  octaves = Math.trunc(octaves);
  return `${pattern.toLowerCase()}, ${rate.toLowerCase()}, ${octaves} octave${octaves === 1 ? '' : 's'}`;
}
