// Export audio (areas 1 and 7): the Export audio window with Windows' controls
// and words, and the export itself, made by the export worker.

import { openDialog, buttonRow, field, select, slider, checkBox, textBox, ListBox, setUnavailable, showMessage, markInvalid } from '../ui/widgets.js';
import { progressDialog } from '../ui/dialogs.js';
import { buildPlan, soundingNotes } from '../engine/plan.js';
import { Timing, audibleTracks, sectionAt, songEndTick } from '../song.js';
import { contentEndTick, normalize } from '../regions.js';
import { Library } from '../library.js';
import { wavSizeBytes } from '../wav.js';
import { m4aSizeBytes } from './mp4.js';
import * as C from './check.js';
import { dirAt } from '../storage.js';

const FORMAT_NAMES = [['wav', 'WAV (full quality)'], ['m4a', 'M4A (smaller, for sharing and for Apple devices)']];
const WHAT_NAMES = [['song', 'The whole song, mixed into one file'], ['every', 'Every track you can hear, each as its own WAV file'], ['chosen', 'Only the tracks you choose, each as its own WAV file']];
const ANALYSIS_RATE = 24000; // finding the loud tracks: half the usual rate, about twice as fast
const TMP = ['exports'];

export function hasContent(song) {
  return song.tracks.some((t) => (t.kind === 'audio' ? t.regions.length : t.notes.length || t.note_regions.some((r) => r[4])));
}

// Can this browser make AAC sound (M4A files)? Chrome and Edge can where the
// computer has an AAC encoder; Firefox cannot.
export async function canEncodeAac() {
  try {
    if (typeof AudioEncoder === 'undefined') return false;
    const r = await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 });
    return !!(r && r.supported);
  } catch (e) { return false; }
}

function exportSeconds(song, tail) {
  const timing = new Timing(song);
  return timing.tickToSeconds(Math.max(contentEndTick(song, timing), songEndTick(song))) + (tail ? 2 : 0);
}

