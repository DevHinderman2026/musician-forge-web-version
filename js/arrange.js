// Rearranging a song by whole bars and sections: a port of the Windows arrange.py.
//
// Everything here works on whole bars, and keeps the song consistent:
// - notes and recordings move with their bars (a recording belongs to the bar it starts in),
// - regions move with their bars too; inserting bars inside a region splits it, and deleting bars shortens or
//   removes the regions there,
// - a looping region keeps playing around inserted or deleted bars: up to them it plays as it did, inserted bars
//   are empty for it, and the rest of its playing carries on after them with the phase it had; copied bars hold
//   what a loop plays in them; a looping recording on an audio track does the same, in seconds (audioloops.js),
// - tempo, time signature and key changes move with their bars,
// - automation points (volume, pan, effect settings) move with their bars too,
// - chord changes move with their bars,
// - the tempo, time signature and key in effect around an edit are restored afterwards, so the rest of the song
//   sounds exactly as before.
//
// Callers begin an edit first (the project window's snapshot), which provides undo.

import { Timing, A, keyAt, songEndTick, rebuildTimeline, ticksPerBeat, LIMITS } from './song.js';
import * as Rg from './regions.js';
import * as AL from './audioloops.js';
import * as Au from './automation.js';
import * as Ch from './players/chords.js';
import { timelineOf } from './players/core.js';
import { keepFeel, keepLoopFeel, carryFeel } from './players/feel.js';
import { pyRound } from './effects.js';
import { Refusal } from './refusal.js';

const R = Rg.R;
export const DEFAULT_SECTION_BARS = 8;
export { LoopsCarriedOn } from './audioloops.js';
const clone = (value) => (value === null || value === undefined ? null : structuredClone(value));

// [start bar, the bar after its last] of a section.
export function sectionBounds(song, index) {
  let start = 1;
  for (let i = 0; i < index; i++) start += song.sections[i][0];
  return [start, start + song.sections[index][0]];
}
const endBar = (song) => 1 + song.sections.reduce((n, s) => n + s[0], 0);

// A copy of some bars: { bars, ticks, time_signatures [[bar offset, num, den]], tempos [[bar offset, beat, bpm]],
// keys [[bar offset, tonic, scale]] (offset 0 always present in each), notes Map {track id: [[tick offset, length,
// pitch, velocity]]}, regions Map {track id: [[tick offset, recording]]}, note_regions Map {track id: [regions,
// ticks from the clip's start]}, chords [[tick offset, chord change]], automation Map {track id: Map {lane key:
// [[tick offset, value, glide, added?]]}} }.

// Copy bars startBar .. endBar - 1 (notes that run past the end are shortened). loopsPlaced: a LoopsCarriedOn,
// told when the copy holds pieces of a looping recording.
export function extract(song, startBar, endBarOf, loopsPlaced = null) {
  const T = new Timing(song), tl = song.timeline;
  const t0 = T.barTick(startBar), t1 = T.barTick(endBarOf);
  const ts = T.sigAt(startBar);
  const sigs = [[0, ts.num, ts.den], ...tl.time_signatures.filter((t) => startBar < t.bar && t.bar < endBarOf).map((t) => [t.bar - startBar, t.num, t.den])];
  const tempos = [[0, 1.0, T.tempoAt(t0)], ...tl.tempos.filter((t) => startBar <= t.bar && t.bar < endBarOf && !(t.bar === startBar && t.beat === 1.0)).map((t) => [t.bar - startBar, t.beat, t.bpm])];
  const key = keyAt(song, startBar);
  const keys = [[0, key.tonic, key.scale], ...tl.keys.filter((k) => startBar < k.bar && k.bar < endBarOf).map((k) => [k.bar - startBar, k.tonic, k.scale])];
  const notes = new Map(), regions = new Map(), spans = new Map();
  const songEnd = songEndTick(song);
  for (const track of song.tracks) {
    notes.set(track.id, track.notes.filter((n) => t0 <= n[0] && n[0] < t1).map((n) => [n[0] - t0, Math.min(n[1], t1 - n[0]), n[2], n[3]]));
    regions.set(track.id, track.regions.filter((r) => t0 <= r[A.TICK] && r[A.TICK] < t1).map((r) => [r[A.TICK] - t0, AL.cloneRegion(r)]));
    spans.set(track.id, track.note_regions.filter((r) => r[R.START] < t1 && r[R.END] > t0).map((r) => [Math.max(r[R.START], t0) - t0, Math.min(r[R.END], t1) - t0, r[R.NAME], r[R.MUTE],
      carryFeel(clone(r[R.PLAYER]), r[R.START]), r[R.END] <= t1 ? r[R.LOOPS] : 1])); // (Keep its feel)
    copyLoopsPlayingIn(track, t0, t1, songEnd, notes, spans);
  }
  AL.copyPlayingIn(song, t0, t1, regions, loopsPlaced); // (looping recordings too)
  const clipChords = [];
  const starting = Ch.chordAt(song.chords, t0);
  if (starting !== null) clipChords.push([0, { ...starting }]);
  else {
    // bars before the first chord change play the key's own chord; the copy says so, or wherever it lands it
    // would play the chord sounding there instead
    let first = t1;
    for (const c of song.chords) if (t0 < c.tick && c.tick < t1 && c.tick < first) first = c.tick;
    for (const c of keyChordChanges(song, t0, first)) clipChords.push([c.tick - t0, c]);
  }
  for (const c of song.chords) if (t0 < c.tick && c.tick < t1) clipChords.push([c.tick - t0, { ...c }]);
  const automation = new Map();
  for (const track of song.tracks) { const found = extractLanes(track, t0, t1); if (found.size) automation.set(track.id, found); }
  return { bars: endBarOf - startBar, ticks: t1 - t0, time_signatures: sigs, tempos, keys, notes, regions, note_regions: spans, chords: clipChords, automation };
}

