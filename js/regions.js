// Note regions on instrument tracks (areas 3 and 10). A region is a span of
// the track, stored as on Windows: [start tick, end tick, name, mute,
// player settings or null, loops]. The notes themselves belong to the track;
// a region says which stretch they are in, whether it is muted, and how many
// times it plays in a row (loops: 1 plays once, 0 loops until the next
// region or the end of the song).

import { describeSettings, variationCount, PLAYERS } from './players/core.js';
import { handMade } from './players/pieces.js';
import { cleanSettings as cleanPlayer } from './players/perform.js';
import { PPQ, positionAt, barStartTick, timeSigAt, ticksPerBeat, sectionAt, songEndTick, beatText, totalBars, Timing, A, audioEndTick, LIMITS, spokenBarPosition } from './song.js';
import { keepFeel, keepLoopFeel } from './players/feel.js';
import { Refusal } from './refusal.js';
import { pyRound } from './effects.js';

export const R = { START: 0, END: 1, NAME: 2, MUTE: 3, PLAYER: 4, LOOPS: 5 };

export function makeRegion(start, end, name = '') { return [start, end, name, false, null, 1]; }

export function regionsOf(track) { return track.kind === 'audio' ? track.regions : track.note_regions; }

export function notesIn(track, region) { return track.notes.filter((n) => n[0] >= region[R.START] && n[0] < region[R.END]); }


// 'starts at bar 1, ends at bar 9, 8 bars long'
export function spanWords(song, start, end) { return `starts at ${placeWords(song, start)}, ends at ${placeWords(song, end)}, ${lengthWords(song, start, end)}`; }

function lengthWords(song, start, end) {
  const a = positionAt(song, start), b = positionAt(song, end);
  let bars = 0, tick = start;
  while (tick + ticksPerBeat(positionAt(song, tick).sig) * positionAt(song, tick).sig.num <= end) { tick += ticksPerBeat(positionAt(song, tick).sig) * positionAt(song, tick).sig.num; bars++; }
  const beats = Math.round((end - tick) / ticksPerBeat(positionAt(song, tick).sig) * 100) / 100;
  const parts = [];
  if (bars) parts.push(`${bars} bar${bars === 1 ? '' : 's'}`);
  if (beats) parts.push(`${beats} beat${beats === 1 ? '' : 's'}`);
  void a; void b;
  return `${parts.join(' and ') || '0 beats'} long`;
}

export function placeWords(song, tick) {
  const p = positionAt(song, tick);
  return Math.abs(p.beat - 1) < 1e-6 ? `bar ${p.bar}` : `bar ${p.bar} beat ${beatText(p.beat)}`;
}


// A region's name as it is spoken: its own, or what it is.
export function regionName(track, r) {
  if (r[R.NAME]) return r[R.NAME];
  if (r[R.PLAYER]) { const settings = cleanPlayer(r[R.PLAYER]); return settings ? `Rhythm player region: ${describeSettings(settings)}` : 'Rhythm player region'; }
  return `${track.name} region`;
}

export function regionAt(track, tick) {
  return track.note_regions.findIndex((r) => tick >= r[R.START] && tick < r[R.END]);
}

export function sortRegions(track) { track.note_regions.sort((a, b) => a[R.START] - b[R.START]); }







export const NUDGE_STEPS = [['bar', '1 bar'], ['quarter', 'A quarter note'], ['eighth', 'An eighth note'], ['sixteenth', 'A sixteenth note']];

export { totalBars, timeSigAt, barStartTick };

// Keep every instrument track's regions in order: sorted, not overlapping,
// and holding every note (Windows' regions.tidy). A note outside every region
// gets a region of its own bar; notes in the next bar join the region just made.
export function tidy(song) {
  const timing = new Timing(song);
  for (const track of song.tracks) {
    if (track.kind === 'audio') { track.note_regions = []; continue; }
    const regions = track.note_regions.filter((r) => r[R.END] > Math.max(0, r[R.START])).sort((a, b) => a[R.START] - b[R.START]);
    const cleaned = [];
    for (const r of regions) {
      r[R.START] = Math.max(0, r[R.START]);
      if (cleaned.length && cleaned[cleaned.length - 1][R.END] > r[R.START]) {
        cleaned[cleaned.length - 1][R.END] = r[R.START]; // an earlier region gives way to a later one
        if (cleaned[cleaned.length - 1][R.END] <= cleaned[cleaned.length - 1][R.START]) cleaned.pop();
      }
      cleaned.push(r);
    }
    track.note_regions = cleaned;
    const made = [];
    for (const note of [...track.notes].sort((a, b) => a[0] - b[0])) {
      if (regionAt(track, note[0]) >= 0) continue;
      const bar = timing.barAt(note[0]);
      let start = timing.barTick(bar), end = timing.barTick(bar + 1);
      for (const r of track.note_regions) {
        if (r[R.START] <= note[0]) start = Math.max(start, r[R.END]); else { end = Math.min(end, r[R.START]); break; }
      }
      if (made.length && made[made.length - 1][R.END] === start) { made[made.length - 1][R.END] = end; continue; }
      const region = makeRegion(start, end);
      track.note_regions.push(region); sortRegions(track); made.push(region);
    }
  }
}

