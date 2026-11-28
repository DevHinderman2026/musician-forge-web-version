// The Song group windows, the Event list, Quantize and the region windows
// (area 10). Each change is one undo step on the project window.

import * as Arr from '../arrange.js';
import * as RE from '../regionedits.js';
import * as NE from '../noteedits.js';
import * as E from '../edits.js';
import * as TL from '../timelineedits.js';
import { Refusal } from '../refusal.js';
import { listWindow } from './listwindow.js';
import { openDialog, buttonRow, field, textBox, checkBox, select, numberBox, parseNumber, markInvalid, clearInvalid, askYesNo, showMessage, setUnavailable, blockWhenUnavailable, wholeNumberIn, numberIn } from './widgets.js';
import { M } from '../messages.js';
import * as S from '../song.js';
import * as Rg from '../regions.js';
import { accidentalsWords, scaleWord, spokenNoteName, parseNoteName } from '../players/theory.js';
import { TRACK_GONE } from './effectwindows.js';

// Shared: a window that changes the song, with Undo and Redo buttons.
// Control+Z and Control+Y work in the window, and the web edition adds the buttons: the list is read again on the
// line it was on, and what was undone is said after it, as in every other list window.
function undoSpec(pw) {
  const run = (id) => async () => { await pw.cmd(id, 'list'); return undefined; };
  return { onUndo: run('undo'), onRedo: run('redo') };
}

// ---- Tempo, time signature and key changes -----------------------------------
// The three windows are one window with three kinds of change, as on Windows (ui/dialogs.py: ChangesDialog,
// TempoDialog, TimeSignatureDialog, KeyDialog). Every command is the Windows one, from js/timelineedits.js: after a
// time signature change every section keeps its bars, and everything in them keeps its bar and its place in the bar.
const CHANGE_TITLES = { tempo: 'Tempo changes', time: 'Time signature changes', key: 'Key changes' };
const CHANGE_LISTS = { tempo: 'tempos', time: 'time_signatures', key: 'keys' };
const BEAT_UNITS = [[2, '2 (half note)'], [4, '4 (quarter note)'], [8, '8 (eighth note)'], [16, '16 (sixteenth note)']];
const fmt = S.formatNumber;
function keyLine(k) { return `From bar ${k.bar}: ${S.keyName(k)}, ${accidentalsWords(k.tonic, k.scale)}`; }

