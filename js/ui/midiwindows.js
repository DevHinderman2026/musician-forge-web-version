// Importing a MIDI file (area 7): its tracks become new tracks, and its tempo changes, time
// signatures, keys and markers replace the project's own when chosen (the default for a project
// with nothing in it yet). The steps and the words are the Windows version's (session.py,
// import_midi, and ui/main_window.py), with the web edition's own limits: what does not fit is left
// out and said.

import { openDialog, buttonRow, field, checkBox, showMessage } from './widgets.js';
import { progressDialog } from './dialogs.js';
import * as S from '../song.js';
import * as Rg from '../regions.js';
import * as Midi from '../midi.js';
import { newLane } from '../automation.js';
import { countWords } from './effectwindows.js';
import { Refusal } from './refusal.js';
import { IMPORTED_GUITAR } from '../packs.js';

const MIDI_QUIET_MS = 300; // a file read sooner than this shows no progress window at all
// Said when a track would have played the distorted guitar pack and the packs are not both added: it is given the
// General MIDI Distortion Guitar, and keeps it (the web edition has no stand-in that changes by itself).
export const guitarNote = (count) => `${count === 1 ? 'the guitar track plays' : `${count} guitar tracks play`} the General MIDI Distortion Guitar, since the two guitar packs are not added`;

// A MIDI file, by its ending or, failing that, by how it starts.
export async function isMidiFile(file) {
  if (/\.(mid|midi|rmi|kar)$/i.test(file.name)) return true;
  try {
    const start = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const tag = (at) => String.fromCharCode(...start.subarray(at, at + 4));
    return tag(0) === 'MThd' || (tag(0) === 'RIFF' && tag(8) === 'RMID');
  } catch (e) { return false; }
}

// What the file holds, read in a worker; a progress window appears when it takes longer than 300 milliseconds, and
// its Cancel button (or Escape) stops the reading. Returns the contents, or null if it was cancelled; a file that
// cannot be read throws a Refusal in words.
function readWithProgress(pw, file, bytes) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../midiworker.js', import.meta.url), { type: 'module' });
    let progress = null, fraction = 0, done = false, next = 10;
    const finish = (run) => { if (done) return; done = true; clearTimeout(timer); worker.terminate(); if (progress) progress.close(); run(); };
    // how far it has got: the bar, and the percentage said every 10 percent, as for an export
    const reached = () => {
      const percent = Math.floor(Math.min(0.99, Math.max(0, fraction)) * 100 + 1e-9);
      progress.setPct(percent);
      let last = null;
      while (next <= Math.min(90, percent)) { last = next; next += 10; }
      if (last !== null) pw.app.announcer.say(`${last} percent`, 'news');
    };
    const timer = setTimeout(() => {
      if (done) return;
      progress = progressDialog('Importing MIDI file', 'Reading the MIDI file', () => finish(() => resolve(null)));
      reached();
    }, MIDI_QUIET_MS);
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.progress !== undefined) {
        fraction = m.progress;
        if (progress) reached();
      } else if (m.contents) finish(() => resolve(m.contents));
      else if (m.refused) finish(() => reject(new Refusal(`${file.name} could not be imported: ${m.refused}.`)));
      else finish(() => reject(new Error(m.error || 'The MIDI file could not be read')));
    };
    worker.onerror = (e) => finish(() => reject(new Error(e.message || 'The MIDI file could not be read')));
    worker.postMessage({ bytes }, [bytes]);
  });
}