function exportDialog(app, song, m4a, withContent) {
  const saved = app.settings.export || {};
  return openDialog('Export audio', (body, done) => {
    let format;
    if (m4a) format = field(body, 'Format', select(FORMAT_NAMES, saved.format === 'm4a' ? 'm4a' : 'wav'));
    else {
      const line = textBox('Format: WAV. This browser cannot make M4A files. Chrome or Edge on a Windows computer or a Mac can.');
      line.readOnly = true; field(body, 'Format', line);
    }
    const rate = field(body, 'Sample rate', select([[44100, '44.1 kHz'], [48000, '48 kHz']], saved.sample_rate === 44100 ? 44100 : 48000));
    const bits = field(body, 'Bit depth (WAV only)', select([[16, '16-bit'], [24, '24-bit']], saved.bits === 16 ? 16 : 24));
    const tail = checkBox(body, 'Let the sound ring out after the end (it stops once the sound has faded, up to 10 seconds)', saved.tail !== false);
    const fade = checkBox(body, 'Fade out at the end of the song', !!saved.fade);
    const [low, high] = C.FADE_SECONDS_RANGE;
    const fadeSeconds = Number.isInteger(saved.fade_seconds) && saved.fade_seconds >= low && saved.fade_seconds <= high ? saved.fade_seconds : C.FADE_SECONDS_DEFAULT;
    const fadeLength = field(body, `Fade-out length in seconds (${low} to ${high})`, slider(low, high, fadeSeconds, (v) => `${v} seconds`));
    const what = field(body, 'What to export (tracks on their own need WAV)', select(WHAT_NAMES, 'song'));
    const trackIds = withContent.map((t) => t.id);
    const chosen = new Set();
    const listEl = document.createElement('div');
    const say = (text) => app.announcer.say(text, 'pressed');
    const words = (id) => { const t = song.tracks.find((x) => x.id === id); const p = [t.name]; if (t.kind === 'audio') p.push('audio track'); if (t.mute) p.push('muted'); if (chosen.has(id)) p.push('selected'); return p.join(', '); };
    const count = () => `${chosen.size} track${chosen.size === 1 ? '' : 's'} selected`;
    const fmt = () => (format ? format.value : 'wav');
    const whatNow = () => (fmt() !== 'wav' ? 'song' : what.value);
    const choosing = () => whatNow() === 'chosen' && trackIds.length > 0;
    const toggle = (inList) => {
      if (!choosing()) return say(whatNow() === 'chosen' ? 'No track has anything to export yet' : 'Choose Only the tracks you choose in What to export first');
      const id = trackIds[list.index]; if (id === undefined) return;
      let word;
      if (chosen.has(id)) { chosen.delete(id); word = 'not selected'; } else { chosen.add(id); word = 'selected'; }
      list.setItemText(list.index, words(id)); update();
      say(inList ? count() : `${song.tracks.find((x) => x.id === id).name} ${word}. ${count()}`);
    };
    const all = () => {
      if (!choosing()) return say('Choose Only the tracks you choose in What to export first');
      trackIds.forEach((id) => chosen.add(id)); trackIds.forEach((id, i) => list.setItemText(i, words(id))); update(); say(count());
    };
    const list = new ListBox(listEl, { emptyText: 'No track has anything to export yet', onKey: (e) => {
      if (e.key === ' ' && !e.ctrlKey && !e.altKey && !e.metaKey) { if (!e.repeat) toggle(true); return true; }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) { all(); return true; }
      return false;
    } });
    field(body, 'Tracks to export (Space selects a track, Control+A selects all)', listEl);
    list.setItems(trackIds.map(words));
    const [selectButton, allButton] = buttonRow(body, [{ label: 'Select or unselect the track (Space)', run: () => toggle(false) }, { label: 'Select all tracks (Control+A)', run: all }]);
    const sizeBox = textBox(''); sizeBox.readOnly = true; field(body, 'Estimated size', sizeBox);
    const tracksToExport = () => {
      const w = whatNow();
      if (w === 'every') { const heard = new Set(audibleTracks(song).map((t) => t.id)); return trackIds.filter((id) => heard.has(id)); }
      if (w === 'chosen') return trackIds.filter((id) => chosen.has(id));
      return [];
    };
    const update = () => {
      const wav = fmt() === 'wav';
      setUnavailable(bits, wav ? '' : 'Bit depth is for WAV files'); setUnavailable(what, wav ? '' : 'Tracks on their own need WAV');
      for (const c of [listEl, selectButton, allButton]) setUnavailable(c, choosing() ? '' : 'Choose Only the tracks you choose in What to export first');
      setUnavailable(fadeLength, fade.checked ? '' : 'Check Fade out at the end of the song first');
      setUnavailable(tail, fade.checked ? 'The fade ends where the song ends, so nothing is left to ring out' : '');
      const seconds = exportSeconds(song, tail.checked && !fade.checked);
      const bytes = fmt() === 'm4a' ? m4aSizeBytes(seconds) : wavSizeBytes(Math.floor(seconds * Number(rate.value)), 2, Number(bits.value));
      const mb = bytes / 1e6;
      if (whatNow() === 'song') sizeBox.value = `Estimated file size: ${mb.toFixed(1)} megabytes`;
      else { const n = tracksToExport().length; sizeBox.value = `Estimated size: ${(mb * Math.max(1, n)).toFixed(1)} megabytes (${n === 1 ? '1 track, one WAV file' : `${n} tracks, one zip file`})`; }
    };
    for (const c of [format, rate, bits, what, tail, fade]) if (c) c.addEventListener('change', update);
    // an unavailable control keeps its value
    for (const c of [bits, what, tail, fadeLength]) c.addEventListener('keydown', (e) => { if (c.getAttribute('aria-disabled') === 'true' && !['Tab', 'Escape', 'Enter', 'F6'].includes(e.key)) { e.preventDefault(); say(c.dataset.reason); } });
    for (const c of [bits, what, tail, fadeLength]) c.addEventListener('mousedown', (e) => { if (c.getAttribute('aria-disabled') === 'true') e.preventDefault(); });
    tail.addEventListener('click', (e) => { if (tail.getAttribute('aria-disabled') === 'true') { e.preventDefault(); say(tail.dataset.reason); } });
    update();
    const ok = () => {
      const w = whatNow();
      if (w === 'chosen' && !chosen.size) return showMessage('Choose the tracks to export first: in Tracks to export, press Space on each one (or use the Select or unselect the track button).');
      if (w === 'every' && !tracksToExport().length) return showMessage('No track you can hear has anything to export.');
      const values = { format: fmt(), rate: Number(rate.value), bits: Number(bits.value), tail: tail.checked, fade: fade.checked ? Number(fadeLength.value) : 0, what: w, trackIds: tracksToExport() };
      app.settings.export = { format: values.format, sample_rate: values.rate, bits: values.bits, tail: values.tail, fade: fade.checked, fade_seconds: Number(fadeLength.value) };
      app.library.saveSettings();
      done(values);
    };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    return format || rate;
  });
}

