// The note commands of the Windows Session (session.py: add_note, update_note, delete_notes, transpose_notes,
// quantize, describe_note) and Quantize itself (quantize.py), away from the page so they can be checked against
// Windows. A note is [tick, length, pitch, velocity]; a track's notes are kept in order of tick, then pitch.
//
// `ctx` is { song }. Each command changes ctx.song in place and returns what Windows returns with the words to say;
// a refusal is thrown as a Refusal with the Windows words, before anything has changed. `finish` is called where
// the Windows edit ends (js/edits.js, finishEdit, or the project window's own): a note put in a bar no region holds
// gets a region there, and a note past the end makes the last section grow. The caller begins the edit first (an
// undo snapshot) and puts the song back if anything is thrown.

import * as S from './song.js';
import * as Rg from './regions.js';
import * as E from './edits.js';
import { keyPrefersFlats, spokenNoteName } from './players/theory.js';
import { drumName } from './keyboardmap.js';
import { pyRound } from './effects.js';
import { Refusal } from './refusal.js';

const PPQ = S.PPQ;
const endBar = (song) => 1 + S.totalBars(song);
const sortNotes = (track) => { track.notes.sort((a, b) => a[0] - b[0] || a[2] - b[2]); };
const countWords = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ---- Words ----------------------------------------------------------------------------------------
// Musical lengths, longest first, for describing note lengths in words and for the Length list of a note.
export const NOTE_LENGTHS = [
  [3840, 'whole note'], [2880, 'dotted half note'], [1920, 'half note'], [1440, 'dotted quarter note'], [1280, 'half note triplet'], [960, 'quarter note'],
  [720, 'dotted eighth note'], [640, 'quarter note triplet'], [480, 'eighth note'], [360, 'dotted sixteenth note'], [320, 'eighth note triplet'], [240, 'sixteenth note'],
  [160, 'sixteenth note triplet'], [120, 'thirty-second note'], [60, 'sixty-fourth note'],
];
// Words for a note length: 'quarter note', '2 quarter notes', '1.37 quarter notes'.
export function describeLength(ticks) {
  ticks = Math.trunc(ticks);
  const named = NOTE_LENGTHS.find(([length]) => length === ticks);
  if (named) return named[1];
  if (ticks % PPQ === 0) return `${ticks / PPQ} quarter notes`;
  return `${S.formatNumber(ticks / PPQ)} quarter notes`;
}
// Whether the key where a note sits is written with flats, so the note is named with one (B flat, not A sharp).
export function flatsAt(song, tick) { const key = S.keyAt(song, S.positionAt(song, Math.max(0, tick)).bar); return keyPrefersFlats(key.tonic, key.scale); }
// 'Bar 1, beat 2.5: F sharp 3, velocity 100, quarter note'; on a drum kit the drum's name ('kick').
// timing: a Timing of the song as it is now, when many notes are described at once (a long Event list): the bars and
// beats are then looked up, not counted from bar 1 for every note. The words are the same.
export function describeNote(song, note, track = null, timing = null) {
  const drums = track && track.kind !== 'audio' && S.isDrumKit(track.instrument);
  if (!timing) {
    const name = drums ? drumName(note[2], track.instrument.program) : spokenNoteName(note[2], flatsAt(song, note[0]));
    return `${S.describePosition(song, note[0])}: ${name}, velocity ${note[3]}, ${describeLength(note[1])}`;
  }
  const at = timing.position(pyRound(note[0]));
  let name;
  if (drums) name = drumName(note[2], track.instrument.program);
  else { const key = S.keyAt(song, at.bar); name = spokenNoteName(note[2], keyPrefersFlats(key.tonic, key.scale)); }
  return `Bar ${at.bar}, beat ${S.formatNumber(at.beat)}: ${name}, velocity ${note[3]}, ${describeLength(note[1])}`;
}

