// Audio tracks (areas 3, 7 and 10): recording from the microphone, importing
// sound files, the recordings in the Regions list and the commands on them,
// with Windows' rules and words (session.py, audiotracks.py).

import { openDialog, buttonRow, field, select, numberBox, textBox, parseNumber, markInvalid, clearInvalid, setUnavailable, blockWhenUnavailable, showMessage, askYesNo, wholeNumberIn } from './widgets.js';
import { listWindow } from './listwindow.js';
import * as RE from '../regionedits.js';
import { kept, Refusal } from './refusal.js';
import * as Tk from '../takes.js';
import { progressDialog } from './dialogs.js';
import * as S from '../song.js';
import { placeWords, spanWords, normalize, audioRegionRepeats, loopStops, loopWords, andLoops } from '../regions.js';
import { audioFramesKept, AUDIO_ROOM } from '../audiostore.js';
import { wavInfo } from '../wav.js';
import * as MS from '../micsetup.js';
import * as ML from '../miclevels.js';
import { rateProblem } from '../messages.js';

const A = S.A, RATE = S.AUDIO_RATE;
export const GAIN_MIN_DB = -30, GAIN_MAX_DB = 12;

function number(x) { return String(Math.round(x * 100) / 100); }
// '8.5 seconds', '1 minute 2 seconds'
export function describeSeconds(frames, rate = RATE) {
  const seconds = frames / rate;
  if (seconds < 60) { const text = (Math.round(seconds * 10) / 10).toFixed(1).replace(/\.0$/, ''); return `${text} second${text === '1' ? '' : 's'}`; }
  const total = Math.round(seconds), m = Math.floor(total / 60), s = total % 60;
  return `${m} minute${m === 1 ? '' : 's'} ${s} second${s === 1 ? '' : 's'}`;
}
export function describeGain(db) {
  if (Math.abs(db) < 0.05) return 'gain 0 dB';
  return `gain ${db > 0 ? '+' : ''}${db.toFixed(1)} dB`.replace('.0 dB', ' dB');
}
function minutesWords(frames) { const m = Math.max(0, Math.floor(frames / RATE / 60)); return `${m} minute${m === 1 ? '' : 's'}`; }
function topLayer(track) { return track.regions.reduce((n, r) => Math.max(n, r[A.LAYER]), -1) + 1; }
function sortRegions(track) { track.regions.sort((a, b) => a[A.TICK] - b[A.TICK]); }
function sectionsBetween(song, start, end) {
  const first = S.sectionAt(song, S.positionAt(song, start).bar), last = S.sectionAt(song, S.positionAt(song, Math.max(start, end - 1)).bar);
  if (first.index === last.index) return first.name;
  if (first.name === `Section ${first.index + 1}` && last.name === `Section ${last.index + 1}`) return `Sections ${first.index + 1} to ${last.index + 1}`;
  return `${first.name} to ${last.name}`;
}


// ---- The microphone ------------------------------------------------------------------
// Open the microphone for a take on this track. Says what went wrong and returns false if it cannot.
export async function prepareMicrophone(app, track) {
  const say = (text) => app.announcer.say(text, 'reply');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { say('This browser cannot record sound from a microphone.'); return false; }
  if (audioFramesKept(app.song) >= AUDIO_ROOM) { say('This song holds 30 minutes of recorded and imported audio, the most a song can hold. Delete takes you no longer need to make room.'); return false; }
  // Before asking, the page looks at the permission (area 3). Already refused: the browser's question is skipped and
  // the words are said at once. Not answered yet: the page says the browser's question is coming, just before it.
  const permission = await app.microphonePermission();
  if (permission === 'denied') { app.micState = { allowed: false, blocked: true }; say(app.M.micRefused); return false; }
  if (permission === 'prompt') app.announcer.say(app.M.micWillAsk, 'news');
  let mic;
  try { mic = await openChosenMicrophone(app); } catch (e) {
    const name = e && e.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      // refused, or the question was closed without an answer: nothing is recorded and the playhead does not move
      app.micState = { allowed: false, blocked: (await app.microphonePermission()) === 'denied' };
      say(app.M.micRefused);
    } else if (name === 'NotFoundError' || name === 'OverconstrainedError') say(app.M.micNeeded);
    else if (rateProblem(e)) say(app.M.micRate);
    else say(`The microphone could not be opened. ${(e && e.message) || ''}`.trim());
    return false;
  }
  app.engine.post({ type: 'monitor', on: !!track.monitor, channel: app.transport.channelOf(track), gain: 1 });
  app.recordingWatch = { before: audioFramesKept(app.song), frames: 0, warned: false, stopped: false };
  tellBuiltInOnce(app, mic);
  tellNoRawOnce(app, mic);
  return true;
}

