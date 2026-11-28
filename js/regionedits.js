// The region commands of the Windows Session (session.py, session_nudge.py and session_music.py), away from the
// page so they can be checked against Windows: the Regions list's lines, copy, cut, paste, duplicate, delete,
// move, mute, split, join, rename, nudge, trimming an edge, Region settings and how many times a region plays.
//
// `ctx` is { song, players, clipboard, missing }: the song being edited, something with soundingNotes(track, avoid,
// human), the copied regions (set by copyRegions), and missing(take): true for a recording whose file cannot be
// found (its line then ends ", file missing"). Each command changes ctx.song in place and returns the
// words to say; a refusal is thrown as a Refusal with the Windows words, before anything has changed. `finish`
// is called where the Windows edit ends (js/edits.js, finishEdit, or the project window's own): what is said
// afterwards describes the song as it then is. The caller begins the edit first (an undo snapshot), refuses a
// command while recording, and puts the song back if anything is thrown.

import * as S from './song.js';
import * as Rg from './regions.js';
import * as E from './edits.js';
import { keepFeel } from './players/feel.js';
import { cleanSettings } from './players/perform.js';
import { variationCount } from './players/core.js';
import { handMade } from './players/pieces.js';
import { pyRound } from './effects.js';
import { Refusal } from './refusal.js';

const R = Rg.R, A = S.A;
const clone = (value) => (value === null || value === undefined ? null : structuredClone(value));
export const STOP_RECORDING_REGIONS = 'Stop recording before changing regions';
export const REGIONS_TOO_LONG = `A song can be at most ${S.LIMITS.bars} bars long, so the regions cannot go there: they would reach past bar ${S.LIMITS.bars}.`;
// (the web edition's own limit, decided 28 October 2026)
export const REGIONS_PAST_TIME = `A song can be at most ${S.LIMITS.minutes} minutes long, so the regions cannot go there.`;
export const NO_REGION_HERE = 'There is no region here. Move to a region in the Regions list first.';
export const NUDGE_STEPS = ['bar', 'quarter', 'eighth', 'sixteenth'];
export const NUDGE_NAMES = { bar: '1 bar', quarter: 'a quarter note', eighth: 'an eighth note', sixteenth: 'a sixteenth note' };
const NOTE_TICKS = { quarter: S.PPQ, eighth: S.PPQ / 2, sixteenth: S.PPQ / 4 };
export const DEFAULT_NUDGE_STEP = 'quarter';
export const GAIN_MIN_DB = -30, GAIN_MAX_DB = 12;

// ---- Words (timeline.py, arrangement.py, audiotracks.py) -----------------------------------------
export const countWords = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;
// '8.5 seconds', '1 minute 2 seconds'
export function describeSeconds(frames, rate = S.AUDIO_RATE) {
  const seconds = frames / rate;
  if (seconds < 60) { const text = pyRound(seconds, 1).toFixed(1).replace(/0+$/, '').replace(/\.$/, ''); return `${text} second${text === '1' ? '' : 's'}`; }
  const total = pyRound(seconds), minutes = Math.floor(total / 60), rest = total % 60;
  return `${minutes} minute${minutes === 1 ? '' : 's'} ${rest} second${rest === 1 ? '' : 's'}`;
}
export function describeGain(db) {
  if (Math.abs(db) < 0.05) return 'gain 0 dB';
  return `gain ${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`.replace('.0 dB', ' dB');
}
// [bar, beat] for a tick; the beat is counted from 1. A place between two ticks counts as its nearest tick.
function tickToPosition(T, tick) { tick = pyRound(tick); const bar = T.barAt(tick); return [bar, 1 + (tick - T.barTick(bar)) / S.ticksPerBeat(T.sigAt(bar))]; }
// [bar, beat] for a tick, where a hair before a bar line counts as that bar line (its beat then a hair under 1).
function saidPosition(T, tick) {
  const [bar, beat] = tickToPosition(T, tick);
  const beats = T.sigAt(bar).num;
  return pyRound(beat, 2) >= beats + 1 ? [bar + 1, beat - beats] : [bar, beat];
}
// How long a stretch is in whole bars plus beats: [bars, beats].
export function barsAndBeats(T, startTick, endTick) {
  const [b0, beat0] = saidPosition(T, startTick), [b1, beat1] = saidPosition(T, endTick);
  let bars = b1 - b0, beats = pyRound(beat1 - beat0, 2);
  if (beats < 0) { bars -= 1; beats = pyRound(beats + T.sigAt(Math.max(1, b1 - 1)).num, 2); }
  return [Math.max(0, bars), Math.max(0, beats)];
}
// 'bar 9' on a bar line, otherwise 'bar 5 beat 2.5' (beats rounded to hundredths).
export function spokenBarPosition(T, tick) {
  let [bar, beat] = tickToPosition(T, tick);
  beat = pyRound(beat, 2);
  if (beat >= T.sigAt(bar).num + 1) { bar += 1; beat = 1; } // a hair before the next bar line
  return beat === 1 ? `bar ${bar}` : `bar ${bar} beat ${S.formatNumber(beat)}`;
}
// 'Bar 5, beat 2.5'
export function describePosition(T, tick) { const [bar, beat] = tickToPosition(T, tick); return `Bar ${bar}, beat ${S.formatNumber(beat)}`; }
// 'starts at bar 1, ends at bar 9, 8 bars long', or with beats where it is not on a bar line.
export function describeSpan(T, startTick, endTick) {
  const [bars, beats] = barsAndBeats(T, startTick, endTick);
  const parts = [];
  if (bars) parts.push(`${bars} bar${bars === 1 ? '' : 's'}`);
  if (beats || !bars) parts.push(`${S.formatNumber(beats)} beat${beats === 1 ? '' : 's'}`);
  return `starts at ${spokenBarPosition(T, startTick)}, ends at ${spokenBarPosition(T, endTick)}, ${parts.join(' and ')} long`;
}
// 'loops 4 times, to bar 33', 'loops until the next region, 2 times, to bar 25', or ''.
export function loopText(count, stop, T, loopsSetting) {
  if (loopsSetting === 1) return '';
  const where = spokenBarPosition(T, Math.max(0, stop));
  if (loopsSetting === 0) return `loops until the next region, ${count} time${count === 1 ? '' : 's'}, to ${where}`;
  return `loops ${count} time${count === 1 ? '' : 's'}, to ${where}`;
}
// The index of the section containing `bar` (bars past the end count as the last section).
function sectionIndexAtBar(song, bar) {
  let position = 1;
  for (let i = 0; i < song.sections.length; i++) { position += song.sections[i][0]; if (bar < position) return i; }
  return song.sections.length - 1;
}
// 'Section 1', or 'Sections 1 to 3' (by name when sections have names: 'Verse to Chorus').
export function describeSectionsBetween(song, T, startTick, endTick) {
  const first = sectionIndexAtBar(song, T.barAt(startTick));
  const last = sectionIndexAtBar(song, T.barAt(Math.max(startTick, endTick - 1)));
  if (first === last) return S.sectionName(song, first);
  const a = S.sectionName(song, first), b = S.sectionName(song, last);
  if (a === `Section ${first + 1}` && b === `Section ${last + 1}`) return `Sections ${first + 1} to ${last + 1}`;
  return `${a} to ${b}`;
}

