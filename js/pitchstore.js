// The pitch-corrected recordings of the open project, for audio tracks with the Pitch correction effect (Windows'
// Session._take_audio, which works a recording out on the spot and keeps it by file, settings and keys).
//
// A browser page cannot stop to work a recording out as Windows does, so a worker does it (js/pitchworker.js, with
// js/pitchfix.js): it reads the take's file, finds its pitch, moves it, and hands back the corrected sound, which
// goes straight to the sound engine under a name of its own. Until a sound is ready, the engine keeps the playback
// data it has, and whoever needs the new sound waits for settled().
//
// Which sound a recording plays depends on the effect's settings and on the song's keys where the recording plays:
// - A recording changes key where the song does: the sample after what is trimmed off its start plays where the
//   recording starts in the song.
// - Every play of a looping recording is corrected for the keys where that play falls. Plays in the same keys share
//   one sound, so a loop in a song with one key needs one.
// A recording with nothing to move (no clear pitch, or already in tune) plays its own file: no second copy is kept.

import { A, AUDIO_RATE, Timing, audioTake, audioFrames, keyAt } from './song.js';
import { playedRepeats } from './engine/plan.js';
import { scalePitchClasses } from './players/theory.js';
import { pyRound } from './players/pyrandom.js';
import { classesMask } from './pitchfix.js';

export const HELD_BYTES = 512 * 1024 * 1024; // how much corrected sound the engine is given at most

// The track's pitch correction when it is on, or null.
export function pitchEffect(track) {
  for (const effect of track.effects || []) if (effect.type === 'pitch' && effect.on !== false) return effect;
  return null;
}

// The song's keys during a recording: [[first sample, the allowed pitch classes as twelve bits]], in samples of the
// take itself (Session._key_spans, by today's rules). frames: how long the take is. repeat: which play of a looping
// recording (0: its first), n times its played length later.
export function keySpans(song, timing, region, frames, repeat = 0) {
  const startSeconds = timing.tickToSeconds(region[A.TICK]);
  let trimmed = region[A.OFFSET];
  if (repeat) {
    const played = Math.max(0, frames - region[A.OFFSET]); // (each play's length, as the engine plays it)
    trimmed -= repeat * (region[A.LENGTH] ? Math.min(played, region[A.LENGTH]) : played);
  }
  let spans = [];
  const keys = [...song.timeline.keys].sort((a, b) => a.bar - b.bar);
  for (const change of keys) {
    const offset = pyRound((timing.tickToSeconds(timing.barTick(change.bar)) - startSeconds) * AUDIO_RATE) + trimmed;
    if (offset >= frames) break;
    const classes = classesMask(scalePitchClasses(change.tonic, change.scale));
    if (offset <= 0 || !spans.length) spans = [[0, classes]]; // the key in force when the recording starts
    else spans.push([offset, classes]);
  }
  if (!spans.length) {
    const key = keyAt(song, timing.barAt(region[A.TICK]));
    spans = [[0, classesMask(scalePitchClasses(key.tonic, key.scale))]];
  }
  return spans;
}

// The sound play k of a recording plays on a track with pitch correction: { id, file, frames, params, spans }. The
// id names the sound everywhere (the engine, an export); two plays with the same id share one sound.
export function soundSpec(song, timing, effect, region, k = 0) {
  const take = audioTake(region);
  const p = effect.params, params = { speed: Number(p.speed ?? 60), strength: Number(p.strength ?? 100), scale: p.scale === 'chromatic' ? 'chromatic' : 'key' };
  // (with every note allowed the keys do not matter)
  const spans = params.scale === 'chromatic' ? [] : keySpans(song, timing, region, take[1], k);
  const id = `${take[0]}\n${params.speed}|${params.strength}|${params.scale}\n${spans.map(([at, mask]) => `${at}:${mask}`).join(',')}`;
  return { id, file: take[0], frames: take[1], params, spans };
}

// What a song needs worked out: { sounds: Map of id to spec, for every play of every recording that is heard on a
// track with pitch correction on; summaries: the takes of those tracks (every one, muted too: the effect's report
// says in how many of them a clear pitch was found) }. A muted track's recordings count as heard, so Mute and Solo
// never have to wait.
export function pitchNeeds(song) {
  const sounds = new Map(), summaries = new Set();
  let timing = null;
  for (const track of song.tracks) {
    if (track.kind !== 'audio') continue;
    const effect = pitchEffect(track);
    if (!effect) continue;
    timing = timing || new Timing(song);
    track.regions.forEach((region, order) => {
      const take = audioTake(region);
      if (!take) return;
      summaries.add(take[0]);
      const frames = audioFrames(region);
      if (region[A.MUTE] || frames <= 0) return;
      for (const [k] of playedRepeats(track, order, timing, timing.endTick, frames)) {
        const spec = soundSpec(song, timing, effect, region, k);
        if (!sounds.has(spec.id)) sounds.set(spec.id, spec);
      }
    });
  }
  return { sounds, summaries };
}

