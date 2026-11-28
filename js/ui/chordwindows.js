// The chord track (area 10): which chord plays at every point of the song. The rhythm players for
// bass, keys, synth and guitar take their notes from it; where it is empty they play the key's own
// chord. The commands and their words follow the Windows version (session_music.py), and the windows
// follow its windows (ui/music_dialogs.py): Chord track, Add or Edit chord change, Fill the chord
// track from a progression, Work out chords from a track, and Clear chord changes.

import { listWindow } from './listwindow.js';
import { openDialog, buttonRow, field, select, checkBox, numberBox, textBox, parseNumber, parseDecimal, markInvalid, clearInvalid, askYesNo, showMessage } from './widgets.js';
import * as S from '../song.js';
import { pyRound } from '../effects.js';
import * as Ch from '../players/chords.js';
import * as T from '../players/theory.js';
import * as C from '../players/core.js';
import { barRangeFields, barRangeDialog } from './automationwindows.js';
import { countWords } from './effectwindows.js';

export const STEP_CHOICES = [['bar', 'One chord per bar'], ['half', 'Up to two chords per bar'], ['beat', 'Up to one chord per beat']];

// ---- Words ------------------------------------------------------------------------
// Whether the key at a moment is written with flats, so its chords are named with them (B flat, not A sharp).
export function flatsAt(song, tick) {
  const key = S.keyAt(song, S.positionAt(song, Math.max(0, tick)).bar);
  return T.keyPrefersFlats(key.tonic, key.scale);
}
export function chordName(song, c) { return Ch.name(c, flatsAt(song, c.tick)); }
// "Bar 5, beat 1: G major".
export function describeChord(song, index) {
  const c = song.chords[index];
  return `${S.describePosition(song, c.tick)}: ${chordName(song, c)}`;
}
// The chord playing at a moment, for the Status box.
export function chordAt(song, tick) {
  const c = Ch.chordAt(song.chords, tick);
  if (!c) return "No chord yet. The chord track is empty here, so rhythm players use the key's own chord.";
  return `${S.describePosition(song, tick)}: ${chordName(song, c)}`;
}
// "C, G, Am, F", the first eight, then ", and 4 more".
function chordListWords(song, made, limit = 8) {
  let text = made.slice(0, limit).map((c) => Ch.shortName(c, flatsAt(song, c.tick))).join(', ');
  if (made.length > limit) text += `, and ${made.length - limit} more`;
  return text || 'none';
}

