// What the Windows Session does around an edit, away from the page so it can be checked against Windows:
// finishing an edit (session.py, edit), matching what carries a looping rhythm player on to the loop itself
// (_matching_loops, _match_loops), and the section commands with their words.
//
// `ctx` is { song, players }: the song being edited and something with soundingNotes(track, avoid, human)
// (a PlayerSession). Each command changes ctx.song in place and returns the words to say; a refusal is thrown
// as a Refusal with the Windows words. The caller begins the edit first (an undo snapshot) and puts the song
// back if anything is thrown.

import * as S from './song.js';
import * as Rg from './regions.js';
import * as Arr from './arrange.js';
import * as AL from './audioloops.js';
import { keepLoopFeel, keepFeel, unfrozen, freezeFeel } from './players/feel.js';
import { Refusal } from './refusal.js';

const R = Rg.R;
// new bars at the end of the song, where a loop until the end of the song stops where the song ended, and the
// part of its repeat the old end cut was written out as notes, to sound as it did
export const STOPS_AS_NOTES = '. The loop stops where the song ended, and its last part is kept as notes, so it sounds as it did';
// the part of a loop's repeat kept as a region of its own just before new bars, or bars taken out, written out as
// notes to sound as it did, when nothing after them was
export const KEPT_AS_NOTES = '. Part of the loop is kept as notes, so it sounds as it did';
export const STOP_RECORDING_SECTIONS = 'Stop recording before changing sections';

// ---- Finishing an edit (session.py, edit) ---------------------------------------------------------
// After a change: the last section long enough for what is in the song, regions in order and holding every
// note, the limits checked, and each rhythm player region just given the feel of another place keeps the tempos
// that place had before the edit. before: the song as it was when the edit began, or a function that gives it (or
// null). Throws a Refusal
// when the song would be past its limits; the caller then puts the song back.
export function finishEdit(song, before = null) {
  Rg.fitLastSection(song);
  Rg.tidy(song);
  const over = S.overLimits(song, Rg.contentEndTick(song));
  if (over) throw new Refusal(over.words, over.kind, over);
  if (before) freezeFeelAfter(song, before);
}
// Each rhythm player region whose feel_from has no tempos yet keeps the tempos of where its feel comes from, as
// they were before the edit (before: the song then).
export function freezeFeelAfter(song, before) {
  const waiting = [];
  for (const t of song.tracks) if (t.kind !== 'audio') for (const r of t.note_regions) if (r[R.PLAYER] && unfrozen(r[R.PLAYER])) waiting.push(r);
  if (!waiting.length) return;
  if (typeof before === 'function') before = before(); // (asked for only when a region needs it)
  const was = { timeline: before.timeline, sections: before.sections };
  const timing = new S.Timing(was);
  for (const region of waiting) region[R.PLAYER] = freezeFeel(region[R.PLAYER], was, timing, region[R.END] - region[R.START]);
}

// ---- Matching what carries a loop on to the loop (session.py) -------------------------------------
const copyNotes = (notes) => notes.map((n) => [n[0], n[1], n[2], n[3]]);
const asLists = copyNotes;
const sameNotes = (a, b) => a.length === b.length && a.every((n, i) => n[0] === b[i][0] && n[1] === b[i][1] && n[2] === b[i][2] && n[3] === b[i][3]);

// The track with its muted looping rhythm player regions unmuted (and, span [start, end], the regions that start
// there: what carries a loop on), so a muted loop is matched to what it would play unmuted. The track itself when
// there are none.
function asIfUnmuted(track, span = null) {
  const unmute = (r) => r[R.MUTE] && ((r[R.PLAYER] && r[R.LOOPS] !== 1) || (span !== null && span[0] <= r[R.START] && r[R.START] < span[1]));
  if (!track.note_regions.some(unmute)) return track;
  return { ...track, note_regions: track.note_regions.map((region) => { if (!unmute(region)) return region; const made = [...region]; made[R.MUTE] = false; return made; }) };
}

