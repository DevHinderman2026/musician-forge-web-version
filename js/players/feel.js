// Where a rhythm player region's human feel comes from (players.py: keep_feel, keep_loop_feel, carry_feel,
// unfrozen, freeze_feel). Each note's own small timing numbers come from its place in the song, so the same
// performance somewhere else would have a feel of its own there, a few milliseconds off. A region that is
// moved or copied keeps where its feel came from in its settings: feel_from [anchor, into], the feel of a
// region that started at tick anchor, from `into` ticks into its playing, and then the tempos that place had
// ([[ticks from the anchor, bpm]]), so a later change there never moves its notes.
//
// A region's settings are never changed in place (an undo step holds them): each function returns the
// settings to give the region.

import { cleanSettings, humanFeel, feelOrigin, feelTempos } from './perform.js';
import { FEEL_TEMPOS } from './core.js';
import { pyRound } from '../effects.js';
import { ticksPerBeat } from '../song.js';

const newRules = (settings) => (settings.rules ?? 1) >= 2;

// The clean settings, when they play with a human feel (so where it comes from matters); otherwise null.
function withAFeel(settings) {
  const clean = settings ? cleanSettings(settings) : null;
  return clean && newRules(clean) && humanFeel(clean) ? clean : null;
}

// New settings for a region starting at `start` that plays the feel (anchor, into), with the tempos kept
// there: none where that is its own.
function feeling(settings, anchor, into, start, tempos = null) {
  const kept = { ...settings };
  if (anchor === start && into === 0) delete kept.feel_from;
  else kept.feel_from = [anchor, into, ...(tempos && tempos.length ? [tempos] : [])];
  return kept;
}

// A rhythm player region that started at tick wasStart now starts at `start` (moved, nudged, pasted or
// duplicated, or its bars moved): it keeps the human feel it had, so it sounds exactly as it did. gridShift:
// how far its notes moved (default: as far as the region; moved by part of a bar its notes stay on the bars,
// so they move only as far as the bar it starts in). Back where its feel comes from, it needs none.
export function keepFeel(settings, wasStart, start, gridShift = null) {
  const clean = withAFeel(settings);
  if (clean === null) return settings;
  const [anchor, into] = feelOrigin(clean, wasStart);
  const moved = start - wasStart;
  return feeling(settings, anchor, into + moved - (gridShift === null ? moved : gridShift), start, feelTempos(clean));
}

// A copy starting at `start` (settings: its own) carries a loop on (loopSettings: the loop's, from loopStart,
// loopLength ticks a time) with what the loop played from tick `at`: it plays the loop's own feel there.
export function keepLoopFeel(settings, loopSettings, loopStart, loopLength, start, at) {
  if (withAFeel(settings) === null) return settings;
  const loop = cleanSettings(loopSettings) || {};
  const [anchor, into] = feelOrigin(loop, loopStart);
  const length = Math.max(1, loopLength);
  return feeling(settings, anchor, into + ((((at - loopStart) % length) + length) % length), start, feelTempos(loop));
}

// The settings of a copy of a region that starts at `start` (a copy of some bars), with the human feel it
// plays written in, so it keeps it wherever the copy is put. into: how far into the region's playing the copy
// starts (a copy of a loop's repeats).
export function carryFeel(settings, start, into = 0) {
  const clean = withAFeel(settings);
  if (clean === null) return settings;
  const [anchor, ownInto] = feelOrigin(clean, start);
  const tempos = feelTempos(clean);
  return { ...settings, feel_from: [anchor, ownInto + into, ...(tempos && tempos.length ? [tempos] : [])] }; // (never left out: the copy goes somewhere else)
}

// Whether a region's settings have a feel_from still without the tempos of where its feel comes from.
export function unfrozen(settings) {
  const found = settings && typeof settings === 'object' && !Array.isArray(settings) ? settings.feel_from : null;
  return Array.isArray(found) && found.length === 2;
}

// The settings of a region `length` ticks long whose feel_from has no tempos yet, with the tempos of the place
// its feel comes from as they are in `song` and its `timing`: the song before the edit that gave it that feel,
// so a later change there never moves its notes.
export function freezeFeel(settings, song, timing, length) {
  const clean = unfrozen(settings) ? cleanSettings(settings) : null;
  const found = clean ? clean.feel_from : null;
  if (!found || found.length !== 2) return settings;
  const [anchor, into] = found;
  const first = anchor + into, last = anchor + into + Math.max(1, length);
  const tempos = new Map([[into, Number(timing.tempoAt(Math.max(0, first)))]]);
  for (const change of song.timeline.tempos) {
    const tick = pyRound(timing.barTick(change.bar) + (change.beat - 1) * ticksPerBeat(timing.sigAt(change.bar)));
    if (first < tick && tick < last) tempos.set(tick - anchor, Number(change.bpm));
  }
  if (tempos.size > FEEL_TEMPOS) return settings;
  return { ...settings, feel_from: [anchor, into, [...tempos.entries()].sort((a, b) => a[0] - b[0])] };
}