// ---- What the commands do to the song ------------------------------------------------
// Add a chord change (or change the one at `replacing`). Returns its place in the chord track. The Chord
// track window's list lands on the change and reads its line, so nothing is said here unless say is given.
export function setChord(pw, { bar, beat, root, quality, bass = null, replacing = null }, say = null) {
  const song = pw.song;
  bar = Math.trunc(bar);
  if (bar < 1) throw new Error('A chord change must be at bar 1 or later');
  const beats = S.timeSigAt(song, bar).num;
  if (!(beat >= 1 && beat < beats + 1)) throw new Error(`Bar ${bar} has ${beats} beats, so the beat must be from 1 to ${beats}`);
  if (!Ch.QUALITY_KEYS.includes(quality)) throw new Error('Unknown chord type');
  const tick = S.positionToTick(song, bar, beat);
  if (replacing !== null && song.chords.some((c, i) => i !== replacing && c.tick === tick)) {
    throw new Error(`Another chord change is already at bar ${bar}, beat ${S.formatNumber(beat)}, so this one was not moved. Choose another beat, or edit that one instead`);
  }
  const made = Ch.change(tick, root, quality, bass);
  pw.snapshot('chord change');
  song.chords = Ch.sortChanges([...song.chords.filter((c, i) => i !== replacing && c.tick !== tick), made]);
  pw.chordsChanged();
  const index = song.chords.findIndex((c) => c.tick === tick);
  if (say) say(describeChord(song, index));
  return index;
}
export function removeChord(pw, index, say) {
  const song = pw.song;
  if (!(index >= 0 && index < song.chords.length)) throw new Error('That chord change is not there any more');
  pw.snapshot('remove chord change');
  song.chords.splice(index, 1);
  pw.chordsChanged();
  say(`Chord change removed. ${countWords(song.chords.length, 'chord change')} left`);
}
function spanTicks(song, startBar, endBar) {
  startBar = Math.max(1, Math.trunc(startBar));
  endBar = Math.max(startBar + 1, Math.trunc(endBar));
  return [startBar, endBar, S.barStartTick(song, startBar), S.barStartTick(song, endBar)];
}
function replaceChords(pw, t0, t1, made, label) {
  pw.snapshot(label);
  pw.song.chords = Ch.sortChanges([...pw.song.chords.filter((c) => !(c.tick >= t0 && c.tick < t1)), ...made]);
  pw.chordsChanged();
}
// Fill bars startBar to endBar - 1 with a progression (its place in PROGRESSIONS), built from the song's key in
// each bar. It takes the place of the chord changes there. Returns how many it made.
export function fillChords(pw, progression, startBar, endBar, barsPerChord, sevenths, say) {
  const song = pw.song, [name, degrees] = Ch.PROGRESSIONS[Math.trunc(progression)];
  const [first, end, t0, t1] = spanTicks(song, startBar, endBar);
  const made = Ch.progressionChords(C.timelineOf(song), first, end, degrees, Math.max(1, Math.trunc(barsPerChord)), !!sevenths);
  replaceChords(pw, t0, t1, made, 'fill chords');
  say(`Chord track filled from bar ${first} to bar ${end - 1} with ${name.split(':')[0].split(' (')[0]}: ${chordListWords(song, made)}`);
  return made.length;
}
// Work the chord track out from what a track plays (for example chord strips you recorded).
export function chordsFromTrack(pw, trackId, startBar, endBar, step, say) {
  const song = pw.song, track = song.tracks.find((t) => t.id === trackId);
  if (!track || track.kind === 'audio') throw new Error('Choose an instrument track that has notes');
  const [first, end, t0, t1] = spanTicks(song, startBar, endBar);
  const notes = pw.app.players.soundingNotes(track).map(([tick, length, pitch, velocity]) => ({ tick, length, pitch, velocity }));
  if (S.isDrumKit(track.instrument) || !notes.some((n) => n.tick >= t0 && n.tick < t1)) {
    throw new Error(`${track.name} has no notes to work chords out from between bars ${first} and ${end - 1}`);
  }
  const made = Ch.chordsFromNotes(notes, C.timelineOf(song), t0, t1, step);
  replaceChords(pw, t0, t1, made, 'chords from track');
  say(`Worked out ${countWords(made.length, 'chord change')} from ${track.name}: ${chordListWords(song, made)}`);
  return made.length;
}
export function clearChords(pw, startBar, endBar, say) {
  const [, , t0, t1] = spanTicks(pw.song, startBar, endBar);
  const removed = pw.song.chords.filter((c) => c.tick >= t0 && c.tick < t1).length;
  replaceChords(pw, t0, t1, [], 'clear chords');
  say(`Removed ${countWords(removed, 'chord change')}`);
  return removed;
}