// How many times a region on an instrument track plays, and the tick where its playing stops.
export function noteRegionRepeats(track, index, songEnd) {
  const region = track.note_regions[index];
  let limit = null;
  for (const r of track.note_regions) if (r[R.START] >= region[R.END] && (limit === null || r[R.START] < limit)) limit = r[R.START];
  const length = Math.max(1, region[R.END] - region[R.START]);
  if (region[R.LOOPS] === 0) {
    const until = limit !== null ? limit : Math.max(songEnd, region[R.END]);
    return [Math.max(1, Math.ceil((until - region[R.START]) / length)), until];
  }
  const stop = region[R.START] + Math.max(1, region[R.LOOPS]) * length;
  return [Math.max(1, region[R.LOOPS]), limit !== null ? Math.min(stop, limit) : stop];
}

// How many times a recording plays, and the tick where its playing stops.
export function audioRegionRepeats(track, index, timing, songEnd) {
  const region = track.regions[index];
  const onceEnd = audioEndTick(timing, region);
  let limit = null;
  for (const r of track.regions) if (r !== region && r[A.TICK] >= onceEnd && (limit === null || r[A.TICK] < limit)) limit = r[A.TICK];
  const startSeconds = timing.tickToSeconds(region[A.TICK]);
  const seconds = Math.max(1e-6, timing.tickToSeconds(onceEnd) - startSeconds);
  if (region[A.LOOPS] === 0) {
    const until = limit !== null ? limit : Math.max(songEnd, onceEnd);
    return [Math.max(1, Math.ceil((timing.tickToSeconds(until) - startSeconds) / seconds - 1e-9)), until];
  }
  const count = Math.max(1, region[A.LOOPS]);
  const stop = pyRound(timing.secondsToTick(startSeconds + count * seconds));
  return [count, limit !== null ? Math.min(stop, limit) : stop];
}


// Where the last note, region, recording or loop ends (0 for an empty song).
export function contentEndTick(song, timing = new Timing(song)) {
  let end = 0;
  for (const t of song.tracks) {
    if (t.kind === 'audio') {
      t.regions.forEach((r, i) => { end = Math.max(end, audioEndTick(timing, r)); if (r[A.LOOPS] > 1) end = Math.max(end, audioRegionRepeats(t, i, timing, 0)[1]); });
      continue;
    }
    for (const n of t.notes) if (n[0] + n[1] > end) end = n[0] + n[1];
    t.note_regions.forEach((r, i) => { end = Math.max(end, r[R.END]); if (r[R.LOOPS] > 1) end = Math.max(end, noteRegionRepeats(t, i, 0)[1]); });
  }
  return end;
}

// Make the last section long enough to hold every note (nothing is ever cut off). Returns true when the song grew.
export function fitLastSection(song) {
  if (!song.sections.length) song.sections = [[8, true, '']];
  const timing = new Timing(song);
  const end = contentEndTick(song, timing);
  const lastMusicBar = end > 0 ? timing.barAt(end - 1) : 0;
  const shortfall = Math.min(LIMITS.bars, lastMusicBar) + 1 - (timing.bars + 1);
  if (shortfall > 0) { song.sections[song.sections.length - 1][0] += shortfall; return true; }
  return false;
}

// After any change: regions in order and holding every note, and the song long enough for what is in it.
export function normalize(song) { const grew = fitLastSection(song); tidy(song); return grew; }

