// Moving the playhead, away from the page so it can be checked against Windows (session.py: locate, describe_bar,
// _floor_tick, go_to_start, go_to_bar, move_bars, move_beats, next_section, previous_section, _go_to_section and
// stop_button). Each move is given the song, whether All sections is on, and the tick the playhead is on, and
// returns { tick, words }: where the playhead goes (undefined when it stays where it is) and what is said.

import * as S from './song.js';
import * as Arr from './arrange.js';

const endBar = (song) => 1 + S.totalBars(song);
const sectionIndex = (song, T, tick) => S.sectionAt(song, T.barAt(tick)).index;
const sectionStart = (song, T, index) => T.barTick(Arr.sectionBounds(song, index)[0]);

// A place the playhead can be put: inside the song. (Only playing to the end leaves it at the end itself.)
export function located(song, tick) { return Math.max(0, Math.min(Math.trunc(tick), S.songEndTick(song) - 1)); }

// 'Bar 9, start of Section 2': says when a bar is the first or last of its section.
export function describeBar(song, bar) {
  const index = S.sectionAt(song, bar).index;
  const [start, end] = Arr.sectionBounds(song, index);
  const name = S.sectionName(song, index);
  const first = bar === start, last = bar === end - 1;
  if (first && last) return `Bar ${bar}, start and end of ${name}`;
  if (first) return `Bar ${bar}, start of ${name}`;
  if (last) return `Bar ${bar}, end of ${name}`;
  return `Bar ${bar}`;
}

// Where Go to start and rewinding stop: the current section's start, or with All sections on, the song's.
export function floorTick(song, allSections, tick) {
  if (allSections) return 0;
  const T = new S.Timing(song);
  return sectionStart(song, T, sectionIndex(song, T, tick));
}

// Enter: the start of the current section (with All sections on, of the song).
export function goToStart(song, allSections, tick) {
  const T = new S.Timing(song);
  const floor = floorTick(song, allSections, tick);
  return { tick: located(song, floor), words: describeBar(song, T.barAt(floor)) };
}

// Go to bar: a bar past the end is the last bar, and a beat the bar does not have is its last moment.
export function goToBar(song, bar, beat = 1) {
  bar = Math.max(1, Math.min(Math.trunc(bar), endBar(song) - 1));
  const beats = S.timeSigAt(song, bar).num;
  beat = Math.max(1, Math.min(Number(beat), beats + 0.999));
  const tick = located(song, S.positionToTick(song, bar, beat));
  return { tick, words: beat === 1 ? describeBar(song, bar) : S.describePosition(song, tick) };
}

// Rewind and Forward: one bar at a time, saying when you reach a section's start or end.
export function moveBars(song, allSections, tick, count) {
  const T = new S.Timing(song);
  const bar = T.barAt(tick);
  const lastBar = endBar(song) - 1;
  const floor = floorTick(song, allSections, tick);
  const firstBar = T.barAt(floor);
  let target = bar + count;
  if (target < firstBar) {
    if (bar === firstBar && tick === floor) return { words: floor === 0 ? 'Start of song' : `Start of ${S.sectionName(song, sectionIndex(song, T, tick))}` };
    target = firstBar;
  }
  if (target > lastBar) {
    if (bar >= lastBar) return { words: 'End of song' };
    target = lastBar;
  }
  return { tick: located(song, T.barTick(target)), words: describeBar(song, target) };
}

// Previous beat and Next beat: from the start of the beat the playhead is in, one beat on or back.
export function moveBeats(song, allSections, tick, count) {
  const T = new S.Timing(song);
  const end = S.songEndTick(song);
  // at the end of the song, where a song played to its end stays: it stays there, as Forward does
  if (count > 0 && tick >= end) return { words: 'End of song' };
  const p = S.positionAt(song, Math.round(tick));
  let target = S.positionToTick(song, p.bar, Math.trunc(p.beat)) + count * S.ticksPerBeat(p.sig);
  // from the last beat: no beat after it, so it stays, as Forward does on the last bar
  if (count > 0 && target >= end) return { words: 'End of song' };
  const floor = floorTick(song, allSections, tick);
  if (count < 0 && target < floor) {
    if (tick <= floor) return { words: floor === 0 ? 'Start of song' : `Start of ${S.sectionName(song, sectionIndex(song, T, tick))}` };
    target = floor;
  }
  const to = located(song, Math.max(0, target));
  return { tick: to, words: S.describePosition(song, to) };
}

function goToSection(song, T, index) {
  const [startBar] = Arr.sectionBounds(song, index);
  return { tick: located(song, sectionStart(song, T, index)), words: `${S.sectionName(song, index)}, bar ${startBar}` };
}
export function nextSection(song, tick) {
  const T = new S.Timing(song);
  const index = sectionIndex(song, T, tick);
  if (index + 1 >= song.sections.length) return { words: 'Last section' };
  return goToSection(song, T, index + 1);
}
export function previousSection(song, tick) {
  const T = new S.Timing(song);
  const index = sectionIndex(song, T, tick);
  if (tick - sectionStart(song, T, index) > S.PPQ / 2) return goToSection(song, T, index); // already into this section: back to its start
  if (index > 0) return goToSection(song, T, index - 1);
  return { words: 'First section' };
}

// Stop when already stopped: back to the start of the current section.
export function toSectionStart(song, tick) {
  const T = new S.Timing(song);
  const index = sectionIndex(song, T, tick);
  return { tick: located(song, sectionStart(song, T, index)), words: describeBar(song, Arr.sectionBounds(song, index)[0]) };
}