// What each instrument track with a looping rhythm player region plays now: Map {track id: [its notes on the
// grid, its notes as heard, and the same two with its muted looping rhythm player regions unmuted]}, so that
// once an edit is done matchLoops can tell whether a rhythm player copy carrying a loop on sounds like the loop.
// without: notes on a track to leave out (a take's own, already there). tracks: the ones to look at.
export function loopSnapshot(ctx, without = [], tracks = null) {
  // The notes are copies, so they stay as they were whatever the edit then moves. (The Windows version keeps the
  // track's own notes in its snapshot, so a note played by hand inside a looping rhythm player region is moved
  // twice when the loop is then written out as notes. ctx.asWindows repeats that, only so the check against
  // Windows can compare everything else.)
  const asLists = ctx.asWindows ? (notes) => notes : copyNotes;
  const skip = new Set(without);
  const found = new Map();
  for (const track of tracks === null ? ctx.song.tracks : tracks) {
    if (track.kind === 'audio' || !track.note_regions.some((r) => r[R.PLAYER] && r[R.LOOPS] !== 1)) continue;
    const played = skip.size ? { ...track, notes: track.notes.filter((n) => !skip.has(n)) } : track;
    const row = [asLists(ctx.players.soundingNotes(played, new Set(), false)), asLists(ctx.players.soundingNotes(played))];
    const unmuted = asIfUnmuted(played);
    if (unmuted === played) row.push(row[0], row[1]);
    else row.push(asLists(ctx.players.soundingNotes(unmuted, new Set(), false)), asLists(ctx.players.soundingNotes(unmuted)));
    found.set(track.id, row);
  }
  return found;
}

// What carries a loop on after a take, or after bars put in or taken out in the middle of it, must sound like the
// loop. A rhythm player copy is performed where it now is, so where the chords there are different, or where it
// is only the rest of a repeat (it starts its pattern afresh), it would play something else. Each copy is
// compared, on the grid, with what the loop's own repeats played in those bars before the edit (before:
// loopSnapshot); where they differ, those bars become one ordinary note region holding exactly what the loop
// played there, as it was heard, up to where its playing stopped. carried: a LoopsCarriedOn (or its kept list).
// Returns true when a loop was written out as notes.
export function matchLoops(ctx, before, carried) {
  let written = false;
  for (const [track, placed, was, p, q, until] of carried) {
    if (!was[R.PLAYER] || !placed.length || !before.has(track.id)) continue;
    // (a muted loop: matched to what it would play unmuted)
    const row = before.get(track.id);
    const [grid, heard] = was[R.MUTE] ? [row[2], row[3]] : [row[0], row[1]];
    const shift = q - p, end = q + until - p;
    const loop = grid.filter((n) => p <= n[0] && n[0] < until).map((n) => [n[0] + shift, n[1], n[2], n[3]]);
    const copied = asLists(ctx.players.soundingNotes(was[R.MUTE] ? asIfUnmuted(track, [q, end]) : track, new Set(), false)).filter((n) => q <= n[0] && n[0] < end);
    if (sameNotes(copied, loop) && playsLikeTheLoop(ctx, track, placed, was, p, q, until, heard)) continue;
    const songEnd = S.songEndTick(ctx.song); // (a note ringing past it would make the song longer)
    Rg.writeLoopOut(track, q, end, heard.filter((n) => p <= n[0] && n[0] < until).map((n) => [n[0] + shift, Math.min(n[1], songEnd - n[0] - shift), n[2], n[3]]), was[R.NAME], was[R.MUTE]);
    written = true;
  }
  return written;
}
// For matchLoops, once a copy's notes on the grid are the loop's: whether it also sounds like the loop, its human
// feel too (heard: what the track played before the edit). Where its own feel would not, each copy plays the
// loop's own feel there.
function playsLikeTheLoop(ctx, track, placed, was, p, q, until, heard) {
  const shift = q - p, end = q + until - p;
  const loop = heard.filter((n) => p <= n[0] && n[0] < until).map((n) => [n[0] + shift, n[1], n[2], n[3]]);
  const now = () => asLists(ctx.players.soundingNotes(was[R.MUTE] ? asIfUnmuted(track, [q, end]) : track)).filter((n) => q <= n[0] && n[0] < end);
  if (sameNotes(now(), loop)) return true;
  for (const region of placed) {
    if (region[R.PLAYER]) region[R.PLAYER] = keepLoopFeel(region[R.PLAYER], was[R.PLAYER], was[R.START], was[R.END] - was[R.START], region[R.START], region[R.START] - shift);
  }
  return sameNotes(now(), loop);
}

// Around an arrange change that may carry loops on, inside its edit: gives `run` the LoopsCarriedOn to pass as
// loopsPlaced, then matches what it carried on to the loops; its `written` then says whether a loop was written
// out as notes. Returns the LoopsCarriedOn.
export function matchingLoops(ctx, run, without = [], tracks = null) {
  const before = loopSnapshot(ctx, without, tracks);
  const carried = new AL.LoopsCarriedOn();
  carried.matched = true; // (each copy gets the loop's own feel where it needs it: playsLikeTheLoop)
  run(carried);
  carried.written = matchLoops(ctx, before, carried);
  carried.keptWritten = matchLoops(ctx, before, carried.kept); // (a part kept before them)
  return carried;
}

