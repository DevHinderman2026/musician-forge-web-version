// The automation windows (area 10): a track's lanes, one lane's points, and
// one point. They follow the Windows windows (ui/automation_dialogs.py) and
// say the same words (session_automation.py).

import { listWindow } from './listwindow.js';
import { openDialog, buttonRow, field, select, checkBox, numberBox, parseDecimal, wholeNumberIn, markInvalid, clearInvalid, askYesNo, showMessage } from './widgets.js';
import * as S from '../song.js';
import * as Fx from '../effects.js';
import * as Au from '../automation.js';
import { TRACK_GONE, countWords } from './effectwindows.js';

const trackOf = (pw, trackId) => pw.song.tracks.find((t) => t.id === trackId) || null;
function laneOf(pw, trackId, index) {
  const track = trackOf(pw, trackId);
  if (!track) throw new Error('Choose a track first');
  if (!(index >= 0 && index < track.automation.length)) throw new Error('That automation lane is not there any more');
  return [track, track.automation[index]];
}

// The tick of a bar and beat, rounded as Windows rounds it (timeline.py, position_to_tick).
const positionToTick = (song, bar, beat) => Fx.pyRound(S.barStartTick(song, Math.trunc(bar)) + (beat - 1) * S.ticksPerBeat(S.timeSigAt(song, Math.trunc(bar))));

// ---- What the commands do to the song --------------------------------------------
// A lane for target ([volume], [pan], or [effect, effect id, setting]). Returns its place; a lane that
// is already there is simply found.
export function addLane(pw, trackId, target, say) {
  const track = trackOf(pw, trackId);
  if (!track) throw new Error('Choose a track first');
  const found = track.automation.findIndex((lane) => Au.sameTarget(Au.targetKey(lane), target));
  if (found >= 0) { say(`${Au.laneName(track, track.automation[found])} already has a lane`); return found; }
  if (!Au.automatableTargets(track).some(([key]) => Au.sameTarget(key, target))) throw new Error('That cannot be automated');
  pw.snapshot('add automation lane');
  track.automation.push(Au.newLane(...target));
  pw.automationChanged();
  say(`Added a ${Au.laneName(track, track.automation[track.automation.length - 1])} lane`);
  return track.automation.length - 1;
}
export function removeLane(pw, trackId, index, say) {
  const [track, lane] = laneOf(pw, trackId, index), name = Au.laneName(track, lane);
  pw.snapshot('remove automation lane');
  track.automation.splice(index, 1);
  pw.automationChanged();
  say(`Removed the ${name} lane. The track's own setting is used again.`);
}
// Turn a lane on or off; off uses the track's own setting, and keeps the points.
export function setLaneOn(pw, trackId, index, on = null, say = null) {
  const [track, lane] = laneOf(pw, trackId, index), value = on === null ? lane.on === false : !!on;
  pw.snapshot(`turn automation ${value ? 'on' : 'off'}`);
  lane.on = value;
  pw.automationChanged();
  if (say) say(Au.describeLane(track, lane));
}
function ownValue(track, lane) {
  if (lane.target === Au.VOLUME) return track.volume;
  if (lane.target === Au.PAN) return track.pan;
  const [, effect] = Au.effectById(track, lane.effect);
  return effect ? effect.params[lane.param] ?? 0 : 0;
}
// The lane's value at a moment (its track's own setting when the lane has no points).
export function laneValueAt(pw, trackId, laneIndex, tick) {
  const [track, lane] = laneOf(pw, trackId, laneIndex);
  let value = Au.valueAt(lane.points, tick);
  if (value === null) value = ownValue(track, lane);
  return Au.clampValue(track, lane, value);
}
// Add a point (or change the one at `replacing`). Returns its place in the lane. tick: the exact
// moment, used instead of bar and beat. asked: the window has just asked whether to replace the point
// there. The Points list lands on the point and reads its line, so only what the line does not say is said.
export function setPoint(pw, trackId, laneIndex, { bar, beat, value, glide = true, replacing = null, tick = null, asked = false }, say) {
  const [track, lane] = laneOf(pw, trackId, laneIndex), song = pw.song;
  if (tick === null) {
    if (Math.trunc(bar) < 1) throw new Error('A point must be at bar 1 or later');
    const beats = S.timeSigAt(song, Math.trunc(bar)).num;
    if (!(beat >= 1 && beat < beats + 1)) throw new Error(`Bar ${bar} has ${beats} beats, so the beat must be from 1 to ${beats}`);
    tick = positionToTick(song, bar, beat);
  }
  tick = Math.max(0, Math.trunc(tick));
  if (replacing !== null && lane.points.some((p, i) => i !== replacing && p[0] === tick)) {
    throw new Error(`Another point is already at ${Au.spokenBarPosition(song, tick)}, so this point was not moved. Choose another beat, or edit that point instead`);
  }
  const [low, high] = Au.valueRange(track, lane);
  const number = typeof value === 'string' ? Number(value.trim().replace(',', '.')) : Number(value);
  if (value === null || value === '' || Number.isNaN(number)) throw new Error('The value must be a number');
  if (!(number >= low && number <= high)) throw new Error(`The value must be from ${Fx.formatValue(low)} to ${Fx.formatValue(high)}`);
  const clean = Au.clampValue(track, lane, number);
  const replaced = replacing === null && lane.points.some((p) => p[0] === tick);
  if (replacing === null && !replaced && lane.points.length >= Au.MAX_POINTS) throw new Error(`A lane can have up to ${Au.MAX_POINTS} points`);
  pw.snapshot('automation point');
  lane.points = Au.sortPoints([...lane.points.filter((p, i) => i !== replacing), [tick, clean, !!glide]]);
  pw.automationChanged();
  if (replaced && !asked) say('Replaced the point that was there');
  return lane.points.findIndex((p) => p[0] === tick);
}
export function removePoint(pw, trackId, laneIndex, pointIndex, say) {
  const [, lane] = laneOf(pw, trackId, laneIndex);
  if (!(pointIndex >= 0 && pointIndex < lane.points.length)) throw new Error('That point is not there any more');
  pw.snapshot('remove automation point');
  lane.points.splice(pointIndex, 1);
  pw.automationChanged();
  say(`Point removed. ${countWords(lane.points.length, 'point')} left`);
}
// Remove the points in bars startBar to endBar - 1. Returns how many.
export function clearPoints(pw, trackId, laneIndex, startBar, endBar, say) {
  const [, lane] = laneOf(pw, trackId, laneIndex), song = pw.song;
  const t0 = S.barStartTick(song, Math.max(1, startBar)), t1 = S.barStartTick(song, Math.max(startBar + 1, endBar));
  const removed = lane.points.filter((p) => p[0] >= t0 && p[0] < t1).length;
  pw.snapshot('clear automation');
  lane.points = lane.points.filter((p) => !(p[0] >= t0 && p[0] < t1));
  pw.automationChanged();
  say(`Removed ${countWords(removed, 'point')}`);
  return removed;
}

