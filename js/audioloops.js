// Looping recordings on audio tracks around section edits and newer recordings: a port of the Windows
// audioloops.py (0.9.11).
//
// A looping recording works as a looping region on an instrument track does. Around bars put in or taken out
// in the middle of its playing it plays as it did up to them, inserted bars are empty for it, and after them the
// rest of its playing carries on from the same point in the recording, in step with the music it played with,
// and stops where it stopped. A section added at the end of the song: a recording looping until the next region
// (or the end of the song) stops where the song ended. Copied bars hold what a looping recording plays in them,
// and a looping recording copied with them stays inside them. A newer recording made over its repeats cuts it
// only there: after the new recording it carries on.
//
// A recording plays in seconds and the song in bars, so all of it is worked out in frames of the recording's
// playing (its repeats one after another), on the timeline as it was before the edit. What carries a loop on are
// pieces: copies of the recording, each with its own start in it (offset), length and loops. A piece starts on a
// whole tick. After whole repeats those repeats play on into the next one up to the first whole tick, and the
// piece carries on from exactly the frame there, so nothing is skipped and nothing plays twice.
//
// `timeline` here is a Timing (song.js) of the song as it is at that moment.

import { A, AUDIO_RATE, Timing, audioTake, audioFrames, audioEndTick, songEndTick } from './song.js';
import { audioRegionRepeats, MAX_LOOPS } from './regions.js';
import { pyRound } from './effects.js';

export const PIECES = 'The looping recording is cut into pieces, so it sounds as it did';
export const PIECES_MANY = 'The looping recordings are cut into pieces, so they sound as they did';
const TOLERANCE = 2; // frames: a point this close to where a repeat starts or ends is that point (rounding)

// What an edit carried on of the looping regions it went through (insertClip and deleteBars add to one given as
// loopsPlaced): [track, the regions placed, the region as it was, p, q, until], as continueLoop has them.
// written: whether one of them was written out as notes. recordings: how many looping recordings it cut into
// pieces. kept: the same for the part of a repeat kept just before inserted or deleted bars.
export class LoopsCarriedOn extends Array {
  constructor() { super(); this.written = false; this.matched = false; this.recordings = 0; this.kept = []; this.keptWritten = false; this.cutRecordings = new Set(); }
  static get [Symbol.species]() { return Array; }
}

// A copy's piece of a looping recording remembers the loop it carries on, until it is put somewhere.
const LOOP_SOURCE = new WeakMap();
// A copy of a recording that keeps that mark (as Python's deepcopy keeps the attribute).
export function cloneRegion(region) { const made = structuredClone(region); if (LOOP_SOURCE.has(region)) LOOP_SOURCE.set(made, LOOP_SOURCE.get(region)); return made; }

// What is said when an edit cut `count` looping recordings into pieces ('' for none).
export function piecesWords(count) { return !count ? '' : count === 1 ? PIECES : PIECES_MANY; }
// '. The looping recording is cut into pieces, so it sounds as it did' after an edit that cut one, else ''.
export function wordsAfter(placed) { const count = placed ? (placed.recordings || 0) : 0; return count ? `. ${piecesWords(count)}` : ''; }

// Tell a LoopsCarriedOn which looping recordings an edit cut into pieces, so the session says how many: each one
// once, however many steps of the edit cut it.
function count(placed, recordings) {
  if (placed !== null && placed !== undefined && recordings.size) {
    placed.cutRecordings = new Set([...(placed.cutRecordings || []), ...recordings]);
    placed.recordings = placed.cutRecordings.size;
  }
}
// Which recording a looping recording, or a piece of one (a copy of it), is: its takes' files.
const recording = (region) => JSON.stringify(region[A.TAKES].map((take) => take[0]));
const sortRegions = (track) => track.regions.sort((a, b) => a[A.TICK] - b[A.TICK]);