// moved: [[region, the tick it started at]], for regions just moved, nudged, pasted or duplicated. Each rhythm
// player region among them keeps the human feel it had there. Its notes stay on the song's bars, so they move as
// far as the bar it starts in.
export function keepFeelOf(song, moved) {
  const T = new S.Timing(song);
  for (const [region, was] of moved) {
    if (region[R.PLAYER] && was !== region[R.START]) {
      const bars = T.barTick(T.barAt(region[R.START])) - T.barTick(T.barAt(was));
      region[R.PLAYER] = keepFeel(region[R.PLAYER], was, region[R.START], bars);
    }
  }
}

// ---- Words ------------------------------------------------------------------------------------
const endBar = (song) => 1 + S.totalBars(song);
// "The song is now 12 bars long." when the song got longer; otherwise ''. endBarBefore: the bar after the song's
// last, before the change.
export function newLengthWords(song, endBarBefore) {
  if (endBar(song) <= endBarBefore) return '';
  const bars = endBar(song) - 1;
  return `The song is now ${bars} bar${bars === 1 ? '' : 's'} long.`;
}
// A section edit's words go on with ". The song is now 12 bars long" when the song got longer, with its full stop
// when nothing more is said after it (more: what comes next, each sentence of it starting with ". ").
export function andLength(song, endBarBefore, more = '') {
  const longer = newLengthWords(song, endBarBefore);
  if (!longer) return '';
  return `. ${more ? longer.replace(/\.+$/, '') : longer}`;
}
// Why a section or bars cannot be added: the song is that long already, or only `room` more bars fit.
export function roomWords(room, what) {
  const max = S.LIMITS.bars;
  if (room <= 0) return `The song is already ${max} bars long, the longest a song can be, so ${what}.`;
  return `Only ${room} more bar${room === 1 ? '' : 's'} fit${room === 1 ? 's' : ''}: a song can be at most ${max} bars long.`;
}
// The same for the web edition's own limit, 30 minutes of playing time (decided 28 October 2026).
export function timeRoomWords(room, what) {
  const max = S.LIMITS.minutes;
  if (room <= 0) return `The song is already ${max} minutes long, the longest a song can be, so ${what}.`;
  return `Only ${room} more bar${room === 1 ? '' : 's'} fit${room === 1 ? 's' : ''} at this tempo: a song can be at most ${max} minutes long.`;
}
// What Add note, Paste, Duplicate, Turn into notes and Join say when the song would hold more notes than it can.
export const NOTE_LIMIT = `A song can have up to ${S.LIMITS.notes.toLocaleString('en-US')} notes, so this cannot be added.`;

// A copy of the song's bars with nothing on them: for trying how long the song would be after bars are put in,
// with the very code that puts them in, so the answer never disagrees with the check every edit ends with.
export function barsOnly(song) { return { timeline: structuredClone(song.timeline), sections: song.sections.map((s) => [...s]), tracks: [], chords: [] }; }
export function withinTime(song) { return S.tickToSeconds(song, S.songEndTick(song)) <= S.LIMITS.minutes * 60 + S.TIME_SLACK; }
// The most bars, up to `most`, that grow(a copy of the song's bars, how many) can put in before the song would
// last longer than it may.
export function mostBarsThatFit(song, most, grow) {
  const fits = (bars) => { if (bars <= 0) return true; const copy = barsOnly(song); grow(copy, bars); return withinTime(copy); };
  if (fits(most)) return most;
  let low = 0, high = most; // (low fits, high does not)
  while (high - low > 1) { const middle = (low + high) >> 1; if (fits(middle)) low = middle; else high = middle; }
  return low;
}
// 'Verse: bars 9 to 16, 8 bars, automatic'
export function describeSection(song, index) {
  const [start, end] = Arr.sectionBounds(song, index);
  const [length, automatic] = song.sections[index];
  const bars = length === 1 ? `bar ${start}` : `bars ${start} to ${end - 1}`;
  return `${S.sectionName(song, index)}: ${bars}, ${length} bar${length === 1 ? '' : 's'}${automatic ? ', automatic' : ''}`;
}
// How many more bars the song can have.
export const barsLeft = (song) => S.LIMITS.bars - S.totalBars(song);
// Refuse, before anything changes, what would add `bars` bars to a song that has fewer left.
function needRoom(song, bars, what) { const room = barsLeft(song); if (bars > room) throw new Refusal(roomWords(room, what), 'bars'); }
// The same for playing time: refuse `bars` new bars after section `after` when fewer fit in the song's 30 minutes.
function needTime(song, after, bars, what) {
  const room = mostBarsThatFit(song, bars, (copy, count) => Arr.addSectionAfter(copy, after, count));
  if (bars > room) throw new Refusal(timeRoomWords(room, what), 'minutes');
}

// ---- The section commands (session.py) ------------------------------------------------------------
// Each returns [the section's index afterwards, the words]. finish: called once the song is changed, to finish
// the edit (finishEdit, or the project window's own).