// Make [start, end) a region of its own: regions it overlaps get shorter, are
// split around it, or disappear if it covers them. Returns the new region
// (notes are not touched).
export function claim(track, start, end, name = '', mute = false, player = null, loops = 1) {
  const kept = [];
  for (const r of track.note_regions) {
    if (r[R.END] <= start || r[R.START] >= end) { kept.push(r); continue; }
    if (r[R.START] < start) kept.push([r[R.START], start, r[R.NAME], r[R.MUTE], r[R.PLAYER] ? structuredClone(r[R.PLAYER]) : null, r[R.LOOPS]]);
    // (a rhythm player's notes that stay keep their feel: keepFeel)
    if (r[R.END] > end) kept.push([end, r[R.END], r[R.NAME], r[R.MUTE], r[R.PLAYER] ? keepFeel(structuredClone(r[R.PLAYER]), r[R.START], end, 0) : null, 1]);
  }
  const region = [Math.round(start), Math.round(end), name, mute, player, loops];
  kept.push(region);
  kept.sort((a, b) => a[R.START] - b[R.START]);
  track.note_regions = kept;
  return region;
}

// From the bar line at or before startTick to the bar line at or after stopTick.
export function barSpan(timing, startTick, stopTick) {
  const first = timing.barTick(timing.barAt(startTick));
  const lastBar = timing.barAt(Math.max(startTick, stopTick - 1)) + 1;
  return [first, Math.max(first + 1, timing.barTick(lastBar))];
}

// ---- Words for loops that now stop somewhere else (session.py) -------------------------------
// Where each looping region and recording of the song stops playing now: [[track, region, tick]], leaving out
// `edited`, the regions the edit itself changes (their own words say where they are). loopWords compares with it
// once the edit is done.
export function loopStops(song, edited = []) {
  const timing = new Timing(song), songEnd = timing.endTick;
  const found = [];
  for (const track of song.tracks) {
    const audio = track.kind === 'audio';
    (audio ? track.regions : track.note_regions).forEach((region, index) => {
      if ((audio ? region[A.LOOPS] : region[R.LOOPS]) === 1 || edited.includes(region)) return;
      const stop = (audio ? audioRegionRepeats(track, index, timing, songEnd) : noteRegionRepeats(track, index, songEnd))[1];
      found.push([track, region, stop]);
    });
  }
  return found;
}
// How loopWords names a loop: by its name, or by what it is and where it starts ("The Piano region at bar 1",
// "The Spark Pad region at bar 5", "The recording at bar 9").
export function loopName(song, track, region) {
  if (track.kind === 'audio') return `The recording at ${spokenBarPosition(song, region[A.TICK])}`;
  if (region[R.NAME]) return region[R.NAME];
  let what = `${track.name} region`;
  if (region[R.PLAYER]) {
    const settings = cleanPlayer(region[R.PLAYER]);
    what = 'rhythm player region';
    if (settings) { const player = PLAYERS[settings.player]; what = `${player.name} ${player.style(settings.style).name} region`; }
  }
  return `The ${what} at ${spokenBarPosition(song, region[R.START])}`;
}
// Where each loop of `before` (loopStops) that the edit made stop somewhere else now plays to: "Riff now loops to
// bar 13", or "Riff now plays once"; two in one sentence, three or more in short. '' when no loop stops somewhere else.
export function loopWords(song, before) {
  const now = new Map(loopStops(song).map(([, region, stop]) => [region, stop]));
  const timing = new Timing(song);
  const changed = [];
  for (const [track, region, stop] of before) {
    let found = now.has(region) ? [region, now.get(region)] : null;
    if (found === null && track.kind !== 'audio') {
      // (a region pasted or moved onto a loop's own bars leaves its first part a region of its own)
      const other = track.note_regions.find((r) => r[R.START] === region[R.START] && now.has(r));
      if (other) found = [other, now.get(other)];
    }
    if (found !== null && found[1] !== stop) changed.push([track, found[0], found[1]]);
  }
  if (changed.length > 2) return `${changed.length} loops now stop somewhere else; the Regions list says where`;
  const said = [];
  for (const [track, region, stop] of changed) {
    const once = stop <= (track.kind === 'audio' ? audioEndTick(timing, region) : region[R.END]);
    let name = loopName(song, track, region);
    if (said.length && name.startsWith('The ')) name = `the ${name.slice(4)}`;
    said.push(`${name} ${said.length ? '' : 'now '}${once ? 'plays once' : `loops to ${spokenBarPosition(song, stop)}`}`);
  }
  return said.join(', and ');
}
// An edit's words, then where the loops it made stop somewhere else now play to, if any.
export function andLoops(text, loops) {
  if (!loops) return text;
  if (!text) return loops;
  return text.endsWith('.') ? `${text} ${loops}.` : `${text}. ${loops}`;
}