// Open a microphone with what Windows decides for it (micsetup.configure_input): raw sound, always (0.9.16: every
// microphone, built in or not), and its own level (0.9.15). Before this site may use the microphone its name is not
// known; once it is open the browser says it. id: the browser's id ('' for the computer's default); level: the
// microphone level in decibels (null: the one remembered for it). Returns what micsetup.microphoneKind gives.
export async function openChosenMicrophone(app, { id = app.settings.microphone_id || '', level = null } = {}) {
  const engine = app.engine;
  let mic = await MS.microphoneKind(engine, app.settings, id);
  const label = await engine.openMic(id || null);
  if (!mic.name && label) {
    const known = { ...mic, name: MS.plainName(label) };
    known.key = MS.key(known.name); known.builtIn = MS.builtIn(known.name);
    mic = known;
  }
  app.micState = { allowed: true, label: label || '' };
  engine.setMicLevel(level === null ? (MS.savedLevel(app.settings, mic.key) || 0) : level);
  return mic;
}

// Before the first recording with a built-in microphone whose level was never set: say so, once (Windows 0.9.15,
// Session._tell_built_in_once; Russell, 16 Nov 2026: "Tell them once"), then record as normal.
function tellBuiltInOnce(app, mic) {
  const settings = app.settings;
  if (!mic || !mic.builtIn || settings.built_in_microphone_told) return;
  if (MS.savedLevel(settings, mic.key) !== null) return;
  settings.built_in_microphone_told = true;
  app.library.saveSettings();
  app.announcer.say(app.M.builtInMicrophone, 'news');
}
// Every microphone is asked for raw sound (Windows 0.9.16). When the browser leaves some of its own processing on
// for the one just opened, the take is recorded all the same and Musician Forge says so (Russell, 2 Dec 2026:
// "Record and say so"): once for each microphone each visit, after whatever is being said (Windows,
// Session._tell_no_raw_once).
function tellNoRawOnce(app, mic) {
  const words = MS.noRawWords(app.engine.micProcessing);
  if (!words) return;
  const name = (mic && mic.key) || '';
  app.noRawSaid = app.noRawSaid || new Set();
  if (app.noRawSaid.has(name)) return;
  app.noRawSaid.add(name);
  app.announcer.say(words, 'news');
}
export async function releaseMicrophone(app) {
  app.engine.post({ type: 'monitor', on: false, channel: -1, gain: 1 });
  app.recordingWatch = null;
  await app.engine.closeMic();
  app.microphoneFree(); // (a change of output that waited for the microphone happens now)
}
// Called as the take's sound arrives: says when a minute is left, and stops at the song's limit.
export function watchRecordingRoom(app, frames) {
  const w = app.recordingWatch; if (!w || w.stopped) return;
  w.frames += frames;
  const left = AUDIO_ROOM - w.before - w.frames;
  if (!w.warned && left <= 60 * RATE && left > 0) { w.warned = true; app.announcer.say('1 minute of recording time left in this song', 'news'); }
  if (left <= 0) {
    w.stopped = true;
    app.projectWindow.cmd('stop', 'pressed').then(() => app.announcer.say('Recording stopped: this song holds 30 minutes of recorded and imported audio, the most a song can hold. Delete takes you no longer need to make room.', 'news'));
  }
}