// ---- The windows ------------------------------------------------------------------
// A track's automation lanes: what changes over time on this track.
export function automationWindow(pw, trackId) {
  const a = pw.app.announcer, say = (text) => a.say(text, 'list');
  const track = () => trackOf(pw, trackId), lanes = () => (track() ? track().automation : []);
  const name = track().name;
  const none = () => (lanes().length ? '' : 'this track has no automation lanes yet');
  const guard = async (action) => { try { return await action(); } catch (e) { await showMessage(e.message); return undefined; } };
  const points = (i) => guard(async () => {
    if (!lanes().length) return add();
    await lanePointsWindow(pw, trackId, Au.targetKey(lanes()[i]));
    if (!track()) return 'close'; // an undo in there took the track away, and said so as that window closed
    return i;
  });
  const add = () => guard(async () => {
    const targets = Au.automatableTargets(track()).map(([key, label]) => [key, label, lanes().some((lane) => Au.sameTarget(Au.targetKey(lane), key))]);
    const target = await addLaneDialog(targets);
    if (!target) return undefined;
    const index = addLane(pw, trackId, target, say);
    await lanePointsWindow(pw, trackId, target);
    if (!track()) return 'close';
    return index;
  });
  const toggle = (i) => guard(() => { if (!lanes().length) return undefined; setLaneOn(pw, trackId, i); return i; });
  const remove = (i) => guard(async () => {
    if (!lanes().length) return undefined;
    if (await askYesNo(`Delete the ${Au.laneName(track(), lanes()[i])} lane and its points? You can undo this with Control+Z.`) !== 'yes') return i;
    removeLane(pw, trackId, i, say);
    return i;
  });
  const undo = (id) => async () => { await pw.cmd(id, 'list'); if (!track()) a.say(TRACK_GONE, 'window'); return undefined; };
  return listWindow({
    title: `Automation: ${name}`, label: `Automation lanes on ${name} (what changes over time)`,
    hint: "Enter lists a lane's points, Alt+A adds a lane, Space turns one on or off, Delete removes one. Once a lane has points it sets that value for the whole song; turned off, the track's own setting is used. Write automation, the check box in the Track group, records lanes as you change settings while the song plays.",
    empty: 'No automation yet. Press Alt+A to add a lane, for example Volume.',
    items: () => lanes().map((lane) => Au.describeLane(track(), lane)),
    say: (text) => a.say(text, 'pressed'),
    onEnter: points, onEnterEmpty: add, onAdd: add, onDelete: remove, onSpace: toggle, // (Enter with no lanes adds one: ui/automation_dialogs.py, points)
    buttons: [
      { label: 'Add lane...', run: add },
      { label: 'Points...', run: points, unavailable: none },
      { label: 'Turn lane on or off', run: toggle, unavailable: none },
      { label: 'Delete lane', run: remove, unavailable: none },
    ],
    onUndo: undo('undo'), onRedo: undo('redo'), stillOpen: () => !!track(),
  });
}

