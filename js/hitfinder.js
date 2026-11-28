// The hits found in the recordings of the open project, for the rhythm players that follow a recorded track
// (Windows' Session._recording_hits, which finds them on the spot and keeps them by file, part and sensitivity).
//
// A browser page cannot read a file on the spot, so the finding is in two parts:
// - The first time a take is followed, a worker (js/onsetsworker.js) reads its file, finds the hits in the part that
//   plays, and hands back what it found and the take's sound. Until it answers the hits are not known: hits() gives
//   null, a player plays as if the track had no hits, and whoever needs the answer waits for settled().
// - After that the page has the take's sound, and a change to the recording (a trim, a split, bars taken out) is
//   worked out here at once, as on Windows, so an edit that compares what a player plays before and after it gets
//   the right answer. Only a very long part still goes to the worker, so the page never stops for long.
// What is found does not depend on the Hit sensitivity (js/onsets.js, analyse and hitsAt), so moving that slider
// never finds anything again.

import { analyse, hitsAt, playedPart } from './onsets.js';
import { A, AUDIO_RATE, audioTake } from './song.js';
import { R } from './regions.js';

export const HELD_BYTES = 192 * 1024 * 1024; // how much sound of followed takes the page keeps at hand
const KEPT = 512; // how many parts' hits are kept (they are small)
const BLOCK_MS = 1500; // the longest the page may stop to find hits; a longer job goes to the worker

const keyOf = (file, offset, length) => `${file}|${offset}|${length}`;

// The recordings some rhythm player follows: [{ file, frames (of the take), offset, length, mute }], each part once.
export function followedRecordings(song) {
  const ids = new Set();
  for (const track of song.tracks) {
    if (track.kind === 'audio') continue;
    for (const region of track.note_regions) {
      const player = region[R.PLAYER];
      if (player && player.follow === 'track' && player.follow_track !== track.id) ids.add(player.follow_track);
    }
  }
  const found = new Map();
  for (const track of song.tracks) {
    if (track.kind !== 'audio' || !ids.has(track.id)) continue;
    for (const recording of track.regions) {
      const take = audioTake(recording);
      if (!take) continue;
      const key = keyOf(take[0], recording[A.OFFSET], recording[A.LENGTH]);
      const mute = !!recording[A.MUTE];
      if (!found.has(key)) found.set(key, { key, file: take[0], frames: take[1], offset: recording[A.OFFSET], length: recording[A.LENGTH], mute });
      else if (!mute) found.get(key).mute = false;
    }
  }
  return [...found.values()];
}
// How many frames of a take a part plays.
const partFrames = (frames, offset, length) => { const rest = Math.max(0, frames - offset); return length ? Math.min(rest, length) : rest; };

export class HitFinder {
  // path(): the folders of the open project's recordings. makeWorker(): a new worker (js/onsetsworker.js).
  // onFound(): called each time everything asked for has been answered.
  constructor({ path, makeWorker, onFound = () => {}, now = () => performance.now(), room = HELD_BYTES }) {
    this.path = path; this.makeWorker = makeWorker; this.onFound = onFound; this.now = now; this.room = room;
    this.worker = null; this.nextId = 1; this.generation = 0;
    this.msPerSecond = 12; // how long finding hits takes on this computer for each second of sound (measured)
    this.waiting = [];
    this.reset();
  }

  // Another project (or none): everything found is forgotten, and answers still on their way are ignored.
  reset() {
    this.generation += 1;
    this.analyses = new Map(); // part → what analyse() found, or { failed: the path it could not be read from }
    this.held = new Map(); // file → [Float32Array for each channel]
    this.heldBytes = 0;
    // (a worker still busy with the last project's recordings is stopped: what it would find is not wanted)
    if (this.asked && this.asked.size) {
      for (const q of this.asked.values()) clearTimeout(q.timer);
      try { if (this.worker) this.worker.terminate(); } catch (e) { /* gone already */ }
      this.worker = null;
    }
    this.asked = new Map(); // request id → { key, file, frames, hits, data, generation, path, timer }
    this.unreadable = new Map(); // file → the path a take could not be read from (not asked for again there)
    this.tooBig = new Set(); // takes whose sound turned out not to fit (not asked for again)
    this.missed = false; // hits were asked for while they were not known yet
    this.ahead = 0;
    this._release();
  }