function changesWindow(pw, kind) {
  const song = () => pw.song;
  const app = pw.app, tr = app.transport;
  const ctx = {
    get song() { return pw.song; }, players: app.players,
    get playhead() { return tr.playhead; }, set playhead(tick) { tr.setPlayhead(tick); },
    get playing() { return tr.state !== 'stopped'; },
  };
  const what = TL.changeLabel(kind);
  const items = () => song().timeline[CHANGE_LISTS[kind]];
  const describe = (item) => {
    if (kind === 'tempo') return `Bar ${item.bar}, beat ${fmt(item.beat)}: ${fmt(item.bpm)} BPM`;
    if (kind === 'time') return `From bar ${item.bar}: ${item.num} ${item.den} time`;
    return keyLine(item);
  };
  // Where a change with these values is in the list (the same bar, and for a tempo the same beat), or `missing`.
  const find = (values, missing = 0) => {
    const i = items().findIndex((item) => item.bar === values[0] && (kind !== 'tempo' || Math.abs(item.beat - values[1]) < 1e-9));
    return i >= 0 ? i : missing;
  };
  const whereWords = (values) => `bar ${values[0]}${kind === 'tempo' ? `, beat ${fmt(values[1])}` : ''}`;
  const replaceQuestion = (item) => {
    let found;
    if (kind === 'tempo') found = `a tempo change at bar ${item.bar}, beat ${fmt(item.beat)} (${fmt(item.bpm)} BPM)`;
    else if (kind === 'time') found = `a time signature change at bar ${item.bar} (${item.num} ${item.den} time)`;
    else found = `a key change at bar ${item.bar} (${S.keyName(item)})`;
    return `There is already ${found}. Replace it?`;
  };
  // One command as one undo step. A refusal is shown in its own words, with nothing changed: returns null then,
  // otherwise the words to say.
  const run = async (label, command) => {
    pw.snapshot(label);
    let words;
    try { words = command(() => pw.markChanged()); } catch (e) {
      pw.rollBack();
      if (!(e instanceof Refusal)) throw e;
      await showMessage(e.message);
      return null;
    }
    pw.refreshTracks(); pw.keyboard.update(); pw._updateStatus(true);
    return words;
  };
  // What OK in the Add or Edit window does with what was typed. Returns the words to say, or null when the window
  // stays open as it is (a mistake shown, or No to replacing a change that is already there).
  const apply = async (values, index) => {
    if (index === 0 && values[0] !== 1) { await showMessage('The first change must stay at bar 1'); return null; }
    if (index !== null) {
      // edited and moved onto another change: it would quietly take that one's place, so it is refused in words
      const found = find(values, null);
      if (found !== null && found !== index) { await showMessage(`Another ${what} is already at ${whereWords(values)}, so this one was not moved. Choose another ${kind === 'tempo' ? 'beat' : 'bar'}, or edit that one instead`); return null; }
      return run(what, (finish) => TL.editChange(ctx, kind, index, values, finish));
    }
    // Add at a place that already has a change of this kind would take its place: asked first
    const found = find(values, null);
    if (found !== null && await askYesNo(replaceQuestion(items()[found])) !== 'yes') return null;
    if (kind === 'tempo') return run(what, (finish) => TL.setTempo(ctx, ...values, finish));
    if (kind === 'time') return run(what, (finish) => TL.setTimeSignature(ctx, ...values, finish));
    return run(what, (finish) => TL.setKey(ctx, ...values, finish));
  };
  // The Add or Edit window. It stays open after a mistake, with everything typed still in it. Resolves with
  // [the values, the words to say], or null.
  const editor = (item, index) => {
    const adding = item === null;
    const T = new S.Timing(song());
    const bar = adding ? T.barAt(pw.addingTick()) : item.bar; // (Add starts at the playhead's bar; at the end of the song, the last bar)
    let busy = false;
    const finish = (done, read) => async () => {
      if (busy) return;
      const values = read();
      if (!values) return;
      busy = true;
      try { const words = await apply(values, index); if (words !== null) done([values, words]); } finally { busy = false; }
    };
    if (kind === 'tempo') {
      const exact = adding ? 1 : item.beat;
      return openDialog(adding ? 'Add tempo change' : 'Edit tempo change', (body, done) => {
        const barBox = field(body, 'Bar', numberBox(1, 9999, bar));
        // (decimals as the list shows them; a beat left as shown keeps its exact place)
        const beatBox = field(body, 'Beat', numberBox(1, 32.999, exact, { decimals: true, places: 3 }));
        const tempoBox = field(body, 'Tempo in beats per minute', textBox(fmt(adding ? T.tempoAt(T.barTick(bar)) : item.bpm)));
        const ok = finish(done, () => {
          [barBox, beatBox, tempoBox].forEach(clearInvalid);
          const bpm = parseNumber(tempoBox.value);
          if (bpm === null) return markInvalid(tempoBox, 'Type the tempo as a number, such as 120 or 92.5');
          if (bpm < 20 || bpm > 400) return markInvalid(tempoBox, M.tempoRange);
          const b = wholeNumberIn(barBox, 'Bar', 1, 9999);
          if (b === null) return undefined;
          let beat = numberIn(beatBox, 'Beat', 1, 32.999, 3);
          if (beat === null) return undefined;
          if (Math.abs(beat - Number(exact.toFixed(3))) < 1e-9) beat = exact;
          return [b, beat, bpm];
        });
        buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
        body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); ok(); } });
        tempoBox.select();
        return tempoBox;
      });
    }
    if (kind === 'time') {
      const sig = adding ? T.sigAt(bar) : item;
      return openDialog(adding ? 'Add time signature change' : 'Edit time signature change', (body, done) => {
        const barBox = field(body, 'Starting at bar', numberBox(1, 9999, bar));
        const numBox = field(body, 'Beats per bar (top number)', numberBox(1, 32, sig.num));
        const denBox = field(body, 'Beat unit (bottom number)', select(BEAT_UNITS, BEAT_UNITS.some(([d]) => d === sig.den) ? sig.den : 4));
        const ok = finish(done, () => {
          [barBox, numBox].forEach(clearInvalid);
          const b = wholeNumberIn(barBox, 'Starting at bar', 1, 9999);
          if (b === null) return undefined;
          const n = wholeNumberIn(numBox, 'Beats per bar (top number)', 1, 32);
          if (n === null) return undefined;
          return [b, n, Number(denBox.value)];
        });
        buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
        body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON' && e.target.tagName !== 'SELECT') { e.preventDefault(); ok(); } });
        numBox.select();
        return numBox;
      });
    }
    const key = adding ? S.keyAt(song(), bar) : item;
    return openDialog(adding ? 'Add key change' : 'Edit key change', (body, done) => {
      const barBox = field(body, 'Starting at bar', numberBox(1, 9999, bar));
      const rootBox = field(body, 'Root note', select(S.KEY_ROOTS.map((n, i) => [i, n]), key.tonic));
      const scaleBox = field(body, 'Scale', select(S.KEY_SCALES.map((name) => [name, scaleWord(name)]), key.scale));
      const ok = finish(done, () => {
        clearInvalid(barBox);
        const b = wholeNumberIn(barBox, 'Starting at bar', 1, 9999);
        if (b === null) return undefined;
        return [b, Number(rootBox.value), scaleBox.value];
      });
      buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
      return rootBox;
    });
  };
  // What a command says comes after the list is read again (the list rebuilds first, then these words).
  const say = (words) => { if (words) app.announcer.say(words, 'list'); };
  const add = async () => {
    const made = await editor(null, null);
    if (!made) return undefined;
    say(made[1]);
    return find(made[0]);
  };
  const edit = async (i) => {
    const made = await editor(items()[i], i);
    if (!made) return undefined;
    say(made[1]);
    return find(made[0]);
  };
  const remove = async (i) => {
    if (i === 0) { await showMessage('The first change cannot be deleted. Use Edit to change it.'); return undefined; }
    const item = items()[i];
    if (await askYesNo(`Delete the ${what} at ${whereWords(kind === 'tempo' ? [item.bar, item.beat] : [item.bar])}? You can undo this with Control+Z.`) !== 'yes') return undefined;
    const command = { tempo: TL.removeTempo, time: TL.removeTimeSignature, key: TL.removeKey }[kind];
    const words = await run(`remove ${what}`, (finish) => command(ctx, i, finish));
    if (words === null) return undefined;
    say(words);
    return i; // the next change, as in every other list (the last one when the last went)
  };
  return listWindow({
    title: CHANGE_TITLES[kind], label: CHANGE_TITLES[kind],
    hint: 'Enter edits the selected change. Delete removes it. The first change cannot be deleted, only edited. Alt+A adds a change.',
    items: () => items().map(describe),
    onEnter: (i) => edit(i), onAdd: () => add(), onDelete: (i) => remove(i),
    buttons: [{ label: 'Add...', run: () => add() }, { label: 'Edit...', run: (i) => edit(i) }, { label: 'Delete', run: (i) => remove(i) }],
    ...undoSpec(pw),
  });
}
export function tempoChanges(pw) { return changesWindow(pw, 'tempo'); }
export function timeSignatureChanges(pw) { return changesWindow(pw, 'time'); }
export function keyChanges(pw) { return changesWindow(pw, 'key'); }

