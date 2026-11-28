// Tempo, time signature and key changes, away from the page so they can be checked against Windows: the
// timeline's own checks (timeline.py: rebuild, set_tempo, set_time_signature, set_key and their remove_ methods),
// keeping every bar where it is when a time signature changes (meterchange.py), and the commands with their words
// (session.py: set_tempo, edit_change, remove_tempo, set_time_signature, remove_time_signature, set_key, remove_key,
// _keep_playhead_bar, _timeline_words).
//
// `ctx` is { song, players }, as in edits.js, with two more things the page gives: ctx.playhead (read and set: where
// the stopped playhead is, in ticks) and ctx.playing (true while the song plays). Each command changes ctx.song in
// place and returns the words to say; a refusal is thrown as a Refusal with the Windows words. finish: called once
// the song is changed, to finish the edit (finishEdit, or the project window's own).

import * as S from './song.js';
import * as Rg from './regions.js';
import * as E from './edits.js';
import { keepFeel } from './players/feel.js';
import { SCALE_NAMES } from './players/theory.js';
import { Refusal } from './refusal.js';

const R = Rg.R, A = S.A;
export const MIN_BPM = 20, MAX_BPM = 400;
export const VALID_DENOMINATORS = [1, 2, 4, 8, 16, 32];
export const MAX_NUMERATOR = 32;
const endBar = (song) => 1 + S.totalBars(song);
const fmt = S.formatNumber;

// ---- The timeline's own checks (timeline.py) --------------------------------------------------------
// Put in new lists of changes, or, if they do not make sense together, leave the timeline exactly as it was and
// refuse in words.
function change(song, tempos, timeSignatures, keys) {
  const tl = song.timeline;
  const before = [tl.tempos, tl.time_signatures, tl.keys];
  tl.tempos = tempos.map((t) => ({ bar: Math.trunc(t.bar), beat: Number(t.beat), bpm: Number(t.bpm) }));
  tl.time_signatures = timeSignatures.map((t) => ({ bar: Math.trunc(t.bar), num: Math.trunc(t.num), den: Math.trunc(t.den) }));
  tl.keys = keys.map((k) => ({ bar: Math.trunc(k.bar), tonic: ((Math.trunc(k.tonic) % 12) + 12) % 12, scale: k.scale }));
  try {
    for (const ts of tl.time_signatures) {
      if (ts.bar < 1) throw new Refusal('Time signature changes must be at bar 1 or later');
      if (!(ts.num >= 1 && ts.num <= MAX_NUMERATOR)) throw new Refusal(`The top number of a time signature must be 1 to ${MAX_NUMERATOR}`);
      if (!VALID_DENOMINATORS.includes(ts.den)) throw new Refusal('The bottom number of a time signature must be 1, 2, 4, 8, 16 or 32');
    }
    for (const k of tl.keys) {
      if (k.bar < 1) throw new Refusal('Key changes must be at bar 1 or later');
      if (!SCALE_NAMES.includes(k.scale)) throw new Refusal(`Unknown scale: ${k.scale}`);
    }
    for (const t of tl.tempos) {
      if (t.bar < 1) throw new Refusal('Tempo changes must be at bar 1 or later');
      if (!(t.bpm >= MIN_BPM && t.bpm <= MAX_BPM)) throw new Refusal(`Tempo must be between ${MIN_BPM} and ${MAX_BPM} beats per minute`);
    }
    S.rebuildTimeline(tl); // (in order, one for each place, and a tempo change on a beat its bar has)
  } catch (e) {
    [tl.tempos, tl.time_signatures, tl.keys] = before;
    throw e;
  }
}
const sameBeat = (a, b) => Math.abs(a - b) < 1e-9;