// [recording, the tick where its playing stops] for each looping recording on an audio track.
export function looping(track, timeline, songEnd) {
  if (track.kind !== 'audio') return [];
  const found = [];
  track.regions.forEach((region, index) => { if (region[A.LOOPS] !== 1 && audioFrames(region) > 0) found.push([region, audioRegionRepeats(track, index, timeline, songEnd)[1]]); });
  return found;
}

// How many frames of a recording's playing (its repeats one after another) come before `tick`.
export function framesAt(timeline, region, tick) { return pyRound((timeline.tickToSeconds(tick) - timeline.tickToSeconds(region[A.TICK])) * AUDIO_RATE); }

// The pieces that play frames first .. last of a looping recording's playing (counted from its start; `last` is
// where its playing stops), each with the point in the recording it has: [[frames from `first` to where the piece
// starts, offset, length, loops]], offset and length in frames of the recording.
// First comes the rest of the repeat that `first` falls in (none where a repeat starts), then the recording
// itself, looping the repeats left. carryOn true: that keeps the loop's setting (the count left, or 0), so
// whatever stopped it still stops it there; it needs a whole repeat before `last`. Otherwise the pieces end
// exactly at `last`: whole repeats (at most MAX_LOOPS in one piece), then the part of one that `last` cuts.
export function pieces(region, first, last, carryOn = true) {
  const length = audioFrames(region);
  if (length <= 0 || last - first <= TOLERANCE) return [];
  const from = Math.max(0, first);
  let repeat = Math.floor(from / length), into = from - repeat * length;
  if (into <= TOLERANCE) into = 0;
  else if (into >= length - TOLERANCE) { repeat += 1; into = 0; }
  let left = region[A.LOOPS] === 0 ? null : region[A.LOOPS] - repeat; // repeats still to start, with this one
  if (left !== null && left <= 0) return [];
  const span = last - first;
  const found = [];
  let at = 0;
  if (into) {
    found.push([0, region[A.OFFSET] + into, Math.min(length - into, span), 1]);
    at = length - into;
    left = left === null ? null : left - 1;
  }
  if (carryOn && span - at >= length && (left === null || left > 0)) {
    found.push([at, region[A.OFFSET], region[A.LENGTH], left === null ? 0 : left]);
    return found;
  }
  while ((left === null || left > 0) && span - at > TOLERANCE) {
    let whole = Math.floor((span - at) / length);
    if (left !== null) whole = Math.min(whole, left);
    if (whole <= 0) { found.push([at, region[A.OFFSET], span - at, 1]); break; } // the part of a repeat that `last` cuts
    const n = Math.min(whole, MAX_LOOPS);
    found.push([at, region[A.OFFSET], region[A.LENGTH], n]);
    at += n * length;
    left = left === null ? null : left - n;
  }
  return found;
}

// A copy of `region` with another place, start in the recording, length and loops.
function shaped(region, tick, offset, length, loops) { const made = [...region]; made[A.TICK] = tick; made[A.OFFSET] = offset; made[A.LENGTH] = length; made[A.LOOPS] = loops; return made; }
// The tick where the engine stops a recording's count of repeats, with no recording after it.
function countStops(timeline, region) { return audioRegionRepeats({ regions: [region] }, 0, timeline, 0)[1]; }
// The song sample where a recording placed at `tick` starts, as the engine places it.
function sampleOf(timeline, tick) { return pyRound(timeline.tickToSeconds(tick) * AUDIO_RATE); }
// The first whole tick at song sample `sample` or after it.
function tickFrom(timeline, sample) {
  let tick = Math.max(0, Math.floor(timeline.secondsToTick(sample / AUDIO_RATE)));
  while (sampleOf(timeline, tick) < sample) tick += 1;
  while (tick > 0 && sampleOf(timeline, tick - 1) >= sample) tick -= 1;
  return tick;
}
// `sample`, or the sample of a whole tick within TOLERANCE frames of it.
function onATick(timeline, sample) {
  const exact = sampleOf(timeline, pyRound(timeline.secondsToTick(sample / AUDIO_RATE)));
  return Math.abs(exact - sample) <= TOLERANCE ? exact : sample;
}
// Whether a piece from pieces() [frames, offset, length, loops] plays whole repeats of `region`.
function wholeRepeats(entry, region) { return entry[1] === region[A.OFFSET] && entry[2] === region[A.LENGTH] && entry[3] >= 1; }
// Whether a piece from pieces() plays the start of one repeat of `region`, not all of it.
function partOfOne(entry, region) { return entry[1] === region[A.OFFSET] && entry[3] === 1 && entry[2] > 0 && entry[2] < audioFrames(region); }