// Silent bars that continue the meter, tempo and key of the bar before `beforeBar`.
export function emptyClip(song, beforeBar, bars) {
  const T = new Timing(song);
  const reference = Math.max(1, beforeBar - 1);
  const ts = T.sigAt(reference);
  const tick = Math.max(0, T.barTick(beforeBar) - 1);
  const key = keyAt(song, reference);
  const ticks = bars * ts.num * ticksPerBeat(ts);
  return { bars, ticks, time_signatures: [[0, ts.num, ts.den]], tempos: [[0, 1.0, T.tempoAt(tick)]], keys: [[0, key.tonic, key.scale]],
    notes: new Map(), regions: new Map(), note_regions: new Map(), chords: [], automation: new Map() };
}

// Insert the clip's bars at `atBar`, pushing everything from there on later. loopsPlaced: a LoopsCarriedOn for
// what it carries on of the looping regions playing there.
export function insertClip(song, atBar, clip, loopsPlaced = null) {
  const T = new Timing(song), tl = song.timeline;
  const n = clip.bars;
  const atTick = T.barTick(atBar);
  const tsAfter = T.sigAt(atBar);
  const tempoAfter = T.tempoAt(atTick);
  const keyAfter = keyAt(song, atBar);
  // looping regions still playing where the bars go in, worked out before anything moves
  const songEnd = songEndTick(song);
  const across = new Map(song.tracks.map((track) => [track.id, looping(track, songEnd).filter(([r, until]) => (r[R.START] < atTick && atTick < until) || cutAt(track, r, until, atTick))
    .map(([r, until]) => [...asItWas(track, r), until])]));
  const audioAcross = AL.acrossInsert(song, atTick); // (and looping recordings, in seconds)

  // Order matters: later entries win when two land on the same bar.
  // 1) what was in effect at the insertion point, restored after the clip
  // 2) the existing changes, shifted
  // 3) the clip's own changes
  tl.time_signatures = [{ bar: atBar + n, num: tsAfter.num, den: tsAfter.den },
    ...tl.time_signatures.map((t) => ({ bar: t.bar >= atBar ? t.bar + n : t.bar, num: t.num, den: t.den })),
    ...clip.time_signatures.map(([off, num, den]) => ({ bar: atBar + off, num, den }))];
  tl.tempos = [{ bar: atBar + n, beat: 1.0, bpm: tempoAfter },
    ...tl.tempos.map((t) => ({ bar: t.bar >= atBar ? t.bar + n : t.bar, beat: t.beat, bpm: t.bpm })),
    ...clip.tempos.map(([off, beat, bpm]) => ({ bar: atBar + off, beat, bpm }))];
  tl.keys = [{ bar: atBar + n, tonic: keyAfter.tonic, scale: keyAfter.scale },
    ...tl.keys.map((k) => ({ bar: k.bar >= atBar ? k.bar + n : k.bar, tonic: k.tonic, scale: k.scale })),
    ...clip.keys.map(([off, tonic, scale]) => ({ bar: atBar + off, tonic, scale }))];
  rebuildTimeline(tl);
  dropRedundantChanges(tl);

  for (const track of song.tracks) {
    for (const note of track.notes) if (note[0] >= atTick) note[0] += clip.ticks;
    for (const [off, length, pitch, velocity] of clip.notes.get(track.id) || []) track.notes.push([atTick + off, length, pitch, velocity]);
    Rg.sortNotes(track);
    for (const region of track.regions) if (region[A.TICK] >= atTick) region[A.TICK] += clip.ticks;
    for (const [off, region] of clip.regions.get(track.id) || []) {
      const placed = AL.cloneRegion(region);
      placed[A.TICK] = atTick + off;
      track.regions.push(placed);
    }
    track.regions.sort((a, b) => a[A.TICK] - b[A.TICK]);
    const spans = [];
    for (const r of track.note_regions) {
      if (r[R.END] <= atTick) spans.push(r);
      else if (r[R.START] >= atTick) {
        r[R.START] += clip.ticks; r[R.END] += clip.ticks;
        r[R.PLAYER] = keepFeel(r[R.PLAYER], r[R.START] - clip.ticks, r[R.START]); // (Keep its feel)
        spans.push(r);
      } else { // the new bars go inside this region: it splits around them
        spans.push([r[R.START], atTick, r[R.NAME], r[R.MUTE], clone(r[R.PLAYER]), 1]);
        spans.push([atTick + clip.ticks, r[R.END] + clip.ticks, r[R.NAME], r[R.MUTE], keepFeel(clone(r[R.PLAYER]), r[R.START], atTick + clip.ticks, clip.ticks), 1]); // (its notes there keep their feel)
      }
    }
    for (const r of clip.note_regions.get(track.id) || []) {
      // (with the feel it had, extract; back where that came from, it needs none)
      const settings = keepFeel(clone(r[R.PLAYER]), atTick + r[R.START], atTick + r[R.START]);
      spans.push([atTick + r[R.START], atTick + r[R.END], r[R.NAME], r[R.MUTE], settings, r[R.LOOPS]]);
    }
    spans.sort((a, b) => a[R.START] - b[R.START]);
    track.note_regions = spans;
    loopsAroundInsertedBars(track, atTick, clip.ticks, across.get(track.id) || [], Math.max(songEnd, atTick) + clip.ticks, loopsPlaced);
    insertLanes(track, atTick, clip);
  }
  AL.afterInsert(song, atTick, clip.ticks, audioAcross, loopsPlaced);

  // the chord track: what plays after the inserted bars is what played there before
  const after = Ch.chordAt(song.chords, atTick);
  let moved = [];
  for (const change of song.chords) {
    if (change.tick >= atTick) change.tick += clip.ticks;
    moved.push(change);
  }
  for (const [off, change] of clip.chords) moved.push({ ...change, tick: atTick + off });
  moved = Ch.sortChanges(moved);
  if (after !== null && !moved.some((c) => c.tick === atTick + clip.ticks) && !sameChord(Ch.chordAt(moved, atTick + clip.ticks), after)) {
    // (only when the chord there would be another one)
    moved.push(Ch.change(atTick + clip.ticks, after.root, after.quality, after.bass));
  } else if (after === null && clip.chords.length) {
    // the bars after the clip came before the first chord change, so they played the key's own chord; the clip's
    // last chord would carry on over them instead
    let upcoming = null;
    for (const c of moved) if (c.tick >= atTick + clip.ticks && (upcoming === null || c.tick < upcoming)) upcoming = c.tick;
    for (const change of keyChordChanges(song, atTick + clip.ticks, upcoming)) {
      if (!sameChord(Ch.chordAt(moved, change.tick), change)) moved = Ch.sortChanges([...moved, change]);
    }
  }
  song.chords = Ch.sortChanges(moved);
}

