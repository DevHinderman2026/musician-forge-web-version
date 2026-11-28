// The windows (areas 3, 5 and 7): each a modal dialog with Windows' controls
// in Windows' order, a level 2 heading as its name, OK and Cancel last.

import { openDialog, buttonRow, field, textBox, checkBox, select, slider, numberBox, parseNumber, markInvalid, clearInvalid, ListBox, wholeNumberIn } from './widgets.js';
import { M } from '../messages.js';
import { GM_FAMILIES, GM_PROGRAMS, DRUM_KITS, KEY_ROOTS, KEY_SCALES, scaleWord, isDrumKit } from '../song.js';
import { groupPresets, describePreset } from '../instruments.js';
import * as pp from '../players/pieces.js';
import { PACK_BANKS } from '../packs.js';

// ---- New project ----------------------------------------------------------
export function newProjectDialog(defaults) {
  return openDialog('New project', (body, done) => {
    const title = field(body, 'Song title', textBox('Untitled'));
    const tempo = field(body, 'Tempo in beats per minute', textBox(String(defaults.tempo)));
    const beats = field(body, 'Beats per bar (top number)', numberBox(1, 32, defaults.beatsPerBar));
    const unit = field(body, 'Beat unit (bottom number)', select([[2, '2 (half note)'], [4, '4 (quarter note)'], [8, '8 (eighth note)'], [16, '16 (sixteenth note)']], defaults.beatUnit));
    const root = field(body, 'Key root note', select(KEY_ROOTS.map((n, i) => [i, n]), defaults.keyRoot));
    const scale = field(body, 'Key scale', select(KEY_SCALES.map((s) => [s, scaleWord(s)]), defaults.keyScale));
    const remember = checkBox(body, 'Use these settings for every new project', false);
    const ok = () => {
      clearInvalid(tempo); clearInvalid(beats);
      const bpm = parseNumber(tempo.value);
      if (bpm === null) return markInvalid(tempo, M.tempoNotNumber);
      if (bpm < 20 || bpm > 400) return markInvalid(tempo, M.tempoRange);
      const b = wholeNumberIn(beats, 'Beats per bar (top number)', 1, 32);
      if (b === null) return undefined;
      done({ title: title.value.trim() || 'Untitled', tempo: bpm, beatsPerBar: b, beatUnit: Number(unit.value), keyRoot: Number(root.value), keyScale: scale.value, remember: remember.checked });
    };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); ok(); } });
    title.select();
    return title;
  });
}

// ---- New track ----------------------------------------------------------
export function newTrackDialog() {
  return openDialog('New track', (body, done) => {
    const list = document.createElement('div');
    list.id = 'new-track-kind';
    const lb = new ListBox(list, { onActivate: (i) => { done(KINDS[i]); } });
    field(body, 'Kind of track', list);
    lb.setItems([
      'Instrument: play or write notes with an instrument sound',
      'Audio: an empty audio track, for recording sound or adding audio files',
      'Import file: an audio file on a new track, or a MIDI file as new tracks',
      'Rhythm player: a player and its style, on a new track',
    ]);
    buttonRow(body, [{ label: 'Choose', run: () => done(KINDS[lb.index]), primary: true }, { label: 'Cancel', run: () => done(null) }]);
    const p = document.createElement('p'); p.textContent = 'Enter chooses the selected kind. Escape adds nothing.'; body.appendChild(p);
    return list;
  });
}
const KINDS = ['instrument', 'audio', 'import', 'player'];