// ---- Sections -------------------------------------------------------------------
// The Sections window (ui/dialogs.py, SectionsDialog). Every command is the Windows one, from js/edits.js: notes,
// recordings, regions, loops, chord changes, automation points and tempo, time signature and key changes all move
// with their bars.
// The section commands, for the Sections window and for the Song menu's two items. kind: when their words are said
// ('list' in the window, after the list is read; 'pressed' from the menu).
function sectionCommands(pw, kind = 'list') {
  const song = () => pw.song;
  const app = pw.app;
  const ctx = { get song() { return pw.song; }, players: app.players };
  const recording = () => app.transport.state === 'recording' || app.transport.state === 'count-in';
  const current = () => S.sectionAt(song(), S.positionAt(song(), app.transport.playhead).bar).index;
  const goTo = (i) => {
    const [bar] = Arr.sectionBounds(song(), i);
    app.transport.setPlayhead(S.barStartTick(song(), bar));
    app.announcer.say(`${S.sectionName(song(), i)}, bar ${bar}`, 'window'); // (said once this window has closed)
    return 'close';
  };
  // One section command as one undo step: a refusal is shown in its own words, with nothing changed.
  const run = async (label, command) => {
    if (recording()) { await showMessage(E.STOP_RECORDING_SECTIONS); return undefined; }
    pw.snapshot(label);
    try {
      const [index, words] = command(() => pw.markChanged());
      pw.clampPlayhead();
      pw.refreshTracks();
      app.announcer.say(words, kind);
      return index;
    } catch (e) {
      pw.rollBack();
      if (!(e instanceof Refusal)) throw e;
      await showMessage(e.message);
      return undefined;
    }
  };
  const add = (i) => run('add section', (finish) => E.addSection(ctx, i, Arr.DEFAULT_SECTION_BARS, finish));
  const duplicate = (i) => run('duplicate section', (finish) => E.duplicateSection(ctx, i, finish));
  const move = (i, delta) => run('move section', (finish) => E.moveSection(ctx, i, delta, finish));
  const settings = async (i) => {
    const [length, automatic, name] = song().sections[i];
    const values = await openDialog(`Section settings: ${S.sectionName(song(), i)}`, (body, done) => {
      const nameBox = field(body, 'Name (leave empty to use its number)', textBox(name));
      const lengthBox = field(body, 'Length in bars', numberBox(1, 9999, length));
      const autoBox = checkBox(body, 'Automatic: grow when I record past the end', automatic);
      const ok = () => {
        clearInvalid(lengthBox);
        const bars = wholeNumberIn(lengthBox, 'Length in bars', 1, 9999);
        if (bars === null) return;
        done({ name: nameBox.value.trim(), length: bars, automatic: autoBox.checked });
      };
      buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
      lengthBox.select(); return lengthBox;
    });
    if (!values) return undefined;
    const lost = E.notesLostIfShortened(song(), i, values.length);
    if (lost && await askYesNo(`Shortening this section removes ${lost} note${lost === 1 ? '' : 's'} in its last bars. You can undo this with Control+Z. Continue?`) !== 'yes') return undefined;
    const done = await run('section settings', (finish) => E.updateSection(ctx, i, values, finish));
    return done === undefined ? undefined : i;
  };
  const remove = async (i) => {
    const [start, end] = Arr.sectionBounds(song(), i);
    const count = Arr.notesInBars(song(), start, end);
    if (await askYesNo(`Delete ${S.sectionName(song(), i)} and the ${count} note${count === 1 ? '' : 's'} in it? You can undo this with Control+Z.`) !== 'yes') return undefined;
    return run('delete section', (finish) => E.deleteSection(ctx, i, finish));
  };
  return { song, app, current, goTo, add, duplicate, move, settings, remove };
}
// The Song menu (ui/main_window.py): Add a section after this one, and Section settings, both for the section the
// playhead is in.
export function addSectionAfterThisOne(pw) { const c = sectionCommands(pw, 'pressed'); return c.add(c.current()); }
export function sectionSettingsHere(pw) { const c = sectionCommands(pw, 'window'); return c.settings(c.current()); }

export function sectionsWindow(pw) {
  const { song, app, goTo, add, duplicate, move, settings, remove } = sectionCommands(pw, 'list');
  const spec = {
    title: 'Sections', label: 'Sections',
    hint: 'Enter goes to the selected section. Alt+A adds a section after it, Control+D copies it to the end of the song, Control+Up and Control+Down move it, F2 opens its settings, Delete removes it and its music. There is no limit on sections; a song can be at most 30 minutes long.',
    items: () => song().sections.map((s, i) => `${i + 1}. ${E.describeSection(song(), i)}`),
    current: () => S.sectionAt(song(), S.positionAt(song(), app.transport.playhead).bar).index,
    onEnter: (i) => goTo(i),
    onAdd: (i) => add(i ?? currentIndex()),
    onDelete: (i) => remove(i),
    onMoveUp: (i) => move(i, -1), onMoveDown: (i) => move(i, 1),
    onListKey: (e, i, after) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key || '').toUpperCase() === 'D') { after(duplicate(i)); return true; }
      if (e.key === 'F2') { after(settings(i)); return true; }
      return false;
    },
    buttons: [
      { label: 'Go to section', run: (i) => goTo(i) },
      { label: 'Add section', run: (i) => add(i) },
      { label: 'Duplicate', run: (i) => duplicate(i) },
      { label: 'Move earlier', run: (i) => move(i, -1) },
      { label: 'Move later', run: (i) => move(i, 1) },
      { label: 'Section settings...', run: (i) => settings(i) },
      { label: 'Delete', run: (i) => remove(i) },
    ],
    ...undoSpec(pw),
  };
  let listIndex = null;
  const currentIndex = () => (listIndex === null ? spec.current() : listIndex);
  // (Alt+A anywhere in the window adds after the section the list is on)
  for (const key of ['onEnter', 'onDelete', 'onMoveUp', 'onMoveDown']) { const inner = spec[key]; spec[key] = (i) => { listIndex = i; return inner(i); }; }
  for (const b of spec.buttons) { const inner = b.run; b.run = (i) => { listIndex = i; return inner(i); }; }
  return listWindow(spec);
}