// Remove bars startBar .. endBar - 1 and pull everything after them earlier.
export function deleteBars(song, startBar, endBarOf, loopsPlaced = null) {
  if (endBarOf <= startBar) return;
  const T = new Timing(song), tl = song.timeline;
  const n = endBarOf - startBar;
  const t0 = T.barTick(startBar), t1 = T.barTick(endBarOf);
  const span = t1 - t0;
  const tsEnd = T.sigAt(endBarOf);
  const tempoEnd = T.tempoAt(t1);
  const keyEnd = keyAt(song, endBarOf);
  // looping regions whose playing reaches into the deleted bars and out of them, worked out first
  const songEnd = songEndTick(song);
  const across = new Map(song.tracks.map((track) => [track.id, looping(track, songEnd)
    .filter(([r, until]) => (r[R.START] < t1 && until > t0 && (r[R.START] < t0 || until > t1)) || cutAt(track, r, until, t0))
    .map(([r, until]) => [...asItWas(track, r), until])]));
  const audioAcross = AL.acrossDelete(song, t0, t1); // (and looping recordings, in seconds)

  const keep = (bar) => bar < startBar || bar >= endBarOf;
  const movedBar = (bar) => (bar >= endBarOf ? bar - n : bar);
  tl.time_signatures = [{ bar: startBar, num: tsEnd.num, den: tsEnd.den }, ...tl.time_signatures.filter((t) => keep(t.bar)).map((t) => ({ bar: movedBar(t.bar), num: t.num, den: t.den }))];
  tl.tempos = [{ bar: startBar, beat: 1.0, bpm: tempoEnd }, ...tl.tempos.filter((t) => keep(t.bar)).map((t) => ({ bar: movedBar(t.bar), beat: t.beat, bpm: t.bpm }))];
  tl.keys = [{ bar: startBar, tonic: keyEnd.tonic, scale: keyEnd.scale }, ...tl.keys.filter((k) => keep(k.bar)).map((k) => ({ bar: movedBar(k.bar), tonic: k.tonic, scale: k.scale }))];
  rebuildTimeline(tl);
  dropRedundantChanges(tl);

  for (const track of song.tracks) {
    const kept = [];
    for (const note of track.notes) {
      if (note[0] < t0) {
        if (note[0] + note[1] > t0) note[1] = t0 - note[0];
        kept.push(note);
      } else if (note[0] >= t1) { note[0] -= span; kept.push(note); }
    }
    track.notes = kept;
    const regions = [];
    for (const region of track.regions) {
      if (region[A.TICK] < t0) regions.push(region);
      else if (region[A.TICK] >= t1) { region[A.TICK] -= span; regions.push(region); }
    }
    track.regions = regions;
    const spans = [];
    for (const r of track.note_regions) {
      let start = r[R.START] < t0 ? r[R.START] : Math.max(t0, r[R.START] - span);
      let end = r[R.END] <= t0 ? r[R.END] : Math.max(t0, r[R.END] - span);
      if (r[R.START] >= t1) {
        start = r[R.START] - span; end = r[R.END] - span;
        r[R.PLAYER] = keepFeel(r[R.PLAYER], r[R.START], start); // (Keep its feel)
      } else if (r[R.START] >= t0 && end > start) { // (it began in the deleted bars: what is left keeps its feel)
        r[R.PLAYER] = keepFeel(r[R.PLAYER], r[R.START], start, -span);
      }
      if (end > start) { r[R.START] = start; r[R.END] = end; spans.push(r); }
    }
    track.note_regions = spans;
    loopsAroundDeletedBars(track, t0, t1, across.get(track.id) || [], t1 >= songEnd, loopsPlaced, songEnd);
    deleteLanes(track, t0, t1);
  }
  AL.afterDelete(song, t0, t1, audioAcross, t1 >= songEnd, loopsPlaced);

  // the chord track: the chord playing at the end of the deleted bars carries on from where they were
  const atEnd = Ch.chordAt(song.chords, t1);
  const kept = song.chords.filter((c) => c.tick < t0);
  for (const change of song.chords) {
    if (change.tick >= t1) { change.tick -= span; kept.push(change); }
  }
  if (atEnd !== null && atEnd.tick < t1 && !sameChord(Ch.chordAt(Ch.sortChanges(kept), t0), atEnd)) kept.push(Ch.change(t0, atEnd.root, atEnd.quality, atEnd.bass));
  song.chords = Ch.sortChanges(kept);
}