// ---- The windows ------------------------------------------------------------------
// Every chord change in the song, in order.
export function chordTrackWindow(pw) {
  const a = pw.app.announcer, say = (text) => a.say(text, 'list');
  const song = () => pw.song, chords = () => song().chords;
  const none = () => (chords().length ? '' : 'the chord track has no chord changes yet');
  const guard = async (action) => { try { return await action(); } catch (e) { await showMessage(e.message); return undefined; } };
  const atPlayhead = () => { const tick = pw.positionTick(); let index = 0; chords().forEach((c, i) => { if (c.tick <= tick) index = i; }); return index; };
  const firstIndexFrom = (bar) => { const tick = S.barStartTick(song(), bar), i = chords().findIndex((c) => c.tick >= tick); return i >= 0 ? i : Math.max(0, chords().length - 1); };
  const spanDefaults = () => { const section = S.sectionAt(song(), S.positionAt(song(), pw.positionTick()).bar); return [section.start, section.end]; };

  const add = () => guard(() => chordDialog(pw, { tick: pw.addingTick() }, 'Add chord change', async (r) => {
    // a chord change already at that moment would be replaced: asked first, and No brings this window back as it was
    const tick = S.positionToTick(song(), r.bar, r.beat);
    const there = chords().find((c) => c.tick === tick);
    if (there) {
      const where = S.describePosition(song(), tick);
      if (await askYesNo(`There is already a chord change at ${where[0].toLowerCase()}${where.slice(1)} (${chordName(song(), there)}). Replace it?`) !== 'yes') return false;
    }
    return setChord(pw, r);
  }));
  const edit = (i) => guard(() => {
    if (!chords().length) return add();
    return chordDialog(pw, { change: chords()[i] }, 'Edit chord change', (r) => {
      // moved onto another chord change's moment it would quietly take its place: refused in words
      const tick = S.positionToTick(song(), r.bar, r.beat);
      if (chords().some((c, k) => k !== i && c.tick === tick)) throw new Error(`Another chord change is already at ${S.spokenBarPosition(song(), tick)}, so this one was not moved. Choose another beat, or edit that one instead`);
      return setChord(pw, { ...r, replacing: i });
    });
  });
  const remove = (i) => guard(() => { if (!chords().length) return undefined; removeChord(pw, i, say); return i; });
  const fill = () => guard(async () => {
    const [start, last] = spanDefaults();
    const r = await fillChordsDialog(start, last);
    if (!r) return undefined;
    const t0 = S.barStartTick(song(), r.first), t1 = S.barStartTick(song(), r.last + 1);
    if (chords().some((c) => c.tick >= t0 && c.tick < t1)
      && await askYesNo(`Bars ${r.first} to ${r.last} already have chord changes. Replace them? You can undo this with Control+Z.`) !== 'yes') return undefined;
    fillChords(pw, r.progression, r.first, r.last + 1, r.per, r.sevenths, say);
    return firstIndexFrom(r.first);
  });
  const fromTrack = () => guard(async () => {
    const candidates = song().tracks.filter((t) => t.kind !== 'audio' && !S.isDrumKit(t.instrument));
    if (!candidates.length) throw new Error('There is no instrument track to work chords out from');
    const [start, last] = spanDefaults();
    const selected = pw.track ? pw.track.id : null;
    const r = await chordsFromTrackDialog(candidates, selected, start, last);
    if (!r) return undefined;
    chordsFromTrack(pw, r.trackId, r.first, r.last + 1, r.step, say);
    return firstIndexFrom(r.first);
  });
  const clear = () => guard(async () => {
    const [start, last] = spanDefaults();
    const r = await barRangeDialog('Clear chord changes', start, last);
    if (!r) return undefined;
    clearChords(pw, r[0], r[1] + 1, say);
    return firstIndexFrom(r[0]);
  });
  const undo = (id) => async () => { await pw.cmd(id, 'list'); return undefined; };
  return listWindow({
    title: 'Chord track', label: 'Chord changes, in song order (each lasts until the next one)',
    hint: "Enter edits the selected chord change, Alt+A adds one, Delete removes one. Rhythm players for bass, keys, synth and guitar play these chords. Where the chord track is empty they play the key's own chord.",
    empty: 'No chord changes yet. Press Alt+A to add one, or Fill from a progression.',
    items: () => chords().map((c, i) => describeChord(song(), i)),
    current: atPlayhead,
    say: (text) => a.say(text, 'pressed'),
    onEnter: edit, onEnterEmpty: add, onAdd: add, onDelete: remove, // (Enter on the empty list adds a chord change, as on Windows: ChordTrackDialog.edit)
    buttons: [
      { label: 'Add chord change...', run: add },
      { label: 'Edit...', run: edit, unavailable: none },
      { label: 'Delete', run: remove, unavailable: none },
      { label: 'Fill from a progression...', run: fill },
      { label: 'Work out from a track...', run: fromTrack },
      { label: 'Clear bars...', run: clear },
    ],
    onUndo: undo('undo'), onRedo: undo('redo'),
  });
}

