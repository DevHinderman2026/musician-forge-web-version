// What a take does to the song when it ends, away from the page so it can be checked against Windows
// (session.py: _plan_region, _take_cap, _cap_for, _new_take, _finish_recording, _grow_for_take,
// _place_take_region and the song's part of _finish_audio_recording).
//
// `ctx` is { song, players }, as in edits.js. `edit(label, run, take)` is given by the caller: it runs `run` as one
// edit (an undo step, then finishEdit). A later pass of a looping take joins the undo step its first pass made,
// which is why the take is handed over too.

import * as S from './song.js';
import * as Rg from './regions.js';
import * as Arr from './arrange.js';
import * as AL from './audioloops.js';
import * as E from './edits.js';
import { pyRound } from './effects.js';

const R = Rg.R, A = S.A, RATE = S.AUDIO_RATE;

export const MIN_TAKE_SECONDS = 0.25; // shorter scraps (right after a loop restarts) are dropped
// Why a take stopped by itself. A web song can be at most 30 minutes long and hold 100,000 notes (decided 28
// October 2026); Windows' bar 9999 stays as the outer guard, with the Windows words.
export const TAKE_STOPS = {
  bars: `The take stops at the end of bar ${S.LIMITS.bars}: a song can be at most ${S.LIMITS.bars} bars long`,
  minutes: `The take stops at ${S.LIMITS.minutes} minutes: a song can be at most ${S.LIMITS.minutes} minutes long`,
  notes: `The take stops: a song can have up to ${S.LIMITS.notes.toLocaleString('en-US')} notes`,
};
export const LOOP_CARRIES_ON = 'The loop carries on after the recording as notes, so it sounds as it did';

const endBar = (song) => 1 + S.totalBars(song);

// ---- Where the engine loops, stops or goes quiet ----------------------------------------------------
export function currentSectionIndex(song, tick) {
  return S.sectionAt(song, new S.Timing(song).barAt(tick)).index;
}
export function sectionTicks(song, index) {
  const T = new S.Timing(song);
  const [start, end] = Arr.sectionBounds(song, index);
  return [T.barTick(start), T.barTick(end)];
}

// For playing or recording from `tick`: [the loop [start, end] or null, the tick to stop at or null, the tick from
// which what is in the song stays quiet or null]. A take in an Automatic section does not loop: it plays on past
// the section's end, the sections after it stay quiet, and it stops where the song could grow no further.
export function planRegion(song, allSections, tick, recording) {
  const index = currentSectionIndex(song, tick);
  const [start, end] = sectionTicks(song, index);
  if (recording && song.sections[index][1]) {
    const laterSections = index < song.sections.length - 1;
    return [null, takeCap(song, index)[0], laterSections ? end : null];
  }
  if (allSections) return [null, S.songEndTick(song), null];
  return [[start, end], null, null];
}

// Where a take in Automatic section `index` stops: [the tick, which limit it is ('minutes' or 'bars')]. The
// section grows by the bars the song has left and no more (the sections after it move on by as many).
export function takeCap(song, index) {
  const T = new S.Timing(song);
  const [, end] = Arr.sectionBounds(song, index);
  const left = Math.max(0, S.LIMITS.bars - S.totalBars(song));
  // (how many of those fit in the song's 30 minutes: the section is grown in a copy of the song's bars exactly as
  // a take grows it, so this never disagrees with the check every edit ends with)
  const fit = E.mostBarsThatFit(song, left, (copy, bars) => Arr.growSectionTo(copy, index, T.barTick(end + bars)));
  return [T.barTick(end + fit), fit < left ? 'minutes' : 'bars'];
}

// Where a take's notes or sound must end: an Automatic section's takeCap, otherwise the end of the last bar a
// song can have.
export function capFor(song, take) {
  const section = take.section;
  if (take.automatic && section < song.sections.length && song.sections[section][1]) return takeCap(song, section);
  return [new S.Timing(song).barTick(S.LIMITS.bars + 1), 'bars'];
}

export function newTake(song, trackId, tick) {
  const index = currentSectionIndex(song, tick);
  return { trackId, section: index, automatic: !!song.sections[index][1], undoOpen: false, count: 0, start: Math.trunc(tick), loop: null, end: 0 };
}