// Whole repeats of a looping recording, entry [tick, offset, length, loops], each beginning exactly where the one
// before it ends, then the part of the next repeat that plays up to song sample `end`. That part cannot begin
// exactly where they end as a piece of its own, which starts on a whole tick: so the repeats play one more, which
// goes on into that next repeat up to the first whole tick, and the part (a piece) plays the rest of it from that
// tick, trimmed in frames from the exact time. Returns [the entry with one more repeat, the piece [tick, offset,
// length, 1], its tick]; [the entry, null, that tick] when less than TOLERANCE frames of the part would be left
// after that tick; null where they end on a whole tick or cannot play one more.
function partAfterRepeats(timeline, region, entry, end) {
  const [tick, offset, length, loops] = entry.map((value) => Math.trunc(value));
  const repeats = shaped(region, tick, offset, length, loops + 1);
  const each = audioFrames(repeats);
  if (each <= 0) return null;
  const boundary = sampleOf(timeline, tick) + loops * each; // where the whole repeats end and the next begins
  const at = tickFrom(timeline, boundary);
  const into = sampleOf(timeline, at) - boundary; // frames of the next repeat before that tick
  if (into === 0) return null;
  const rest = Math.min(end - sampleOf(timeline, at), each - into);
  if (rest <= TOLERANCE) return [[tick, offset, length, loops], null, at];
  if (repeats[A.LOOPS] > MAX_LOOPS || audioEndTick(timeline, repeats) > at || countStops(timeline, repeats) < at) return null;
  return [[tick, offset, length, repeats[A.LOOPS]], [at, offset + into, rest, 1], at];
}

// A piece of `region` playing a count of its repeats (entry: [tick, offset, length, loops]), with more of the loop
// from tick `upto`, where those repeats end: [a piece playing what the engine leaves out of them before it], or [].
function restOfRepeats(timeline, region, entry, upto) {
  const piece = shaped(region, entry[0], entry[1], entry[2], entry[3]);
  const stops = countStops(timeline, piece), each = audioFrames(piece);
  const into = framesAt(timeline, piece, stops) - (piece[A.LOOPS] - 1) * each; // where in its last repeat it stops
  const room = framesAt(timeline, piece, upto) - framesAt(timeline, piece, stops);
  if (stops >= upto || !(into >= 0 && into < each - TOLERANCE) || room <= TOLERANCE) return [];
  return [[stops, piece[A.OFFSET] + into, Math.min(each - into, room), 1]];
}