// ---- Looking regions up -----------------------------------------------------------------------
export const regionsOf = (track) => (track ? (track.kind === 'audio' ? track.regions : track.note_regions) : []);
const isAudio = (track) => track.kind === 'audio';
// The region, or a plain refusal when there is no such region.
function regionOf(track, index) {
  if (!track) throw new Refusal('Choose a track first');
  const found = regionsOf(track);
  if (!Number.isInteger(index)) throw new Refusal(NO_REGION_HERE);
  if (!(index >= 0 && index < found.length)) throw new Refusal('That region is not there any more. Move to a region in the Regions list first.');
  return found[index];
}
function needRegions(track, indices) {
  if (!track) throw new Refusal('Choose a track first');
  if (!indices || !indices.length) throw new Refusal(NO_REGION_HERE);
  for (const index of indices) regionOf(track, index); // a plain message for a region that is not there
  return track;
}
// [start tick, end tick] of a region or recording.
export function regionSpan(T, track, index) {
  const region = regionOf(track, index);
  return isAudio(track) ? [region[A.TICK], S.audioEndTick(T, region)] : [region[R.START], region[R.END]];
}
export function regionName(track, index) {
  const region = regionOf(track, index);
  return isAudio(track) ? 'Recording' : Rg.regionName(track, region);
}

// One line of the Regions list: '1. Piano region, Section 1: starts at bar 1, ends at bar 9, 8 bars long, 24
// notes' (recordings add their seconds, take and gain). selected: it ends with ", selected". missing(take): true
// for a recording whose file cannot be found.
// silent(region): a guitar player region that is kept but not heard while a guitar pack is missing (the web
// edition's own: its name then ends ", silent: needs guitar packs").
export function describeRegionItem(song, track, index, { number = true, selected = false, missing = null, silent = null } = {}) {
  const region = regionOf(track, index);
  const T = new S.Timing(song);
  const [start, end] = regionSpan(T, track, index);
  const unheard = silent && !isAudio(track) && silent(region) ? ', silent: needs guitar packs' : '';
  let text = `${number ? `${index + 1}. ` : ''}${regionName(track, index)}${unheard}, ${describeSectionsBetween(song, T, start, end)}: ${describeSpan(T, start, end)}`;
  if (isAudio(track)) {
    text += `, ${describeSeconds(S.audioFrames(region))}`;
    if (region[A.TAKES].length > 1) text += `, take ${region[A.ACTIVE] + 1} of ${region[A.TAKES].length}`;
    text += `, ${describeGain(region[A.GAIN])}`;
    const take = S.audioTake(region);
    if (take && missing && missing(take)) text += ', file missing';
  } else if (region[R.PLAYER]) {
    const settings = cleanSettings(region[R.PLAYER]);
    if (settings) {
      text += `, variation ${settings.variation} of ${variationCount(settings)}`;
      if (handMade(settings).length) text += ', hand-made steps';
    }
  } else {
    const count = track.notes.filter((n) => start <= n[0] && n[0] < end).length;
    text += `, ${count} note${count === 1 ? '' : 's'}`;
  }
  const loops = isAudio(track) ? region[A.LOOPS] : region[R.LOOPS];
  if (loops !== 1) {
    const [count, stop] = isAudio(track) ? Rg.audioRegionRepeats(track, index, T, T.endTick) : Rg.noteRegionRepeats(track, index, T.endTick);
    text += `, ${loopText(count, stop, T, loops)}`;
  }
  if (isAudio(track) ? region[A.MUTE] : region[R.MUTE]) text += ', muted';
  if (selected) text += ', selected';
  return text;
}