// ---- Choose instrument ----------------------------------------------------
// Returns { bank, program, name } or null. `presets` are the instruments the
// engine has, `preview(instrument)` plays a short note as the arrows reach an
// instrument.
export function chooseInstrumentDialog(current, preview, presets) {
  return openDialog('Choose instrument', (body, done) => {
    let groups = groupPresets(presets || []);
    if (!groups.length) groups = [...GM_FAMILIES.map((f, i) => [f, GM_PROGRAMS.slice(i * 8, i * 8 + 8).map((n, k) => ({ bank: 0, program: i * 8 + k, name: n }))]), ['Drum Kits', DRUM_KITS.map((k) => ({ bank: 128, program: k.program, name: k.name }))]];
    const famList = document.createElement('div'); famList.id = 'instrument-family';
    const insList = document.createElement('div'); insList.id = 'instrument-list';
    let instruments = [];
    const insLb = new ListBox(insList, { typeAhead: true, onActivate: () => finish() });
    const fill = (fam, keepIndex) => {
      // (the list names a variation in another bank with its bank number; the track gets the instrument's own name, as
      // on Windows: instruments.describe_preset in the list, the preset's name on the track)
      instruments = groups[fam][1].map((p) => ({ bank: p.bank, program: p.program, name: p.name }));
      insLb.setItems(groups[fam][1].map((p) => describePreset(p)), keepIndex ?? 0);
    };
    const famLb = new ListBox(famList, { typeAhead: true });
    famLb.onChange = (i) => { fill(i); }; // (as on Windows: an instrument plays when the instrument list moves to it, not when the family changes)
    insLb.onChange = (i) => { if (play.checked) preview(instruments[i]); };
    field(body, 'Instrument family', famList);
    field(body, 'Instrument (plays when selected)', insList);
    const play = checkBox(body, 'Play each instrument when selected', true);
    famLb.setItems(groups.map((g) => g[0]));
    let curFam = 0, curIns = 0;
    if (current) {
      // (a guitar pack's instrument while the packs are not both added is not in the list: the list starts on the
      // General MIDI Distortion Guitar, the nearest instrument there is)
      const listed = groups.some((g) => g[1].some((p) => p.bank === current.bank && p.program === current.program));
      const want = !listed && PACK_BANKS.includes(current.bank) ? { bank: 0, program: 30 } : current;
      groups.forEach((g, gi) => g[1].forEach((p, pi) => { if (p.bank === want.bank && p.program === want.program) { curFam = gi; curIns = pi; } }));
    }
    famLb.select(curFam, false);
    fill(curFam, curIns);
    const finish = () => done(instruments[insLb.index]);
    buttonRow(body, [{ label: 'OK', run: finish, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    return insList;
  });
}

// ---- Track settings -------------------------------------------------------
// hasDrummer: the track has a drummer region, so the kit's own mix is shown: one slider for each kit piece.
export function trackSettingsDialog(track, chooseInstrument, hasDrummer = false) {
  return openDialog(`Track settings: ${track.name}`, (body, done) => {
    const name = field(body, 'Track name', textBox(track.name));
    let instrument = track.instrument;
    let stereo, monitor;
    if (track.kind === 'audio') {
      stereo = checkBox(body, 'Record in stereo (two channels; off records one channel)', track.stereo);
      monitor = checkBox(body, 'Hear the microphone while recording (use headphones, or the speakers will feed back)', track.monitor);
      const note = document.createElement('p'); note.className = 'hint';
      note.textContent = 'Hearing yourself through the browser has more delay than on Windows. Headphones and the Shortest sound delay help.';
      body.appendChild(note);
    } else {
      const b = document.createElement('button'); b.type = 'button';
      b.textContent = `Instrument: ${instrument.name}`;
      b.addEventListener('click', async () => { const r = await chooseInstrument(instrument); if (r) { instrument = r; b.textContent = `Instrument: ${r.name}`; } });
      body.appendChild(b);
    }
    // (Volume, Pan, Mute and Solo are in the track row after the Tracks list, not here, as Windows 0.9.15: one place
    // each)
    // Kit piece loudness: the drummer's own mix on this track, one slider for each kit piece. It is how loud each
    // piece plays, not how hard the drummer plays (Intensity).
    const kitLevels = {};
    if (track.kind !== 'audio' && hasDrummer) {
      const heading = document.createElement('p'); heading.textContent = "Kit piece loudness (the drummer's mix on this track)";
      body.appendChild(heading);
      const levels = pp.cleanKitLevels(track.kit_levels);
      for (const piece of pp.DRUM_PIECES) kitLevels[piece.key] = field(body, pp.kitLevelLabel(piece), slider(0, 100, levels[piece.key] ?? pp.LEVEL_DEFAULT, (v) => `${v} percent`));
    }
    const ok = () => {
      clearInvalid(name);
      if (!name.value.trim()) return markInvalid(name, M.aTrackNeedsAName);
      const values = { name: name.value.trim(), instrument, stereo: stereo?.checked ?? track.stereo, monitor: monitor?.checked ?? track.monitor };
      // (only the pieces not at 50 are kept, as a project file keeps them)
      if (Object.keys(kitLevels).length) {
        values.kit_levels = pp.cleanKitLevels(Object.fromEntries(Object.entries(kitLevels).map(([key, el]) => [key, Number(el.value)])));
        // (an older project's own loudness for the open hi-hat stays while the kit's loudness is left as it was, as on
        // Windows: Session.update_track. It goes when the kit's loudness is changed here)
        const kept = pp.cleanKitLevels(track.kit_levels);
        if (pp.OLD_OPEN_HAT in kept && JSON.stringify(pp.visibleKitLevels(values.kit_levels)) === JSON.stringify(pp.visibleKitLevels(kept))) values.kit_levels[pp.OLD_OPEN_HAT] = kept[pp.OLD_OPEN_HAT];
      }
      done(values);
    };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    name.select();
    return name;
  });
}

// ---- Preferences ----------------------------------------------------------
export function preferencesDialog(s) {
  return openDialog('Preferences', (body, done) => {
    const metro = field(body, 'Metronome volume (percent)', slider(0, 100, s.metronome_volume, (v) => `${v} percent`));
    const countIn = field(body, 'Count-in before recording', select([[0, 'Off'], [1, '1 bar'], [2, '2 bars']], s.count_in));
    const master = field(body, 'Master volume (percent)', slider(0, 150, s.master_volume, (v) => `${v} percent`));
    const notes = checkBox(body, 'Speak note names while playing the musical keyboard', s.speak_note_names);
    const play = checkBox(body, 'Announce when playback starts', s.announce_play);
    const rec = checkBox(body, 'Announce when recording starts', s.announce_record);
    const recd = checkBox(body, 'Announce how many notes were recorded', s.announce_recorded);
    const send = field(body, 'Send messages to the screen reader', select([['auto', 'Automatically (recommended)'], ['live', 'By live regions (try this if messages are not spoken)']], s.send_messages));
    const colour = field(body, 'Colour scheme', select([['system', 'Follow the computer'], ['light', 'Light'], ['dark', 'Dark']], s.colour_scheme));
    const ok = () => done({
      metronome_volume: Number(metro.value), count_in: Number(countIn.value), master_volume: Number(master.value),
      speak_note_names: notes.checked, announce_play: play.checked, announce_record: rec.checked, announce_recorded: recd.checked,
      send_messages: send.value, colour_scheme: colour.value,
    });
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    return metro;
  });
}

// ---- Save project as, Song title, Go to bar -------------------------------
export function nameDialog(title, label, value, emptyMessage) {
  return openDialog(title, (body, done) => {
    const box = field(body, label, textBox(value));
    const ok = () => { clearInvalid(box); if (emptyMessage && !box.value.trim()) return markInvalid(box, emptyMessage); done(box.value.trim()); };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
    box.select();
    return box;
  });
}

// ---- Open project (from the project window) -------------------------------
export function openProjectDialog(entries, openFile) {
  return openDialog('Open project', (body, done) => {
    const p = document.createElement('p'); p.textContent = 'Your projects, last opened first'; body.appendChild(p);
    const list = document.createElement('div'); list.id = 'open-project-list';
    const lb = new ListBox(list, { typeAhead: true, emptyText: M.noOtherProjects, onActivate: (i) => { if (entries.length) done(entries[i].id); } });
    body.appendChild(list);
    list.setAttribute('aria-label', 'Your projects');
    lb.setItems(entries.map((e) => e.text));
    const [open, fromFile] = buttonRow(body, [
      { label: 'Open', run: () => { if (entries.length) done(entries[lb.index].id); }, primary: true },
      { label: 'Open a project file from this computer', run: () => { done(null); openFile(); } },
      { label: 'Cancel', run: () => done(null) },
    ]);
    return entries.length ? list : fromFile;
  });
}

// ---- Text viewer: help, quick start, credits, about -----------------------
// Real headings, paragraphs and lists, read in browse mode, followed by OK.
// ---- Downloading the instrument sounds (first use) ------------------------
export function downloadGuideDialog(sizeText) {
  return openDialog('Set up the instrument sounds', (body, done) => {
    const p1 = document.createElement('p');
    p1.textContent = `The instrument sounds are not on this site. Musician Forge Web Edition can download them now, once, from the internet (${sizeText}) and keep them in this browser so they load from your computer on every later visit. Nothing is installed on the computer, and clearing this site's data in the browser removes them again.`;
    const p2 = document.createElement('p');
    p2.textContent = 'Choose Download now to start. Choose Not now to try the workstation with a plain placeholder sound; you can download the real sounds later from the Options menu.';
    body.appendChild(p1); body.appendChild(p2);
    const [dl] = buttonRow(body, [{ label: 'Download now', run: () => done(true), primary: true }, { label: 'Not now', run: () => done(false) }]);
    return dl;
  });
}

// A progress window: a heading, a progress bar named by the line under it,
// and a Cancel button that has focus when `onCancel` is given.
export function progressDialog(title, line, onCancel) {
  let setPct = () => {};
  let setLine = () => {};
  let close = () => {};
  const p = openDialog(title, (body, done) => {
    const bar = document.createElement('div');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); bar.setAttribute('aria-valuenow', '0'); bar.setAttribute('aria-valuetext', '0 percent');
    bar.className = 'progress';
    const fill = document.createElement('div'); fill.className = 'progress-fill'; bar.appendChild(fill);
    const label = document.createElement('p'); label.id = 'progress-label'; label.textContent = line;
    bar.setAttribute('aria-labelledby', label.id);
    body.appendChild(label); body.appendChild(bar);
    setPct = (pct) => { bar.setAttribute('aria-valuenow', String(pct)); bar.setAttribute('aria-valuetext', `${pct} percent`); fill.style.width = `${pct}%`; };
    setLine = (text) => { label.textContent = text; };
    close = () => done(true);
    if (onCancel) { const [c] = buttonRow(body, [{ label: 'Cancel', run: () => { onCancel(); done(false); } }]); return c; }
    return bar;
  }, { mustAnswer: !onCancel });
  if (onCancel) p.then((result) => { if (result === null) onCancel(); }); // Escape is the Cancel button
  return { promise: p, setPct: (v) => setPct(v), setLine: (t) => setLine(t), close: () => close() };
}