// ---- Looping regions around inserted, deleted and copied bars (0.9.11) --------------------------
// "The loop keeps going on both sides" of a new section added in the middle of a looping region. The same goes
// for deleted bars (the playing after them carries on where they were) and for copied bars (a copy holds what a
// loop plays in them).

// [region, the tick where its playing stops] for each looping region on an instrument track.
function looping(track, songEnd) {
  if (track.kind === 'audio') return [];
  const found = [];
  track.note_regions.forEach((r, i) => { if (r[R.LOOPS] !== 1) found.push([r, Rg.noteRegionRepeats(track, i, songEnd)[1]]); });
  return found;
}
// [a copy of a region, copies of its own notes]: what continueLoop needs once the edit has moved them.
function asItWas(track, region) { return [clone(region), track.notes.filter((n) => region[R.START] <= n[0] && n[0] < region[R.END]).map((n) => [...n])]; }

// Copies carrying a loop on from q, with the phase it had at p, that nobody matches to the loop (a moved
// section's): each plays the loop's own feel there. Where the session matches them to the loop, it gives them the
// feel itself.
function theLoopsFeel(fresh, was, p, q) {
  for (const region of fresh) if (region[R.PLAYER]) region[R.PLAYER] = keepLoopFeel(region[R.PLAYER], was[R.PLAYER], was[R.START], was[R.END] - was[R.START], region[R.START], region[R.START] - (q - p));
}
// Whether the next region cuts a looping region's playing exactly at `tick`, where bars go in or are taken out.
// It then stops there, as a loop that region cuts one bar later always did.
function cutAt(track, region, until, tick) { return region[R.START] < tick && tick === until && track.note_regions.some((r) => r !== region && r[R.START] === tick); }

// Give the session (placed: a LoopsCarriedOn) the part of a loop's repeat that stopLoopAt kept as a region of its
// own just before `tick`, so a rhythm player's is matched to the loop, as what carries a loop on is.
function keepPart(placed, track, kept, was, tick) {
  if (placed === null || placed === undefined || !kept.length) return;
  const entry = [track, kept, was, kept[0][R.START], kept[0][R.START], tick];
  if (placed instanceof AL.LoopsCarriedOn) placed.kept.push(entry);
  else placed.push(entry);
}

// After `ticks` of bars went in at atTick: a loop that was playing there plays as it did up to them, they are
// empty for it, and the rest of its playing carries on after them with the phase it had. A loop that came in with
// them (a copied section's) stays inside them. songEnd: where the song ends with them.
function loopsAroundInsertedBars(track, atTick, ticks, across, songEnd, placed = null) {
  const after = atTick + ticks;
  for (const [was, own, until] of across) {
    const fresh = Rg.continueLoop(track, was, own, atTick, after, until, songEnd - ticks);
    if (placed !== null && placed !== undefined && fresh.length) placed.push([track, fresh, was, atTick, after, until]);
    if (fresh.length && !(placed && placed.matched)) theLoopsFeel(fresh, was, atTick, after);
  }
  for (const region of track.note_regions.filter((r) => atTick <= r[R.START] && r[R.START] < after && r[R.LOOPS] !== 1)) {
    const index = track.note_regions.indexOf(region);
    if (index >= 0 && Rg.noteRegionRepeats(track, index, songEnd)[1] > after) Rg.stopLoopAt(track, region, after, null, after >= songEnd);
  }
  for (const [was, own] of across) {
    const head = track.note_regions.find((r) => r[R.START] === was[R.START]);
    if (head) keepPart(placed, track, Rg.stopLoopAt(track, head, atTick, own, false, was[R.END]), was, atTick);
  }
}