// Import MIDI file: the whole flow, from the chosen file to the words that say what came in.
export async function importMidiFile(pw, file) {
  const app = pw.app, a = app.announcer;
  const state = app.transport.state;
  if (state === 'recording' || state === 'count-in') throw new Refusal('Stop recording before importing');
  if (file.size > Midi.MAX_FILE_BYTES) throw new Refusal(`${file.name} could not be imported: it is larger than any song file should be (${Math.floor(file.size / 1000000)} megabytes).`);
  let bytes;
  try { bytes = await file.arrayBuffer(); } catch (e) { throw new Refusal(`${file.name} could not be imported: it could not be opened (${e.message || e}).`); }
  if (!bytes.byteLength) throw new Refusal(`${file.name} could not be imported: it is empty.`);
  const contents = await readWithProgress(pw, file, bytes);
  if (contents === null) { a.say('Import cancelled', 'window'); return; }
  if (!contents.tracks.length && !contents.chords.length) throw new Refusal(`${file.name} has no notes to import.`); // (a file of chords alone brings its chord track in)
  let summary = Midi.describeMidi(contents, file.name);
  if (contents.warnings.length) summary += ` Note: ${contents.warnings.join('; ')}.`;
  const values = await midiImportDialog(summary, projectIsEmpty(pw.song));
  if (!values) return;
  // what came in (and any notes about it) is said once the window has closed and the Tracks list, filled again, has been read
  const words = await importMidi(pw, file.name, contents, values.useTimeline);
  pw.tracks.focus();
  a.say(words, 'window');
}

// Import MIDI file: what the file holds, and whether its tempo, time signatures, keys and markers replace the
// project's own (on for a project with nothing in it yet).
function midiImportDialog(summary, useTimeline) {
  return openDialog('Import MIDI file', (body, done) => {
    const text = document.createElement('textarea');
    text.readOnly = true; text.rows = 4; text.value = summary;
    field(body, 'What the file holds', text);
    const timeline = checkBox(body, "Use the file's tempo changes, time signatures, keys and markers (they replace the project's own; markers become sections)", useTimeline);
    const note = document.createElement('p'); note.className = 'hint';
    note.textContent = 'Each MIDI track with notes becomes a new track, with its own instrument; channel 10 becomes drums. Control+Z takes the whole import back.';
    body.appendChild(note);
    buttonRow(body, [{ label: 'OK', run: () => done({ useTimeline: timeline.checked }), primary: true }, { label: 'Cancel', run: () => done(null) }]);
    return text; // it opens on what the file holds, so the screen reader reads that first; Tab goes on to the check box
  });
}

// Nothing made yet: no notes, recordings or rhythm players, no chords, and no song set up beyond what a new project
// starts with (one section, and no tempo, time signature or key changes), so a MIDI file's timeline can replace it
// without losing anything.
export function projectIsEmpty(song) {
  const tl = song.timeline;
  const hasContent = song.tracks.some((t) => (t.kind === 'audio' ? t.regions.length > 0 : t.notes.length > 0 || t.note_regions.some((r) => r[Rg.R.PLAYER])));
  return !hasContent && !song.chords.length && song.sections.length === 1 && !song.sections[0][2] && tl.tempos.length === 1 && tl.time_signatures.length === 1 && tl.keys.length === 1;
}

// The instrument a Musician Forge MIDI file names exactly ([bank, program]), if it is here, or null.
function exactPreset(presets, exact) {
  if (!exact) return null;
  const found = presets.find((p) => p.bank === exact[0] && p.program === exact[1] && !p.missing);
  return found ? { bank: found.bank, program: found.program, name: found.name } : null;
}
// The instrument for a MIDI program change, falling back to the first bank's. General MIDI's Distortion Guitar
// becomes the distorted guitar pack, the real guitar Musician Forge exports as Distortion Guitar (the same rule in
// reverse), when both packs are added.
function presetNamed(presets, bank, program, drums) {
  if (!drums && bank === 0 && program === Midi.DISTORTION_GUITAR) {
    const guitar = presets.find((x) => x.bank === IMPORTED_GUITAR[0] && x.program === IMPORTED_GUITAR[1] && !x.missing);
    if (guitar) return { bank: guitar.bank, program: guitar.program, name: guitar.name };
  }
  const wanted = drums ? [[128, program], [128, 0]] : [[bank, program], [0, program]];
  for (const [b, p] of wanted) {
    const found = presets.find((x) => x.bank === b && x.program === p && !x.missing);
    if (found) return { bank: found.bank, program: found.program, name: found.name };
  }
  return drums ? { bank: 128, program: 0, name: 'Standard drum kit' } : { bank: 0, program, name: `Program ${program + 1}` };
}