function putTempo(song, bar, beat, bpm) {
  const tl = song.timeline;
  change(song, [...tl.tempos.filter((t) => !(t.bar === bar && sameBeat(t.beat, beat))), { bar, beat, bpm }], tl.time_signatures, tl.keys);
}
function putTimeSignature(song, bar, num, den) {
  const tl = song.timeline;
  change(song, tl.tempos, [...tl.time_signatures.filter((t) => t.bar !== bar), { bar, num, den }], tl.keys);
}
function putKey(song, bar, tonic, scale) {
  const tl = song.timeline;
  change(song, tl.tempos, tl.time_signatures, [...tl.keys.filter((k) => k.bar !== bar), { bar, tonic, scale }]);
}
function takeTempo(song, index) {
  const tl = song.timeline;
  if (index === 0) throw new Refusal('The first tempo cannot be removed; change it instead');
  change(song, tl.tempos.filter((t, i) => i !== index), tl.time_signatures, tl.keys);
}
function takeTimeSignature(song, index) {
  const tl = song.timeline;
  if (index === 0) throw new Refusal('The first time signature cannot be removed; change it instead');
  change(song, tl.tempos, tl.time_signatures.filter((t, i) => i !== index), tl.keys);
}
function takeKey(song, index) {
  const tl = song.timeline;
  if (index === 0) throw new Refusal('The first key cannot be removed; change it instead');
  change(song, tl.tempos, tl.time_signatures, tl.keys.filter((k, i) => i !== index));
}

// ---- Every bar stays where it is when a time signature changes (meterchange.py) -----------------------
// Notes, regions, recordings, chord changes and automation points are kept in ticks, so a bar of 4/4 turned into
// 3/4 would leave its last beat spilling into the next bar. Each thing stays in its bar instead, at the same place
// inside the bar: bar 5 stays bar 5. When bars get shorter, what was past their new end has no place: a note or a
// chord change there is left out (Control+Z brings it back), a region or recording that started there starts at
// the end of the bar instead. Bars before the change are untouched.

// [the new tick, whether it still fits its bar] for a tick of the old timing.
function place(tick, old, now) {
  const bar = old.barAt(tick);
  const inside = tick - old.barTick(bar);
  const length = S.ticksPerBar(now.sigAt(bar));
  return [now.barTick(bar) + Math.min(inside, length), inside < length || inside === 0];
}

// Move everything in the song (whose time signatures have just changed; `old` is the Timing before) so it keeps
// its bar and its place in the bar. Returns how many notes had no place and were left out.
export function keepBars(song, old) {
  const now = new S.Timing(song);
  let lost = 0;
  const at = (tick) => place(tick, old, now);
  for (const track of song.tracks) {
    const kept = [];
    for (const note of track.notes) {
      const [start, fits] = at(note[0]);
      if (!fits) { lost += 1; continue; }
      const [end] = at(note[0] + note[1]);
      note[0] = start; note[1] = Math.max(1, end - start);
      kept.push(note);
    }
    track.notes = kept;
    const regions = [];
    for (const region of track.note_regions) {
      const [start] = at(region[R.START]);
      const [end] = at(region[R.END]);
      if (end > start) {
        if (region[R.PLAYER] && start !== region[R.START]) region[R.PLAYER] = keepFeel(region[R.PLAYER], region[R.START], start); // (it keeps its feel)
        region[R.START] = start; region[R.END] = end;
        regions.push(region);
      }
    }
    track.note_regions = regions;
    for (const region of track.regions) region[A.TICK] = at(region[A.TICK])[0]; // recordings: where they start
    for (const lane of track.automation || []) {
      const points = [];
      for (const point of lane.points || []) {
        const [tick, fits] = at(point[0]);
        if (fits) points.push([tick, ...point.slice(1)]);
      }
      lane.points = points;
    }
  }
  const chords = [];
  for (const chord of song.chords) {
    const [tick, fits] = at(chord.tick);
    if (fits) { chord.tick = tick; chords.push(chord); }
  }
  song.chords = chords;
  loopsStopAtTheEnd(song);
  return lost;
}

// A looping region's repeats are counted in its own length, so in bars made shorter they can run past the song's
// end, and the song would grow a bar to hold them. Such a loop stops where the song ends instead, as a loop does at
// the end of the song, so every section keeps its bars.
function loopsStopAtTheEnd(song) {
  const end = S.songEndTick(song);
  for (const track of song.tracks) {
    for (const region of track.note_regions.filter((r) => r[R.LOOPS] > 1)) {
      const index = track.note_regions.indexOf(region);
      if (index >= 0 && Rg.noteRegionRepeats(track, index, end)[1] > end) Rg.stopLoopAt(track, region, end, null, true);
    }
  }
}