// "Pitch correction found a clear pitch in 2 of 3 recordings" (session.py, _pitch_report). summaryOf(file): [frames
// with a clear pitch, all frames], or null for a take that could not be read.
export function pitchReport(track, summaryOf) {
  if (!track || track.kind !== 'audio') return '';
  if (!pitchEffect(track)) return 'Pitch correction is off';
  const recordings = track.regions.filter((region) => audioTake(region));
  if (!recordings.length) return 'It will correct the recordings you make on this track';
  let clear = 0;
  for (const region of recordings) {
    const found = summaryOf(audioTake(region)[0]);
    if (found && found[1] && found[0] >= 0.1 * found[1]) clear += 1;
  }
  return `Pitch correction found a clear pitch in ${clear} of ${recordings.length} recording${recordings.length === 1 ? '' : 's'}`;
}

export class PitchStore {
  // path(): the folders of the open project's recordings. makeWorker(): a new worker (js/pitchworker.js).
  // give(id, sound): hands the engine a corrected sound ({ channels: [Int16Array], frames }), or takes it back
  // (null). onReady(): called each time everything asked for has been answered.
  // patience(seconds of sound): how many milliseconds a request may take before the worker counts as stuck.
  constructor({ path, makeWorker, give, onReady = () => {}, room = HELD_BYTES, patience = (seconds) => 120000 + seconds * 1000 }) {
    this.path = path; this.makeWorker = makeWorker; this.give = give; this.onReady = onReady; this.room = room; this.patience = patience;
    this.worker = null; this.nextId = 1; this.generation = 0;
    this.waiting = [];
    this.onProgress = null; // (done, total): another sound is ready
    this.sounds = new Map(); this.asked = new Map();
    this.reset();
  }

  // Another project (or none): everything worked out is forgotten, the engine gets its sounds taken back, and
  // answers still on their way are ignored.
  reset() {
    this.generation += 1;
    for (const [id, sound] of this.sounds) if (sound.state === 'ready') this.give(id, null);
    this._stopWorker();
    this.sounds = new Map(); // id → { state: 'ready' (the engine has it), 'same' (plays its own file) or 'failed', bytes, path }
    this.summaries = new Map(); // file → [frames with a clear pitch, all frames], or { failed: path }
    this.wanted = new Map();
    this.heldBytes = 0;
    this.progress = { done: 0, total: 0 };
    this._release();
  }

  // The sound engine was made again: it has none of the corrected sounds any more, so they are worked out again
  // when next looked for (the worker still knows each take's pitch, so that is quick).
  engineLost() {
    for (const [id, sound] of [...this.sounds]) if (sound.state === 'ready') this.sounds.delete(id);
    this.heldBytes = 0;
  }

  get busy() { return this.asked.size > 0; }
  // Resolves once nothing is being worked out any more (at once when nothing is).
  settled() { return this.busy ? new Promise((resolve) => this.waiting.push(resolve)) : Promise.resolve(); }
  _release() { const waiting = this.waiting; this.waiting = []; for (const resolve of waiting) resolve(); }
  _pathKey() { return this.path().join('/'); }

  // After any change to the song: what it needs and is not known yet is asked of the worker.
  scan(song) {
    const { sounds, summaries } = pitchNeeds(song);
    this.wanted = sounds;
    const path = this._pathKey();
    // (a take that could not be read is tried again once the project's recordings are somewhere else: after the
    // first save they move from the unsaved project's folder to the project's own)
    for (const [id, sound] of [...this.sounds]) if (sound.state === 'failed' && sound.path !== path) this.sounds.delete(id);
    for (const [file, found] of [...this.summaries]) if (found.failed && found.failed !== path) this.summaries.delete(file);
    const asking = new Set(), files = new Set();
    for (const q of this.asked.values()) if (q.generation === this.generation) { if (q.sound) asking.add(q.sound); files.add(q.file); }
    for (const spec of sounds.values()) {
      if (this.sounds.has(spec.id) || asking.has(spec.id)) continue;
      this._ask(spec.file, spec.frames, spec);
      files.add(spec.file);
    }
    // (every answer says whether its take has a clear pitch, so only takes nothing else was asked about are left)
    for (const file of summaries) if (!this.summaries.has(file) && !files.has(file)) { this._ask(file, 0, null); files.add(file); }
  }

  // What the engine no longer needs is taken back: every corrected sound that neither the song as last scanned
  // nor the playback data just sent (keep: the ids it plays) uses. Called once new playback data has gone to the
  // engine, never before, so a sound is not pulled from under what is playing.
  release(keep = null) {
    for (const [id, sound] of [...this.sounds]) {
      if (this.wanted.has(id) || (keep && keep.has(id))) continue;
      if (sound.state === 'ready') { this.give(id, null); this.heldBytes -= sound.bytes; }
      this.sounds.delete(id);
    }
  }