// One job in a fresh worker; resolves with its result, or null when cancelled.
function runJob(job, onProgress, control) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    control.cancel = () => { worker.terminate(); resolve(null); };
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'ready') worker.postMessage(job);
      else if (m.type === 'progress') onProgress(m.fraction);
      else if (m.type === 'done') { worker.terminate(); resolve(m.result); }
      else if (m.type === 'failed') { worker.terminate(); reject(new Error(m.text)); }
    };
    worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || 'The export could not start')); };
  });
}

async function removeTmp(file) { try { const d = await dirAt(TMP); await d.removeEntry(file); } catch (e) { /* gone */ } }

export async function exportAudio(pw) {
  const app = pw.app, a = app.announcer;
  if (!hasContent(pw.song)) return showMessage('The song has nothing to export yet');
  if (app.transport.state !== 'stopped') await pw.cmd('stop', 'pressed');
  const song = structuredClone(pw.song);
  normalize(song);
  const timing = new Timing(song);
  const performanceFor = app.transport.performanceFor;
  const notesByTrack = new Map(song.tracks.map((t) => [t.id, soundingNotes(song, t, performanceFor, timing.endTick)]));
  const withContent = song.tracks.filter((t) => (t.kind === 'audio' ? t.regions.length : notesByTrack.get(t.id).length));
  const values = await exportDialog(app, song, await canEncodeAac(), withContent);
  if (!values) return;
  const base = Library.safeName(song.title);
  const tracks = values.what === 'song' ? [] : values.trackIds.map((id) => song.tracks.find((t) => t.id === id));
  let name, description, ext;
  if (values.what === 'song') { ext = `.${values.format}`; name = base + ext; description = values.format === 'm4a' ? 'M4A audio' : 'WAV audio'; }
  else if (tracks.length === 1) { ext = '.wav'; name = `${base} - ${Library.safeName(tracks[0].name) || 'Track'}.wav`; description = 'WAV audio'; }
  else { ext = '.zip'; name = `${base} tracks.zip`; description = 'Zip file'; }

  // In Chrome and Edge the Save window comes first, since a browser allows it only right after a key press.
  let handle = null;
  if (window.showSaveFilePicker) {
    try { handle = await window.showSaveFilePicker({ suggestedName: name, startIn: 'music', types: [{ description, accept: { [ext === '.zip' ? 'application/zip' : ext === '.m4a' ? 'audio/mp4' : 'audio/wav']: [ext] } }] }); }
    catch (e) { return; }
    name = handle.name || name;
  }

  const audio = { dir: app.recordingsPath ? app.recordingsPath() : ['unsaved', 'Recordings'] };
  const planFor = (only, rate) => {
    let s = song;
    if (only !== null) { s = { ...song, tracks: song.tracks.map((t) => ({ ...t, solo: t.id === only, mute: t.id !== only })) }; }
    // (a play of a recording on a track with pitch correction is named by its corrected sound, which the export
    // works out for itself from the take's file, at full quality)
    return buildPlan(s, { rate, channelOf: (t) => s.tracks.indexOf(t), notesByTrack, packs: app.engine.packs, takeSound: (sg, timing, track, region, k) => app.pitch.soundFor(sg, timing, track, region, k) });
  };
  const packs = [...app.engine.packs]; // (the guitar packs that are loaded: the export reads the ones the song plays)
  const tmp = `export-${Date.now().toString(36)}${ext}`;
  const control = { cancel: null };
  let cancelled = false;
  const progress = progressDialog('Exporting audio', `Rendering ${name}`, () => { cancelled = true; if (control.cancel) control.cancel(); });
  let next = 10, stage = null;
  const reached = (fraction) => {
    const percent = Math.floor(Math.min(1, Math.max(0, fraction)) * 100 + 1e-9);
    progress.setPct(Math.min(99, percent));
    let last = null;
    while (next <= Math.min(90, percent)) { last = next; next += 10; }
    if (last !== null) a.say(`${last} percent`, 'news');
  };
  const newStage = (wordsNow) => { stage = wordsNow; next = 10; a.say(wordsNow, 'news'); progress.setLine(wordsNow); progress.setPct(0); };
  let result, loud = null;
  // the safety limiter (Audio settings; on unless turned off), as Windows 0.9.15 exports
  const limiter = app.settings.safety_limiter !== false;
  try {
    if (values.what === 'song') {
      result = await runJob({ type: 'song', format: values.format, rate: values.rate, bits: values.bits, tail: values.tail, untilSilent: values.tail, fadeSeconds: values.fade, limiter, plan: planFor(null, values.rate), audio, packs, out: { dir: TMP, file: tmp } }, reached, control);
      if (result && result.clips.length) {
        newStage('Finding the loud tracks');
        const heard = audibleTracks(song).filter((t) => withContent.includes(t));
        const found = await runJob({ type: 'loud', rate: ANALYSIS_RATE, windows: result.clips, fadeSeconds: values.fade, audio, packs, plans: heard.map((t) => ({ trackId: t.id, plan: planFor(t.id, ANALYSIS_RATE) })) }, reached, control);
        if (found) loud = found.levels.map((x) => [pw.song.tracks.find((t) => t.id === x.trackId) || song.tracks.find((t) => t.id === x.trackId), x.level]);
        else result = null;
      }
    } else {
      const plans = tracks.map((t, i) => ({ trackId: t.id, name: `${String(i + 1).padStart(2, '0')} ${Library.safeName(t.name) || 'Track'}.wav`, plan: planFor(t.id, values.rate) }));
      result = await runJob({ type: 'tracks', single: tracks.length === 1, rate: values.rate, bits: values.bits, tail: values.tail, untilSilent: false, fadeSeconds: values.fade, limiter, plans, audio, packs, out: { dir: TMP, file: tmp } }, reached, control);
    }
  } catch (e) {
    progress.close(); await removeTmp(tmp);
    if (handle) { try { await handle.remove(); } catch (x) { /* an empty file may stay */ } }
    return showMessage(String(e.message || e), 'Export audio');
  }
  if (!result || cancelled) {
    progress.close(); await removeTmp(tmp);
    if (handle) { try { await handle.remove(); } catch (x) { /* an empty file may stay */ } }
    a.say('Export cancelled', 'window');
    return;
  }
  // Copy the finished file to where the user chose.
  let where = '';
  try {
    const file = await (await (await dirAt(TMP)).getFileHandle(tmp)).getFile();
    if (handle) { const w = await handle.createWritable(); await w.write(file); await w.close(); progress.close(); }
    else {
      progress.close();
      const url = URL.createObjectURL(file);
      const saved = await openDialog(app.M.copyReadyHeading, (body, done) => buttonRow(body, [{ label: 'Save the file', primary: true, run: () => { const link = document.createElement('a'); link.href = url; link.download = name; link.click(); done(true); } }, { label: 'Cancel', run: () => done(null) }])[0]);
      setTimeout(() => URL.revokeObjectURL(url), 120000);
      if (!saved) { await removeTmp(tmp); a.say('Export cancelled', 'window'); return; }
      where = ' in the Downloads folder';
    }
  } catch (e) {
    progress.close(); await removeTmp(tmp);
    return showMessage(`The file could not be saved: ${e.message || e}`, 'Export audio');
  }
  setTimeout(() => removeTmp(tmp), handle ? 0 : 120000);

  const sectionNameAt = (bar) => sectionAt(song, bar).name;
  const fadeWords = () => { const secs = exportSeconds(song, false); return values.fade && secs <= values.fade ? ` The song is ${secs.toFixed(0)} seconds long, so the fade-out covers all of it.` : ''; };
  let message;
  if (values.what === 'song') {
    message = `Exported ${name}${where}, ${C.lengthWords(result.seconds)}.` + fadeWords();
    if (result.clips.length) message += C.songWords(result.clips, pw.song, timing, sectionNameAt, loud, !!result.limited);
    else if (result.peak >= C.CLIP_LEVEL) message += C.DISTORTION_WORDS('song');
  } else {
    const length = C.lengthWords(result.seconds);
    if (tracks.length === 1) message = `Export finished. ${name}${where}: ${tracks[0].name} on its own, ${length} long.`;
    else message = `Export finished. ${name}${where}: ${result.files} WAV files, one for each track, ${length} long.`;
    message += fadeWords();
    if (result.distorted.length) message += C.tracksWords(result.distorted.map((d) => [pw.song.tracks.find((t) => t.id === d.trackId) || song.tracks.find((t) => t.id === d.trackId), d.windows]), pw.song, timing, sectionNameAt, !!result.limited);
    else if (result.peak >= C.CLIP_LEVEL) message += C.DISTORTION_WORDS(tracks.length === 1 ? 'track' : 'tracks');
  }
  await showMessage(message, 'Export finished');
  return { name, result, message };
}