const endBar = (song) => 1 + S.totalBars(song);
const withLength = (song, words, endBarBefore) => { const longer = E.newLengthWords(song, endBarBefore); return longer ? `${words}. ${longer}` : words; };
// A refusal by the song's limits while regions are being placed (Paste, Duplicate, Move): each limit in the
// words for it. The bar limit has the Windows words.
function placing(run) {
  try { return run(); } catch (e) {
    if (e instanceof Refusal && e.kind === 'bars') throw new Refusal(REGIONS_TOO_LONG, 'bars');
    if (e instanceof Refusal && e.kind === 'minutes') throw new Refusal(REGIONS_PAST_TIME, 'minutes');
    if (e instanceof Refusal && e.kind === 'notes') throw new Refusal(E.NOTE_LIMIT, 'notes');
    throw e;
  }
}

// ---- Copy, cut, delete, paste, duplicate, move, mute ----------------------------------------------
// Copies the chosen regions to ctx.clipboard. Returns the words.
export function copyRegions(ctx, track, indices) {
  needRegions(track, indices);
  const T = new S.Timing(ctx.song);
  if (isAudio(track)) {
    const chosen = indices.map((i) => track.regions[i]).sort((a, b) => a[A.TICK] - b[A.TICK]);
    const first = chosen[0][A.TICK];
    ctx.clipboard = { kind: 'audio', regions: chosen.map((r) => [r[A.TICK] - first, clone(r)]), end: Math.max(...chosen.map((r) => S.audioEndTick(T, r))) - first };
  } else {
    const copies = Rg.copyRegions(track, indices);
    ctx.clipboard = { kind: 'notes', copies, end: Math.max(...copies.map((c) => c.offset + c.length)), from: Math.min(...indices.map((i) => track.note_regions[i][R.START])) }; // (from: keepFeelOf)
  }
  return `Copied ${countWords(indices.length, 'region')}`;
}
function removeRegions(track, indices) {
  if (isAudio(track)) { const chosen = indices.map((i) => track.regions[i]); track.regions = track.regions.filter((r) => !chosen.includes(r)); } else Rg.deleteRegions(track, indices);
}
function cutOrDelete(ctx, track, indices, finish, word, copy) {
  if (copy) copyRegions(ctx, track, indices); else needRegions(track, indices);
  const song = ctx.song;
  const loops = Rg.loopStops(song, indices.map((i) => regionsOf(track)[i]));
  const endBarBefore = endBar(song); // (a loop they stopped plays all its times now)
  removeRegions(track, indices);
  finish(song);
  return Rg.andLoops(withLength(song, `${word} ${countWords(indices.length, 'region')}`, endBarBefore), Rg.loopWords(song, loops));
}
export function cutRegions(ctx, track, indices, finish = E.finishEdit) { return cutOrDelete(ctx, track, indices, finish, 'Cut', true); }
export function deleteRegions(ctx, track, indices, finish = E.finishEdit) { return cutOrDelete(ctx, track, indices, finish, 'Deleted', false); }

const topLayer = (track) => track.regions.reduce((n, r) => Math.max(n, r[A.LAYER]), -1) + 1;
// Puts the copied regions on the track from `tick`, replacing what was there. Returns the first one's index.
function pasteInto(ctx, track, clip, tick) {
  if (clip.kind === 'notes') {
    const placed = Rg.pasteRegions(track, clip.copies, tick);
    E.keepFeelOf(ctx.song, placed.map((region, k) => [region, (clip.from ?? tick) + clip.copies[k].offset]));
    Rg.tidy(ctx.song);
    return track.note_regions.indexOf(placed[0]);
  }
  const placed = [];
  for (const [offset, region] of clip.regions) {
    const made = clone(region);
    made[A.TICK] = tick + offset;
    made[A.LAYER] = topLayer(track);
    track.regions.push(made);
    placed.push(made);
  }
  track.regions.sort((a, b) => a[A.TICK] - b[A.TICK]);
  return track.regions.indexOf(placed[0]);
}
const clipCount = (clip) => (clip.kind === 'notes' ? clip.copies.length : clip.regions.length);

// Whether the copied regions can go on this track at all: a refusal in words when not.
export function checkPaste(ctx, track) {
  const clip = ctx.clipboard;
  if (!clip || (clip.kind !== 'notes' && clip.kind !== 'audio')) throw new Refusal('There are no copied regions to paste');
  if (!track) throw new Refusal('Choose a track first');
  if (clip.kind === 'notes' && isAudio(track)) throw new Refusal('Regions with notes go on instrument tracks, and this is an audio track');
  if (clip.kind === 'audio' && !isAudio(track)) throw new Refusal('Recordings go on audio tracks, and this is an instrument track');
}
// Paste copied regions on a track at `tick`, replacing what was there. Returns [the first pasted region's index,
// the words].
export function pasteRegions(ctx, track, tick, finish = E.finishEdit) {
  checkPaste(ctx, track);
  const clip = ctx.clipboard, song = ctx.song;
  tick = Math.trunc(tick);
  const endBarBefore = endBar(song);
  const loops = Rg.loopStops(song); // (a loop that the pasted regions now stop sooner)
  const first = placing(() => { const index = pasteInto(ctx, track, clip, tick); finish(song); return index; });
  const words = withLength(song, `Pasted ${countWords(clipCount(clip), 'region')} at ${describePosition(new S.Timing(song), tick)}`, endBarBefore);
  return [first, Rg.andLoops(words, Rg.loopWords(song, loops))];
}