// ---- Add note and Edit note (ui/dialogs.py, NoteDialog) ---------------------------------------------------------
// A beat as it is typed: 1, 2.5, 3,75.
function typedBeat(text) {
  const t = String(text).trim().replace(',', '.');
  return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : null;
}
const NOT_OTHER = 'Length is not Other, in ticks';
// existing: the note to edit, or null for a new one, which starts at atTick (the playhead when null; at the end of
// the song, the last bar), a quarter note long, on C 3, at the musical keyboard's velocity. apply(note) makes the
// change when OK is pressed, while the window is still open: it returns what it made, or throws a Refusal, which is
// shown over this window with everything typed still in it. Resolves with what apply returned, or null.
function noteWindow(pw, existing, { title, atTick = null, apply }) {
  const song = pw.song, a = pw.app.announcer;
  const note = existing || [Math.round(atTick === null ? pw.addingTick() : atTick), S.PPQ, 60, pw.keyboard.typing.velocity];
  const at = S.positionAt(song, note[0]);
  const beatShown = S.formatNumber(at.beat);
  const lengths = NE.NOTE_LENGTHS, other = lengths.length;
  return openDialog(title, (body, done) => {
    const bar = field(body, 'Bar', numberBox(1, 9999, at.bar));
    const beat = field(body, 'Beat (decimals allowed, such as 2.5)', textBox(beatShown));
    const pitch = field(body, 'Note (such as C3, F sharp 2 or B flat 4)', textBox(spokenNoteName(note[2], NE.flatsAt(song, note[0]))));
    const velocity = field(body, 'Velocity (1 to 127)', numberBox(1, 127, note[3]));
    const known = lengths.findIndex(([ticks]) => ticks === note[1]);
    const length = field(body, 'Length', select([...lengths.map(([, name], k) => [k, name]), [other, 'Other, in ticks']], known >= 0 ? known : other));
    const ticks = field(body, 'Length in ticks (960 = quarter note)', numberBox(1, S.PPQ * 64, note[1]));
    // the ticks count only with "Other, in ticks": unavailable otherwise, so what is typed there is never ignored
    // without a word
    const onLength = () => {
      const k = Number(length.value);
      if (k < other) ticks.setValue(lengths[k][0]);
      setUnavailable(ticks, k < other ? NOT_OTHER : '');
    };
    blockWhenUnavailable(ticks, (text) => a.say(text, 'reply'));
    length.addEventListener('change', onLength);
    onLength();
    let applied = false;
    const ok = async () => {
      if (applied) return; // made already: the window is about to close
      [bar, beat, pitch, velocity, ticks].forEach(clearInvalid);
      const b = wholeNumberIn(bar, 'Bar', 1, 9999); if (b === null) return;
      const bt = typedBeat(beat.value);
      if (bt === null) { markInvalid(beat, 'Type the beat as a number, such as 1, 2.5 or 3.75'); return; }
      const beats = S.timeSigAt(song, b).num;
      if (!(bt >= 1 && bt < beats + 1)) { markInvalid(beat, `Bar ${b} has ${beats} beats, so the beat must be from 1 to ${beats}`); return; }
      let p; try { p = parseNoteName(pitch.value); } catch (e) { markInvalid(pitch, e.message); return; }
      const k = Number(length.value);
      let l = k < other ? lengths[k][0] : wholeNumberIn(ticks, 'Length in ticks (960 = quarter note)', 1, S.PPQ * 64); if (l === null) return;
      const v = wholeNumberIn(velocity, 'Velocity (1 to 127)', 1, 127); if (v === null) return;
      // (a note whose bar and beat were left as shown keeps its exact place: the beat is shown to three decimals)
      const tick = existing && b === at.bar && beat.value.trim() === beatShown ? note[0] : S.positionToTick(song, b, bt);
      let made;
      try { made = apply([tick, l, p, v]); } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        await showMessage(e.message); // (shown over this window, which stays open with everything typed still in it)
        return;
      }
      applied = true;
      done(made);
    };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.repeat && e.target.tagName !== 'BUTTON') { e.preventDefault(); ok(); } });
    pitch.select(); return pitch;
  });
}