  get busy() { return this.asked.size > 0; }
  // Resolves once nothing is being found any more (at once when nothing is).
  settled() { return this.busy ? new Promise((resolve) => this.waiting.push(resolve)) : Promise.resolve(); }
  _release() { const waiting = this.waiting; this.waiting = []; for (const resolve of waiting) resolve(); }

  // How long a part may be for its hits to be found on the page at once, in frames.
  syncFrames() { return Math.round(AUDIO_RATE * Math.max(20, Math.min(900, BLOCK_MS / this.msPerSecond))); }
  _pathKey() { return this.path().join('/'); }

  // After any change to the song: what is followed and not known yet is asked for, and the sound of takes no player
  // follows any more is let go.
  scan(song) {
    const needs = followedRecordings(song);
    const files = new Set(needs.map((n) => n.file));
    for (const file of [...this.held.keys()]) if (!files.has(file)) this._drop(file);
    const path = this._pathKey(), limit = this.syncFrames();
    let ahead = 0;
    for (const n of needs) {
      const known = this.analyses.get(n.key);
      // (a take that could not be read is tried again once the project's recordings are somewhere else: after the
      // first save they move from the unsaved project's folder to the project's own)
      if (known && known.failed && known.failed !== path) this.analyses.delete(n.key);
      if (this.unreadable.has(n.file) && this.unreadable.get(n.file) !== path) this.unreadable.delete(n.file);
      const has = this.analyses.has(n.key), holds = this.held.has(n.file);
      // the take's sound is asked for once, with the hits of the part that needed it; another part of the same take
      // is then worked out on the page when it is wanted, unless it is too long for that
      const data = !holds && !this._asking(n.file) && !this.unreadable.has(n.file) && this._fits(n.frames, n.file);
      const atHand = holds || this._asking(n.file);
      const onThePage = atHand && partFrames(holds ? this.held.get(n.file)[0].length : n.frames, n.offset, n.length) <= limit;
      const hits = !n.mute && !has && !onThePage;
      if (hits || data) this._ask(n, hits, data);
      if (!n.mute && !has && holds && onThePage) ahead += partFrames(this.held.get(n.file)[0].length, n.offset, n.length) / AUDIO_RATE;
    }
    // how many seconds of sound the page itself will have to find hits in when they are next asked for (a followed
    // recording was just trimmed or split): the transport lets the words of the change be said first
    this.ahead = ahead;
  }

  // The hits found in the part of its take a recording plays, at one sensitivity: [{ sample, loudness, low }], or
  // null while they are not known (they are being found, or the take's file cannot be read).
  hits(recording, sensitivity) {
    const take = audioTake(recording);
    if (!take) return null;
    const file = take[0], offset = recording[A.OFFSET], length = recording[A.LENGTH], key = keyOf(file, offset, length);
    let found = this.analyses.get(key);
    if (!found) {
      const channels = this.held.get(file);
      const frames = partFrames(channels ? channels[0].length : take[1], offset, length);
      if (channels && frames <= this.syncFrames()) {
        const began = this.now();
        found = analyse(playedPart(channels, offset, length), AUDIO_RATE);
        const seconds = frames / AUDIO_RATE;
        if (seconds >= 2) this.msPerSecond = 0.5 * this.msPerSecond + 0.5 * Math.max(0.5, (this.now() - began) / seconds);
        this._keep(key, found);
      } else {
        this.missed = true;
        this._ask({ key, file, frames: take[1], offset, length }, true, !channels && !this._asking(file) && !this.unreadable.has(file) && this._fits(take[1], file));
        return null;
      }
    }
    return found.failed ? null : hitsAt(found, sensitivity);
  }