// A take from the microphone: saved as WAV files (one per loop pass) and placed on the track (session.py,
// _finish_audio_recording; the song's part is js/takes.js). Returns what the take did, for the words after
// "Stopped": { kind: 'audio', trackId, words, said: [what is said after them], region }.
export async function finishRecording(app, m, chunks) {
  const pw = app.projectWindow, take = m.take;
  await releaseMicrophone(app);
  const announce = !!app.settings.announce_recorded;
  const nothing = (words, always) => ({ kind: 'audio', trackId: m.trackId, words: '', said: always || announce ? [words] : [], region: null });
  let track = app.song.tracks.find((t) => t.id === m.trackId) || null;
  let total = 0; for (const c of chunks) total += c.left.length;
  // stopped during the count-in: nothing was kept, and nothing is wrong with the microphone
  if (track && !total && take.countIn) return nothing('Nothing was recorded', false);
  if (!track || !total) return nothing('Nothing was recorded: no sound came from the microphone. Options, Audio settings has a microphone test.', true);
  const L = new Float32Array(total), stereoIn = chunks.some((c) => c.right), Rr = stereoIn ? new Float32Array(total) : null;
  let at = 0; for (const c of chunks) { L.set(c.left, at); if (Rr) Rr.set(c.right || c.left, at); at += c.left.length; }
  let peakL = 0, peakR = 0;
  for (let i = 0; i < total; i++) { const x = Math.abs(L[i]); if (x > peakL) peakL = x; if (Rr) { const y = Math.abs(Rr[i]); if (y > peakR) peakR = y; } }
  // one channel: the left input, or the right when only that one carries sound
  const channels = track.stereo ? [L, Rr || L] : [(Rr && peakL < 1e-4 && peakR >= 1e-4) ? Rr : L];
  const peak = track.stereo ? Math.max(peakL, peakR) : (channels[0] === Rr ? peakR : peakL);
  let first = m.first === null || m.first === undefined ? m.start : m.first;
  let skip = 0;
  if (first < 0) { skip = -first; first = 0; } // heard before the start of the song: left out
  const passes = Tk.audioPasses(app.song, take, first, total - skip, m.loop);
  let pieces = passes.pieces;
  // a song holds so much recorded sound (30 minutes): what does not fit is left out
  const room = AUDIO_ROOM - audioFramesKept(app.song);
  let used = 0;
  pieces = pieces.filter((p) => { if (used + p.length + p.pad > room) { const fit = room - used - p.pad; if (fit < Tk.MIN_TAKE_SECONDS * RATE) return false; p.length = fit; } used += p.length + p.pad; return true; });
  if (!pieces.length) return nothing('Nothing was recorded', false);
  const saved = [];
  try {
    for (const p of pieces) {
      const data = channels.map((c) => { const out = new Float32Array(p.pad + p.length); out.set(c.subarray(p.from + skip, p.from + skip + p.length), p.pad); return out; });
      saved.push([p.start, await app.audio.save(data), passes.whole === null || p.pad + p.length >= passes.whole - 2]);
    }
  } catch (e) {
    // The browser's storage would not take the take's file (it is full, or the browser will not write there). It is
    // said in words, always: until Windows 0.9.16 the take was lost with only "Something went wrong".
    const full = !!e && (e.name === 'QuotaExceededError' || /quota/i.test(String(e.message || e)));
    app.log.add(`storage: a take could not be kept (${full ? 'the storage is full' : (e && e.name) || 'an error'})`);
    return nothing(full ? app.M.takeNoRoom : app.M.takeNotKept((e && e.message) || ''), true);
  }
  track = app.song.tracks.find((t) => t.id === m.trackId) || null; // (the song as it is now the files are written)
  if (!track) return nothing('Nothing was recorded', false);
  let placed;
  try { placed = Tk.placeAudioTake(pw.editCtx(), take, track, saved, passes.cut, (label, run) => pw.takeEdit(label, run)); } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    return { kind: 'audio', trackId: m.trackId, refused: e.message };
  }
  const said = [];
  // (a warning is always said: something needs attention; the words are Windows 0.9.15's, js/miclevels.js)
  const warning = ML.recordingWarning(peak, total);
  if (warning) said.push(warning);
  else if (announce) said.push(`Recorded ${pieces.length} take${pieces.length === 1 ? '' : 's'} on ${track.name}`);
  said.push(...placed.said);
  return { kind: 'audio', trackId: m.trackId, words: placed.words, said, region: placed.regions[0] || null };
}