// Choose what the new lane changes: volume, pan, or one setting of one of the track's effects.
function addLaneDialog(targets) {
  return openDialog('Add automation lane', (body, done) => {
    const firstFree = Math.max(0, targets.findIndex((t) => !t[2]));
    const choice = field(body, 'What changes over time', select(targets.map(([, label, have], i) => [i, `${label}${have ? ' (already has a lane)' : ''}`]), firstFree));
    const note = document.createElement('p'); note.className = 'hint';
    note.textContent = 'Effect settings are listed for each effect on this track. Add an effect first (Control+F) to automate it.';
    body.appendChild(note);
    const ok = () => done(targets[Number(choice.value)][0]);
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); ok(); } });
    return choice;
  });
}

// One lane's points, in song order. The lane is found again by what it changes after an undo, in
// case the undo moved it in the list of lanes.
function lanePointsWindow(pw, trackId, target) {
  const a = pw.app.announcer, say = (text) => a.say(text, 'list');
  const track = () => trackOf(pw, trackId);
  const laneIndex = () => (track() ? track().automation.findIndex((lane) => Au.sameTarget(Au.targetKey(lane), target)) : -1);
  const lane = () => track().automation[laneIndex()];
  const points = () => (laneIndex() >= 0 ? lane().points : []);
  const name = Au.laneName(track(), lane());
  const none = () => (points().length ? '' : 'this lane has no points yet');
  const guard = async (action) => { try { return await action(); } catch (e) { await showMessage(e.message); return undefined; } };
  const atPlayhead = () => { const tick = pw.app.transport.playhead; let index = 0; points().forEach((p, i) => { if (p[0] <= tick) index = i; }); return index; };
  // The point window, shown until what was typed makes a point the song takes: a point the song refuses
  // brings the same window back with everything typed still in it.
  const ask = (tick, value, glide, title, replacing = null) => pointDialog(pw, trackId, laneIndex(), tick, value, glide, title, async (r) => {
    let asked = false;
    if (replacing === null) { // a new point at the moment of one already there asks first
      const at = Math.max(0, Math.trunc(r.tick ?? positionToTick(pw.song, r.bar, r.beat)));
      const there = points().find((p) => p[0] === at);
      if (there) {
        const where = Au.describePosition(pw.song, at);
        if (await askYesNo(`There is already a point at ${where[0].toLowerCase()}${where.slice(1)} (${Au.spokenValue(track(), lane(), there[1])}). Replace it?`) !== 'yes') return false;
        asked = true;
      }
    }
    return setPoint(pw, trackId, laneIndex(), { ...r, replacing, asked }, say);
  });
  const add = () => guard(() => {
    const tick = pw.addingTick();
    return ask(tick, laneValueAt(pw, trackId, laneIndex(), tick), true, 'Add automation point');
  });
  const edit = (i) => guard(() => {
    if (!points().length) return add();
    const [tick, value, glide] = points()[i];
    return ask(tick, value, glide, 'Edit automation point', i);
  });
  const remove = (i) => guard(() => { if (!points().length) return undefined; removePoint(pw, trackId, laneIndex(), i, say); return i; });
  const play = (i) => guard(async () => {
    if (!points().length) return undefined;
    const tick = points()[i][0], tr = pw.app.transport;
    if (tr.state !== 'stopped') await tr.stop({ speak: false });
    tr.setPlayhead(tick);
    await pw.cmd('play', 'list');
    return 'keep';
  });
  const clear = () => guard(async () => {
    const section = S.sectionAt(pw.song, S.positionAt(pw.song, pw.app.transport.playhead).bar);
    const r = await barRangeDialog('Clear automation points', section.start, section.end);
    if (!r) return undefined;
    clearPoints(pw, trackId, laneIndex(), r[0], r[1] + 1, say);
    return 0;
  });
  const undo = (id) => async () => {
    await pw.cmd(id, 'list');
    if (!track()) a.say(TRACK_GONE, 'window');
    else if (laneIndex() < 0) a.say('This automation lane is no longer on the track, so the window closed', 'window');
    return undefined;
  };
  return listWindow({
    title: `${name} automation: ${track().name}`, label: `Points of the ${name} lane, in song order`,
    hint: 'Enter edits a point, Alt+A adds one at the playhead, Delete removes one, Space plays from it. Each point either glides to the next one or holds its value until the next one.',
    empty: 'No points yet. Press Alt+A to add one at the playhead.',
    items: () => points().map((p, i) => Au.describePoint(pw.song, track(), lane(), i)),
    current: atPlayhead,
    say: (text) => a.say(text, 'pressed'),
    onEnter: edit, onEnterEmpty: add, onAdd: add, onDelete: remove, onSpace: play, // (Enter with no points adds one: ui/automation_dialogs.py, edit)
    buttons: [
      { label: 'Add point...', run: add },
      { label: 'Edit...', run: edit, unavailable: none },
      { label: 'Delete', run: remove, unavailable: none },
      { label: 'Play from this point', run: play, unavailable: none },
      { label: 'Clear bars...', run: clear },
    ],
    onUndo: undo('undo'), onRedo: undo('redo'), stillOpen: () => !!track() && laneIndex() >= 0,
  });
}