// ---- Copying, pasting, splitting and joining (regions.py) -------------------------------------
export const MAX_LOOPS = 999; // the most a region plays
const clone = (value) => (value === null || value === undefined ? null : structuredClone(value));
// A track's notes in order: by tick, then pitch, as Windows keeps them.
export function sortNotes(track) { track.notes.sort((a, b) => a[0] - b[0] || a[2] - b[2]); }
// Remove the notes that start in [start, end) (what pasting over a spot replaces).
export function clearSpan(track, start, end) { track.notes = track.notes.filter((n) => !(start <= n[0] && n[0] < end)); }

// A copy of each chosen region, in time order: { offset (from the start of the first one), length, name, mute,
// player, notes [[tick from the region's start, length, pitch, velocity]], loops }.
export function copyRegions(track, indices) {
  const chosen = indices.map((i) => track.note_regions[i]).sort((a, b) => a[R.START] - b[R.START]);
  if (!chosen.length) return [];
  const first = chosen[0][R.START];
  return chosen.map((r) => ({ offset: r[R.START] - first, length: r[R.END] - r[R.START], name: r[R.NAME], mute: r[R.MUTE], player: clone(r[R.PLAYER]),
    notes: track.notes.filter((n) => r[R.START] <= n[0] && n[0] < r[R.END]).map((n) => [n[0] - r[R.START], n[1], n[2], n[3]]), loops: r[R.LOOPS] }));
}
// Put copied regions on a track from atTick, replacing whatever was there. Returns the new regions.
export function pasteRegions(track, copies, atTick) {
  const placed = [];
  for (const c of copies) {
    const start = atTick + c.offset, end = start + c.length;
    clearSpan(track, start, end);
    const region = claim(track, start, end, c.name, c.mute, clone(c.player), c.loops);
    for (const [tick, length, pitch, velocity] of c.notes) track.notes.push([start + tick, length, pitch, velocity]);
    placed.push(region);
  }
  sortNotes(track);
  return placed;
}
// Remove the chosen regions and their notes.
export function deleteRegions(track, indices) {
  const chosen = indices.map((i) => track.note_regions[i]);
  for (const r of chosen) clearSpan(track, r[R.START], r[R.END]);
  track.note_regions = track.note_regions.filter((r) => !chosen.includes(r));
}

// Split a region in two at `tick` (inside it). Returns the index of the second part.
// until: where a looping region's playing stops (noteRegionRepeats). It is then split as it is heard: inside its
// first time both parts play once, and the loop carries on right after them for the repeats left, or until the
// next region; inside its repeats (tick before `until`) it loops up to tick, and from tick the rest of its playing
// carries on with the phase it had there (continueLoop). songEnd: where the song ends (loopPieces). carried: a
// list to add what carried the loop on to, so a rhythm player's copy can be matched to the loop.
export function splitRegionAt(track, index, tick, until = null, songEnd = null, carried = null) {
  const r = track.note_regions[index];
  if (until !== null && r[R.LOOPS] !== 1) return splitLoop(track, r, tick, until, songEnd, carried);
  if (!(r[R.START] < tick && tick < r[R.END])) throw new Refusal('Move the playhead inside the region to split it there');
  // (a rhythm player's notes that stay keep their feel)
  const second = [tick, r[R.END], r[R.NAME], r[R.MUTE], r[R.PLAYER] ? keepFeel(clone(r[R.PLAYER]), r[R.START], tick, 0) : null, 1];
  r[R.END] = tick;
  r[R.LOOPS] = 1; // each part plays once (a loop of the whole would not make sense in two halves)
  track.note_regions.splice(index + 1, 0, second);
  return index + 1;
}
// splitRegionAt of a looping region: what it plays from where both parts end (or from tick, in its repeats)
// carries on there as it did, then the region is split (both parts play once) or plays its repeats up to tick.
function splitLoop(track, region, tick, until, songEnd, carried) {
  if (!(region[R.START] < tick && tick < until)) throw new Refusal('Move the playhead inside the region or its repeats to split it there');
  const was = clone(region);
  const own = track.notes.filter((n) => region[R.START] <= n[0] && n[0] < region[R.END]).map((n) => [...n]);
  const at = Math.max(tick, was[R.END]);
  const placed = continueLoop(track, was, own, at, at, until, songEnd);
  if (carried !== null && placed.length) carried.push([track, placed, was, at, at, until]);
  if (tick < was[R.END]) return splitRegionAt(track, track.note_regions.indexOf(region), tick);
  stopLoopAt(track, region, tick, own, false, was[R.END]); // (the region carrying on from tick cuts it there)
  return track.note_regions.findIndex((r) => r[R.START] === tick);
}