// Where a region's playing stops: its end, or after its repeats when it is set to play several times (so
// Duplicate puts the copy after them). A region that loops until the next region ends at its own end: the copy
// becomes the next region.
function playsUntil(song, T, track, index) {
  const region = regionOf(track, index);
  const loops = isAudio(track) ? region[A.LOOPS] : region[R.LOOPS];
  if (loops <= 1) return regionSpan(T, track, index)[1];
  return isAudio(track) ? Rg.audioRegionRepeats(track, index, T, T.endTick)[1] : Rg.noteRegionRepeats(track, index, T.endTick)[1];
}
// Copies of the regions right after the last one. Returns [the first copy's index, the words].
export function duplicateRegions(ctx, track, indices, finish = E.finishEdit) {
  needRegions(track, indices);
  const song = ctx.song, T = new S.Timing(song);
  const endBarBefore = endBar(song);
  const loops = Rg.loopStops(song); // (a loop that the copies now stop sooner, its own too)
  const saved = ctx.clipboard;
  let first, at;
  try {
    copyRegions(ctx, track, indices);
    const clip = ctx.clipboard;
    const starts = indices.map((i) => regionSpan(T, track, i)[0]), ends = indices.map((i) => playsUntil(song, T, track, i));
    at = Math.min(...starts) + (Math.max(...ends) - Math.min(...starts));
    first = placing(() => { const index = pasteInto(ctx, track, clip, at); finish(song); return index; });
  } finally { ctx.clipboard = saved; }
  const words = withLength(song, `Duplicated ${countWords(indices.length, 'region')}, starting at ${describePosition(new S.Timing(song), at)}`, endBarBefore);
  return [first, Rg.andLoops(words, Rg.loopWords(song, loops))];
}

// The tick of a bar and beat typed in (Move region), refused in words when the bar does not have that beat.
export function barBeatTick(song, bar, beat) {
  const T = new S.Timing(song);
  bar = Math.trunc(bar);
  if (bar < 1) throw new Refusal('A region must start at bar 1 or later');
  const beats = T.sigAt(bar).num;
  if (!(beat >= 1 && beat < beats + 1)) throw new Refusal(`Bar ${bar} has ${beats} beats, so the beat must be from 1 to ${beats}`);
  return pyRound(T.barTick(bar) + (Number(beat) - 1) * S.ticksPerBeat(T.sigAt(bar)));
}
// Move regions so the first starts at bar and beat (what was there is replaced). Returns [its index, the words].
export function moveRegions(ctx, track, indices, bar, beat = 1, finish = E.finishEdit) {
  needRegions(track, indices);
  const song = ctx.song;
  const tick = barBeatTick(song, bar, beat);
  const saved = ctx.clipboard;
  const endBarBefore = endBar(song);
  const loops = Rg.loopStops(song, indices.map((i) => regionsOf(track)[i]));
  let first;
  try {
    copyRegions(ctx, track, indices);
    const clip = ctx.clipboard;
    first = placing(() => { removeRegions(track, indices); const index = pasteInto(ctx, track, clip, tick); finish(song); return index; });
  } finally { ctx.clipboard = saved; }
  const words = withLength(song, `Moved ${countWords(indices.length, 'region')} to ${describePosition(new S.Timing(song), tick)}`, endBarBefore);
  return [first, Rg.andLoops(words, Rg.loopWords(song, loops))];
}

export function toggleRegionsMute(ctx, track, indices, finish = E.finishEdit) {
  needRegions(track, indices);
  const items = regionsOf(track), at = isAudio(track) ? A.MUTE : R.MUTE;
  const value = !items[indices[0]][at];
  for (const i of indices) items[i][at] = value;
  finish(ctx.song);
  return `${value ? 'Muted' : 'Unmuted'} ${countWords(indices.length, 'region')}`;
}

// ---- Split, join, rename ------------------------------------------------------------------------
// Split a region in two at `tick`. Returns [the second part's index, the words]. A looping region keeps what you
// hear: split inside its first time, both parts play once and the loop carries on right after them; split inside
// its repeats, it loops up to the tick and the rest of its playing carries on from there. A rhythm player copy
// carrying the loop on that would not sound like it becomes notes.
export function splitRegion(ctx, track, index, tick, finish = E.finishEdit) {
  needRegions(track, index === null || index === undefined ? [] : [index]);
  if (isAudio(track)) throw new Refusal('Splitting recordings comes in a later version. You can split regions on instrument tracks.');
  const song = ctx.song;
  tick = Math.trunc(tick);
  const songEnd = S.songEndTick(song);
  let until = null;
  if (track.note_regions[index][R.LOOPS] !== 1) until = Rg.noteRegionRepeats(track, index, songEnd)[1];
  const carried = E.matchingLoops(ctx, (c) => { Rg.splitRegionAt(track, index, tick, until, songEnd, c); }, [], [track]);
  finish(song);
  const second = track.note_regions.findIndex((r) => r[R.START] === tick);
  let words = '';
  if (until !== null) {
    const part = track.note_regions[second];
    const after = track.note_regions.find((r) => r[R.START] === part[R.END] && r[R.START] < until);
    if (after) {
      words = `. The loop carries on from ${spokenBarPosition(new S.Timing(song), after[R.START])}`;
      if (carried.written) words += ' as notes, so it sounds as it did';
    } else if (carried.written) words = '. The loop carries on as notes, so it sounds as it did';
  }
  return [second, `Split at ${describePosition(new S.Timing(song), tick)}. ${describeRegionItem(song, track, second, { missing: ctx.missing })}${words}`];
}