// Where pieces (from pieces()) of `region` go from `tick`: [[tick, offset, length, loops]], each where the frames
// before it end (in seconds on `timeline`, to the nearest tick). A piece that plays once ends no later than where
// the next one starts, or than where its frames end. The part of a repeat after whole repeats carries on from
// exactly where they end (partAfterRepeats).
function laidOut(timeline, tick, found, region) {
  const start = timeline.tickToSeconds(tick);
  const ticks = found.map(([frames]) => (!frames ? Math.trunc(tick) : pyRound(timeline.secondsToTick(start + frames / AUDIO_RATE))));
  let last = null;
  if (found.length > 1 && wholeRepeats(found[found.length - 2], region) && partOfOne(found[found.length - 1], region)) {
    const [frames, , length] = found[found.length - 1];
    last = partAfterRepeats(timeline, region, [ticks[ticks.length - 2], ...found[found.length - 2].slice(1)], onATick(timeline, sampleOf(timeline, tick) + frames + length));
  }
  const take = audioTake(region);
  const available = take ? take[1] : 0;
  const laid = [];
  for (let number = 0; number < found.length; number++) {
    let [frames, offset, length, loops] = found[number];
    if (last !== null && number === found.length - 2) {
      const [whole, part, at] = last;
      laid.push(whole);
      if (part !== null) laid.push(part); // (the repeats play on up to it: none of them is missing)
      else if (whole[3] > 1) laid.push(...restOfRepeats(timeline, region, whole, at));
      break;
    }
    if (loops === 1) {
      const heard = length || Math.max(0, available - offset); // (length 0: to the end of the recording)
      const end = number + 1 < found.length ? timeline.tickToSeconds(ticks[number + 1]) : start + (frames + heard) / AUDIO_RATE;
      const room = pyRound((end - timeline.tickToSeconds(ticks[number])) * AUDIO_RATE);
      if (room > 0 && room < heard) length = room;
    }
    laid.push([ticks[number], Math.trunc(offset), Math.trunc(length), Math.trunc(loops)]);
    if (loops > 1 && number + 1 < found.length) laid.push(...restOfRepeats(timeline, region, laid[laid.length - 1], ticks[number + 1])); // (where the engine stops the count)
  }
  return laid;
}

// Put pieces (from pieces()) of a recording on its track from `tick`. Each is a copy of the recording (`region`,
// as it was) with its own start in it, length and loops. Returns them.
export function place(track, timeline, region, found, tick) { return put(track, region, laidOut(timeline, tick, found, region)); }
function put(track, region, laid) {
  const placed = [];
  for (const [at, offset, length, loops] of laid) {
    const piece = shaped(structuredClone(region), at, offset, length, loops);
    track.regions.push(piece);
    placed.push(piece);
  }
  if (placed.length) sortRegions(track);
  return placed;
}

// Make a looping recording on the track stop after `played` frames of its playing, keeping everything before as
// it was: its whole repeats, then a piece with the part of the next one (inside its first play it is trimmed there
// and plays once). cutThere: a recording starts there, after its first play, and cuts it as one always did: Loops
// 0 stays, and a count comes down to the repeats heard. endsThere: the song ends there, where Loops 0 stops it
// too. Returns the pieces added.
export function stopAt(track, timeline, region, played, endsThere = false, cutThere = false) {
  const length = audioFrames(region);
  if (length <= 0 || played <= TOLERANCE || region[A.LOOPS] === 1) return [];
  if (region[A.LOOPS] > 1 && played >= region[A.LOOPS] * length - TOLERANCE) return []; // it had stopped by then
  const was = structuredClone(region);
  if (played >= length - TOLERANCE && (cutThere || (endsThere && region[A.LOOPS] === 0))) {
    if (region[A.LOOPS] > 1) {
      region[A.LOOPS] = Math.max(1, Math.min(region[A.LOOPS], Math.ceil((played - TOLERANCE) / length)));
      if (region[A.LOOPS] > 1 && region[A.LOOPS] < was[A.LOOPS]) return fromItsStop(track, timeline, region, was, played, played) || []; // (the engine may stop that count before the cut)
    }
    return [];
  }
  let found = pieces(was, 0, played, false);
  if (!found.length) return [];
  [, region[A.OFFSET], region[A.LENGTH], region[A.LOOPS]] = found[0]; // the recording itself: what it plays first
  if (found.length === 2 && wholeRepeats(found[0], was) && partOfOne(found[1], was)) {
    // its whole repeats, then part of the next one: it plays on into that one up to a whole tick, where a piece
    // carries on from exactly the right frame
    const last = partAfterRepeats(timeline, was, [region[A.TICK], ...found[0].slice(1)], onATick(timeline, sampleOf(timeline, region[A.TICK]) + played));
    if (last !== null) {
      const [whole, part] = last;
      if (part !== null) { region[A.LOOPS] = whole[3]; return put(track, was, [part]); }
      played = region[A.LOOPS] * length; found = found.slice(0, 1); // (less than a tick of it: left out)
    }
  }
  if (region[A.LOOPS] > 1) {
    const made = fromItsStop(track, timeline, region, was, region[A.LOOPS] * length, played);
    if (made !== null) return made;
  }
  return place(track, timeline, was, found.slice(1), region[A.TICK]);
}

