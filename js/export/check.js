// Where an export distorts, and the words that say so (Windows' exportcheck.py). With the safety limiter on (Windows
// 0.9.15) nothing is cut off: the words say where the limiter turned the mix down by more than 3 dB instead.

export const FADE_SECONDS_RANGE = [5, 30];
export const FADE_SECONDS_DEFAULT = 10;
export const CLIP_LEVEL = 0.999; // full scale: the file cannot hold more
const JOIN_SECONDS = 0.5; // moments closer than this are one stretch
const MOST_PLACES = 3, MOST_TRACKS = 3, NAMED_WITHIN_DB = 6;
export const DISTORTION_WORDS = (what) => ` There may be distortion in certain parts of the ${what}. Reducing track volumes will help with this.`;

// The safety limiter's numbers (js/engine/limiter.js), for the page, which does not load the engine's own files.
export const LIMITER_CEILING = Math.pow(10, -1 / 20);
export const LIMITER_WORKED_DB = 3.0;
export const LIMITER_WORKED_LEVEL = LIMITER_CEILING * Math.pow(10, LIMITER_WORKED_DB / 20);

export class ClipFinder {
  // threshold: the level from which a moment counts: full scale (CLIP_LEVEL), or with the safety limiter on
  // LIMITER_WORKED_LEVEL, where the limiter turns the mix down by more than 3 dB (Windows 0.9.15).
  constructor(rate, threshold = CLIP_LEVEL) { this.rate = rate; this.threshold = threshold; this.spans = []; this.join = Math.floor(JOIN_SECONDS * rate); }
  // levels: how loud each frame was before the limiter or full scale; startFrame: where the block starts in the file
  add(levels, startFrame) {
    const spans = this.spans, join = this.join, threshold = this.threshold;
    for (let i = 0; i < levels.length; i++) {
      const v = levels[i];
      if (!(v >= threshold)) continue;
      const frame = startFrame + i, last = spans[spans.length - 1];
      if (last && frame - last[1] <= join) { last[1] = frame; if (v > last[2]) last[2] = v; } else spans.push([frame, frame, v]);
    }
  }
  // [[start seconds, end seconds, loudest level]]
  windows() { return this.spans.map(([a, b, loud]) => [a / this.rate, (b + 1) / this.rate, loud]); }
}

export function decibelsOver(level) { return Math.max(0.1, 20 * Math.log10(Math.max(level, 1e-9))); }
// How many decibels the safety limiter turned a moment of this level down by (at least a tenth).
export function limitedDb(level) { return Math.max(0.1, level <= LIMITER_CEILING ? 0 : 20 * Math.log10(level / LIMITER_CEILING)); }
export function wholeDb(db) { return Math.max(1, Math.ceil(db - 1e-9)); }
// A track's volume (0 to 100; its loudness goes with the square) turned down by db decibels.
export function turnedDown(volume, db) { return Math.max(0, Math.floor(volume * Math.pow(10, -db / 40))); }