// ---- Event list (ui/dialogs.py, EventListDialog) -------------------------------------------------------------------
// Every note on a track, or in one region of it, one per line. span: [start tick, end tick] to list only the notes
// of one region, and spanName that region's name. Space selects the note the list is on; the selected notes end
// with ", selected" and are kept as places on the whole track, as on Windows. Every key of the list is a button
// too. What a command says comes after the screen reader has read the line the list is on.
const NO_NOTES = 'there are no notes yet; press Alt+A to add one';
export function eventList(pw, trackId, span = null, spanName = '') {
  const app = pw.app, a = app.announcer;
  const ctx = pw.editCtx();
  const song = () => pw.song;
  const track = () => song().tracks.find((t) => t.id === trackId) || null;
  const trackName = track().name;
  let marked = new Set(); // the selected notes, by their place on the whole track
  let playOnMove = null; // the check box "Play each note when selected"
  let waiting = null;
  // words that follow what the screen reader reads by itself; newer words replace words still waiting
  const sayAfter = (text) => { if (waiting) clearTimeout(waiting); waiting = text ? setTimeout(() => { waiting = null; a.say(text, 'news'); }, 150) : null; };
  const plural = (n) => `${n} note${n === 1 ? '' : 's'}`;
  // For each line of the list, the note's place on the whole track.
  const realIndices = () => {
    const t = track(), found = [];
    if (t) t.notes.forEach((n, i) => { if (!span || (n[0] >= span[0] && n[0] < span[1])) found.push(i); });
    return found;
  };
  const toReal = (positions) => { const mapping = realIndices(); return positions.filter((p) => p >= 0 && p < mapping.length).map((p) => mapping[p]); };
  const toPositions = (real) => { const where = new Map(realIndices().map((r, p) => [r, p])); return real.filter((r) => where.has(r)).map((r) => where.get(r)); };
  const sorted = (places) => [...places].sort((x, y) => x - y);
  // The lines of the selected notes (Space), or the note the list is on when none is selected.
  const selected = (here) => {
    const count = realIndices().length;
    if (!count) return [];
    if (marked.size) return toPositions(sorted(marked));
    return here >= 0 && here < count ? [here] : [];
  };
  // The selected notes themselves. They are kept as places on the track, and adding a note or giving one a new time
  // sorts the notes again, which moves those places: after such a change the selection is found again from the
  // notes themselves.
  const markedNotes = () => { const notes = track().notes; return sorted(marked).filter((k) => k >= 0 && k < notes.length).map((k) => notes[k]); };
  const markNotes = (chosen) => { const wanted = new Set(chosen); marked = new Set(); track().notes.forEach((n, k) => { if (wanted.has(n)) marked.add(k); }); };
  const lines = () => {
    const t = track();
    if (!t) return [];
    const mapping = realIndices(), there = new Set(mapping);
    for (const place of [...marked]) if (!there.has(place)) marked.delete(place);
    const timing = new S.Timing(song());
    return mapping.map((real) => NE.describeNote(song(), t.notes[real], t, timing) + (marked.has(real) ? ', selected' : ''));
  };
  const none = () => (realIndices().length ? '' : NO_NOTES);
  // One short note on the track's own sound, as long as the note itself (0.15 to 1 second).
  const audition = (note) => {
    const index = song().tracks.indexOf(track());
    if (index < 0 || !app.engine.running) return;
    const seconds = Math.min(1.0, Math.max(0.15, S.tickToSeconds(song(), note[0] + note[1]) - S.tickToSeconds(song(), note[0])));
    app.transport.audition(index, note[2], note[3], seconds);
  };
  // A refusal is shown in a message window over the list, and the list stays as it was.
  const guard = async (action) => {
    try { return await action(); } catch (e) {
      if (e instanceof Refusal) { await showMessage(e.message); return undefined; }
      throw e;
    }
  };
  // Where a command leaves the list: from a key in the list, on that line; from a button, the focus stays on the
  // button, so it can be pressed again.
  const leave = (index, inList) => (inList ? index : { index, keep: true });

  const toggleMark = (i, inList) => {
    const [real] = toReal([i]);
    if (real === undefined) return undefined;
    const now = !marked.has(real);
    if (now) marked.add(real); else marked.delete(real);
    // Space in the list: the list reads the note again with or without ", selected", so only the count is added,
    // after it; from the Select button the list is not read
    sayAfter(inList ? `${plural(marked.size)} selected` : `${now ? 'Selected' : 'Unselected'}. ${plural(marked.size)} selected`);
    return leave(i, inList);
  };
  const markAll = (i, inList) => {
    marked = new Set(realIndices());
    sayAfter(`${plural(marked.size)} selected`);
    return leave(i, inList);
  };
  const playSelected = (i, inList) => {
    if (!app.engine.running) { app.soundPaused(); return leave(i, inList); }
    const t = track(), mapping = realIndices();
    for (const p of selected(i).slice(0, 12)) audition(t.notes[mapping[p]]);
    return leave(i, inList);
  };
  const transpose = (i, semitones, inList) => guard(() => {
    const chosen = selected(i);
    if (!chosen.length) return undefined;
    const real = toReal(chosen), notes = track().notes;
    // (asked first, so a refusal leaves no trace: nothing changes when a note would leave the playable range)
    const fits = real.every((k) => notes[k][2] + semitones >= 0 && notes[k][2] + semitones <= 127);
    const [places, refused] = fits ? pw._regionEdit('transpose', (finish) => NE.transposeNotes(ctx, track(), real, semitones, finish)) : [real, NE.OUTSIDE_RANGE];
    if (fits) pw.refreshTracks();
    if (marked.size) marked = new Set(places);
    const moved = toPositions(places);
    if (refused) sayAfter(refused);
    else if (moved.length === 1) {
      const t = track(), note = t.notes[places[0]];
      // in the list, the screen reader reads the note's new line itself
      if (!inList) sayAfter(NE.describeNote(song(), note, t));
      audition(note);
    } else if (moved.length > 1) sayAfter(`${moved.length} notes ${semitones > 0 ? 'up' : 'down'} ${Math.abs(semitones) === 12 ? 'an octave' : 'a semitone'}`); // several notes: said in words, since from a button the list is not read
    return leave(moved.length ? moved[0] : i, inList);
  });
  const add = (i) => guard(async () => {
    const chosen = markedNotes();
    const made = await noteWindow(pw, null, { title: 'Add note', atTick: span ? span[0] : null,
      apply: (note) => pw._regionEdit('add note', (finish) => NE.addNote(ctx, track(), note, finish)) });
    if (!made) return i;
    const [index, words] = made;
    pw.refreshTracks();
    markNotes(chosen);
    if (words) a.say(words, 'list'); // (the song's new length, where a loop now plays to)
    const [line] = toPositions([index]); // (a note put outside this region is not in its list)
    return line ?? i;
  });
  const edit = (i) => guard(async () => {
    const [index] = toReal([i]); // Enter edits the note the list is on
    if (index === undefined) return undefined;
    const target = track().notes[index];
    const others = markedNotes().filter((n) => n !== target), wasMarked = marked.has(index);
    const made = await noteWindow(pw, target, { title: 'Edit note',
      apply: (note) => pw._regionEdit('edit note', (finish) => NE.updateNote(ctx, track(), index, note, finish)) });
    if (!made) return i;
    const [newIndex, words] = made;
    pw.refreshTracks();
    markNotes(others);
    if (wasMarked) marked.add(newIndex); // the edited note stays selected, at its new place
    if (words) a.say(words, 'list');
    const [line] = toPositions([newIndex]);
    return line ?? i;
  });
  // Delete asks first (the web edition's rule for every list).
  const remove = (i) => guard(async () => {
    const chosen = selected(i);
    if (!chosen.length) return undefined;
    const t = track(), real = toReal(chosen);
    const question = real.length > 1 ? `Delete ${real.length} notes? You can undo this with Control+Z.` : `Delete the note ${NE.describeNote(song(), t.notes[real[0]], t)}? You can undo this with Control+Z.`;
    if (await askYesNo(question) !== 'yes') return i;
    const words = pw._regionEdit(`delete ${plural(real.length)}`, (finish) => NE.deleteNotes(ctx, track(), real, finish));
    pw.refreshTracks();
    marked.clear();
    a.say(words, 'list');
    return chosen[0];
  });
  const quantizeNotes = (i) => guard(async () => {
    const values = await quantizeDialog(pw, [['notes', 'Selected notes'], ['track', 'Whole track'], ['all', 'All tracks']]);
    if (!values || !track()) return i;
    const chosen = selected(i);
    let indices = null;
    if (values.what === 'notes') {
      if (!chosen.length) throw new Refusal('Select the notes to quantize first.');
      indices = toReal(chosen);
    }
    const tracks = values.what === 'all' ? song().tracks : [track()];
    const [, words] = pw._regionEdit('quantize', (finish) => NE.quantize(ctx, tracks, values.grid, values.strength, values.lengths, indices, finish));
    pw.refreshTracks();
    marked.clear(); // the notes moved (their places on the track changed)
    a.say(words, 'list');
    return chosen.length ? chosen[0] : i;
  });
  // Control+Z and Control+Y work here. The selected notes are kept as places on the track, so when the undo changed
  // the notes those places may hold other notes: the selection is cleared then.
  const undo = (id) => async () => {
    const before = track() ? JSON.stringify(track().notes) : null;
    await pw.cmd(id, 'list');
    if (!track()) { a.say(TRACK_GONE, 'window'); return undefined; }
    if (JSON.stringify(track().notes) !== before) marked.clear();
    return undefined;
  };
  const control = (e) => (e.ctrlKey || e.metaKey) && !e.altKey;
  return listWindow({
    title: span ? `Event list: ${trackName}, ${spanName}` : `Event list: ${trackName}`,
    label: span ? `Notes in ${spanName}` : `Notes on ${trackName}`,
    empty: 'No notes yet. Press Alt+A to add one, or record with the musical keyboard.',
    hint: 'Keys (each has a button too): Space selects or unselects the note you are on, Control+A selects every note. Delete, Control plus Up or Down arrow (a semitone; add Shift for an octave), Quantize and P (play) work on the selected notes, or on the note you are on when none is selected. Enter edits the note you are on, and Alt+A adds one.',
    inPlace: true,
    items: lines,
    say: (text) => a.say(text, 'pressed'),
    stillOpen: () => !!track(),
    afterList: (body) => { playOnMove = checkBox(body, 'Play each note when selected', true); },
    onMove: (i) => { if (!playOnMove.checked) return; const [real] = toReal([i]); if (real !== undefined) audition(track().notes[real]); },
    onEnter: edit, onAdd: add, onDelete: remove,
    onSpace: (i) => toggleMark(i, true),
    onListKey: (e, i, after) => {
      // each key with exactly the modifiers it is listed with
      const k = (e.key || '').toUpperCase();
      if (k === 'P' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) { if (!e.repeat) after(playSelected(i, true)); return true; }
      if (!control(e)) return false;
      if (k === 'A' && !e.shiftKey) { if (!e.repeat) after(markAll(i, true)); return true; }
      if (e.key === 'ArrowUp') { after(transpose(i, e.shiftKey ? 12 : 1, true)); return true; }
      if (e.key === 'ArrowDown') { after(transpose(i, e.shiftKey ? -12 : -1, true)); return true; }
      return false;
    },
    buttons: [
      { label: 'Select or unselect', key: 'Space', run: (i) => toggleMark(i, false), unavailable: none },
      { label: 'Select all', key: 'Control+A', run: (i) => markAll(i, false), unavailable: none },
      { label: 'Play', key: 'P', run: (i) => playSelected(i, false), unavailable: none },
      { label: 'Up a semitone', key: 'Control+Up', run: (i) => transpose(i, 1, false), unavailable: none },
      { label: 'Down a semitone', key: 'Control+Down', run: (i) => transpose(i, -1, false), unavailable: none },
      { label: 'Up an octave', key: 'Control+Shift+Up', run: (i) => transpose(i, 12, false), unavailable: none },
      { label: 'Down an octave', key: 'Control+Shift+Down', run: (i) => transpose(i, -12, false), unavailable: none },
      { label: 'Add note...', run: add },
      { label: 'Edit...', run: edit, unavailable: none },
      { label: 'Delete', run: remove, unavailable: none },
      { label: 'Quantize...', run: quantizeNotes },
    ],
    onUndo: undo('undo'), onRedo: undo('redo'),
  });
}