// After ticks t0 .. t1 were deleted: a loop that was playing in them plays as it did up to t0, and the rest of its
// playing after t1 carries on from t0 with the phase it had there. atTheEnd: the deleted bars ended the song, so
// it now ends at t0. songEnd: where the song ended before the bars were deleted.
function loopsAroundDeletedBars(track, t0, t1, across, atTheEnd, placed = null, songEnd = null) {
  for (const [was, own, until] of across) {
    if (until > t1) {
      const fresh = Rg.continueLoop(track, was, own, t1, t0, until, songEnd);
      if (placed !== null && placed !== undefined && fresh.length) placed.push([track, fresh, was, t1, t0, until]);
      if (fresh.length && !(placed && placed.matched)) theLoopsFeel(fresh, was, t1, t0);
    }
  }
  for (const [was, own] of across) {
    if (was[R.START] < t0) {
      const head = track.note_regions.find((r) => r[R.START] === was[R.START]);
      if (head) keepPart(placed, track, Rg.stopLoopAt(track, head, t0, own, atTheEnd, was[R.END]), was, t0);
    }
  }
}

// Before bars go in after the end of the song: a region looping until the next region (or the end of the song)
// that the song's end stopped keeps playing exactly what it played, its whole repeats and then, in a region of
// its own, the part of the next one the end cut, its notes ending there as they were heard.
function loopsStopAtTheEnd(song, placed = null) {
  const end = songEndTick(song);
  for (const track of song.tracks) {
    for (const [region, until] of looping(track, end)) {
      if (region[R.LOOPS] !== 0 || until !== end) continue; // (another region after it stops it, or it plays its count)
      const [was, own] = asItWas(track, region);
      const pieces = Rg.loopPieces(was, own, region[R.START], end, false, end);
      if (!pieces.length) continue;
      region[R.LOOPS] = pieces[0][2]; // the region itself: its whole repeats up to the end
      const fresh = Rg.placePieces(track, was, pieces.slice(1), region[R.START]);
      if (placed !== null && placed !== undefined && fresh.length) placed.push([track, fresh, was, fresh[0][R.START], fresh[0][R.START], end]);
    }
  }
  AL.stopAtTheEnd(song, placed); // (looping recordings too)
}

// extract: a looping region that began before ticks t0 .. t1 and still plays in them. The copy holds what it plays
// there, with the phase it has there; notes and spans: the copy's.
function copyLoopsPlayingIn(track, t0, t1, songEnd, notes, spans) {
  for (const [region, until] of looping(track, songEnd)) {
    if (!(region[R.START] < t0 && t0 < until)) continue;
    const [was, own] = asItWas(track, region);
    const pieces = Rg.loopPieces(was, own, t0, Math.min(until, t1));
    if (!pieces.length) continue;
    const reach = pieces[pieces.length - 1][1]; // (only the region's own music was there: what reached into the bars)
    spans.set(track.id, spans.get(track.id).filter((s) => s[R.START] >= reach));
    notes.set(track.id, notes.get(track.id).filter((n) => n[0] >= reach));
    const length = was[R.END] - was[R.START];
    for (const [start, end, loops, pieceNotes] of pieces) {
      // (each plays the loop's own feel there, wherever the copy goes: Keep its feel)
      const settings = carryFeel(clone(was[R.PLAYER]), was[R.START], (((t0 + start - was[R.START]) % length) + length) % length);
      spans.get(track.id).push([start, end, was[R.NAME], was[R.MUTE], settings, loops]);
      for (const [tick, len, pitch, velocity] of pieceNotes) notes.get(track.id).push([start + tick, Math.min(len, t1 - t0 - start - tick), pitch, velocity]);
    }
    spans.get(track.id).sort((a, b) => a[R.START] - b[R.START]);
    notes.get(track.id).sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  }
}

// Chord changes for the key's own chord from `start` up to `end` (null: on and on), one wherever it changes with
// the key: what players use where the chord track has no chord.
function keyChordChanges(song, start, end = null) {
  const T = new Timing(song), timeline = timelineOf(song);
  const later = song.timeline.keys.map((k) => T.barTick(k.bar)).sort((a, b) => a - b);
  const ticks = [start, ...later.filter((t) => start < t && (end === null || t < end))];
  const changes = [];
  for (const tick of ticks) {
    const found = Ch.spans([], tick, tick + 1, timeline)[0][2];
    if (!changes.length || !sameChord(changes[changes.length - 1], found)) changes.push(Ch.change(tick, found.root, found.quality, found.bass));
  }
  return changes;
}
// Whether two chord changes are the same chord (either null: no).
function sameChord(a, b) {
  return a !== null && a !== undefined && b !== null && b !== undefined && ((a.root % 12) + 12) % 12 === ((b.root % 12) + 12) % 12 && a.quality === b.quality && (a.bass ?? null) === (b.bass ?? null);
}