function barRanges(windows, timing) {
  const ranges = [];
  for (const [start, end] of windows) {
    const first = timing.barAt(Math.floor(timing.secondsToTick(start)));
    const last = timing.barAt(Math.floor(timing.secondsToTick(Math.max(start, end - 1e-6))));
    const prev = ranges[ranges.length - 1];
    if (prev && first <= prev[1] + 1) prev[1] = Math.max(prev[1], last); else ranges.push([first, last]);
  }
  return ranges;
}
// 'bar 61 (Section 5)' or 'bars 33 to 36 (Section 3)' or 'bars 15 to 18 (Sections 2 and 3)'
function placeWords(first, last, sectionNameAt) {
  const sections = [];
  for (let bar = first; bar <= last; bar++) { const name = sectionNameAt(bar); if (!sections.includes(name)) sections.push(name); }
  const where = sections.length > 2 ? `${sections[0]} to ${sections[sections.length - 1]}` : sections.join(' and ');
  return first === last ? `bar ${first} (${where})` : `bars ${first} to ${last} (${where})`;
}
function listWords(names) { return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`; }
export function placesWords(windows, timing, sectionNameAt) {
  const ranges = barRanges(windows, timing);
  const named = ranges.slice(0, MOST_PLACES).map(([a, b]) => placeWords(a, b, sectionNameAt));
  const more = ranges.length - named.length;
  if (more) named.push(`${more} more place${more === 1 ? '' : 's'}`);
  return listWords(named);
}

// A track's name, with its number when another track has the same name.
export function trackLabel(track, song) {
  const key = String(track.name).trim().toLowerCase();
  if (song.tracks.filter((t) => String(t.name).trim().toLowerCase() === key).length < 2) return track.name;
  const number = song.tracks.findIndex((t) => t.id === track.id) + 1;
  return number ? `track ${number}, ${track.name}` : track.name;
}

// The tracks to name: up to three of the loudest, within 6 dB of the loudest (Windows' _named). loudTracks:
// [[track, level there]], loudest first, or null.
export function namedTracks(loudTracks) {
  if (!loudTracks || !loudTracks.length || !(loudTracks[0][1] > 0)) return [];
  const floor = loudTracks[0][1] * Math.pow(10, -NAMED_WITHIN_DB / 20);
  return loudTracks.slice(0, MOST_TRACKS).filter(([, level]) => level >= floor).map(([t]) => t);
}

// The warning for a song mixed into one file. loudTracks: [[track, level there]], loudest first, or null.
// limited: the safety limiter was on (Windows 0.9.15): the windows are where it turned the mix down by more than
// 3 dB, so nothing was cut off; the words say how much it turned the mix down instead.
export function songWords(windows, song, timing, sectionNameAt, loudTracks, limited = false) {
  const loudest = Math.max(...windows.map((w) => w[2]));
  let words, over, fix;
  if (limited) {
    over = wholeDb(limitedDb(loudest));
    words = ` The safety limiter turned the mix down at ${placesWords(windows, timing, sectionNameAt)}: by up to about ${over} dB there, so it may sound squashed there.`;
    fix = 'would sound cleaner';
  } else {
    over = wholeDb(decibelsOver(loudest));
    words = ` It distorts at ${placesWords(windows, timing, sectionNameAt)}: up to about ${over} dB too loud there, so listen there.`;
    fix = 'should fix it';
  }
  const named = namedTracks(loudTracks);
  if (named.length) {
    const many = named.length > 1;
    const changes = named.map((t) => `${trackLabel(t, song)} from volume ${t.volume} to ${turnedDown(t.volume, over)}`).join(', ');
    words += ` The loudest track${many ? 's' : ''} there ${many ? 'are' : 'is'} ${listWords(named.map((t) => trackLabel(t, song)))}. Turning ${many ? 'them' : 'it'} down about ${over} dB (${changes}) ${fix}; export again to check.`;
  } else words += ` Turning the loudest tracks down about ${over} dB ${fix}; export again to check.`;
  return words;
}

// The warning for tracks exported on their own: found [[track, windows]] of the files that distort (limited: where
// the safety limiter turned them down by more than 3 dB, Windows 0.9.15).
export function tracksWords(found, song, timing, sectionNameAt, limited = false) {
  const parts = found.slice(0, MOST_TRACKS).map(([track, windows]) => {
    const loudest = Math.max(...windows.map((w) => w[2]));
    if (limited) {
      const over = wholeDb(limitedDb(loudest));
      return `${trackLabel(track, song)} at ${placesWords(windows, timing, sectionNameAt)}, turned down by up to about ${over} dB (volume ${track.volume} to ${turnedDown(track.volume, over)} would sound cleaner)`;
    }
    const over = wholeDb(decibelsOver(loudest));
    return `${trackLabel(track, song)} at ${placesWords(windows, timing, sectionNameAt)}, up to about ${over} dB too loud (volume ${track.volume} to ${turnedDown(track.volume, over)} fixes it)`;
  });
  const more = found.length - parts.length;
  if (more) parts.push(`${more} more track${more === 1 ? '' : 's'}`);
  if (limited) return ` The safety limiter: ${parts.join('; ')}. Export again to check.`;
  return ` Distortion: ${parts.join('; ')}. Export again to check.`;
}

// What to say after Stop when the safety limiter turned the mix down by more than 3 dB while it played (Windows
// 0.9.15, Session.limiter_words): how much, and the loudest tracks there. most: the most it turned the mix down,
// in decibels; loudTracks: [[track, level there]], loudest first.
export function limiterWords(most, loudTracks, song) {
  const db = wholeDb(most);
  let words = `The mix was too loud in places: the safety limiter turned it down by up to about ${db} dB`;
  const named = namedTracks(loudTracks);
  if (named.length) words += `. Turning ${listWords(named.map((t) => trackLabel(t, song)))} down about ${db} dB would sound cleaner`;
  else words += `. Turning the loudest tracks down about ${db} dB would sound cleaner`;
  return words;
}

export function lengthWords(seconds) {
  const total = Math.round(seconds), m = Math.floor(total / 60), s = total % 60;
  return `${m} minute${m === 1 ? '' : 's'} ${s} second${s === 1 ? '' : 's'}`;
}