// The three choices every chord window has (a chord change, a chord strip): the root note, the chord type and
// the bass note, with the chord they make shown in words. read() gives [root, chord type, bass or null].
export function chordFields(body, flats, root, quality, bass) {
  const names = flats ? T.SPOKEN_FLAT : T.SPOKEN_SHARP;
  const rootBox = field(body, 'Root note', select(names.map((n, i) => [i, n]), ((root % 12) + 12) % 12));
  const qualityBox = field(body, 'Chord type', select(Ch.qualityChoices(), Ch.QUALITY_KEYS.includes(quality) ? quality : 'major'));
  const bassBox = field(body, 'Bass note', select([[-1, 'Same as the root'], ...names.map((n, i) => [i, n])], bass === null || bass === undefined ? -1 : ((bass % 12) + 12) % 12));
  const preview = field(body, 'Chord', textBox(''));
  preview.readOnly = true;
  const read = () => {
    const r = Number(rootBox.value), b = Number(bassBox.value);
    return [r, qualityBox.value, b < 0 || b === r ? null : b];
  };
  const update = () => {
    const [r, q, b] = read(), c = Ch.change(0, r, q, b), low = Ch.bassClass(c);
    const notes = [...Ch.pitchClasses(c)].sort((x, y) => ((x - low + 12) % 12) - ((y - low + 12) % 12));
    preview.value = `${Ch.name(c, flats)}: ${notes.map((n) => names[n]).join(', ')}`;
  };
  for (const box of [rootBox, qualityBox, bassBox]) box.addEventListener('change', update);
  update();
  return { root: rootBox, quality: qualityBox, bass: bassBox, preview, read };
}

// One chord change: where it starts, its root, its type, and (if different) its bass note. take(values)
// makes the change: it returns its place in the chord track, or false to show the window again as it was;
// a refusal in words is shown and the window stays open with everything typed.
function chordDialog(pw, { change = null, tick = 0 }, title, take) {
  const song = pw.song;
  const at = change ? change.tick : tick;
  const [bar0, beat0] = S.barAndBeat(song, at);
  const key = S.keyAt(song, S.positionAt(song, at).bar);
  const flats = T.keyPrefersFlats(key.tonic, key.scale);
  const tonic = Ch.tonicChord(key.tonic, key.scale);
  return openDialog(title, (body, done) => {
    const bar = field(body, 'Starts at bar', numberBox(1, 9999, bar0));
    const beat = field(body, 'Beat', numberBox(1, 32.99, beat0, { places: 2 }));
    const chord = chordFields(body, flats, change ? change.root : key.tonic, change ? change.quality : tonic.quality, change ? change.bass : null);
    let busy = false;
    const ok = async () => {
      if (busy) return;
      [bar, beat].forEach(clearInvalid);
      const b = parseNumber(bar.value);
      if (b === null || !Number.isInteger(b) || b < 1 || b > 9999) return markInvalid(bar, 'Starts at bar needs a whole number from 1 to 9999');
      // (the Beat box reads as Windows' DecimalField: Python's float, rounded to the box's two decimals: ui/common.py)
      let bt = parseDecimal(beat.value);
      if (bt === null || bt < 1 || bt > 32.99) return markInvalid(beat, 'Beat needs a number from 1 to 32.99');
      bt = pyRound(bt, 2);
      const beats = S.timeSigAt(song, b).num;
      if (!(bt >= 1 && bt < beats + 1)) return markInvalid(beat, `Starts at: bar ${b} has ${beats} beats, so the beat must be from 1 to ${beats}`);
      const [root, quality, bass] = chord.read();
      busy = true;
      try {
        const index = await take({ bar: b, beat: bt, root, quality, bass });
        if (index !== false) done(index);
      } catch (e) { await showMessage(e.message); }
      busy = false;
    };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(undefined) }]);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); ok(); } });
    return chord.root;
  }).then((r) => (r === null ? undefined : r));
}

// Fill bars with a common progression, built from the song's key in each bar.
function fillChordsDialog(from, to) {
  return openDialog('Fill the chord track from a progression', (body, done) => {
    const progression = field(body, 'Progression', select(Ch.PROGRESSIONS.map((p, i) => [i, p[0]]), 0));
    const range = barRangeFields(body, from, to);
    const per = field(body, 'Bars for each chord', select([[1, '1 bar'], [2, '2 bars'], [4, '4 bars']], 1));
    const sevenths = checkBox(body, 'Use seventh chords', false);
    const ok = () => { const r = range.read(); if (r) done({ progression: Number(progression.value), first: r[0], last: r[1], per: Number(per.value), sevenths: sevenths.checked }); };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); ok(); } });
    return progression;
  });
}