// A new empty section after section `after`.
export function addSection(ctx, after, length = 8, finish = finishEdit) {
  const song = ctx.song;
  needRoom(song, Math.trunc(length), 'no section can be added');
  needTime(song, after, Math.trunc(length), 'no section can be added');
  const endBarBefore = endBar(song);
  let index;
  const carried = matchingLoops(ctx, (c) => { index = Arr.addSectionAfter(song, after, length, c); });
  finish(song);
  let words = '';
  if (carried.written) words = index === song.sections.length - 1 ? STOPS_AS_NOTES : '. The loop carries on after the new section as notes, so it sounds as it did';
  else if (carried.keptWritten) words = KEPT_AS_NOTES;
  const more = words + AL.wordsAfter(carried);
  return [index, `Added ${describeSection(song, index)}${andLength(song, endBarBefore, more)}${more}`];
}

// A copy of a section, at the end of the song.
export function duplicateSection(ctx, index, finish = finishEdit) {
  const song = ctx.song;
  needRoom(song, song.sections[index][0], 'no section can be added');
  // (the copy lasts as long as the section does; when that does not fit, the words say how many bars would, at
  // the tempo there)
  const tried = barsOnly(song);
  Arr.duplicateSection(tried, index);
  if (!withinTime(tried)) {
    const length = song.sections[index][0];
    const room = Math.min(length - 1, mostBarsThatFit(song, length, (copy, count) => Arr.addSectionAfter(copy, index, count)));
    throw new Refusal(timeRoomWords(room, 'no section can be added'), 'minutes');
  }
  const endBarBefore = endBar(song);
  let made;
  const carried = matchingLoops(ctx, (c) => { made = Arr.duplicateSection(song, index, c); });
  finish(song);
  const more = AL.wordsAfter(carried);
  return [made, `Copied to ${describeSection(song, made)}${andLength(song, endBarBefore, more)}${more}`];
}

// A section and everything in it removed.
export function deleteSection(ctx, index, finish = finishEdit) {
  const song = ctx.song;
  const name = S.sectionName(song, index);
  const carried = matchingLoops(ctx, (c) => { Arr.deleteSection(song, index, c); });
  finish(song);
  const loop = carried.written ? '. The loop carries on as notes, so it sounds as it did' : carried.keptWritten ? KEPT_AS_NOTES : '';
  return [Math.min(index, song.sections.length - 1), `Deleted ${name}${loop}${AL.wordsAfter(carried)}`];
}

// A section swapped with its neighbour (delta -1: earlier, 1: later).
export function moveSection(ctx, index, delta, finish = finishEdit) {
  const song = ctx.song;
  const name = S.sectionName(song, index);
  const carried = new AL.LoopsCarriedOn(); // (to hear whether a looping recording was cut into pieces)
  const endBarBefore = endBar(song); // (what rang into the next section is at the end now)
  const made = Arr.moveSection(song, index, delta, carried);
  finish(song);
  const more = AL.wordsAfter(carried);
  return [made, `${name} is now section ${made + 1}${andLength(song, endBarBefore, more)}${more}`];
}

// Section settings: name (empty: its number), length in bars, the Automatic switch (each null: as it is).
export function updateSection(ctx, index, { name = null, length = null, automatic = null } = {}, finish = finishEdit) {
  const song = ctx.song;
  if (length !== null) needRoom(song, Math.trunc(length) - song.sections[index][0], 'no bars can be added');
  let carried = null;
  const longerEnd = length !== null && index === song.sections.length - 1 && Math.trunc(length) > song.sections[index][0];
  const endBarBefore = endBar(song);
  const section = song.sections[index];
  if (name !== null) section[2] = name.trim();
  if (automatic !== null) section[1] = !!automatic;
  if (length !== null && Math.trunc(length) !== section[0]) carried = matchingLoops(ctx, (c) => { Arr.setSectionLength(song, index, Math.trunc(length), c); });
  finish(song);
  let words = '';
  if (carried !== null && carried.written) words = longerEnd ? STOPS_AS_NOTES : '. The loop carries on as notes, so it sounds as it did';
  else if (carried !== null && carried.keptWritten) words = KEPT_AS_NOTES;
  const more = words + AL.wordsAfter(carried);
  return [index, `Section settings saved. ${describeSection(song, index)}${andLength(song, endBarBefore, more)}${more}`];
}

// How many notes shortening a section to `newLength` bars would remove.
export function notesLostIfShortened(song, index, newLength) {
  const [start, end] = Arr.sectionBounds(song, index);
  if (newLength >= end - start) return 0;
  return Arr.notesInBars(song, start + newLength, end);
}