// Bring a MIDI file's contents in: a track for each MIDI track (or channel) with notes, and, when useTimeline is
// on, the file's tempo changes, time signatures, keys and markers as sections. One undo step. Returns the words
// to say.
export async function importMidi(pw, fileName, contents, useTimeline) {
  const app = pw.app, tr = app.transport, presets = app.engine.presets || [];
  if (tr.state === 'recording' || tr.state === 'count-in') throw new Refusal('Stop recording before importing');
  if (!contents.tracks.length && !contents.chords.length) throw new Refusal(`${fileName} has no notes to import.`);
  const song = pw.song;
  const empty = projectIsEmpty(song);
  if (tr.state !== 'stopped') await tr.stop({ speak: false });
  const notesSaid = [...contents.warnings];
  const made = [];
  const barsBefore = S.totalBars(song);
  const loops = Rg.loopStops(song);
  let chordsTaken = false, guitars = 0;
  pw.snapshot('import MIDI file');
  try {
    if (empty && contents.tracks.length && song.tracks.length === 1 && !song.tracks[0].effects.length && !song.tracks[0].automation.length) song.tracks = []; // a new project's empty track makes way (for tracks, not chords only)
    let markers = [], moved = [];
    if (useTimeline) {
      let timeline;
      [timeline, markers, moved] = Midi.buildTimeline(contents);
      [timeline, markers] = Midi.withinMaxBars(timeline, markers);
      song.timeline = timeline;
    }
    // what lies past the longest a song can be is left out, and said: 30 minutes (to the bar line at or before it),
    // and bar 9999 as an outer guard
    let timing = new S.Timing({ timeline: song.timeline, sections: [[1, false, '']] });
    const maxTick = timing.barTick(S.LIMITS.bars + 1);
    const halfHour = S.barLineWithin(timing, S.LIMITS.minutes * 60);
    const limit = Math.min(maxTick, halfHour);
    let leftOut;
    [contents, leftOut] = Midi.cutAt(contents, limit);
    if (leftOut) {
      notesSaid.push(halfHour <= maxTick ? `Notes past ${S.LIMITS.minutes} minutes were left out (a song can be at most ${S.LIMITS.minutes} minutes long)`
        : `${countWords(leftOut, 'note')} past bar ${S.LIMITS.bars} ${leftOut === 1 ? 'was' : 'were'} left out (a song can be at most ${S.LIMITS.bars} bars long)`);
    }
    if (useTimeline) {
      markers = markers.filter(([bar]) => timing.barTick(bar) < limit);
      const endBar = timing.barAt(Math.max(0, contents.endTick - 1)) + 1;
      song.sections = Midi.sectionsFromMarkers(markers, endBar);
      notesSaid.push(...moved);
      if (contents.title && (!song.title || song.title === 'Untitled')) song.title = [...contents.title].slice(0, 80).join('');
    }
    chordsTaken = !!(contents.chords.length && (useTimeline || !song.chords.length));
    if (chordsTaken) song.chords = contents.chords.map((c) => ({ ...c })); // Musician Forge's own chord track, back as the chord track
    const room = S.LIMITS.tracks - song.tracks.length;
    if (contents.tracks.length > room) notesSaid.push(`${contents.tracks.length - room} of its tracks did not fit (a song can have up to ${S.LIMITS.tracks} tracks in the web edition)`);
    let noteRoom = S.LIMITS.notes - S.noteCount(song), notesLeft = 0;
    timing = new S.Timing(song);
    for (const item of contents.tracks.slice(0, Math.max(0, room))) {
      const notes = item.notes.slice(0, Math.max(0, noteRoom));
      notesLeft += item.notes.length - notes.length;
      if (!notes.length) continue;
      noteRoom -= notes.length;
      // The distorted guitar pack plays a track whose file names the pack exactly (one Musician Forge wrote), and
      // another program's General MIDI Distortion Guitar. (A Musician Forge file that names the General MIDI
      // Distortion Guitar exactly gets that one, with the packs or without.) While the packs are not both added it
      // gets the General MIDI Distortion Guitar, and that is said.
      const wantsPack = item.exact ? Midi.GUITAR_PACK_BANKS.includes(item.exact[0]) : (!item.drums && item.bank === 0 && item.program === Midi.DISTORTION_GUITAR);
      const instrument = exactPreset(presets, item.exact) || presetNamed(presets, item.bank, item.program, item.drums);
      if (wantsPack && !Midi.GUITAR_PACK_BANKS.includes(instrument.bank)) guitars++;
      const track = S.newTrack(song, 'instrument', instrument);
      track.name = item.name || 'MIDI track';
      track.notes = notes.map((n) => [...n]).sort((x, y) => x[0] - y[0] || x[2] - y[2]);
      if (item.volume !== null) track.volume = item.volume;
      if (item.pan !== null) track.pan = item.pan;
      for (const [target, start, points] of [['volume', item.volume, item.volumePoints], ['pan', item.pan, item.panPoints]]) {
        if (!points.length) continue;
        const lane = newLane(target);
        const first = start !== null ? start : (target === 'volume' ? 80 : 0);
        lane.points = [[0, first, false], ...points.filter(([t]) => t > 0).map(([t, v]) => [Math.trunc(t), v, false])];
        track.automation.push(lane);
      }
      song.tracks.push(track);
      const [start, end] = Rg.barSpan(timing, track.notes[0][0], Math.max(...track.notes.map((n) => n[0] + n[1])));
      Rg.claim(track, start, end);
      made.push(track);
    }
    if (notesLeft) notesSaid.push(`${notesLeft.toLocaleString('en-US')} ${notesLeft === 1 ? 'note' : 'notes'} did not fit (a song can have up to ${S.LIMITS.notes.toLocaleString('en-US')} notes)`);
    if (guitars) notesSaid.push(guitarNote(guitars));
    pw.markChanged();
  } catch (e) {
    pw.rollBack(); // (nothing of a failed import stays; a song past its limits has been put back already)
    throw e;
  }
  const now = pw.song;
  tr.setPlayhead(0);
  pw.refreshTracks(made.length ? now.tracks.indexOf(made[0]) : Math.min(pw.selected, Math.max(0, now.tracks.length - 1)));
  pw.keyboard.update();
  const noteTotal = made.reduce((n, t) => n + t.notes.length, 0);
  let words;
  if (made.length || !chordsTaken) words = `Imported ${fileName}: ${countWords(made.length, 'track')}, ${noteTotal} note${noteTotal === 1 ? '' : 's'}`;
  else words = `Imported ${fileName}: the chord track, ${countWords(contents.chords.length, 'chord')}`; // only a chord track in the file
  const grew = S.totalBars(now) > barsBefore;
  if (useTimeline) {
    const tl = now.timeline;
    words += `, ${countWords(tl.tempos.length, 'tempo')}, ${countWords(tl.time_signatures.length, 'time signature')}, ${countWords(tl.keys.length, 'key')}, ${countWords(now.sections.length, 'section')}`;
  } else if (grew) words += `; the project kept its own tempo, time signatures and keys, and ${S.sectionName(now, now.sections.length - 1)} grew to hold the notes`;
  else words += '; the project kept its own tempo, time signatures, keys and sections';
  words += '.';
  // the song got longer: how long it is now, also when it took the file's own sections
  if (grew) { const bars = S.totalBars(now); words += ` The song is now ${bars} bar${bars === 1 ? '' : 's'} long.`; }
  words = Rg.andLoops(words, Rg.loopWords(now, loops)); // (then where a loop now plays to)
  if (notesSaid.length) words += ` Note: ${notesSaid.join('; ')}.`;
  return words;
}