// Why Join changes nothing, in words, or '' to join: some of the regions it would join (the chosen ones and any
// between them) are muted and some are not.
function joinMuteRefusal(song, track, indices) {
  const chosen = [...indices].sort((a, b) => a - b);
  const span = chosen.length ? track.note_regions.slice(chosen[0], chosen[chosen.length - 1] + 1) : [];
  const muted = span.find((r) => r[R.MUTE]), playing = span.find((r) => !r[R.MUTE]);
  if (!muted || !playing) return '';
  let names = [Rg.loopName(song, track, muted), Rg.loopName(song, track, playing)];
  if (names[0] === names[1]) names = [`${names[0]} at ${S.spokenBarPosition(song, muted[R.START])}`, `${names[1]} at ${S.spokenBarPosition(song, playing[R.START])}`];
  if (!playing[R.NAME] && names[1].startsWith('The ')) names[1] = `the ${names[1].slice(4)}`;
  return `${names[0]} is muted and ${names[1]} is not. Mute or unmute them so they match, then join.`;
}
// What a looping region plays, every repeat up to `stop`, as it is heard, apart from its own notes in its first
// play (they are on the track already). A muted region gives what it would play unmuted.
function heardInLoop(ctx, track, region, stop) {
  const own = new Set(track.notes.filter((n) => region[R.START] <= n[0] && n[0] < region[R.END]));
  let heardOn = track;
  if (region[R.MUTE]) { const unmuted = [...region]; unmuted[R.MUTE] = false; heardOn = { ...track, note_regions: track.note_regions.map((r) => (r === region ? unmuted : r)) }; }
  return ctx.players.soundingNotes(heardOn).filter((n) => region[R.START] <= n[0] && n[0] < stop && !own.has(n));
}
// What Join writes out as notes, so the joined region plays what you heard: [notes to add, where the joined region
// ends, the words that say so], or [[], null, ''] when the regions join as they always did.
function heardInJoin(ctx, track, indices) {
  const chosen = [...indices].sort((a, b) => a - b);
  if (chosen.length < 2) return [[], null, '']; // (joinRegionsInto says why)
  const songEnd = S.songEndTick(ctx.song);
  const span = [];
  for (let i = chosen[0]; i <= chosen[chosen.length - 1]; i++) span.push(i);
  const stops = new Map(span.filter((i) => track.note_regions[i][R.LOOPS] !== 1).map((i) => [i, Rg.noteRegionRepeats(track, i, songEnd)[1]]));
  const looping = span.filter((i) => (stops.get(i) || 0) > track.note_regions[i][R.END]);
  const players = span.filter((i) => !looping.includes(i) && track.note_regions[i][R.PLAYER] && (looping.length || !track.note_regions[chosen[0]][R.PLAYER]));
  if (!looping.length && !players.length) return [[], null, ''];
  const notes = [];
  for (const i of [...looping, ...players].sort((a, b) => a - b)) {
    const region = track.note_regions[i];
    for (const n of heardInLoop(ctx, track, region, looping.includes(i) ? stops.get(i) : region[R.END])) notes.push(n[0] + n[1] <= songEnd ? [...n] : [n[0], songEnd - n[0], n[2], n[3]]);
  }
  const things = [...(looping.length ? [looping.length === 1 ? 'the loop' : 'the loops'] : []), ...(players.length ? [players.length === 1 ? 'the rhythm player' : 'the rhythm players'] : [])];
  const one = looping.length + players.length === 1;
  let words = things.join(' and ');
  words = `. ${words[0].toUpperCase()}${words.slice(1)} ${one ? 'is' : 'are'} written out as notes, so ${one ? 'it sounds as it did' : 'they sound as they did'}`;
  const until = Math.max(track.note_regions[chosen[chosen.length - 1]][R.END], ...looping.map((i) => stops.get(i)));
  return [notes, until, words];
}
// Join the chosen regions (and any between them) into one. Returns [its index, the words]. It keeps what you
// hear. Regions that are not all muted or all unmuted are not joined: the words say which is which.
export function joinRegions(ctx, track, indices, finish = E.finishEdit) {
  needRegions(track, indices);
  if (isAudio(track)) throw new Refusal('Joining recordings comes in a later version. You can join regions on instrument tracks.');
  const song = ctx.song;
  const refusal = joinMuteRefusal(song, track, indices);
  if (refusal) throw new Refusal(refusal);
  const [notes, until, words] = heardInJoin(ctx, track, indices);
  const joined = Rg.joinRegionsInto(track, indices, notes, until, !words);
  // (a loop's repeats written out as notes can fill the song)
  try { finish(song); } catch (e) { if (e instanceof Refusal && e.kind === 'notes') throw new Refusal(E.NOTE_LIMIT, 'notes'); throw e; }
  return [joined, `Joined. ${describeRegionItem(song, track, joined, { missing: ctx.missing })}${words}`];
}

export function renameRegion(ctx, track, index, name, finish = E.finishEdit) {
  needRegions(track, [index]);
  if (isAudio(track)) throw new Refusal('Recordings are named by where they start. You can rename regions on instrument tracks.');
  track.note_regions[index][R.NAME] = String(name).trim();
  finish(ctx.song);
  return `Renamed to ${regionName(track, index)}`;
}