// Join the chosen regions (and anything between them) into one. Returns its index.
// notes: notes to add to it, what loops and rhythm players among them played, written out as notes. until: where
// it then ends, when a loop played on past the last region's end. keepPlayer false: it is an ordinary note region
// (its rhythm players are in `notes`); otherwise it takes the first region's rhythm player, if it has one.
export function joinRegionsInto(track, indices, notes = [], until = null, keepPlayer = true) {
  const chosen = [...indices].sort((a, b) => a - b);
  if (chosen.length < 2) throw new Refusal('Select two or more regions to join');
  const first = track.note_regions[chosen[0]], last = track.note_regions[chosen[chosen.length - 1]];
  const joined = [first[R.START], Math.max(last[R.END], until || 0), first[R.NAME], first[R.MUTE], keepPlayer ? clone(first[R.PLAYER]) : null, 1];
  track.note_regions = track.note_regions.filter((r) => r[R.END] <= joined[R.START] || r[R.START] >= joined[R.END]);
  track.note_regions.push(joined);
  sortRegions(track);
  if (notes.length) { track.notes.push(...notes); sortNotes(track); }
  return track.note_regions.indexOf(joined);
}

// ---- A looping region's playing, carried on somewhere else (regions.py, 0.9.11) -----------------
// A take recorded over a looping region's repeats replaces only the bars it recorded, and the repeats carry on
// after it exactly as they would have played; bars inserted in the middle of a loop leave it playing on both
// sides of them (and bars deleted from it, or a section moved, keep each side's music).

// The regions that play what a looping `region` plays from tick p on, with the phase it has there, up to tick
// `until` (where its playing stops). Returns [[start, end, loops, notes]] with ticks counted from p; notes
// [[tick from the piece's start, length, pitch, velocity]] are the region's own notes (`notes`: those that start
// in it, as they were) as each piece plays them.
// The first piece is the rest of the repeat that p falls in (none where a repeat starts). Then comes the region
// itself, looping the repeats left. carryOn true: it keeps the loop's setting (the count left, or 0), so the loop
// goes on as before and the next region, or the song end, still cuts it where it did. carryOn false: the pieces
// end exactly at `until` (whole repeats, then the part of one that `until` cuts). songEnd: where the song ends
// (counted as `until` is): a note that would ring past it ends there, as it is heard.
export function loopPieces(region, notes, p, until, carryOn = true, songEnd = null) {
  const length = region[R.END] - region[R.START];
  if (length <= 0 || !(region[R.START] <= p && p < until)) return [];
  const repeat = Math.floor((p - region[R.START]) / length), offset = (p - region[R.START]) - repeat * length;
  let left = region[R.LOOPS] === 0 ? null : region[R.LOOPS] - repeat; // repeats still to start (with the current one)
  if (left !== null && left <= 0) return []; // it had played all its repeats by p
  const own = notes.filter((n) => region[R.START] <= n[0] && n[0] < region[R.END]).map((n) => [n[0] - region[R.START], n[1], n[2], n[3]]).sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  const span = until - p;
  const pieces = [];
  let at = 0;
  if (offset) {
    pieces.push([0, length - offset, 1, own.filter((n) => n[0] >= offset).map((n) => [n[0] - offset, n[1], n[2], n[3]])]);
    at = length - offset;
    left = left === null ? null : left - 1;
  }
  if (carryOn) {
    if (left === null || left > 0) pieces.push([at, at + length, left === null ? 0 : left, own]);
  } else {
    let whole = Math.max(0, Math.floor((span - at) / length));
    if (left !== null) whole = Math.min(whole, left);
    while (whole > 0) { // (a count over MAX_LOOPS goes on in another copy)
      const count = Math.min(whole, MAX_LOOPS);
      pieces.push([at, at + length, count, own]);
      at += count * length;
      whole -= count;
      left = left === null ? null : left - count;
    }
    if (at < span && (left === null || left > 0)) pieces.push([at, at + length, 1, own]); // the part of a repeat that `until` cuts (just below)
  }
  const found = [];
  for (let [start, end, loops, pieceNotes] of pieces) {
    if (start >= span) break;
    if (end > span) { end = span; loops = 1; pieceNotes = pieceNotes.filter((n) => n[0] < end - start); }
    if (songEnd !== null) { const last = songEnd - p - start; pieceNotes = pieceNotes.map((n) => [n[0], Math.min(n[1], last - n[0]), n[2], n[3]]); }
    found.push([start, end, loops, pieceNotes]);
  }
  return found;
}