// stopAt, for a count of a looping recording's repeats that should play `repeats` frames of its playing: where
// the engine stops that count before, the rest of its playing up to `played`, in pieces from there; else null.
function fromItsStop(track, timeline, region, was, repeats, played) {
  const stops = countStops(timeline, region);
  const heard = framesAt(timeline, region, stops);
  if (heard >= repeats - TOLERANCE) return null;
  return place(track, timeline, was, pieces(was, heard, played, false), stops);
}

// Whether a recording starts at `tick` (and so cuts `region` there). sources (keepUncut's): a piece another loop
// got in this edit does not count; it starts where nothing did before.
function startsAt(track, tick, region, sources = null) {
  const key = sources && sources.size ? (sources.has(region) ? sources.get(region) : region) : null;
  return track.regions.some((r) => r[A.TICK] === tick && r !== region && !(sources && sources.size && sources.has(r) && sources.get(r) !== key));
}
// Whether the next recording cuts a looping recording exactly at `tick`, where bars go in or are taken out.
function cutExactlyAt(track, region, until, tick) { return region[A.TICK] < tick && tick === until && startsAt(track, tick, region); }

// After pieces went on an audio track: none of them cuts another looping recording. A looping recording that a
// piece of another loop would cut carries on from there in pieces of its own. sources: Map {piece: the loop it
// carries on}, for every piece the edit placed (the pieces this adds join it). caps: Map {recording: the tick it
// must stop by}. Returns the pieces added.
export function keepUncut(track, timeline, sources, songEnd, caps = null) {
  caps = caps === null ? new Map() : caps;
  const added = [];
  for (let round = 0; round < 64; round++) {
    const hit = cutByAnotherLoop(track, timeline, sources, songEnd, caps);
    if (hit === null) break;
    const [region, cut, until, key] = hit;
    const was = structuredClone(region);
    const found = pieces(was, framesAt(timeline, region, cut), framesAt(timeline, region, until), false);
    const made = place(track, timeline, was, found, cut);
    made.push(...stopAt(track, timeline, region, framesAt(timeline, region, cut), false, true));
    for (const piece of made) {
      sources.set(piece, key);
      if (caps.has(region)) caps.set(piece, caps.get(region));
    }
    added.push(...made);
  }
  return added;
}
// [a looping recording, where a piece of another loop cuts it, where it would stop without them, its loop] for
// the first such recording on the track, or null.
function cutByAnotherLoop(track, timeline, sources, songEnd, caps) {
  for (let index = 0; index < track.regions.length; index++) {
    const region = track.regions[index];
    if (region[A.LOOPS] === 1 || audioFrames(region) <= 0) continue;
    const key = sources.has(region) ? sources.get(region) : region;
    const foreign = (r) => sources.has(r) && sources.get(r) !== key;
    const until = audioRegionRepeats(track, index, timeline, songEnd)[1];
    if (!track.regions.some((r) => r[A.TICK] === until && foreign(r))) continue;
    const shadow = { ...track, regions: track.regions.filter((r) => !foreign(r)) };
    const mine = shadow.regions.indexOf(region);
    const meant = Math.min(audioRegionRepeats(shadow, mine, timeline, songEnd)[1], caps.has(region) ? caps.get(region) : songEnd);
    if (meant > until) return [region, until, meant, key];
  }
  return null;
}