// ---- Quantize (quantize.py) -------------------------------------------------------------------------
// The grid is measured from the start of each note's bar, so quantizing works in any time signature.
export const GRIDS = [
  ['Quarter note', PPQ], ['Eighth note', PPQ / 2], ['Sixteenth note', PPQ / 4], ['Thirty-second note', PPQ / 8], ['Half note', PPQ * 2], ['Whole note', PPQ * 4],
  ['Quarter note triplet', PPQ * 2 / 3], ['Eighth note triplet', PPQ / 3], ['Sixteenth note triplet', PPQ / 6],
];
export const GRID_NAMES = GRIDS.map(([name]) => name);
export const DEFAULT_GRID = 'Sixteenth note';
export function gridTicks(name) {
  const found = GRIDS.find(([gridName]) => gridName === name);
  if (!found) throw new Refusal(`Unknown quantize grid: ${name}`);
  return found[1];
}
// Move one position toward the nearest grid line of its bar. The grid line at or before the note and the one after
// it; in a bar the grid does not divide (a quarter note in 7/8), the line after the last one is the next bar's first
// beat, and the nearer of the two wins.
export function quantizeTick(song, tick, grid, strength = 1.0) {
  const bar = S.positionAt(song, tick).bar;
  const barStart = S.barStartTick(song, bar), barEnd = S.barStartTick(song, bar + 1);
  const offset = tick - barStart;
  const last = barStart + Math.floor(offset / grid) * grid;
  const following = Math.min(last + grid, barEnd);
  const target = tick - last <= following - tick ? last : following;
  return pyRound(tick + (target - tick) * strength);
}
// The places of the notes Quantize takes for "the region you are on": every note in the region, and a note played a
// little early, just before it, that snaps into it.
export function notesInRegion(song, notes, start, end, grid) {
  const half = grid / 2.0;
  const found = [];
  notes.forEach((n, i) => { if ((start <= n[0] && n[0] < end) || (start - half <= n[0] && n[0] < start && quantizeTick(song, n[0], grid) >= start)) found.push(i); });
  return found;
}
// New, sorted notes moved onto the grid. strength 1.0 snaps fully; 0.5 moves halfway. lengths: each note's length is
// snapped to the grid too (at least one grid step). Notes never start before tick 0. Two notes left on the same tick
// and pitch: the louder, longer one is kept.
export function quantizeNotes(song, notes, grid, strength = 1.0, lengths = false) {
  const result = [];
  for (const note of notes) {
    const start = Math.max(0, quantizeTick(song, note[0], grid, strength));
    let length = note[1];
    if (lengths) {
      const steps = Math.max(1, pyRound(length / grid));
      length = pyRound(length + (steps * grid - length) * strength);
    }
    result.push([start, Math.max(1, length), note[2], note[3]]);
  }
  result.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  const best = new Map(), order = [];
  for (const note of result) {
    const key = `${note[0]},${note[2]}`;
    if (!best.has(key)) { best.set(key, note); order.push(key); } else {
      const current = best.get(key);
      if (note[3] > current[3] || (note[3] === current[3] && note[1] > current[1])) best.set(key, note);
    }
  }
  return order.map((key) => best.get(key));
}

// ---- The commands ----------------------------------------------------------------------------------
export function validateNote(note) {
  if (!Array.isArray(note) || note.length < 4 || note.slice(0, 4).some((v) => typeof v !== 'number' || !Number.isFinite(v))) throw new Refusal('That is not a note');
  if (note[0] < 0) throw new Refusal('A note cannot start before the beginning of the song');
  if (note[1] <= 0) throw new Refusal('A note must have a length');
  if (!(note[2] >= 0 && note[2] <= 127)) throw new Refusal('That note is outside the playable range');
  if (!(note[3] >= 1 && note[3] <= 127)) throw new Refusal('Velocity must be from 1 to 127');
}
const needTrack = (track) => { if (!track || track.kind === 'audio') throw new Refusal('Notes go on instrument tracks'); };