  // ---- inside ---------------------------------------------------------------------------------------------------
  _keep(key, analysis) {
    if (this.analyses.size >= KEPT) this.analyses.clear();
    this.analyses.set(key, analysis);
  }
  _drop(file) { const channels = this.held.get(file); if (!channels) return; this.heldBytes -= channels.reduce((sum, c) => sum + c.byteLength, 0); this.held.delete(file); }
  _asking(file) { for (const q of this.asked.values()) if (q.data && q.file === file && q.generation === this.generation) return true; return false; }
  // Whether a take of so many frames can be kept at hand (counted as stereo: how many channels is known once read).
  _fits(frames, file = null) {
    if (file !== null && this.tooBig.has(file)) return false;
    let coming = 0;
    for (const q of this.asked.values()) if (q.data && q.generation === this.generation) coming += q.frames * 8;
    return this.heldBytes + coming + frames * 8 <= this.room;
  }
  _ask(n, hits, data) {
    if (hits) for (const q of this.asked.values()) if (q.hits && q.key === n.key && q.generation === this.generation) { hits = false; break; }
    if (!hits && !data) return;
    if (!this.worker) {
      try { this.worker = this.makeWorker(); } catch (e) { console.warn('The hits in recordings cannot be found here', e); if (hits) this._keep(n.key, { failed: this._pathKey() }); return; }
      this.worker.onmessage = (e) => this._answer(e.data);
      this.worker.onerror = (e) => { if (e && e.preventDefault) e.preventDefault(); this._workerFailed(); };
    }
    const id = this.nextId++, path = this.path();
    const seconds = n.frames / AUDIO_RATE;
    // (a worker that never answers must not keep everything waiting for ever)
    const timer = setTimeout(() => { if (this.asked.has(id)) this._workerFailed(); }, 60000 + seconds * 250);
    this.asked.set(id, { key: n.key, file: n.file, frames: n.frames, hits, data, generation: this.generation, path: path.join('/'), timer });
    this.worker.postMessage({ id, path, file: n.file, offset: n.offset, length: n.length, rate: AUDIO_RATE, hits, data });
  }
  _answer(m) {
    const q = this.asked.get(m.id);
    if (!q) return;
    this.asked.delete(m.id); clearTimeout(q.timer);
    if (q.generation === this.generation) {
      if (m.error) {
        console.warn(`The hits in a recording could not be found (${m.error})`);
        if (q.hits) this._keep(q.key, { failed: q.path });
        this.unreadable.set(q.file, q.path);
      } else {
        if (q.hits && m.analysis) this._keep(q.key, m.analysis);
        if (q.data && m.channels && m.channels.length && !this.held.has(q.file)) {
          const bytes = m.channels.reduce((sum, c) => sum + c.byteLength, 0);
          if (this.heldBytes + bytes <= this.room) { this.held.set(q.file, m.channels); this.heldBytes += bytes; } else this.tooBig.add(q.file);
        }
      }
    }
    if (!this.asked.size) this._done();
  }
  // The worker stopped or never answered: what was asked of it counts as not found, and a new worker is made for
  // whatever is asked next.
  _workerFailed() {
    const worker = this.worker; this.worker = null;
    try { if (worker) worker.terminate(); } catch (e) { /* gone already */ }
    for (const q of this.asked.values()) {
      clearTimeout(q.timer);
      if (q.generation !== this.generation) continue;
      if (q.hits) this._keep(q.key, { failed: q.path });
      this.unreadable.set(q.file, q.path);
    }
    this.asked = new Map();
    console.warn('Finding the hits in a recording did not finish');
    this._done();
  }
  _done() { this.missed = false; this._release(); this.onFound(); }
}