// ---- Nudging and trimming (session_nudge.py) --------------------------------------------------------
// Where `tick` lands one nudge step later (direction 1) or earlier (-1). A bar keeps the place in the bar (bars
// can differ in length). The note values are the same length everywhere, so a nudge later and a nudge earlier
// always cancel out.
export function nudgedTick(T, tick, direction, step = DEFAULT_NUDGE_STEP) {
  tick = Math.trunc(tick);
  if (step === 'bar') {
    const bar = T.barAt(tick), offset = tick - T.barTick(bar), target = bar + (direction > 0 ? 1 : -1);
    return T.barTick(target) + Math.min(offset, S.ticksPerBar(T.sigAt(target)) - 1);
  }
  return tick + (direction > 0 ? NOTE_TICKS[step] : -NOTE_TICKS[step]);
}
// A refusal, in words, when a region would move or grow over another one or before the song starts.
function checkRoom(T, track, indices, newSpans) {
  if (newSpans.some(([start]) => start < 0)) throw new Refusal('The region is at the start of the song');
  const count = regionsOf(track).length;
  for (let i = 0; i < count; i++) {
    if (indices.includes(i)) continue;
    const [oStart, oEnd] = regionSpan(T, track, i);
    for (const [start, end] of newSpans) {
      if (start < oEnd && end > oStart) throw new Refusal(`${regionName(track, i)} is in the way (${describeSpan(T, oStart, oEnd)}). Move or shorten it first.`);
    }
  }
}
// Move regions one nudge step later or earlier, keeping their spacing. Returns [the first one's new index, the words].
export function nudgeRegions(ctx, track, indices, direction, step = DEFAULT_NUDGE_STEP, finish = E.finishEdit) {
  needRegions(track, indices);
  const song = ctx.song, T = new S.Timing(song);
  indices = [...new Set(indices)].sort((a, b) => a - b);
  const spans = indices.map((i) => regionSpan(T, track, i));
  const first = Math.min(...spans.map(([start]) => start));
  const delta = nudgedTick(T, first, direction, step) - first;
  if (first + delta < 0) throw new Refusal('The region is at the start of the song');
  checkRoom(T, track, indices, spans.map(([s, e]) => [s + delta, e + delta]));
  const endBarBefore = endBar(song); // (nudged past the end, the song grows)
  const chosen = indices.map((i) => regionsOf(track)[i]);
  const loops = Rg.loopStops(song, chosen); // (where loops stop)
  if (isAudio(track)) {
    for (const region of chosen) region[A.TICK] += delta;
    track.regions.sort((a, b) => a[A.TICK] - b[A.TICK]);
  } else {
    const owned = track.notes.filter((n) => chosen.some((r) => r[R.START] <= n[0] && n[0] < r[R.END]));
    for (const note of owned) note[0] += delta;
    for (const region of chosen) { region[R.START] += delta; region[R.END] += delta; }
    E.keepFeelOf(song, chosen.map((region) => [region, region[R.START] - delta])); // (Keep its feel)
    Rg.sortNotes(track);
    Rg.sortRegions(track);
  }
  const newFirst = regionsOf(track).indexOf(chosen[0]);
  finish(song);
  // the selection stays: nothing passes another region, so every region keeps its place in the list
  const place = spokenBarPosition(new S.Timing(song), first + delta);
  const words = withLength(song, `${indices.length === 1 ? '' : `${indices.length} regions: `}${place[0].toUpperCase()}${place.slice(1).toLowerCase()}`, endBarBefore);
  return [newFirst, Rg.andLoops(words, Rg.loopWords(song, loops))];
}

// Change where a region starts and ends; its music stays where it is in the song. On an instrument track, notes
// outside the new span are removed; a rhythm player fills whatever length it has. A recording is trimmed: its
// start moves into the recording (or back out, up to where it really begins), and its end shortens or lengthens
// it. Returns { index, words ("Trimmed. ..." and where loops now play to), loopWords } and keeps ctx.loopWords
// and ctx.trimMarks for loopWordsAgain.
export function trimRegion(ctx, track, index, startTick, endTick, finish = E.finishEdit) {
  needRegions(track, [index]);
  startTick = Math.trunc(startTick); endTick = Math.trunc(endTick);
  if (endTick <= startTick) throw new Refusal('A region must end after it starts');
  if (startTick < 0) throw new Refusal('A region cannot start before the beginning of the song');
  const song = ctx.song, T = new S.Timing(song);
  ctx.loopWords = '';
  const endBarBefore = endBar(song); // (an end moved past the end)
  const loops = Rg.loopStops(song, [regionsOf(track)[index]]);
  let newIndex;
  if (isAudio(track)) {
    const region = track.regions[index];
    const startFrame = pyRound((T.tickToSeconds(startTick) - T.tickToSeconds(region[A.TICK])) * S.AUDIO_RATE);
    const newOffset = region[A.OFFSET] + startFrame;
    if (newOffset < 0) throw new Refusal(`The recording begins at ${describePosition(T, pyRound(T.secondsToTick(T.tickToSeconds(region[A.TICK]) - region[A.OFFSET] / S.AUDIO_RATE)))}; a region cannot start before its recording`);
    const frames = pyRound((T.tickToSeconds(endTick) - T.tickToSeconds(startTick)) * S.AUDIO_RATE);
    const available = S.audioTake(region)[1] - newOffset;
    if (available <= 0) throw new Refusal('That would trim away the whole recording');
    region[A.OFFSET] = newOffset;
    region[A.LENGTH] = frames >= available ? 0 : Math.max(1, frames);
    region[A.TICK] = startTick;
    track.regions.sort((a, b) => a[A.TICK] - b[A.TICK]);
    newIndex = track.regions.indexOf(region);
  } else {
    if (track.note_regions.some((r, i) => i !== index && r[R.START] < endTick && r[R.END] > startTick)) throw new Refusal('That would overlap the next or previous region. Shorten that one first, or move this one.');
    const region = track.note_regions[index];
    const oldStart = region[R.START], oldEnd = region[R.END];
    if (!region[R.PLAYER]) track.notes = track.notes.filter((n) => !(oldStart <= n[0] && n[0] < oldEnd && !(startTick <= n[0] && n[0] < endTick)));
    region[R.START] = startTick; region[R.END] = endTick;
    if (region[R.PLAYER] && startTick !== oldStart) region[R.PLAYER] = keepFeel(region[R.PLAYER], oldStart, startTick, 0); // (the notes that stay keep their feel)
    Rg.sortRegions(track);
    newIndex = track.note_regions.indexOf(region);
  }
  finish(song);
  // an end moved past the end of the song makes it longer: its new length comes first, and the words end without
  // a full stop, as they are put after other words or before more
  const longer = E.newLengthWords(song, endBarBefore);
  ctx.loopWords = Rg.andLoops(longer, Rg.loopWords(song, loops)).replace(/\.+$/, '');
  // (for loopWordsAgain: where the song ended and the loops stopped before the trim and after it)
  ctx.trimMarks = [endBarBefore, loops, endBar(song), Rg.loopStops(song, [regionsOf(track)[newIndex]])];
  return { index: newIndex, loopWords: ctx.loopWords, words: Rg.andLoops(`Trimmed. ${describeRegionItem(song, track, newIndex, { number: false, missing: ctx.missing })}`, ctx.loopWords) };
}
// The last trim's loop words again, once more edits are to be said with them in one sentence (Region settings: a
// trim and a new loop count with one OK). Each loop is named once, where it finally plays to, and the song's new
// length once.
export function loopWordsAgain(ctx) {
  const [endBefore, before, endAfter, after] = ctx.trimMarks || [0, [], 0, []];
  const song = ctx.song;
  const now = new Map(Rg.loopStops(song).map(([, region, stop]) => [region, stop]));
  const movedOn = new Set(after.filter(([, region, stop]) => (now.has(region) ? now.get(region) : stop) !== stop).map(([, region]) => region));
  const longer = endBar(song) === endAfter ? E.newLengthWords(song, endBefore) : '';
  const loops = Rg.loopWords(song, before.filter((entry) => !movedOn.has(entry[1])));
  return Rg.andLoops(longer, loops).replace(/\.+$/, '');
}