// ---- Automation points ---------------------------------------------------------------------------
// Points move with their bars, the way notes do. Where an edit cuts through a lane, a point is added so the lane
// keeps the value it had there: at the start of copied bars, where deleted bars were, and after inserted bars.
// Such an added point is left out again when the lane sounds the same without it.

// Whether the lane glides (true) or holds (false) at `tick`: the flag of the point at or before it.
function glideAt(points, tick) { let found = null; for (const p of points) if (p[0] <= tick) found = p; return found ? !!found[2] : true; }
// How a lane keeps its values: a function that puts a value on the lane's own step, or null for a lane whose
// effect is gone (six decimals).
function stepOf(track, lane) {
  if (lane.target === Au.EFFECT && Au.paramOf(track, lane) === null) return null;
  return (value) => Au.clampValue(track, lane, value);
}
const onStep = (value, step) => (step === null ? pyRound(Number(value), 6) : step(value));
// A lane's value at `tick`, on its step.
function valueAt(points, tick, step = null) { const value = Au.valueAt(points, tick); return value === null ? null : onStep(value, step); }
// The value a lane comes to just before `tick` (a point exactly at `tick` may jump away from it), on its step.
function valueBefore(points, tick, step = null) {
  const before = points.filter((p) => p[0] < tick);
  if (!before.length) return valueAt(points, tick, step);
  const last = before[before.length - 1];
  const following = before.length < points.length ? points[before.length] : null;
  if (!last[2] || following === null) return last[1];
  const span = following[0] - last[0];
  return span > 0 ? onStep(last[1] + (following[1] - last[1]) * (tick - last[0]) / span, step) : following[1];
}
// A point at `tick` that keeps a lane as it was there, its value on the lane's step: [tick, value, glide].
function cutPoint(points, tick, step = null) { return [Math.trunc(tick), valueAt(points, tick, step), glideAt(points, tick)]; }
// Whether the lane would sound different without points[i].
function needed(points, i, step = null) {
  const tick = points[i][0], value = points[i][1], glide = !!points[i][2];
  if (points.length === 1) return true;
  if (i === 0) return points[1][1] !== value;
  const prev = points[i - 1];
  const nxt = i + 1 < points.length ? points[i + 1] : null;
  if (!prev[2]) return value !== prev[1] || (glide && nxt !== null && nxt[1] !== value); // the point before holds its value up to here
  if (nxt === null) return value !== prev[1]; // the point before glides to this one, which then holds to the end
  if (!glide) return true;
  // three points with glides: this one is needed unless it lies on the straight line between its neighbours
  const span = nxt[0] - prev[0];
  const onLine = span > 0 ? prev[1] + (nxt[1] - prev[1]) * (tick - prev[0]) / span : nxt[1];
  if (step !== null) return step(onLine) !== value;
  return Math.abs(onLine - value) > 1e-6;
}
// entries: [[point, added]] in any order; a later entry at the same tick wins. Returns the lane's points, in time
// order, without added points it does not need.
function tidyPoints(entries, step = null) {
  const byTick = new Map();
  for (const [point, added] of entries) {
    if (point[1] === null || point[1] === undefined) continue;
    byTick.set(Math.trunc(point[0]), [[Math.trunc(point[0]), point[1], !!point[2]], added]);
  }
  const ordered = [...byTick.keys()].filter((t) => t >= 0).sort((a, b) => a - b).map((t) => byTick.get(t));
  let changed = true;
  while (changed) {
    changed = false;
    const points = ordered.map(([p]) => p);
    for (let i = ordered.length - 1; i >= 0; i--) {
      if (ordered[i][1] && !needed(points, i, step)) { ordered.splice(i, 1); changed = true; break; }
    }
  }
  return Au.sortPoints(ordered.map(([p]) => p));
}
const laneKey = (lane) => JSON.stringify(Au.targetKey(lane));