// Work the chord track out from a track's notes (for example chord strips you played).
function chordsFromTrackDialog(tracks, selectedId, from, to) {
  return openDialog('Work out chords from a track', (body, done) => {
    const chosen = tracks.some((t) => t.id === selectedId) ? selectedId : tracks[0].id;
    const track = field(body, 'Track to listen to', select(tracks.map((t) => [t.id, `${t.name}, ${t.instrument.name}`]), chosen));
    const range = barRangeFields(body, from, to);
    const step = field(body, 'How often the chord can change', select(STEP_CHOICES, 'bar'));
    const ok = () => { const r = range.read(); if (r) done({ trackId: Number(track.value), first: r[0], last: r[1], step: step.value }); };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); ok(); } });
    return track;
  });
}

// ---- Your own chord strips ----------------------------------------------------------
// The eight chords the keys A to K play in the Chord strips layout. The first one you set starts the other
// seven from the key's chords, so they keep playing what they did. One undo step. Returns the strip's words
// ("A: C major"); the Chord strips window's list reads them as the strip's line, so they are said only when
// say is given.
export function setChordStrip(pw, index, root, quality, bass = null, say = null) {
  if (!(index >= 0 && index < 8)) throw new Error('There are 8 chord strips');
  if (!Ch.QUALITY_KEYS.includes(quality)) throw new Error('Unknown chord type');
  const mod = (n) => ((Math.trunc(n) % 12) + 12) % 12;
  const entries = pw.keyboard.chordStripEntries();
  entries[index] = [mod(root), quality, bass === null || mod(bass) === mod(root) ? null : mod(bass)];
  pw.snapshot('chord strip');
  pw.song.strips = entries;
  pw.stripsChanged();
  const text = pw.keyboard.chordStripWords(index);
  if (say) say(text);
  return text;
}
// Back to the key's own chords (they follow key changes again). One undo step.
export function resetChordStrips(pw, say) {
  if (!pw.song.strips) { say("The chord strips already follow the song's key"); return; }
  pw.snapshot('chord strips');
  pw.song.strips = null;
  pw.stripsChanged();
  say("The chord strips follow the song's key again");
}

// Your own chord strips: Enter changes one, Space plays it, and Use the key's chords goes back to the song
// key's own chords. Every change is one undo step and is saved with the project.
export function chordStripsWindow(pw) {
  const a = pw.app.announcer, say = (text) => a.say(text, 'list');
  const kb = pw.keyboard;
  const own = () => !!pw.song.strips;
  const guard = async (action) => { try { return await action(); } catch (e) { await showMessage(e.message); return undefined; } };
  const edit = (i) => guard(async () => {
    const [root, quality, bass] = kb.chordStripEntries()[i];
    const r = await chordStripDialog(kb, i, root, quality, bass);
    if (!r) return undefined;
    setChordStrip(pw, i, r[0], r[1], r[2]); // the strip's new line, which the list reads, says it all
    return i;
  });
  const play = (i) => guard(() => { kb.previewChordStrip(i); return 'keep'; });
  const reset = (i) => guard(() => { resetChordStrips(pw, say); return i; });
  const undo = (id) => async () => { await pw.cmd(id, 'list'); return undefined; };
  return listWindow({
    title: 'Chord strips', label: 'Chord strips (Enter changes one, Space plays it)',
    hint: () => (own()
      ? 'These are your own chords; they stay as they are when the key changes. Number keys 1 to 8 play their bass notes.'
      : "These are the song key's chords; they follow key changes. Change one to make them your own. Number keys 1 to 8 play their bass notes."),
    items: () => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => kb.chordStripWords(i)),
    say: (text) => a.say(text, 'pressed'),
    onEnter: edit, onSpace: (i) => { kb.previewChordStrip(i); return undefined; },
    buttons: [
      { label: 'Change chord...', run: edit },
      { label: 'Play', run: play },
      { label: "Use the key's chords", run: reset, unavailable: () => (own() ? '' : "the chord strips already follow the song's key") },
    ],
    onUndo: undo('undo'), onRedo: undo('redo'),
  });
}

// One chord strip: its root, its chord type and (if different) its bass note.
function chordStripDialog(kb, index, root, quality, bass) {
  return openDialog(`Chord strip ${index + 1}, the ${'ASDFGHJK'[index]} key`, (body, done) => {
    const chord = chordFields(body, kb.flats(), root, quality, bass);
    const ok = () => done(chord.read());
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); ok(); } });
    return chord.root;
  });
}