// ---- Importing a sound file ----------------------------------------------------------
const NOT_SUPPORTED = { wma: 'WMA files', caf: 'CAF files' };
function fileSeconds(file, bytes) {
  try { const info = wavInfo(bytes); return Promise.resolve(info.frames / info.rate); } catch (e) { /* not a WAV file: ask the browser */ }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file), el = document.createElement('audio');
    const done = (v) => { URL.revokeObjectURL(url); resolve(v); };
    el.preload = 'metadata'; el.onloadedmetadata = () => done(Number.isFinite(el.duration) ? el.duration : null); el.onerror = () => done(null);
    setTimeout(() => done(null), 8000);
    el.src = url;
  });
}

// Import an audio file: onto the selected audio track, or onto a new audio track named after it.
export async function importAudioFile(pw, file, newTrack = false) {
  const app = pw.app, song = pw.song, a = app.announcer;
  app.log.keepOut(file.name); // (a file's name never goes into the activity log)
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (NOT_SUPPORTED[ext]) return showMessage(`${NOT_SUPPORTED[ext]} are not supported in Musician Forge Web Edition. It can import WAV, MP3, M4A, FLAC, Ogg, Opus, AIFF, Wave 64 and AU files.`);
  let track = newTrack ? null : pw.track;
  if (track && track.kind !== 'audio') track = null;
  if (!track && song.tracks.length >= S.LIMITS.tracks) return showMessage('A song can have up to 24 tracks, so there is no room for the audio track this file needs. Choose an audio track first.');
  let bytes;
  try { bytes = await file.arrayBuffer(); } catch (e) { return showMessage(`${file.name} could not be read.`); }
  if (!bytes.byteLength) return showMessage(`${file.name} is empty: the file holds no sound at all.`); // (audioimport.py, read)
  const room = AUDIO_ROOM - audioFramesKept(song);
  const seconds = await fileSeconds(file, bytes);
  if (seconds !== null && seconds > S.LIMITS.audioMinutes * 60) return showMessage(`${file.name} is ${minutesWords(seconds * RATE)} long. A sound file can be at most 30 minutes long.`);
  if (seconds !== null && seconds * RATE > room) return showMessage(`${file.name} is ${describeSeconds(seconds * RATE)} long, but this song has room for ${room >= 60 * RATE ? `${minutesWords(room)}` : describeSeconds(room)} more of audio (a song can hold up to 30 minutes).`);
  let cancelled = false;
  const progress = progressDialog('Importing audio', `Reading ${file.name}`, () => { cancelled = true; });
  let channels;
  try {
    const ctx = new OfflineAudioContext(2, 1, RATE);
    const decoded = await ctx.decodeAudioData(bytes);
    channels = [decoded.getChannelData(0).slice()];
    if (decoded.numberOfChannels > 1) channels.push(decoded.getChannelData(1).slice());
  } catch (e) {
    progress.close();
    return showMessage(`${file.name} could not be read as sound. Musician Forge Web Edition can import WAV, MP3, M4A, FLAC, Ogg, Opus, AIFF, Wave 64 and AU files.`);
  }
  if (cancelled) { a.say('Import cancelled', 'window'); return; }
  const frames = channels[0].length;
  if (frames > room) { progress.close(); return showMessage(`${file.name} is ${describeSeconds(frames)} long, but this song has room for ${describeSeconds(room)} more of audio (a song can hold up to 30 minutes).`); }
  if (!frames) { progress.close(); return showMessage(`${file.name} holds no sound`); }
  const stem = file.name.replace(/\.[^.]+$/, '');
  const take = await app.audio.save(channels, stem);
  progress.close();
  if (cancelled) { a.say('Import cancelled', 'window'); return; }
  const tick = app.transport.playhead;
  pw.snapshot('import audio');
  const barsBefore = S.totalBars(song);
  const loops = loopStops(song); // (loopWords: a loop the new recording now stops sooner, or one that plays on as the song grows)
  const made = !track;
  if (!track) { track = S.newTrack(song, 'audio', null); track.name = stem; const at = song.tracks.length ? pw.selected + 1 : 0; song.tracks.splice(at, 0, track); }
  const region = [tick, [take], 0, 0, topLayer(track), false, 0, 0, 1];
  track.regions.push(region); sortRegions(track);
  // (a song past its limits is put back as it was by the project window's own check)
  if (!kept(() => pw.markChanged())) return showMessage(`A song can be at most 30 minutes long, so ${file.name} cannot go at ${placeWords(pw.song, tick)}: it would end past 30 minutes.`);
  pw.refreshTracks(song.tracks.indexOf(track)); pw.refreshRegions(track.regions.indexOf(region));
  const pos = S.positionAt(song, tick);
  const longer = S.totalBars(song) > barsBefore ? ` The song is now ${S.totalBars(song)} bar${S.totalBars(song) === 1 ? '' : 's'} long.` : '';
  // (then where each loop it made stop somewhere else now plays to, as Windows says it: session.py, import_audio)
  a.say(andLoops(`Imported ${file.name} on ${made ? 'the new track ' : ''}${track.name}, ${describeSeconds(frames)}, at Bar ${pos.bar}, beat ${number(pos.beat)}.${longer}`, loopWords(song, loops)), 'window');
}