// Add a note. Returns [its place among the track's notes, the words: the song's new length when the note is past the
// end, and where a loop the note's new region stopped now plays to; '' when there is nothing to say].
export function addNote(ctx, track, note, finish = E.finishEdit) {
  validateNote(note);
  needTrack(track);
  const song = ctx.song;
  const endBarBefore = endBar(song);
  const loops = Rg.loopStops(song); // (a note in a bar no region holds gets a region there, which can stop a loop)
  note = [Math.trunc(note[0]), Math.trunc(note[1]), Math.trunc(note[2]), Math.trunc(note[3])];
  track.notes.push(note);
  sortNotes(track);
  finish(song);
  const longer = E.newLengthWords(song, endBarBefore); // a note past the end: the last section grew to hold it
  return [track.notes.indexOf(note), Rg.andLoops(longer, Rg.loopWords(song, loops))];
}
// Change a note. Returns [its new place, the words], as addNote.
export function updateNote(ctx, track, index, note, finish = E.finishEdit) {
  validateNote(note);
  needTrack(track);
  if (!(index >= 0 && index < track.notes.length)) throw new Refusal('That note is not there any more');
  const song = ctx.song;
  const endBarBefore = endBar(song);
  const loops = Rg.loopStops(song);
  note = [Math.trunc(note[0]), Math.trunc(note[1]), Math.trunc(note[2]), Math.trunc(note[3])];
  track.notes[index] = note;
  sortNotes(track);
  finish(song);
  const longer = E.newLengthWords(song, endBarBefore);
  return [track.notes.indexOf(note), Rg.andLoops(longer, Rg.loopWords(song, loops))];
}
// Delete notes by their places. Returns the words ('Deleted 3 notes'), or '' when none was chosen.
export function deleteNotes(ctx, track, indices, finish = E.finishEdit) {
  const chosen = [...new Set(indices)].sort((a, b) => a - b);
  if (!chosen.length) return '';
  needTrack(track);
  for (const i of [...chosen].reverse()) track.notes.splice(i, 1);
  finish(ctx.song);
  return `Deleted ${countWords(chosen.length, 'note')}`;
}
// Move notes up or down. Returns [their new places in the sorted list, the words when it was refused, else ''].
// Nothing changes when a note would leave the playable range.
export const OUTSIDE_RANGE = 'That would go outside the playable range';
export function transposeNotes(ctx, track, indices, semitones, finish = E.finishEdit) {
  needTrack(track);
  const places = [...new Set(indices)].sort((a, b) => a - b);
  const chosen = places.map((i) => track.notes[i]);
  if (!chosen.length) return [[], ''];
  if (chosen.some((n) => !(n[2] + semitones >= 0 && n[2] + semitones <= 127))) return [places, OUTSIDE_RANGE];
  for (const note of chosen) note[2] += semitones;
  sortNotes(track);
  finish(ctx.song);
  const moved = new Set(chosen);
  const found = [];
  track.notes.forEach((n, i) => { if (moved.has(n)) found.push(i); });
  return [found, ''];
}
// Quantize whole tracks, or only the notes at `noteIndices` of a single track. Returns [how many notes, the words:
// 'Quantized 12 notes', the song's new length when a note moved to the end, and the loops].
export function quantize(ctx, tracks, grid, strength = 1.0, lengths = false, noteIndices = null, finish = E.finishEdit) {
  const song = ctx.song;
  let count = 0;
  const endBarBefore = endBar(song);
  const loops = Rg.loopStops(song); // (a note moved out of its region gets one of its own)
  for (const track of tracks) {
    if (noteIndices === null) {
      track.notes = quantizeNotes(song, track.notes, grid, strength, lengths);
      count += track.notes.length;
    } else {
      const chosen = new Set(noteIndices);
      const picked = track.notes.filter((n, i) => chosen.has(i)), rest = track.notes.filter((n, i) => !chosen.has(i));
      const done = quantizeNotes(song, picked, grid, strength, lengths);
      track.notes = [...rest, ...done];
      sortNotes(track);
      count += done.length;
    }
  }
  finish(song);
  let words = `Quantized ${countWords(count, 'note')}`;
  const longer = E.newLengthWords(song, endBarBefore); // a note moved to the end: the last section grew
  if (longer) words += `. ${longer}`;
  return [count, Rg.andLoops(words, Rg.loopWords(song, loops))];
}