// Map {lane key: points of ticks t0 .. t1 - 1, from tick 0}, for lanes with points.
function extractLanes(track, t0, t1) {
  const found = new Map();
  for (const lane of track.automation || []) {
    const points = lane.points || [];
    if (!points.length) continue;
    const inside = points.filter((p) => t0 <= p[0] && p[0] < t1).map((p) => [p[0] - t0, p[1], !!p[2]]);
    const step = stepOf(track, lane);
    const start = [...cutPoint(points, t0, step), true]; // a fourth item true: a point added here, not placed
    start[0] = 0;
    const clipPoints = [...(!inside.length || inside[0][0] > 0 ? [start] : []), ...inside];
    const last = clipPoints[clipPoints.length - 1];
    // the lane glides on past the end of the copied bars: keep where it has got to by their last tick
    if (last[2] && t1 - 1 - t0 > last[0]) clipPoints.push([t1 - 1 - t0, valueAt(points, t1 - 1, step), true, true]);
    found.set(laneKey(lane), clipPoints);
  }
  return found;
}
function laneFor(track, key) {
  for (const lane of track.automation) if (laneKey(lane) === key) return lane;
  const [target, effect, param] = JSON.parse(key);
  const lane = Au.newLane(target, effect, param);
  track.automation.push(lane);
  return lane;
}
// Push points from atTick on later by the clip's length and put the clip's points in the gap. Bars inserted
// without points of their own (new silent bars) keep the value the lane had at atTick.
function insertLanes(track, atTick, clip) {
  const ticks = clip.ticks;
  const own = clip.automation.get(track.id) || new Map();
  for (const key of own.keys()) laneFor(track, key);
  for (const lane of track.automation || []) {
    const points = lane.points || [];
    const clipPoints = own.has(laneKey(lane)) ? own.get(laneKey(lane)) : null;
    if (!points.length && !(clipPoints && clipPoints.length)) continue; // a lane without points changes nothing
    const entries = points.filter((p) => p[0] < atTick).map((p) => [[...p], false]);
    const step = stepOf(track, lane);
    if (points.length) {
      // new bars hold the value the lane had just before them (they belong to the section they follow)
      if (clipPoints === null) entries.push([[atTick, valueBefore(points, atTick, step), false], true]);
      else if (atTick > 0 && glideAt(points, atTick - 1)) entries.push([cutPoint(points, atTick - 1, step), true]); // a glide reaches the clip as before
    }
    for (const p of clipPoints || []) entries.push([[atTick + p[0], p[1], !!p[2]], p.length > 3 && !!p[3]]);
    if (points.length) {
      const after = cutPoint(points, atTick, step); // after the new bars the lane goes on as it did from atTick
      after[0] = atTick + ticks;
      entries.push([after, true]);
    }
    for (const p of points) if (p[0] >= atTick) entries.push([[p[0] + ticks, p[1], !!p[2]], false]);
    lane.points = tidyPoints(entries, step);
  }
}
// Take out the points of ticks t0 .. t1 - 1 and pull later ones earlier. From t0 on, the lane goes on as it went
// on from t1.
function deleteLanes(track, t0, t1) {
  const span = t1 - t0;
  for (const lane of track.automation || []) {
    const points = lane.points || [];
    if (!points.length) continue;
    const entries = points.filter((p) => p[0] < t0).map((p) => [[...p], false]);
    const step = stepOf(track, lane);
    if (t0 > 0 && glideAt(points, t0 - 1)) entries.push([cutPoint(points, t0 - 1, step), true]); // a glide into the deleted bars ends as it did
    const joined = cutPoint(points, t1, step);
    joined[0] = t0;
    entries.push([joined, true]);
    for (const p of points) if (p[0] >= t1) entries.push([[p[0] - span, p[1], !!p[2]], false]);
    lane.points = tidyPoints(entries, step);
  }
}

// Remove changes that repeat what is already in effect (keeps the lists tidy).
function dropRedundantChanges(tl) {
  const sigs = [tl.time_signatures[0]];
  for (const t of tl.time_signatures.slice(1)) if (t.num !== sigs[sigs.length - 1].num || t.den !== sigs[sigs.length - 1].den) sigs.push(t);
  const keys = [tl.keys[0]];
  for (const k of tl.keys.slice(1)) if (k.tonic !== keys[keys.length - 1].tonic || k.scale !== keys[keys.length - 1].scale) keys.push(k);
  const tempos = [tl.tempos[0]];
  for (const t of tl.tempos.slice(1)) if (Math.abs(t.bpm - tempos[tempos.length - 1].bpm) > 1e-9) tempos.push(t);
  if (sigs.length !== tl.time_signatures.length || keys.length !== tl.keys.length || tempos.length !== tl.tempos.length) {
    tl.time_signatures = sigs; tl.keys = keys; tl.tempos = tempos;
    rebuildTimeline(tl);
  }
}

// ---- Whole sections ------------------------------------------------------------------------------
// A new empty section right after section `index`. Returns its index.
export function addSectionAfter(song, index, length = DEFAULT_SECTION_BARS, loopsPlaced = null) {
  const [, end] = sectionBounds(song, index);
  if (index === song.sections.length - 1) loopsStopAtTheEnd(song, loopsPlaced); // (a section added at the end starts empty)
  insertClip(song, end, emptyClip(song, end, length), loopsPlaced);
  song.sections.splice(index + 1, 0, [length, false, '']);
  return index + 1;
}

// Copy a section (with its notes, recordings, chords and changes) to the end of the song, so it becomes the last
// section. Returns the copy's index.
export function duplicateSection(song, index, loopsPlaced = null) {
  const [start, end] = sectionBounds(song, index);
  const songEndBar = sectionBounds(song, song.sections.length - 1)[1];
  const clip = extract(song, start, end, loopsPlaced);
  loopsStopAtTheEnd(song, loopsPlaced); // (the copy sounds like the section it copies)
  insertClip(song, songEndBar, clip, loopsPlaced);
  song.sections.push([...song.sections[index]]);
  const T = new Timing(song);
  const musicEnd = Rg.contentEndTick(song, T);
  const lastMusicBar = musicEnd > 0 ? T.barAt(musicEnd - 1) : 0;
  if (lastMusicBar >= endBar(song)) theCopyStopsAtItsEnd(song, T.barTick(songEndBar) - T.barTick(start), loopsPlaced);
  return song.sections.length - 1;
}
// duplicateSection, the copy at the end of the song: a recording in it plays on past its end, so the copy grows to
// hold it once the edit is done. A loop that plays to the end of the song stops where the copy ends all the same.
// What carries a rhythm player's loop on there is matched to what the section it was copied from played: shift,
// how far the copy is from it.
function theCopyStopsAtItsEnd(song, shift, placed = null) {
  const mark = placed ? placed.length : 0;
  loopsStopAtTheEnd(song, placed);
  for (let number = mark; number < (placed ? placed.length : 0); number++) {
    const [track, fresh, was, p, q, until] = placed[number];
    const source = [...was];
    source[R.START] = was[R.START] - shift; source[R.END] = was[R.END] - shift;
    placed[number] = [track, fresh, source, p - shift, q, until - shift];
  }
}