// ---- Recording settings: where it starts, which take plays, and its gain -----------------
export function recordingSettingsDialog(pw, track, index) {
  const song = pw.song, r = track.regions[index], pos = S.positionAt(song, r[A.TICK]);
  return openDialog('Recording settings', (body, done) => {
    const bar = field(body, 'Starts at bar', numberBox(1, 9999, pos.bar));
    const beatShown = S.formatNumber(pos.beat); // (to three decimals, as on Windows)
    const beat = field(body, 'Beat (decimals allowed, such as 2.5)', textBox(beatShown));
    const take = field(body, 'Take that plays', select(r[A.TAKES].map((t, i) => [i, `Take ${i + 1}, ${describeSeconds(t[1])}`]), r[A.ACTIVE]));
    setUnavailable(take, r[A.TAKES].length > 1 ? '' : 'this recording has one take'); blockWhenUnavailable(take, (t) => pw.app.announcer.say(t, 'pressed'));
    const gainLabel = `Gain in dB (${GAIN_MIN_DB} to ${GAIN_MAX_DB}, 0 leaves it as recorded)`;
    const gain = field(body, gainLabel, numberBox(GAIN_MIN_DB, GAIN_MAX_DB, Math.round(r[A.GAIN])));
    const ok = () => {
      for (const c of [bar, beat, gain]) clearInvalid(c);
      // (checked in the order Windows checks them, with its words)
      const b = wholeNumberIn(bar, 'Starts at bar', 1, 9999);
      if (b === null) return undefined;
      const typed = beat.value.trim().replace(',', '.');
      const bt = /^[+-]?(\d+\.?\d*|\.\d+)$/.test(typed) ? Number(typed) : null;
      if (bt === null) return markInvalid(beat, 'Type the beat as a number, such as 1, 2.5 or 3.75');
      const beats = S.timeSigAt(song, b).num;
      if (!(bt >= 1 && bt < beats + 1)) return markInvalid(beat, `Bar ${b} has ${beats} beats, so the beat must be from 1 to ${beats}`);
      const g = wholeNumberIn(gain, gainLabel, GAIN_MIN_DB, GAIN_MAX_DB);
      if (g === null) return undefined;
      // (a recording whose bar and beat were left as shown stays exactly where it is: the beat is shown to three decimals)
      const tick = b === pos.bar && beat.value.trim() === beatShown ? r[A.TICK] : S.positionToTick(song, b, bt);
      done({ tick, take: Number(take.value) || 0, gain: g });
    };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); ok(); } });
    bar.select();
    return bar;
  });
}


// ---- The Recordings window: every recording on an audio track, one a line -------------------------------
// Control+L on an audio track (Windows' RecordingsDialog). Enter edits the recording, Space plays from it or stops,
// Alt+I imports a sound file at the playhead, Delete removes the recording after asking.
const TRACK_GONE = 'This track is no longer in the song, so the window closed';
const SOUND_FILES = 'audio/*,.wav,.mp3,.m4a,.mp4,.aac,.flac,.ogg,.oga,.opus,.aif,.aiff,.w64,.au';
// The browser's Open window for one sound file; null when it is closed without a file.
function chooseSoundFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = SOUND_FILES;
    input.addEventListener('change', () => resolve(input.files[0] || null));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}