// ---- Quantize (ui/dialogs.py, QuantizeDialog) ------------------------------------------------------------------------
// scopes: [[what, words], ...], the choices of the group "Quantize". The grid, the strength and the check box are
// remembered as settings. Resolves with { grid (ticks), gridName, strength (1.0 snaps fully), lengths, what }, or
// null.
function quantizeDialog(pw, scopes) {
  const app = pw.app, s = app.settings;
  return openDialog('Quantize', (body, done, dialog) => {
    const grid = field(body, 'Grid', select(NE.GRID_NAMES.map((name) => [name, name]), NE.GRID_NAMES.includes(s.quantize_grid) ? s.quantize_grid : NE.DEFAULT_GRID));
    const strength = field(body, 'Strength in percent (100 snaps fully)', numberBox(1, 100, Number.isInteger(s.quantize_strength) && s.quantize_strength >= 1 && s.quantize_strength <= 100 ? s.quantize_strength : 100));
    const lengths = checkBox(body, 'Also snap note lengths to the grid', !!s.quantize_lengths);
    const group = document.createElement('fieldset');
    const legend = document.createElement('legend'); legend.textContent = 'Quantize'; group.appendChild(legend);
    scopes.forEach(([what, words], k) => {
      const wrap = document.createElement('div'); wrap.className = 'check';
      const radio = document.createElement('input'); radio.type = 'radio'; radio.name = `${dialog.id}-scope`; radio.value = what; radio.id = `${dialog.id}-scope-${k}`; radio.checked = k === 0;
      const label = document.createElement('label'); label.htmlFor = radio.id; label.textContent = words;
      wrap.appendChild(radio); wrap.appendChild(label); group.appendChild(wrap);
    });
    body.appendChild(group);
    const ok = () => {
      clearInvalid(strength);
      const percent = wholeNumberIn(strength, 'Strength in percent (100 snaps fully)', 1, 100); // first: a number out of range changes nothing
      if (percent === null) return;
      s.quantize_grid = grid.value; s.quantize_strength = percent; s.quantize_lengths = lengths.checked;
      app.library.saveSettings();
      done({ grid: NE.gridTicks(grid.value), gridName: grid.value, strength: percent / 100.0, lengths: lengths.checked, what: group.querySelector('input:checked').value });
    };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.repeat && e.target.tagName !== 'BUTTON') { e.preventDefault(); ok(); } });
    return grid;
  });
}
// Control+Q in the project window: the region the Regions list is on, the selected track, or all tracks. A rhythm
// player region plays its own notes, so it is not offered. Returns the words to say, or null when it was cancelled.
export async function quantizeWindow(pw) {
  const ctx = pw.editCtx();
  const trackId = pw.track.id;
  const track = () => pw.song.tracks.find((t) => t.id === trackId) || null;
  let region = null;
  if (track().kind !== 'audio') {
    let index = pw.anyRegionIndex;
    if (index < 0) index = Rg.regionAt(track(), pw.app.transport.playhead);
    if (index >= 0 && !track().note_regions[index][Rg.R.PLAYER]) region = index;
  }
  const start = region === null ? null : track().note_regions[region][Rg.R.START];
  const scopes = [...(region === null ? [] : [['region', `The region you are on: region ${region + 1}, ${RE.regionName(track(), region)}`]]), ['track', 'Selected track'], ['all', 'All tracks']];
  const values = await quantizeDialog(pw, scopes);
  if (!values || !track()) return null;
  let indices = null;
  if (values.what === 'region') {
    const r = track().note_regions.find((x) => x[Rg.R.START] === start && !x[Rg.R.PLAYER]);
    // every note in the region, and one played a little early that snaps into it
    indices = r ? NE.notesInRegion(pw.song, track().notes, r[Rg.R.START], r[Rg.R.END], values.grid) : [];
    if (!indices.length) throw new Refusal('This region has no notes to quantize');
  }
  const tracks = values.what === 'all' ? pw.song.tracks : [track()];
  const [, words] = pw._regionEdit('quantize', (finish) => NE.quantize(ctx, tracks, values.grid, values.strength, values.lengths, indices, finish));
  pw.refreshTracks();
  return words;
}