// Remove a section and everything in it. The song always keeps at least one section.
export function deleteSection(song, index, loopsPlaced = null) {
  if (song.sections.length <= 1) throw new Refusal('A song needs at least one section. Change its length instead.');
  const [start, end] = sectionBounds(song, index);
  deleteBars(song, start, end, loopsPlaced);
  song.sections.splice(index, 1);
}

// Swap a section with its neighbour (delta -1 = earlier, +1 = later). Returns its new index.
export function moveSection(song, index, delta, loopsPlaced = null) {
  const other = index + delta;
  if (!(other >= 0 && other < song.sections.length) || (delta !== -1 && delta !== 1)) throw new Refusal('That section cannot move further');
  const [first, second] = delta < 0 ? [other, index] : [index, other];
  // move `second` in front of `first`
  const [s2, e2] = sectionBounds(song, second);
  const [s1] = sectionBounds(song, first);
  // (looping recordings are cut where the bars part first, so nothing plays across them)
  const T = new Timing(song);
  AL.splitAt(song, [s1, s2, e2].map((bar) => T.barTick(bar)), loopsPlaced);
  const clip = extract(song, s2, e2, loopsPlaced);
  deleteBars(song, s2, e2, loopsPlaced);
  // the moved section is left out of the song while its bars are out of it, so the song's end is right for the
  // loops insertClip keeps playing around them; the order comes out as the swap it always was
  const [moved] = song.sections.splice(second, 1);
  insertClip(song, s1, clip, loopsPlaced);
  song.sections.splice(first, 0, moved);
  return other;
}

// Make a section longer (silent bars at its end) or shorter (removes bars from its end).
export function setSectionLength(song, index, length, loopsPlaced = null) {
  length = Math.trunc(length);
  if (length < 1) throw new Refusal('A section must be at least 1 bar long');
  const [start, end] = sectionBounds(song, index);
  const current = end - start;
  if (length > current) {
    // the last section made longer: the new bars start empty, as a section added at the end does
    if (index === song.sections.length - 1) loopsStopAtTheEnd(song, loopsPlaced);
    insertClip(song, end, emptyClip(song, end, length - current), loopsPlaced);
  } else if (length < current) deleteBars(song, start + length, end, loopsPlaced);
  song.sections[index][0] = length;
}

// How many notes start in bars startBar .. endBar - 1.
export function notesInBars(song, startBar, endBarOf) {
  const T = new Timing(song), t0 = T.barTick(startBar), t1 = T.barTick(endBarOf);
  let n = 0;
  for (const t of song.tracks) for (const note of t.notes) if (t0 <= note[0] && note[0] < t1) n++;
  return n;
}
// How many recordings start in bars startBar .. endBar - 1.
export function regionsInBars(song, startBar, endBarOf) {
  const T = new Timing(song), t0 = T.barTick(startBar), t1 = T.barTick(endBarOf);
  let n = 0;
  for (const t of song.tracks) for (const r of t.regions) if (t0 <= r[A.TICK] && r[A.TICK] < t1) n++;
  return n;
}

// After a take in an Automatic section: grow it to hold notes recorded past its end. Material after the section
// moves later to make room; the new notes stay exactly where they were played. Returns the bars added.
export function growSectionForRecording(song, index, newNotes, loopsPlaced = null) {
  if (!newNotes.length) return 0;
  let lastEnd = 0;
  for (const n of newNotes) lastEnd = Math.max(lastEnd, n[0] + n[1]);
  return growSectionTo(song, index, lastEnd, loopsPlaced);
}
// Grow an Automatic section so it reaches `lastEnd` (a tick). Returns the bars added.
export function growSectionTo(song, index, lastEnd, loopsPlaced = null) {
  const T = new Timing(song);
  const [, end] = sectionBounds(song, index);
  if (lastEnd <= 0) return 0;
  const neededEnd = T.barAt(lastEnd - 1) + 1;
  // (never past the last bar a song can have)
  const growth = Math.max(0, Math.min(neededEnd - end, LIMITS.bars - song.sections.reduce((n, s) => n + s[0], 0)));
  if (growth === 0) return 0;
  // make room: push the following sections later, but not the new notes
  if (index < song.sections.length - 1) insertClip(song, end, emptyClip(song, end, growth), loopsPlaced);
  song.sections[index][0] += growth;
  return growth;
}