// ---- A take of notes ----------------------------------------------------------------------------------
// Notes from a take (or from one pass of a looping take) go into the song. positionTick: where the engine
// stopped. take.reached, when the engine stopped the take itself: 'end' (where the take had to stop) or 'notes'
// (the song was full). Returns { track (or null), count, words (what Stop says after "Stopped", in Windows'
// order, or ''), recorded ("Recorded 12 notes on Piano" or "Nothing was recorded", '' with no track) }, or null
// after a pass of a looping take that still goes on.
//
// All passes of one take share a single undo step, as long as nothing else was changed in between.
export function finishRecording(ctx, take, notes, partial, positionTick, edit) {
  let song = ctx.song;
  const track = song.tracks.find((t) => t.id === take.trackId) || null;
  if (take.endBarBefore === undefined) take.endBarBefore = endBar(song); // before its first pass (newLengthWords)
  if (take.automatic && take.loopsBefore === undefined) take.loopsBefore = Rg.loopStops(song, track ? Rg.regionsOf(track) : []); // (the loops on the other tracks)
  if (partial) take.wrapped = true; // the loop went round: the whole looping section was recorded
  const [cap, limit] = capFor(song, take);
  if (notes.some((n) => n[0] + n[1] > cap)) {
    // a take past the last place a song can reach stops there (the engine stops recording there too: planRegion)
    notes = notes.filter((n) => n[0] < cap).map((n) => [n[0], Math.min(n[1], cap - n[0]), n[2], n[3]]);
    take.cut = limit;
  }
  if (!partial && take.reached === 'end' && take.automatic && !take.cut) take.cut = limit;
  // (the web edition's own limit: a song holds 100,000 notes, and a take that fills it stops)
  const room = Math.max(0, S.LIMITS.notes - S.noteCount(song));
  if (notes.length > room) { notes = notes.slice(0, room); take.full = true; }
  if (!partial && take.reached === 'notes') take.full = true;
  for (const n of notes) take.end = Math.max(take.end, n[0] + n[1]);
  if (track && (notes.length || (!partial && take.count))) {
    edit(`recording on ${track.name}`, () => {
      const section = take.section;
      if (!partial && take.automatic && section < song.sections.length && song.sections[section][1]) growForTake(ctx, section, notes, take);
      if (take.regions === undefined) take.regions = [...track.note_regions]; // (placeTakeRegion: before its passes)
      take.notes ??= []; // (placeTakeRegion: the take's own notes)
      for (const note of notes) { take.notes.push(note); track.notes.push(note); }
      Rg.sortNotes(track);
      if (!partial && track.kind !== 'audio') placeTakeRegion(ctx, track, take, positionTick);
    }, take);
    take.undoOpen = true;
    take.count += notes.length;
  }
  if (partial) return null;
  song = ctx.song;
  // an Automatic section grew to hold the take: how long the song is now, first; then the take's own words, a
  // looping recording it cut into pieces, and why it stopped. The last section grew: a loop until the end of the
  // song on another track plays on into the new bars, said after the new length.
  let longer = E.newLengthWords(song, take.endBarBefore);
  if (longer && take.automatic && take.section === song.sections.length - 1) longer = Rg.andLoops(longer, Rg.loopWords(song, take.loopsBefore ?? []));
  const words = [longer.replace(/\.+$/, ''), take.words, AL.piecesWords(take.loopsCut ?? 0), take.cut ? TAKE_STOPS[take.cut] : null, take.full ? TAKE_STOPS.notes : null].filter((w) => w);
  const count = take.count;
  return { track, count, words: words.join('. '), recorded: !track ? '' : count ? `Recorded ${count} note${count === 1 ? '' : 's'} on ${track.name}` : 'Nothing was recorded' };
}