// The looping recordings that pieces carry on (each piece is a copy of its recording).
const loopsIn = (added) => new Set(added.map(recording));
const union = (into, more) => { for (const item of more) into.add(item); };
// Note that the pieces in `made` carry on the loop `key` (for keepUncut); returns them.
function from(sources, made, key) { for (const piece of made) sources.set(piece, key); return made; }

// ---- Bars inserted, deleted and copied (arrange.js) -----------------------------------------
// Before bars go in at atTick, while nothing has moved: the looping recordings playing there, as [Map {track id:
// [[recording, a copy of it, frames of its playing before atTick, frames it plays in all]]}, the song's end].
export function acrossInsert(song, atTick) {
  const timeline = new Timing(song), end = songEndTick(song);
  const found = new Map();
  for (const track of song.tracks) {
    const rows = looping(track, timeline, end).filter(([region, until]) => (region[A.TICK] < atTick && atTick < until) || cutExactlyAt(track, region, until, atTick))
      .map(([region, until]) => [region, structuredClone(region), framesAt(timeline, region, atTick), framesAt(timeline, region, until)]);
    if (rows.length) found.set(track.id, rows);
  }
  return [found, end];
}

// After `ticks` of bars went in at atTick (across: acrossInsert's): a looping recording that was playing there
// plays as it did up to them, they are empty for it, and the rest of its playing carries on after them from the
// same point in the recording. A looping recording that came in with them (a copied section's) stays inside
// them. placed: a LoopsCarriedOn, told how many recordings were cut into pieces (or null).
export function afterInsert(song, atTick, ticks, across, placed = null) {
  const [rows, oldEnd] = across;
  const timeline = new Timing(song);
  const after = atTick + ticks;
  const songEnd = Math.max(oldEnd, atTick) + ticks;
  const cut = new Set();
  for (const track of song.tracks) {
    if (track.kind !== 'audio') continue;
    const sources = new Map(), caps = new Map();
    for (const region of track.regions.filter((r) => atTick <= r[A.TICK] && r[A.TICK] < after)) {
      caps.set(region, after); // (it came in with the bars: it stays in them)
      if (LOOP_SOURCE.has(region)) { sources.set(region, LOOP_SOURCE.get(region)); LOOP_SOURCE.delete(region); } // (a copy's piece: copyPlayingIn)
    }
    for (const [region, was, played, total] of rows.get(track.id) || []) {
      const made = total > played ? place(track, timeline, was, pieces(was, played, total), after) : [];
      from(sources, made, region);
      made.push(...stopAt(track, timeline, region, played, false, startsAt(track, atTick, region, sources)));
      union(cut, loopsIn(from(sources, made, region)));
    }
    for (const region of track.regions.filter((r) => atTick <= r[A.TICK] && r[A.TICK] < after && r[A.LOOPS] !== 1)) {
      const index = track.regions.indexOf(region);
      if (audioRegionRepeats(track, index, timeline, songEnd)[1] > after) {
        const key = sources.has(region) ? sources.get(region) : region;
        const made = stopAt(track, timeline, region, framesAt(timeline, region, after), after >= songEnd, startsAt(track, after, region, sources));
        for (const piece of from(sources, made, key)) caps.set(piece, after);
        union(cut, loopsIn(made));
      }
    }
    union(cut, loopsIn(keepUncut(track, timeline, sources, songEnd, caps)));
  }
  count(placed, cut);
}