// Move a region's start or end ('start' or 'end') one nudge step later or earlier. Moving the end later makes it
// longer: the way to lengthen a rhythm player's region. Returns [the region's new index, the words].
export function nudgeRegionEdge(ctx, track, index, edge, direction, step = DEFAULT_NUDGE_STEP, finish = E.finishEdit) {
  needRegions(track, [index]);
  const song = ctx.song, T = new S.Timing(song);
  let [start, end] = regionSpan(T, track, index);
  if (edge === 'start') {
    start = nudgedTick(T, start, direction, step);
    if (start < 0) throw new Refusal('The region starts at the start of the song');
  } else if (edge === 'end') end = nudgedTick(T, end, direction, step);
  else throw new Refusal('A region has a start and an end');
  if (end <= start) throw new Refusal('The region is as short as the nudge step allows. Choose a smaller step with N.');
  checkRoom(T, track, [index], [[start, end]]);
  let removed = 0;
  if (isAudio(track)) {
    const region = track.regions[index];
    const begins = T.secondsToTick(T.tickToSeconds(region[A.TICK]) - region[A.OFFSET] / S.AUDIO_RATE);
    const ends = T.secondsToTick(T.tickToSeconds(region[A.TICK]) + (S.audioTake(region)[1] - region[A.OFFSET]) / S.AUDIO_RATE);
    if (start < pyRound(begins) - 1) throw new Refusal(`The recording begins at ${spokenBarPosition(T, pyRound(begins))}`);
    if (end > pyRound(ends) + 1) throw new Refusal(`The recording ends at ${spokenBarPosition(T, pyRound(ends))}`);
  } else {
    const region = track.note_regions[index];
    if (!region[R.PLAYER]) removed = track.notes.filter((n) => region[R.START] <= n[0] && n[0] < region[R.END] && !(start <= n[0] && n[0] < end)).length;
  }
  const trimmed = trimRegion(ctx, track, index, start, end, finish);
  const T2 = new S.Timing(song);
  const [newStart, newEnd] = regionSpan(T2, track, trimmed.index);
  const [bars, beats] = barsAndBeats(T2, newStart, newEnd);
  const length = [];
  if (bars) length.push(`${bars} bar${bars === 1 ? '' : 's'}`);
  if (beats || !bars) length.push(`${String(beats)} beat${beats === 1 ? '' : 's'}`);
  let text = `${edge === 'start' ? 'Starts' : 'Ends'} at ${spokenBarPosition(T2, edge === 'start' ? newStart : newEnd)}, ${length.join(' and ')} long`;
  if (removed) text += `. ${removed} note${removed === 1 ? '' : 's'} outside it removed; Control+Z brings ${removed === 1 ? 'it' : 'them'} back`;
  return [trimmed.index, Rg.andLoops(text, trimmed.loopWords)]; // (a loop the region's new start lets play on)
}