// A take in an Automatic section makes the section longer to hold notes played past its end. A loop playing
// across its end carries on after the new bars, matched to the loop; the take's words say so when it was written
// out as notes, and when a looping recording was cut into pieces to carry on.
function growForTake(ctx, section, notes, take) {
  const carried = E.matchingLoops(ctx, (placed) => Arr.growSectionForRecording(ctx.song, section, notes, placed), take.notes ?? []);
  if (carried.written || carried.keptWritten) take.loopNotes = true;
  take.loopsCut = (take.loopsCut ?? 0) + carried.recordings; // (said after "Stopped")
}

// A finished take gets a region of its own, covering the bars it recorded: from the bar where recording started
// to the bar after it stopped (across sections if need be), or the whole looping section once the loop went
// round. It keeps the name of the region it was recorded into, and bars of a muted region stay a muted region of
// their own; a rhythm player region gives way for those bars only. Both are said when recording stops.
//
// A looping region the take lands on (its first play or its repeats) carries on after the take exactly as it
// would have played, and plays as before up to it (Windows 0.9.11). The bars the take recorded in a loop's
// repeats count as that region's bars: its name, muted, or the rhythm player the take replaced there.
export function placeTakeRegion(ctx, track, take, positionTick) {
  const song = ctx.song, T = new S.Timing(song);
  const stop = Math.max(take.end, pyRound(positionTick), take.start + 1);
  let start, end;
  if (take.loop !== null) {
    const [loopStart, loopEnd] = take.loop;
    if (take.wrapped || !(loopStart <= take.start && take.start < loopEnd)) [start, end] = [loopStart, loopEnd];
    else {
      [start, end] = Rg.barSpan(T, take.start, Math.min(stop, loopEnd));
      start = Math.max(start, loopStart); end = Math.min(end, loopEnd);
    }
  } else [start, end] = Rg.barSpan(T, take.start, stop);
  // a take that went round the looping section put each pass's notes in the song as it was played, and they got
  // regions of their own bar (tidy): those are the take's bars, so they are left out here
  const beforePasses = new Set(take.regions ?? track.note_regions);
  track.note_regions = track.note_regions.filter((r) => beforePasses.has(r) || !(start <= r[R.START] && r[R.END] <= end));
  // the regions the take lands on, in their own bars or in a loop's repeats: [region, where its playing stops]
  const songEnd = S.songEndTick(song);
  const playing = [];
  track.note_regions.forEach((r, i) => {
    const until = r[R.LOOPS] === 1 ? r[R.END] : Rg.noteRegionRepeats(track, i, songEnd)[1];
    if (r[R.START] < end && until > start) playing.push([r, until]);
  });
  const names = new Set(playing.filter(([r]) => !r[R.PLAYER] && !r[R.MUTE]).map(([r]) => r[R.NAME]));
  const muted = playing.filter(([r]) => !r[R.PLAYER] && r[R.MUTE]).map(([r, until]) => [Math.max(r[R.START], start), Math.min(until, end), r[R.NAME]]);
  const replaced = playing.filter(([r]) => r[R.PLAYER]).map(([r, until]) => [Math.max(r[R.START], start), Math.min(until, end)]);
  // each looping one as it was, with its own notes: the take's notes are told apart by being those very notes
  const mine = new Set(take.notes ?? []);
  const loops = playing.filter(([r]) => r[R.LOOPS] !== 1).map(([r, until]) => [structuredClone(r),
    track.notes.filter((n) => r[R.START] <= n[0] && n[0] < r[R.END] && !mine.has(n)).map((n) => [...n]), until]);
  // what a rhythm player loop played before the take, for matching what carries it on (matchLoops)
  const before = loops.some(([was]) => was[R.PLAYER]) ? E.loopSnapshot(ctx, take.notes ?? [], [track]) : new Map();
  Rg.claim(track, start, end, names.size === 1 ? [...names][0] : '');
  for (const [first, last, mutedName] of muted) Rg.claim(track, first, last, mutedName, true); // muted bars stay muted
  const carried = new AL.LoopsCarriedOn();
  for (const [was, own, until] of loops) {
    if (until > end) carried.push([track, Rg.continueLoop(track, was, own, end, end, until, songEnd), was, end, end, until]); // after the take, the loop goes on with the phase it had
    if (was[R.START] < start) { // up to the take it plays as it did (its line says so)
      const head = track.note_regions.find((r) => r[R.START] === was[R.START]);
      if (head) Rg.stopLoopAt(track, head, start, own, false, was[R.END]);
    }
  }
  const words = [];
  if (replaced.length) {
    const bars = replaced.map(([first, last]) => {
      const firstBar = T.barAt(first), lastBar = T.barAt(last - 1);
      return firstBar === lastBar ? `bar ${firstBar}` : `bars ${firstBar} to ${lastBar}`;
    });
    words.push(`The recording replaced the rhythm player in ${bars.join(' and ')}. Control+Z brings it back`);
  }
  if (muted.length) words.push(`${muted.length === 1 && muted[0][0] === start && muted[0][1] === end ? 'All' : 'Part'} of the recording is in a muted region. M in the Regions list unmutes it`);
  const written = E.matchLoops(ctx, before, carried);
  if (written || take.loopNotes) words.push(LOOP_CARRIES_ON);
  take.words = words.join('. ');
  take.span = [start, end];
}

