// The recordings of the open project (area 7): takes from the microphone and
// imported sound files, each kept as a 24-bit WAV file at 48 kHz in the
// browser's private storage, under the project's Recordings folder (or the
// unsaved project's folder until its first save). To play, a recording is
// handed to the engine as 16-bit whole numbers (decided 28 October 2026: half
// the memory, and no listener can hear the difference); exports read the files.

import { encodeWav, decodeWav } from './wav.js';
import { A, AUDIO_RATE, LIMITS } from './song.js';
import { dirAt } from './storage.js';

export const UNSAVED = ['unsaved', 'Recordings'];


function toInt16(samples) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) { const v = Math.round(samples[i] * 32768); out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v; }
  return out;
}

export class AudioStore {
  constructor(app) { this.app = app; this.loaded = new Set(); this.missing = new Set(); this.path = UNSAVED; }

  // The project being opened or closed: the engine forgets the old project's recordings.
  setProject(entry) {
    for (const file of this.loaded) this.app.engine.post({ type: 'buffer', id: file, buffer: null });
    this.loaded.clear(); this.missing.clear();
    this.path = entry ? ['projects', entry.id, 'Recordings'] : UNSAVED;
    if (this.app.hits) this.app.hits.reset(); // (the hits found in the last project's recordings)
    if (this.app.pitch) this.app.pitch.reset(); // (and its pitch-corrected recordings)
  }

  async _unique(stem) {
    const dir = await dirAt(this.path, true);
    for (let n = 1; ; n++) {
      const name = `${stem}${n > 1 ? ` ${n}` : ''}.wav`;
      try { await dir.getFileHandle(name); } catch (e) { return [dir, name]; }
    }
  }

  // Keep a new recording: channels are Float32Arrays at 48 kHz. Returns [file, frames, channels].
  async save(channels, stem = null) {
    const d = new Date(), two = (n) => String(n).padStart(2, '0');
    const base = stem || `Recording ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
    const [dir, file] = await this._unique(base.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-'));
    const bytes = encodeWav(channels, AUDIO_RATE, 24);
    const fh = await dir.getFileHandle(file, { create: true });
    const w = await fh.createWritable();
    await w.write(bytes); await w.close();
    this._give(file, channels);
    return [file, channels[0].length, channels.length];
  }
  _give(file, channels) {
    const ints = channels.map(toInt16);
    this.app.engine.post({ type: 'buffer', id: file, buffer: { channels: ints, frames: ints[0].length, scale: 1 / 32768 } }, ints.map((c) => c.buffer));
    this.loaded.add(file); this.missing.delete(file);
  }

  async read(file) {
    const f = await (await (await dirAt(this.path)).getFileHandle(file)).getFile();
    return decodeWav(await f.arrayBuffer());
  }

  // How many of the song's takes have no file (session.py, missing_recordings): said when the project opens.
  async missingTakes(song) {
    let dir = null;
    try { dir = await dirAt(this.path); } catch (e) { /* no folder at all: every take is missing */ }
    const there = new Map();
    let missing = 0;
    for (const track of song.tracks) {
      for (const region of track.regions || []) {
        for (const take of region[1] || []) {
          const file = take[0];
          if (!there.has(file)) {
            let found = false;
            if (dir) { try { await dir.getFileHandle(file); found = true; } catch (e) { found = false; } }
            there.set(file, found);
          }
          if (!there.get(file)) missing += 1;
        }
      }
    }
    return missing;
  }

  // Make sure the engine has these recordings (a missing or damaged one plays as silence).
  async ensure(files) {
    for (const file of files) {
      if (this.loaded.has(file) || this.missing.has(file)) continue;
      try { const wav = await this.read(file); this._give(file, wav.channels); } catch (e) { this.missing.add(file); console.warn('Recording not found or unreadable:', file); }
    }
  }

  // After a save: the recordings the song uses are copied into the project's own folder.
  async adopt(entry, song) {
    const to = ['projects', entry.id, 'Recordings'];
    if (to.join('/') === this.path.join('/')) return;
    const from = this.path, target = await dirAt(to, true);
    for (const file of filesOf(song)) {
      try { await target.getFileHandle(file); continue; } catch (e) { /* not there yet */ }
      try {
        const src = await (await (await dirAt(from)).getFileHandle(file)).getFile();
        const w = await (await target.getFileHandle(file, { create: true })).createWritable();
        await w.write(src); await w.close();
      } catch (e) { console.warn('Could not copy the recording', file, e); }
    }
    const wasUnsaved = from.join('/') === UNSAVED.join('/');
    this.path = to;
    if (wasUnsaved) await this.clearUnsaved();
  }

  async clearUnsaved() { try { await (await dirAt(['unsaved'])).removeEntry('Recordings', { recursive: true }); } catch (e) { /* nothing there */ } }

  // For Save a copy to a file: [{ name: 'Recordings/x.wav', data }].
  async zipEntries(song, path = this.path) {
    const out = [];
    for (const file of filesOf(song)) {
      try { const f = await (await (await dirAt(path)).getFileHandle(file)).getFile(); out.push({ name: `Recordings/${file}`, data: new Uint8Array(await f.arrayBuffer()) }); } catch (e) { /* missing: left out */ }
    }
    return out;
  }
  // A project file's recordings go into a project's folder.
  static async unpack(entryId, files) {
    const dir = await dirAt(['projects', entryId, 'Recordings'], true);
    for (const [name, data] of files) {
      if (!name.startsWith('Recordings/') || name.includes('..')) continue;
      const w = await (await dir.getFileHandle(name.slice(11), { create: true })).createWritable();
      await w.write(data); await w.close();
    }
  }
}

// Every recording file a song keeps (every take of every recording).
export function filesOf(song) {
  const files = new Set();
  for (const t of song.tracks) if (t.kind === 'audio') for (const r of t.regions) for (const take of r[A.TAKES]) files.add(take[0]);
  return files;
}
// The frames of recorded and imported audio a song keeps (each file once).
export function audioFramesKept(song) {
  const seen = new Map();
  for (const t of song.tracks) if (t.kind === 'audio') for (const r of t.regions) for (const take of r[A.TAKES]) seen.set(take[0], take[1]);
  let total = 0;
  for (const frames of seen.values()) total += frames;
  return total;
}
export const AUDIO_ROOM = LIMITS.audioMinutes * 60 * AUDIO_RATE;