// ---- The commands (session.py) ------------------------------------------------------------------------
// After a tempo or time signature change: its words, then the song's new length when a recording (it plays in
// seconds) now runs past the end, then where each loop that now stops somewhere else plays to. before: the Timing
// before a time signature change, where everything keeps its bar and its place in the bar: each loop's old stop is
// first put where that place is now, so a loop kept in its bars says nothing.
function timelineWords(song, words, endBarBefore, loops, before = null) {
  const longer = E.newLengthWords(song, endBarBefore);
  if (longer) words += `. ${longer}`;
  if (before !== null) { const now = new S.Timing(song); loops = loops.map(([track, region, stop]) => [track, region, place(stop, before, now)[0]]); }
  return Rg.andLoops(words, Rg.loopWords(song, loops));
}

function lostWords(lost) {
  if (!lost) return '';
  return `. ${lost} note${lost === 1 ? '' : 's'} on beats the shorter bars do not have ${lost === 1 ? 'was' : 'were'} left out; Control+Z brings ${lost === 1 ? 'it' : 'them'} back`;
}

// After a time signature change the stopped playhead keeps its bar and its place in the bar too: it kept its tick,
// so it would land in another bar, often past the end of the song. A place a shorter bar no longer has becomes the
// bar's last beat. before: the Timing before the change.
function keepPlayheadBar(ctx, before) {
  if (ctx.playing || ctx.playhead === undefined) return;
  const song = ctx.song, now = new S.Timing(song);
  const bar = before.barAt(ctx.playhead);
  let inside = ctx.playhead - before.barTick(bar);
  const sig = now.sigAt(bar);
  if (inside >= S.ticksPerBar(sig)) inside = S.ticksPerBar(sig) - S.ticksPerBeat(sig);
  let playhead = now.barTick(bar) + inside;
  if (playhead > now.endTick) playhead = now.barTick(Math.max(1, endBar(song) - 1)); // past the end: the start of the last bar
  ctx.playhead = Math.max(0, playhead);
}

// The web edition's own limit (decided 28 October 2026): a change that would make the song last longer than 30
// minutes is refused, with nothing changed, in words that say how long it would be.
function withinTime(run, words) {
  try { return run(); } catch (e) {
    if (e instanceof Refusal && e.kind === 'minutes') throw new Refusal(`${words(e.detail.minutes)} A song can be at most ${S.LIMITS.minutes} minutes long, so ${words.kept}.`, 'minutes', e.detail);
    throw e;
  }
}
const tempoTooSlow = (bpm) => Object.assign((minutes) => `At ${fmt(bpm)} BPM the song would be ${minutes} minutes long.`, { kept: 'the tempo was not changed' });
const meterTooLong = (num, den) => Object.assign((minutes) => `In ${num} ${den} time the song would be ${minutes} minutes long.`, { kept: 'the time signature was not changed' });
const withoutIt = (what) => Object.assign((minutes) => `Without this ${what} the song would be ${minutes} minutes long.`, { kept: 'it was not removed' });

export function setTempo(ctx, bar, beat, bpm, finish = E.finishEdit) {
  const song = ctx.song;
  const endBarBefore = endBar(song), loops = Rg.loopStops(song);
  withinTime(() => { putTempo(song, bar, beat, bpm); finish(song); }, tempoTooSlow(bpm));
  return timelineWords(song, `Tempo ${fmt(bpm)} at bar ${bar}`, endBarBefore, loops);
}

const KINDS = {
  tempo: { list: 'tempos', label: 'tempo change' },
  time: { list: 'time_signatures', label: 'time signature change' },
  key: { list: 'keys', label: 'key change' },
};
// The undo step's name for a change of each kind.
export const changeLabel = (kind) => KINDS[kind].label;