// ---- A take of sound ----------------------------------------------------------------------------------
// Split a recording made over a looping section into one take per pass: [[start sample, from, length]].
export function cutPasses(first, frames, loop) {
  if (!loop || !frames) return [[first, 0, frames]];
  const [loopStart, loopEnd] = loop, passes = [];
  let position = 0, start = first;
  while (position < frames) {
    let room = loopEnd - start;
    if (room <= 0) { room = loopEnd - loopStart; start = loopStart; }
    const length = Math.min(room, frames - position);
    passes.push([start, position, length]);
    position += length; start = loopStart;
  }
  return passes;
}

// The passes of a take of sound, as they go into the song. first: the song sample of the take's first frame;
// frames: how many it has; loop: [start, end] samples of the looping section, or null. Returns { pieces:
// [{ start, from, length, pad }], cut, whole }: a piece is `pad` frames of silence and then `length` frames of the
// take from its frame `from`, placed at song sample `start`. cut: which limit cut the take short, or null. whole:
// how many frames a pass over the whole looping section has (null without a loop).
export function audioPasses(song, take, first, frames, loop) {
  let pieces = cutPasses(first, frames, loop).map(([start, from, length]) => ({ start, from, length, pad: 0 }));
  if (loop && pieces.length > 1 && pieces[0].start > loop[0]) {
    // punched in partway through a looping section: the first pass becomes a whole-section take (silent until
    // the punch-in), so every pass is a take of the same recording
    pieces[0].pad = pieces[0].start - loop[0]; pieces[0].start = loop[0];
  }
  pieces = pieces.filter((p) => p.pad + p.length >= MIN_TAKE_SECONDS * RATE);
  const [cap, limit] = capFor(song, take);
  const last = Math.trunc(new S.Timing(song).tickToSeconds(cap) * RATE);
  let cut = null;
  if (pieces.some((p) => p.start + p.pad + p.length > last)) { // a take past the last place a song can reach stops there
    cut = limit;
    pieces = pieces.filter((p) => p.start < last).map((p) => {
      const most = last - p.start, pad = Math.min(p.pad, most);
      return { start: p.start, from: p.from, length: Math.min(p.length, most - pad), pad };
    });
  }
  if (!cut && take.reached === 'end' && take.automatic) cut = limit;
  return { pieces, cut, whole: loop ? loop[1] - loop[0] : null };
}

const topLayer = (track) => track.regions.reduce((n, r) => Math.max(n, r[A.LAYER]), -1) + 1;