// Before ticks t0 .. t1 are deleted: the looping recordings whose playing reaches into them and out of them, as
// [Map {track id: [[recording, a copy of it, frames of its playing before t0, before t1, and in all]]}, the end].
export function acrossDelete(song, t0, t1) {
  const timeline = new Timing(song), end = songEndTick(song);
  const found = new Map();
  for (const track of song.tracks) {
    const rows = looping(track, timeline, end)
      .filter(([region, until]) => (region[A.TICK] < t1 && until > t0 && (region[A.TICK] < t0 || until > t1)) || cutExactlyAt(track, region, until, t0))
      .map(([region, until]) => [region, structuredClone(region), framesAt(timeline, region, t0), framesAt(timeline, region, t1), framesAt(timeline, region, until)]);
    if (rows.length) found.set(track.id, rows);
  }
  return [found, end];
}

// After ticks t0 .. t1 were deleted (across: acrossDelete's): a looping recording plays as it did up to t0, and
// the rest of its playing after t1 carries on from t0 from the same point in the recording (a loop that began in
// the deleted bars too). Where the deleted bars were whole repeats of it, it simply loops on: its count comes
// down by them. atTheEnd: the deleted bars ended the song.
export function afterDelete(song, t0, t1, across, atTheEnd, placed = null) {
  const [rows, oldEnd] = across;
  const timeline = new Timing(song);
  const songEnd = atTheEnd ? t0 : oldEnd - (t1 - t0);
  const cut = new Set();
  for (const track of song.tracks) {
    if (!rows.has(track.id)) continue;
    const sources = new Map();
    for (const [region, was, before, after, total] of rows.get(track.id)) {
      const length = audioFrames(was);
      const gone = (((after - before) % length) + length) % length;
      if (was[A.TICK] < t0 && before >= length - TOLERANCE && total > after && (gone <= TOLERANCE || gone >= length - TOLERANCE)) {
        // its own repeats after t0 are what played after t1: the same recording goes on looping
        if (region[A.LOOPS] > 1) region[A.LOOPS] -= pyRound((after - before) / length);
        continue;
      }
      const made = total > after ? place(track, timeline, was, pieces(was, after, total), t0) : [];
      from(sources, made, region);
      if (was[A.TICK] < t0) made.push(...stopAt(track, timeline, region, before, atTheEnd, startsAt(track, t0, region, sources)));
      union(cut, loopsIn(from(sources, made, region)));
    }
    union(cut, loopsIn(keepUncut(track, timeline, sources, songEnd)));
  }
  count(placed, cut);
}

// Before bars go in after the end of the song: a recording looping until the next region (or the end of the song)
// that the song's end stopped keeps playing exactly what it played, its whole repeats and then, in a piece of its
// own, the part of the next one the end cut.
export function stopAtTheEnd(song, placed = null) {
  const timeline = new Timing(song), end = songEndTick(song);
  const cut = new Set();
  for (const track of song.tracks) {
    const sources = new Map();
    for (const [region, until] of looping(track, timeline, end)) {
      if (region[A.LOOPS] === 0 && until === end && region[A.TICK] < end) {
        const made = stopAt(track, timeline, region, framesAt(timeline, region, end));
        union(cut, loopsIn(from(sources, made, region)));
      }
    }
    if (sources.size) union(cut, loopsIn(keepUncut(track, timeline, sources, end)));
  }
  count(placed, cut);
}

// moveSection, before anything moves: each looping recording whose playing goes on across one of `ticks` is cut
// there into pieces, so the bars between them move as they are.
export function splitAt(song, ticks, placed = null) {
  const timeline = new Timing(song), end = songEndTick(song);
  const cut = new Set();
  const lastTick = Math.max(...ticks);
  for (const track of song.tracks) {
    const sources = new Map();
    for (const [region, until] of looping(track, timeline, end)) {
      const inside = [...new Set(ticks.filter((t) => region[A.TICK] < t && t < until).map((t) => Math.trunc(t)))].sort((a, b) => a - b);
      if (!inside.length) continue;
      const was = structuredClone(region), total = framesAt(timeline, region, until);
      const made = [];
      inside.forEach((at, number) => {
        const last = number + 1 < inside.length ? framesAt(timeline, was, inside[number + 1]) : total;
        // (after the last of `ticks` its playing stays where it is and keeps the loop's setting; pieces that move
        // end exactly where it stopped, as a copy's do)
        made.push(...place(track, timeline, was, pieces(was, framesAt(timeline, was, at), last, at === lastTick), at));
      });
      from(sources, made, region);
      made.push(...stopAt(track, timeline, region, framesAt(timeline, region, inside[0]), false, startsAt(track, inside[0], region, sources)));
      union(cut, loopsIn(from(sources, made, region)));
    }
    if (sources.size) union(cut, loopsIn(keepUncut(track, timeline, sources, end)));
  }
  count(placed, cut);
}