// ---- How many times a region plays ---------------------------------------------------------------
// How many times a region can play in a row before its repeats would reach past the last bar a song can have; or,
// inTime, before the song would last longer than its 30 minutes (the song ends on the bar line after the last
// repeat, so the repeats must end by the last bar line within that time).
function mostLoops(song, T, track, index, inTime = false) {
  const region = regionOf(track, index);
  const maxTick = inTime ? S.barLineWithin(T, S.LIMITS.minutes * 60) : T.barTick(S.LIMITS.bars + 1);
  if (isAudio(track)) {
    const seconds = T.tickToSeconds(S.audioEndTick(T, region)) - T.tickToSeconds(region[A.TICK]);
    const room = T.tickToSeconds(maxTick) - T.tickToSeconds(region[A.TICK]);
    return seconds > 0 ? Math.max(1, Math.trunc(room / seconds + 1e-9)) : 1;
  }
  return Math.max(1, Math.floor((maxTick - region[R.START]) / Math.max(1, region[R.END] - region[R.START])));
}
// How many times a region plays in a row (1: once); 0 loops it until the next region. Returns the words.
export function setRegionLoops(ctx, track, index, loops, finish = E.finishEdit) {
  loops = Math.trunc(loops);
  if (!(loops >= 0 && loops <= 999)) throw new Refusal('A region can play from 1 to 999 times (0 loops it until the next region)');
  needRegions(track, [index]);
  const song = ctx.song;
  const endBarBefore = endBar(song); // (a higher count past the end)
  const region = regionsOf(track)[index];
  const stops = Rg.loopStops(song, [region]); // (a longer song: loops to its end play on)
  const most = mostLoops(song, new S.Timing(song), track, index);
  const mostInTime = mostLoops(song, new S.Timing(song), track, index, true);
  region[isAudio(track) ? A.LOOPS : R.LOOPS] = loops;
  try { finish(song); } catch (e) {
    if (e instanceof Refusal && e.kind === 'bars') throw new Refusal(`A song can be at most ${S.LIMITS.bars} bars long, so this region can play at most ${countWords(most, 'time')}.`, 'bars');
    if (e instanceof Refusal && e.kind === 'minutes') throw new Refusal(`A song can be at most ${S.LIMITS.minutes} minutes long, so this region can play at most ${countWords(mostInTime, 'time')} in a row.`, 'minutes');
    throw e;
  }
  const words = withLength(song, describeRegionItem(song, track, index, { number: false, missing: ctx.missing }), endBarBefore);
  return Rg.andLoops(words, Rg.loopWords(song, stops));
}

// ---- A recording's own settings -------------------------------------------------------------------
// 'Recording 1, Section 1: starts at bar 5, ends at bar 9 beat 3, 4 bars and 2 beats long, 8.5 seconds, take 2 of
// 3, gain 0 dB'
export function describeRecording(song, track, index, missing = null) {
  const region = regionOf(track, index);
  const T = new S.Timing(song);
  const end = S.audioEndTick(T, region);
  let text = `Recording ${index + 1}, ${describeSectionsBetween(song, T, region[A.TICK], end)}: ${describeSpan(T, region[A.TICK], end)}, ${describeSeconds(S.audioFrames(region))}`;
  if (region[A.TAKES].length > 1) text += `, take ${region[A.ACTIVE] + 1} of ${region[A.TAKES].length}`;
  text += `, ${describeGain(region[A.GAIN])}`;
  const take = S.audioTake(region);
  if (take && missing && missing(take)) text += ', file missing';
  return text;
}
// Delete one recording from the Recordings window (Windows' delete_region). Returns the words: "Recording deleted",
// then the song's new length when a loop the recording had stopped now plays on, then where such loops play to.
export function deleteRecording(ctx, track, index, finish = E.finishEdit) {
  const song = ctx.song;
  const region = regionOf(track, index);
  const loops = Rg.loopStops(song, [region]);
  const endBarBefore = endBar(song);
  track.regions.splice(index, 1);
  finish(song);
  const longer = E.newLengthWords(song, endBarBefore);
  return Rg.andLoops(`Recording deleted${longer ? `. ${longer}` : ''}`, Rg.loopWords(song, loops));
}
// Where a recording starts, which take plays, and its gain, as one undo step. Returns [the recording's place in
// the track's list afterwards, its words, and what else to say when the list reads the recording itself (the
// song's new length and the loops)].
export function updateRecording(ctx, track, index, { tick = null, take = null, gainDb = null } = {}, finish = E.finishEdit, missing = null) {
  if (gainDb !== null) {
    gainDb = Number(gainDb);
    if (!(gainDb >= GAIN_MIN_DB && gainDb <= GAIN_MAX_DB)) throw new Refusal(`Gain can go from ${GAIN_MIN_DB} to ${GAIN_MAX_DB} dB`);
  }
  if (tick !== null && Math.trunc(tick) < 0) throw new Refusal('A recording cannot start before the beginning of the song');
  const region = regionOf(track, index);
  if (take !== null && !(Math.trunc(take) >= 0 && Math.trunc(take) < region[A.TAKES].length)) throw new Refusal(`There is no take ${Math.trunc(take) + 1}`);
  const song = ctx.song;
  const endBarBefore = endBar(song);
  const loops = Rg.loopStops(song, [region]);
  if (take !== null) region[A.ACTIVE] = Math.trunc(take);
  if (gainDb !== null) region[A.GAIN] = gainDb;
  if (tick !== null) { region[A.TICK] = Math.trunc(tick); track.regions.sort((a, b) => a[A.TICK] - b[A.TICK]); }
  const newIndex = track.regions.indexOf(region);
  finish(song);
  const words = Rg.loopWords(song, loops);
  const longer = E.newLengthWords(song, endBarBefore); // (its words, the new length, then the loops)
  const text = describeRecording(song, track, newIndex, missing);
  return [newIndex, Rg.andLoops(longer ? `${text}. ${longer}` : text, words), Rg.andLoops(longer, words)];
}