// ---- Region windows ---------------------------------------------------------------
// Region settings (ui/music_dialogs.py, RegionSettingsDialog), a region's settings in one window as Windows 0.9.15:
// its name (not for a recording, which is named by where it starts), Mute, where the whole region starts (Move),
// where it starts and ends (Trim), how many times it plays in a row (loop), and for a region of notes Transpose and
// a Quantize button; for a recording, which take plays and its gain. Single notes are still edited in the event
// list.
//
// apply({ index, start, end, loops, changes }) makes the changes when OK is pressed, while the window is still open:
// start and end are null when they were left as shown (so a recording is never trimmed by rounding), and changes is
// { name, mute, move ([bar, beat] the whole region starts at), transpose, take, gainDb }, each null (0 for
// Transpose) when left as shown. It returns { index, loops, words }, or throws a Refusal, which is shown over this
// window with everything typed still in it. The words are said then, and the window closes a moment later, so the
// Regions list reads the region's new line after them. quantize(index): Quantize for this region's notes (null for
// no button); the window stays open, and follows its own region if Quantize put a new region before it.
export function regionSettings(pw, trackId, i, apply, quantize = null) {
  const song = pw.song, T = new S.Timing(song);
  const track = () => pw.song.tracks.find((t) => t.id === trackId) || null;
  const first = track(), region = RE.regionsOf(first)[i];
  const audio = first.kind === 'audio', player = !audio && !!region[Rg.R.PLAYER];
  const muteAt = audio ? S.A.MUTE : Rg.R.MUTE;
  const [start, end] = RE.regionSpan(T, first, i);
  const loops = region[audio ? S.A.LOOPS : Rg.R.LOOPS];
  const [startBar, startBeat] = S.barAndBeat(song, start), [endBar, endBeat] = S.barAndBeat(song, end);
  const tickFrom = (bar, beat, what) => {
    const beats = S.timeSigAt(pw.song, bar).num;
    if (!(beat >= 1 && beat < beats + 1)) throw new Refusal(`${what}: bar ${bar} has ${beats} beats, so the beat must be from 1 to ${beats}`);
    return S.positionToTick(pw.song, bar, beat);
  };
  const shown = [tickFrom(startBar, startBeat, 'Starts at'), tickFrom(endBar, endBeat, 'Ends at')];
  const shownTake = audio ? region[S.A.ACTIVE] : null, shownGain = audio ? Math.round(region[S.A.GAIN]) : null;
  let index = i; // (Quantize in the window can move the region in the list)
  let made = null; // what OK made (Escape in the moment after its words keeps it, as Windows)
  return openDialog(`Region settings: ${RE.regionName(first, i)}`, (body, done) => {
    const NAME = "Region name (empty uses the track's name)", MOVE_BAR = 'Move the whole region: starts at bar', MOVE_BEAT = 'Move the whole region: starts at beat';
    const START_BAR = 'Trim: starts at bar', START_BEAT = 'Trim: starts at beat', END_BAR = 'Trim: ends at bar (where the next part begins)', END_BEAT = 'Trim: ends at beat';
    const TIMES = 'Plays this many times in a row', TRANSPOSE = 'Transpose every note, in semitones (0 leaves them; 12 is an octave up)';
    const GAIN = `Gain in dB (${RE.GAIN_MIN_DB} to ${RE.GAIN_MAX_DB}, 0 leaves it as recorded)`;
    const name = audio ? null : field(body, NAME, textBox(region[Rg.R.NAME] || ''));
    const mute = checkBox(body, 'Mute this region', !!region[muteAt]);
    // where the whole region starts (Move region): its music moves with it, its length stays
    const mb = field(body, MOVE_BAR, numberBox(1, 9999, startBar));
    const mbt = field(body, MOVE_BEAT, numberBox(1, 32.99, startBeat, { decimals: true, places: 2 }));
    const sb = field(body, START_BAR, numberBox(1, 9999, startBar));
    const sbt = field(body, START_BEAT, numberBox(1, 32.99, startBeat, { decimals: true, places: 2 }));
    const eb = field(body, END_BAR, numberBox(1, 9999, endBar));
    const ebt = field(body, END_BEAT, numberBox(1, 32.99, endBeat, { decimals: true, places: 2 }));
    const times = field(body, TIMES, numberBox(1, 999, Math.max(1, loops)));
    const until = checkBox(body, 'Loop until the next region (or the end of the song)', loops === 0);
    const sync = () => setUnavailable(times, until.checked ? 'Loop until the next region is on' : '');
    sync(); until.addEventListener('change', sync);
    let transpose = null, take = null, gain = null;
    if (!audio && !player) {
      transpose = field(body, TRANSPOSE, numberBox(-48, 48, 0));
      if (quantize) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = 'Quantize the notes...';
        body.appendChild(button);
        button.addEventListener('click', async () => {
          // Quantizing can move notes before the region's start, which can make a region of its own there: this window
          // then follows its own region to its new place in the list (Windows: the review of 17 Nov 2026)
          const mine = RE.regionsOf(track())[index] || null;
          const [mineName, mineStart] = mine ? [mine[Rg.R.NAME], mine[Rg.R.START]] : [null, null];
          await quantize(index);
          const now = RE.regionsOf(track());
          let found = now.indexOf(mine);
          if (found < 0 && mineStart !== null && now.length) { // (the song was put back: the same name nearest where it was)
            const same = now.map((r, k) => (r[Rg.R.NAME] === mineName ? k : -1)).filter((k) => k >= 0);
            found = (same.length ? same : now.map((r, k) => k)).reduce((best, k) => (Math.abs(now[k][Rg.R.START] - mineStart) < Math.abs(now[best][Rg.R.START] - mineStart) ? k : best));
          }
          if (found >= 0) index = found;
          if (document.contains(button)) button.focus();
        });
      }
    }
    if (audio) {
      take = field(body, 'Take that plays', select(region[S.A.TAKES].map((x, k) => [k, `Take ${k + 1}, ${RE.describeSeconds(x[1])}`]), region[S.A.ACTIVE]));
      setUnavailable(take, region[S.A.TAKES].length > 1 ? '' : 'this recording has one take'); blockWhenUnavailable(take, (text) => pw.app.announcer.say(text, 'pressed'));
      gain = field(body, GAIN, numberBox(RE.GAIN_MIN_DB, RE.GAIN_MAX_DB, shownGain));
    }
    const note = document.createElement('p'); note.className = 'hint';
    note.textContent = `${audio ? 'Trimming a recording changes which part of it plays; nothing is cut from the file, so you can lengthen it again.'
      : 'Notes outside the new start and end are removed (Control+Z brings them back). A rhythm player fills whatever length it has.'} Move or trim, not both at once. Single notes are edited in the event list (Enter on the region).`;
    body.appendChild(note);
    const ok = async () => {
      if (made) return; // made already: the window is about to close
      const boxes = [mb, mbt, sb, sbt, eb, ebt, times, transpose, gain].filter((x) => x);
      boxes.forEach(clearInvalid);
      // (each box is checked in the order of the window, with Windows' words; then the trim, the move, and the two
      // together, in the order Windows checks them)
      let out;
      try {
        const moveBar = wholeNumberIn(mb, MOVE_BAR, 1, 9999); if (moveBar === null) return;
        const moveBeat = numberIn(mbt, MOVE_BEAT, 1, 32.99, 2); if (moveBeat === null) return;
        const b1 = wholeNumberIn(sb, START_BAR, 1, 9999); if (b1 === null) return;
        const t1 = numberIn(sbt, START_BEAT, 1, 32.99, 2); if (t1 === null) return;
        const b2 = wholeNumberIn(eb, END_BAR, 1, 9999); if (b2 === null) return;
        const t2 = numberIn(ebt, END_BEAT, 1, 32.99, 2); if (t2 === null) return;
        let count = 0;
        if (!until.checked) { count = wholeNumberIn(times, TIMES, 1, 999); if (count === null) return; }
        let semitones = 0;
        if (transpose) { semitones = wholeNumberIn(transpose, TRANSPOSE, -48, 48); if (semitones === null) return; }
        let g = null;
        if (gain) { g = wholeNumberIn(gain, GAIN, RE.GAIN_MIN_DB, RE.GAIN_MAX_DB); if (g === null) return; }
        const from = tickFrom(b1, t1, 'Starts at');
        const to = tickFrom(b2, t2, 'Ends at');
        if (to <= from) throw new Refusal('The region must end after it starts');
        const same = from === shown[0] && to === shown[1];
        const now = RE.regionsOf(track())[index];
        const changes = { name: null, mute: null, move: null, transpose: semitones, take: null, gainDb: null };
        if (name && name.value.trim() !== String(now[Rg.R.NAME] || '').trim()) changes.name = name.value.trim();
        if (mute.checked !== !!now[muteAt]) changes.mute = mute.checked;
        if (moveBar !== startBar || moveBeat !== startBeat) { tickFrom(moveBar, moveBeat, 'Move the whole region'); changes.move = [moveBar, moveBeat]; }
        if (take && (Number(take.value) || 0) !== shownTake) changes.take = Number(take.value) || 0;
        if (gain && g !== shownGain) changes.gainDb = g;
        out = apply({ index, start: same ? null : from, end: same ? null : to, loops: count, changes });
      } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        await showMessage(e.message); // (shown over this window, which stays open with everything typed still in it)
        return;
      }
      made = out;
      if (!out.words) { done(out); return; }
      pw.app.announcer.say(out.words, 'news');
      setTimeout(() => done(out), 600);
    };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    if (name) name.select();
    return name || mute;
  }).then((result) => result || made);
}

// Go to bar (ui/dialogs.py, GoToBarDialog): it starts at the playhead's bar (at the end of the song, the last
// bar), on beat 1. A bar past the end of the song goes to the last bar, as on Windows; a beat the bar does not have
// is said beside the box. Resolves with { bar, beat }, or null.
export function goToBarBeat(pw) {
  const song = pw.song, T = new S.Timing(song);
  return openDialog('Go to bar', (body, done) => {
    const bar = field(body, 'Bar', numberBox(1, 9999, T.barAt(pw.addingTick())));
    const beat = field(body, 'Beat', numberBox(1, 32, 1));
    const ok = () => {
      [bar, beat].forEach(clearInvalid);
      const b = wholeNumberIn(bar, 'Bar', 1, 9999); if (b === null) return undefined;
      const there = Math.min(b, S.totalBars(song));
      const bt = wholeNumberIn(beat, 'Beat', 1, 32); if (bt === null) return undefined;
      const beats = S.timeSigAt(song, there).num;
      if (bt > beats) return markInvalid(beat, `Bar ${there} has ${beats} beats, so the beat must be from 1 to ${beats}`);
      done({ bar: b, beat: bt });
    };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); ok(); } });
    bar.select(); return bar;
  });
}