// extract: what each looping recording that began before ticks t0 .. t1 plays in them, as pieces in the copy
// (regions: the copy's, Map {track id: [[tick from t0, recording]]}), from the same point in the recording, so
// the copy sounds like the bars it copies.
export function copyPlayingIn(song, t0, t1, regions, placed = null) {
  const timeline = new Timing(song), end = songEndTick(song);
  const cut = new Set();
  for (const track of song.tracks) {
    for (const [region, until] of looping(track, timeline, end)) {
      if (!(region[A.TICK] < t0 && t0 < until)) continue;
      const found = pieces(region, framesAt(timeline, region, t0), framesAt(timeline, region, Math.min(until, t1)), false);
      for (const [tick, offset, length, loops] of laidOut(timeline, t0, found, region)) {
        const piece = structuredClone(region);
        piece[A.OFFSET] = offset; piece[A.LENGTH] = length; piece[A.LOOPS] = loops;
        LOOP_SOURCE.set(piece, region); // (for keepUncut where the copy goes: afterInsert)
        if (!regions.has(track.id)) regions.set(track.id, []);
        regions.get(track.id).push([tick - t0, piece]);
      }
      if (found.length) {
        regions.get(track.id).sort((a, b) => a[0] - b[0]);
        cut.add(recording(region));
      }
    }
  }
  count(placed, cut);
}

// ---- A newer recording over a looping recording's repeats ------------------------------------
// Before a take is placed on an audio track: its looping recordings, with where their playing stops, and the
// recordings it has (for afterNewRecordings).
export function beforeNewRecordings(track, timeline, songEnd) {
  return [looping(track, timeline, songEnd).map(([region, until]) => [region, structuredClone(region), until]), new Set(track.regions), songEnd];
}
// A take landed on a looping recording's repeats (after its first play, where it cuts the loop as the next
// recording): the loop plays as it did up to the take, and after the take carries on from the same point in the
// recording, up to where its playing stopped. A take inside a loop's first play plays over it, as it always did.
// Returns how many looping recordings this cut into pieces.
export function afterNewRecordings(track, timeline, before) {
  const [loops, known, songEnd] = before;
  const fresh = track.regions.filter((r) => !known.has(r)).sort((a, b) => a[A.TICK] - b[A.TICK]);
  const cut = new Set();
  const sources = new Map();
  for (const [region, was, until] of loops) {
    const firstEnd = audioEndTick(timeline, was);
    const landing = fresh.filter((r) => firstEnd <= r[A.TICK] && r[A.TICK] < until);
    if (!landing.length) continue;
    const made = [];
    landing.forEach((take, number) => {
      const begin = audioEndTick(timeline, take);
      const stop = number + 1 < landing.length ? landing[number + 1][A.TICK] : until;
      if (stop > begin) made.push(...place(track, timeline, was, pieces(was, framesAt(timeline, was, begin), framesAt(timeline, was, stop), stop === until), begin));
    });
    made.push(...stopAt(track, timeline, region, framesAt(timeline, region, landing[0][A.TICK]), false, true));
    union(cut, loopsIn(from(sources, made, region)));
  }
  if (sources.size) union(cut, loopsIn(keepUncut(track, timeline, sources, songEnd)));
  return cut.size;
}