export function recordingsWindow(pw, trackId) {
  const app = pw.app, a = app.announcer, tr = app.transport;
  const track = () => app.song.tracks.find((t) => t.id === trackId);
  const regions = () => (track() ? track().regions : []);
  const name = track().name;
  const ctx = pw.editCtx();
  const say = (text) => a.say(text, 'list');
  const none = () => (regions().length ? '' : 'this track has no recordings yet');
  const recording = () => tr.state === 'recording' || tr.state === 'count-in';
  const guard = async (action) => {
    try { return await action(); } catch (e) {
      if (e instanceof Refusal) { await showMessage(e.message); return undefined; }
      throw e;
    }
  };
  // Play from the start of the recording, or stop if the song is playing. From the button, the focus stays on it,
  // to be pressed again.
  const play = (i, keep) => guard(async () => {
    if (!regions().length) return undefined;
    if (recording()) throw new Refusal('Stop recording first');
    // (a quiet stop, as Windows' play_region: the safety limiter's words wait for a Stop that speaks)
    if (tr.state !== 'stopped') { await tr.stop({ speak: false }); pw._updateStatus(true); return keep ? 'keep' : i; }
    if (!app.engine.running) { app.soundPaused(); return keep ? 'keep' : i; }
    tr.setPlayhead(regions()[i][A.TICK]);
    await pw.cmd('play', 'pressed');
    return keep ? 'keep' : i;
  });
  const edit = (i) => guard(async () => {
    if (!regions().length) return undefined;
    if (recording()) throw new Refusal('Stop recording before changing a recording');
    const v = await recordingSettingsDialog(pw, track(), i);
    if (!v) return i;
    // the list reads the recording's new line; what else there is to say (the song's new length, where a loop now
    // plays to) comes after it
    const [index, , more] = pw._regionEdit('recording settings', (finish) => RE.updateRecording(ctx, track(), i, { tick: v.tick, take: v.take, gainDb: v.gain }, finish, ctx.missing));
    pw.refreshTracks();
    if (more) say(more);
    return index;
  });
  const importAudio = () => guard(async () => {
    if (recording()) throw new Refusal('Stop recording before importing');
    const file = await chooseSoundFile();
    if (!file) return undefined;
    const before = new Set(regions());
    await importAudioFile(pw, file, false);
    const made = regions().findIndex((r) => !before.has(r));
    return made >= 0 ? made : undefined;
  });
  const remove = (i) => guard(async () => {
    if (!regions().length) return undefined;
    if (recording()) throw new Refusal('Stop recording before deleting a recording');
    if (await askYesNo(`Delete the recording at ${S.describePosition(app.song, regions()[i][A.TICK])}? You can undo this with Control+Z.`) !== 'yes') return i;
    const words = pw._regionEdit('delete recording', (finish) => RE.deleteRecording(ctx, track(), i, finish));
    pw.refreshTracks();
    say(words);
    return i;
  });
  const undo = (id) => async () => { await pw.cmd(id, 'list'); if (!track()) a.say(TRACK_GONE, 'window'); return undefined; };
  return listWindow({
    title: `Recordings: ${name}`, label: `Recordings on ${name}`,
    hint: 'Enter edits the selected recording: where it starts, which take plays, and its gain. Space plays from it, or stops. Alt+I imports an audio file (WAV, MP3, M4A and more) at the playhead. Delete removes the recording.',
    empty: 'No recordings yet. Press R in the project window to record from the microphone, or Alt+I to import an audio file.',
    items: () => regions().map((r, i) => RE.describeRecording(app.song, track(), i, ctx.missing)),
    say: (text) => a.say(text, 'pressed'),
    onEnter: edit, onDelete: remove, onSpace: (i) => play(i, false),
    altKeys: { I: () => importAudio() }, // (anywhere in the window, as Alt+A adds in the other lists)
    buttons: [
      { label: 'Play or stop', run: (i) => play(i, true), unavailable: none },
      { label: 'Edit...', run: edit, unavailable: none },
      { label: 'Import audio file...', run: importAudio },
      { label: 'Delete', run: remove, unavailable: none },
    ],
    onUndo: undo('undo'), onRedo: undo('redo'), stillOpen: () => !!track(),
  });
}