// Change the tempo, time signature or key change at index (kind 'tempo', 'time' or 'key') to values ([bar, beat,
// bpm], [bar, top number, bottom number] or [bar, root, scale]), which may move it to another bar (or beat): one
// undo step, and a change that is refused leaves the old one where it was.
export function editChange(ctx, kind, index, values, finish = E.finishEdit) {
  const song = ctx.song, tl = song.timeline;
  const { list, label } = KINDS[kind];
  const changes = tl[list];
  const old = changes[index];
  const moved = kind === 'tempo' ? !(values[0] === old.bar && values[1] === old.beat) : values[0] !== old.bar;
  if (moved) {
    // moved onto another change: refused in words. Adding a change at a bar that has one still replaces it.
    let taken, where, choose;
    if (kind === 'tempo') {
      const at = S.positionToTick(song, Math.trunc(values[0]), Number(values[1]));
      taken = changes.some((t, i) => i !== index && S.positionToTick(song, t.bar, t.beat) === at);
      where = `bar ${Math.trunc(values[0])}, beat ${fmt(Number(values[1]))}`; choose = 'beat';
    } else {
      taken = changes.some((c, i) => i !== index && c.bar === Math.trunc(values[0]));
      where = `bar ${Math.trunc(values[0])}`; choose = 'bar';
    }
    if (taken) throw new Refusal(`Another ${label} is already at ${where}, so this one was not moved. Choose another ${choose}, or edit that one instead`);
  }
  let lost = 0;
  const endBarBefore = endBar(song), loops = kind !== 'key' ? Rg.loopStops(song) : [];
  const before = new S.Timing(song);
  const tooLong = kind === 'tempo' ? tempoTooSlow(values[2]) : meterTooLong(values[1], values[2]);
  withinTime(() => {
    if (moved && index > 0) ({ tempo: takeTempo, time: takeTimeSignature, key: takeKey })[kind](song, index);
    ({ tempo: putTempo, time: putTimeSignature, key: putKey })[kind](song, ...values);
    if (kind === 'time') lost = keepBars(song, before); // every section keeps its bars
    finish(song);
  }, tooLong);
  if (kind === 'time') keepPlayheadBar(ctx, before);
  if (kind === 'tempo') return timelineWords(song, `Tempo ${fmt(values[2])} at bar ${values[0]}`, endBarBefore, loops);
  if (kind === 'time') return timelineWords(song, `${values[1]} ${values[2]} time from bar ${values[0]}${lostWords(lost)}`, endBarBefore, loops, before);
  return `${S.keyName({ tonic: values[1], scale: values[2] })} from bar ${values[0]}`;
}

export function removeTempo(ctx, index, finish = E.finishEdit) {
  const song = ctx.song;
  const endBarBefore = endBar(song), loops = Rg.loopStops(song);
  withinTime(() => { takeTempo(song, index); finish(song); }, withoutIt('tempo change'));
  return timelineWords(song, 'Tempo change removed', endBarBefore, loops);
}

// A time signature from `bar`: every section keeps its number of bars, and everything in them keeps its bar and its
// place in the bar.
export function setTimeSignature(ctx, bar, num, den, finish = E.finishEdit) {
  const song = ctx.song;
  const endBarBefore = endBar(song), loops = Rg.loopStops(song);
  const before = new S.Timing(song);
  let lost = 0;
  withinTime(() => { putTimeSignature(song, bar, num, den); lost = keepBars(song, before); finish(song); }, meterTooLong(num, den));
  keepPlayheadBar(ctx, before);
  return timelineWords(song, `${num} ${den} time from bar ${bar}${lostWords(lost)}`, endBarBefore, loops, before);
}

export function removeTimeSignature(ctx, index, finish = E.finishEdit) {
  const song = ctx.song;
  const endBarBefore = endBar(song), loops = Rg.loopStops(song);
  const before = new S.Timing(song);
  let lost = 0;
  withinTime(() => { takeTimeSignature(song, index); lost = keepBars(song, before); finish(song); }, withoutIt('time signature change'));
  keepPlayheadBar(ctx, before);
  return timelineWords(song, `Time signature change removed${lostWords(lost)}`, endBarBefore, loops, before);
}

export function setKey(ctx, bar, tonic, scale, finish = E.finishEdit) {
  const song = ctx.song;
  putKey(song, bar, tonic, scale);
  finish(song);
  return `${S.keyName({ tonic, scale })} from bar ${bar}`;
}

export function removeKey(ctx, index, finish = E.finishEdit) {
  takeKey(ctx.song, index);
  finish(ctx.song);
  return 'Key change removed';
}