  // What play k of a recording plays (for the playback data): the corrected sound's { id, file, params, spans } when
  // the engine has one, or null: the recording as it is (no pitch correction, nothing to move, or not ready).
  soundFor(song, timing, track, region, k) {
    const effect = pitchEffect(track);
    if (!effect || !audioTake(region)) return null;
    const spec = soundSpec(song, timing, effect, region, k);
    const known = this.sounds.get(spec.id);
    return known && known.state === 'ready' ? spec : null;
  }

  // [frames with a clear pitch, all frames] of a take, or null while it is not known or cannot be read.
  summaryOf(file) { const found = this.summaries.get(file); return found && !found.failed ? found : null; }
  report(track) { return pitchReport(track, (file) => this.summaryOf(file)); }

  // Stop what is being worked out (Escape in the progress window): nothing of it is kept. Whoever calls this has
  // put the song back first, so what is looked for next is what the song needed before.
  cancel() {
    if (!this.busy) return;
    this._stopWorker();
    this._done();
  }

  // ---- inside ---------------------------------------------------------------------------------------------------
  _stopWorker() {
    for (const q of this.asked.values()) clearTimeout(q.timer);
    if (this.asked.size) { try { if (this.worker) this.worker.terminate(); } catch (e) { /* gone already */ } this.worker = null; }
    this.asked = new Map(); // request id → { sound: id or null, file, generation, path, timer }
  }
  _ask(file, frames, spec) {
    const path = this.path(), where = path.join('/');
    if (!this.worker) {
      try { this.worker = this.makeWorker(); } catch (e) { console.warn('Pitch correction cannot be worked out here', e); this._failed(spec, file, where); return; }
      this.worker.onmessage = (e) => this._answer(e.data);
      this.worker.onerror = (e) => { if (e && e.preventDefault) e.preventDefault(); this._workerFailed(); };
    }
    if (!this.busy) this.progress = { done: 0, total: 0 };
    this.progress.total += 1;
    const id = this.nextId++;
    // (a worker that never answers must not keep everything waiting for ever)
    const timer = setTimeout(() => { if (this.asked.has(id)) this._workerFailed(); }, this.patience(frames / AUDIO_RATE));
    this.asked.set(id, { sound: spec ? spec.id : null, file, generation: this.generation, path: where, timer });
    this.worker.postMessage({ id, path, file, rate: AUDIO_RATE, params: spec ? spec.params : null, spans: spec ? spec.spans : null });
  }
  _failed(spec, file, where) {
    if (spec) this.sounds.set(spec.id, { state: 'failed', bytes: 0, path: where });
    if (!this.summaries.has(file)) this.summaries.set(file, { failed: where });
  }
  _answer(m) {
    const q = this.asked.get(m.id);
    if (!q) return;
    this.asked.delete(m.id); clearTimeout(q.timer);
    if (q.generation === this.generation) {
      if (m.error) {
        console.warn(`Pitch correction could not be worked out for a recording, so it plays as recorded (${m.error})`);
        this._failed(q.sound ? { id: q.sound } : null, q.file, q.path);
      } else {
        this.summaries.set(q.file, [m.voiced, m.total]);
        if (q.sound) {
          if (!m.channels) this.sounds.set(q.sound, { state: 'same', bytes: 0, path: q.path });
          else {
            const bytes = m.channels.reduce((sum, c) => sum + c.byteLength, 0);
            if (this.heldBytes + bytes > this.room) {
              console.warn('There is no room for another pitch-corrected recording, so this one plays as recorded');
              this.sounds.set(q.sound, { state: 'failed', bytes: 0, path: q.path });
            } else {
              this.give(q.sound, { channels: m.channels, frames: m.channels[0].length });
              this.sounds.set(q.sound, { state: 'ready', bytes, path: q.path });
              this.heldBytes += bytes;
            }
          }
        }
      }
      this.progress.done += 1;
      if (this.onProgress && this.asked.size) this.onProgress(this.progress.done, this.progress.total);
    }
    if (!this.asked.size) this._done();
  }
  // The worker stopped or never answered: what was asked of it plays as recorded, and a new worker is made for
  // whatever is asked next.
  _workerFailed() {
    const worker = this.worker; this.worker = null;
    try { if (worker) worker.terminate(); } catch (e) { /* gone already */ }
    for (const q of this.asked.values()) {
      clearTimeout(q.timer);
      if (q.generation === this.generation) this._failed(q.sound ? { id: q.sound } : null, q.file, q.path);
    }
    this.asked = new Map();
    console.warn('Working out pitch correction did not finish, so the recordings play as recorded');
    this._done();
  }
  _done() { this._release(); this.onReady(); }
}