// A take from the microphone goes on its track, its passes already saved. passes: [[song sample, [file, frames,
// channels], whether it is a whole pass]] in the order they were played. Passes over a looping section become
// takes of one recording; the newest complete pass plays. A last pass cut short by Stop is kept as a take too,
// but never hides the complete pass before it. The whole take is one undo step.
// Returns { words (after "Stopped", or ''; parts: the same as a list), said: [what is always said afterwards],
// regions: the recordings made or given a take, first to last }.
export function placeAudioTake(ctx, take, track, passes, cut, edit) {
  let song = ctx.song;
  const shortPasses = []; // [region, its take index] of last passes cut short: kept, not played
  const layered = new Map(); // region recorded over again -> how many takes it had before
  const endBarBefore = endBar(song); // (newLengthWords)
  const loops = take.automatic ? Rg.loopStops(song, track.regions) : []; // (loopWords: the other tracks)
  const ours = []; // regions this recording made or added a take to
  let loopsCut = 0, loopNotes = false;
  edit(`recording on ${track.name}`, () => {
    const T = new S.Timing(song);
    const looping = AL.beforeNewRecordings(track, T, S.songEndTick(song));
    let lastEnd = 0;
    // A piece of an earlier recording that carries its loop on (a copy of it, made around bars put in or taken
    // out: audioloops.js): it shares a take with a recording that starts before it.
    const carriesOn = (region) => {
      const own = new Set(region[A.TAKES].map((t) => t[0]));
      return track.regions.some((other) => other[A.TICK] < region[A.TICK] && other[A.TAKES].some((t) => own.has(t[0])));
    };
    for (const [startSample, newTake, wholePass] of passes) {
      const tick = Math.max(0, pyRound(T.secondsToTick(startSample / RATE)));
      // the same spot as a recording: this one's own pass, or one recorded there before, takes it as its next
      // take; a piece carrying a loop on there does not: the take lays over it, as over the loop's repeats
      let region = track.regions.find((r) => Math.abs(r[A.TICK] - tick) <= 2 && (ours.includes(r) || !carriesOn(r))) || null;
      if (region === null) {
        region = [tick, [newTake], 0, 0, topLayer(track), false, 0, 0, 1];
        track.regions.push(region);
      } else if (wholePass || !ours.includes(region)) {
        if (!ours.includes(region)) layered.set(region, region[A.TAKES].length);
        region[A.TAKES].push(newTake);
        // the same spot again: another take, and the newest plays, from its first frame and all the way (an
        // earlier take's trim would cut the new one short or move it)
        region[A.ACTIVE] = region[A.TAKES].length - 1;
        region[A.OFFSET] = 0; region[A.LENGTH] = 0;
        region[A.LAYER] = topLayer(track);
      } else {
        region[A.TAKES].push(newTake); // cut short by Stop: kept, but the complete pass plays
        shortPasses.push([region, region[A.TAKES].length - 1]);
      }
      if (!ours.includes(region)) ours.push(region);
      lastEnd = Math.max(lastEnd, S.audioEndTick(T, region));
    }
    track.regions.sort((a, b) => a[A.TICK] - b[A.TICK]);
    // a looping recording the take lands on goes on after it
    loopsCut = AL.afterNewRecordings(track, T, looping);
    if (take.automatic) {
      // (a loop on another track playing across the section's end carries on after the new bars, matched to the
      // loop, as with a take of notes)
      const carried = E.matchingLoops(ctx, (placed) => Arr.growSectionTo(song, take.section, lastEnd, placed));
      loopNotes = carried.written;
      loopsCut += carried.recordings;
    }
  }, null);
  song = ctx.song;
  const said = [];
  // always said, so a take never seems lost: where the earlier takes went, and why a pass does not play
  for (const [region, before] of layered) {
    if (before) said.push(`Take ${region[A.ACTIVE] + 1} plays at ${S.spokenBarPosition(song, region[A.TICK])}; the earlier take${before === 1 ? ' is' : 's are'} kept. Control+L lists the recordings, and Enter there chooses the take that plays.`);
  }
  for (const [region, index] of shortPasses) said.push(`The last pass was cut short when you stopped, so it is kept as take ${index + 1} and take ${region[A.ACTIVE] + 1} still plays.`);
  let longer = E.newLengthWords(song, endBarBefore); // an Automatic section grew to hold the recording
  if (longer && take.automatic && take.section === song.sections.length - 1) longer = Rg.andLoops(longer, Rg.loopWords(song, loops)); // (a loop to the end plays on)
  const parts = [longer.replace(/\.+$/, ''), loopNotes ? LOOP_CARRIES_ON : null, AL.piecesWords(loopsCut), cut ? TAKE_STOPS[cut] : null].filter((w) => w);
  return { words: parts.join('. '), parts, said, regions: ours };
}