// Put loopPieces of `region` on a track from tick `at`. Each piece takes the region's name, mute and rhythm player
// settings, and replaces whatever was in its stretch. Returns the new regions.
export function placePieces(track, region, pieces, at) {
  const placed = [];
  for (const [start, end, loops, pieceNotes] of pieces) {
    const first = at + start, last = at + end;
    clearSpan(track, first, last);
    placed.push(claim(track, first, last, region[R.NAME], region[R.MUTE], clone(region[R.PLAYER]), loops));
    for (const [tick, length, pitch, velocity] of pieceNotes) track.notes.push([first + tick, length, pitch, velocity]);
  }
  sortNotes(track);
  return placed;
}

// Carry a looping region's playing on from tick q with the phase it had at tick p, up to where its playing
// stopped (`until`, which moves with q): after a take recorded over it (p == q), after bars inserted in the middle
// of it (q = p + their length), or where bars deleted from it were (q < p). region: the region as it was (a copy);
// notes: its own notes as they were. Returns the new regions.
export function continueLoop(track, region, notes, p, q, until, songEnd = null) {
  return placePieces(track, region, loopPieces(region, notes, p, until, true, songEnd), q);
}

// Make ticks start .. end one ordinary region holding `notes` (at song ticks) in place of the regions that carried
// a loop on there: what a rhythm player copy that would not sound like the loop becomes. Returns the region.
export function writeLoopOut(track, start, end, notes, name = '', mute = false) {
  clearSpan(track, start, end);
  const region = claim(track, start, end, name, mute);
  track.notes.push(...notes);
  sortNotes(track);
  return region;
}

// Whether a looping region sounds the same when its count comes down to the repeats heard before the region that
// cuts it: every region but a rhythm player region of rules older than 7, whose count picks the repeat that leads
// into what follows.
export function countIsHeard(region) { return !region[R.PLAYER] || (region[R.PLAYER].rules ?? 1) >= 7; }

// Make a looping region on the track stop playing at `tick`, keeping everything before it as it was.
// Inside its first play it ends there and plays once (firstEnd: where that ended before the edit shortened the
// region to `tick`). Further on it plays its repeats up to there. When a region starts at `tick`, it cuts the
// repeat it lands in: the count comes down to the repeats heard, and Loops 0 stays. Loops 0 also stays when the
// song ends at `tick` (endsThere). Otherwise the region plays its whole repeats up to `tick`, and a region of its
// own plays the part of the next repeat before it. notes: the region's own notes as they were (default: those on
// the track now). Returns the regions added.
export function stopLoopAt(track, region, tick, notes = null, endsThere = false, firstEnd = null) {
  const length = region[R.END] - region[R.START];
  if (length <= 0 || tick <= region[R.START]) return [];
  if (tick < (firstEnd === null ? region[R.END] : firstEnd)) { region[R.END] = Math.min(region[R.END], tick); region[R.LOOPS] = 1; return []; }
  const repeats = Math.floor((tick - region[R.START]) / length), offset = (tick - region[R.START]) - repeats * length;
  if (region[R.LOOPS] >= 1 && region[R.LOOPS] * length <= tick - region[R.START]) return []; // it had stopped by then
  if (region[R.LOOPS] === 0 && endsThere) return [];
  if (track.note_regions.some((r) => r !== region && r[R.START] === tick)) {
    if (region[R.LOOPS] >= 1 && countIsHeard(region)) region[R.LOOPS] = Math.min(region[R.LOOPS], repeats + (offset ? 1 : 0));
    return [];
  }
  const was = clone(region);
  if (notes === null) notes = track.notes.filter((n) => region[R.START] <= n[0] && n[0] < region[R.END]);
  const pieces = loopPieces(was, notes, region[R.START], tick, false, endsThere ? tick : null);
  if (!pieces.length) return [];
  region[R.LOOPS] = pieces[0][2]; // the region itself: its whole repeats up to `tick`
  const placed = placePieces(track, was, pieces.slice(1), region[R.START]);
  // (the part of a repeat: it plays the loop's own feel there)
  for (const piece of placed) if (piece[R.PLAYER]) piece[R.PLAYER] = keepLoopFeel(piece[R.PLAYER], was[R.PLAYER], was[R.START], was[R.END] - was[R.START], piece[R.START], piece[R.START]);
  return placed;
}