// One point: where it is, its value, and whether it glides to the next point. take(values) makes the
// point: it returns the point's place, or false to show the window again as it was; a refusal in
// words is shown and the window stays open.
function pointDialog(pw, trackId, laneIndex, tick, value, glide, title, take) {
  const track = trackOf(pw, trackId), lane = track.automation[laneIndex], song = pw.song;
  const [bar0, beat0] = Au.barAndBeat(song, tick);
  const [low, high, decimals, unit] = Au.valueRange(track, lane);
  return openDialog(title, (body, done) => {
    const bar = field(body, 'Bar', numberBox(1, 9999, bar0));
    const beat = field(body, 'Beat', numberBox(1, 32.99, beat0, { places: 2 }));
    let label = Au.laneName(track, lane);
    if (lane.target === Au.PAN) label = 'Pan (minus is left, plus is right, 0 is the middle)';
    else if (unit === 'percent' && !label.includes('percent')) label = `${label} in percent`;
    const small = decimals === 0 ? 1 : 10 ** -decimals;
    const step = Math.max(small, decimals === 0 && high - low > 200 ? (high - low) / 100 : small);
    const box = field(body, label, numberBox(low, high, value, { step, places: decimals, unit: unit === 'percent' ? '' : unit }));
    const glides = checkBox(body, 'Glide to the next point (off: hold this value until the next point)', !!glide);
    let busy = false;
    const ok = async () => {
      if (busy) return;
      [bar, beat, box].forEach(clearInvalid);
      const b = wholeNumberIn(bar, 'Bar', 1, 9999);
      if (b === null) return undefined;
      // (the Beat box's own range first, then the bar's beats, with the beat rounded to the box's two decimals: ui/common.py, DecimalField)
      let bt = parseDecimal(beat.value);
      if (bt === null || bt < 1 || bt > 32.99) return markInvalid(beat, 'Beat needs a number from 1 to 32.99');
      bt = Fx.pyRound(bt, 2);
      const beats = S.timeSigAt(song, b).num;
      if (!(bt >= 1 && bt < beats + 1)) return markInvalid(beat, `Beat: bar ${b} has ${beats} beats, so the beat must be from 1 to ${beats}`);
      const v = parseDecimal(box.value);
      if (v === null || v < low || v > high) return markInvalid(box, `${label} needs a number from ${Fx.formatValue(low)} to ${Fx.formatValue(high)}`);
      // the beat shown is rounded to two decimals: a place left as shown keeps the point's own moment
      const unchanged = b === bar0 && Fx.pyRound(bt, 2) === Fx.pyRound(beat0, 2);
      busy = true;
      try {
        const index = await take({ bar: b, beat: bt, value: Fx.pyRound(v, decimals), glide: glides.checked, tick: unchanged ? tick : null });
        if (index !== false) done(index);
      } catch (e) { await showMessage(e.message); }
      busy = false;
    };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(undefined) }]);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); ok(); } });
    box.select();
    return box;
  }).then((r) => (r === null ? undefined : r));
}

// The two boxes "From bar" and "To bar (included)" of a window about some bars. read() gives [first, last], or
// null after saying what is wrong with what was typed.
export function barRangeFields(body, from, to) {
  const first = field(body, 'From bar', numberBox(1, 9999, from));
  const last = field(body, 'To bar (included)', numberBox(1, 9999, to));
  const read = () => {
    [first, last].forEach(clearInvalid);
    const a = wholeNumberIn(first, 'From bar', 1, 9999);
    if (a === null) return null;
    const b = wholeNumberIn(last, 'To bar (included)', 1, 9999);
    if (b === null) return null;
    if (b < a) { markInvalid(last, 'The last bar must be the same as the first bar or later'); return null; }
    return [a, b];
  };
  return { first, last, read };
}
// From bar, to bar (included): for clearing the points (or chords) in those bars.
export function barRangeDialog(title, from, to) {
  return openDialog(title, (body, done) => {
    const range = barRangeFields(body, from, to);
    const ok = () => { const r = range.read(); if (r) done(r); };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); ok(); } });
    range.first.select();
    return range.first;
  });
}
