// The project library and settings (area 7): everything lives in the
// browser's private file storage (Origin Private File System).
//
//   settings.json           every setting, written whole after each change
//   index.json              name, last saved, last opened of each project
//   projects/<id>/song-N.json   each save is a new numbered file; the previous
//                                one stays as the backup
//   projects/<id>/Recordings/   takes and imported sounds
//   recovery.json           the crash recovery copy

import { checkSong, FORMAT } from './song.js';
import { storageRoot } from './storage.js';
import { levelPairs } from './micsetup.js';

const DEFAULT_SETTINGS = {
  metronome: true, // (on at first, as on Windows: settings.py, metronome_on)
  count_in: 1,
  all_sections: false,
  metronome_volume: 70,
  master_volume: 100,
  speak_note_names: false,
  announce_play: false,
  announce_record: false,
  announce_recorded: false,
  send_messages: 'auto', // 'auto' | 'live'
  colour_scheme: 'system', // 'system' | 'light' | 'dark'
  keyboard_controls_shown: false, // (hidden at first, as on Windows: the Show keyboard controls button reveals them)
  keyboard_layout: 'piano', // or 'scale' or 'chords' (chord strips)
  keyboard_scale: '', // empty: the keyboard follows the song's key
  arpeggiator: { on: false, pattern: 'Up', rate: 'Sixteenth notes', octaves: 1 },
  default_song: { tempo: 120, beatsPerBar: 4, beatUnit: 4, keyRoot: 0, keyScale: 'Major' },
  recent: [], // project ids, most recent first, at most 8
  nudge_step: 'quarter', // 'bar' | 'quarter' | 'eighth' | 'sixteenth'
  // Quantize: the grid by its name, the strength in percent, and whether note lengths snap too (as the Windows settings)
  quantize_grid: 'Sixteenth note', quantize_strength: 100, quantize_lengths: false,
  // Audio settings (area 1). The output and the microphone chosen, each by the browser's own id for it with the
  // name it had (empty: the computer's default); the timing adjustments in milliseconds; and the microphone's
  // adjustment as it was measured for each output and microphone pair ([[pair, milliseconds]], newest first, at
  // most 20).
  // (Windows 0.9.16: no raw_microphone or raw_built_in any more. Every microphone is always asked for raw sound,
  // without the browser's noise suppression; Russell, 2 Dec 2026. Settings that still have them lose them when
  // they are read: load, below.)
  sound_delay: 'balanced', // 'shortest' | 'balanced' | 'steadiest'
  output_id: '', output_name: '', microphone_id: '', microphone_name: '',
  keyboard_timing_ms: 0, microphone_timing_ms: 0, microphone_offsets: [],
  // Windows 0.9.15 (Russell, 16 Nov 2026): the safety limiter on playback and exports (js/engine/limiter.js);
  // Musician Forge's own microphone level, remembered for each microphone by its name ([[name, decibels 0 to 30]],
  // newest first, at most 20; a microphone not listed is at 0); and whether Musician Forge has said, before a first
  // recording, that it records with the built-in microphone ("tell them once").
  safety_limiter: true,
  microphone_levels: [],
  built_in_microphone_told: false,
};

const root = storageRoot; // (the site's own folder in the browser's storage)

async function readJson(dir, name) {
  try {
    const fh = await dir.getFileHandle(name);
    const file = await fh.getFile();
    return JSON.parse(await file.text());
  } catch (e) { return null; }
}
async function writeJson(dir, name, data) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(JSON.stringify(data));
  await w.close();
}
async function readText(dir, name) {
  const fh = await dir.getFileHandle(name);
  return (await fh.getFile()).text();
}

export class Library {
  constructor() { this.settings = structuredClone(DEFAULT_SETTINGS); this.index = { projects: [] }; }

  async open() {
    this.root = await root();
    const s = await readJson(this.root, 'settings.json');
    if (s && typeof s === 'object') this.settings = { ...structuredClone(DEFAULT_SETTINGS), ...s };
    this.settings.microphone_levels = levelPairs(this.settings.microphone_levels); // (a damaged list is cleaned, as on Windows)
    delete this.settings.raw_microphone; delete this.settings.raw_built_in; // (Windows 0.9.16: every microphone is always raw)
    this.projects = await this.root.getDirectoryHandle('projects', { create: true });
    const idx = await readJson(this.root, 'index.json');
    if (idx && Array.isArray(idx.projects)) this.index = idx; else await this.rebuildIndex();
  }

  async saveSettings() { await writeJson(this.root, 'settings.json', this.settings); }

  async saveIndex() { await writeJson(this.root, 'index.json', this.index); }

  // If the index is damaged, rebuild it from the folders.
  async rebuildIndex() {
    this.index = { projects: [] };
    for await (const [id, handle] of this.projects.entries()) {
      if (handle.kind !== 'directory') continue;
      const files = [];
      for await (const [n] of handle.entries()) if (/^song-\d+\.json$/.test(n)) files.push(n);
      files.sort((a, b) => num(a) - num(b));
      if (!files.length) continue;
      let name = id;
      try { name = JSON.parse(await readText(handle, files[files.length - 1])).title || id; } catch (e) { /* keep id */ }
      this.index.projects.push({ id, name, savedAt: 0, openedAt: 0, current: files[files.length - 1], previous: files[files.length - 2] || null, bytes: 0 });
    }
    await this.saveIndex();
  }

  // Projects, last opened first.
  list() { return [...this.index.projects].sort((a, b) => (b.openedAt || b.savedAt) - (a.openedAt || a.savedAt)); }
  entry(id) { return this.index.projects.find((p) => p.id === id) || null; }
  byName(name) { return this.index.projects.find((p) => p.name === name) || null; }

  totalBytes() { return this.index.projects.reduce((n, p) => n + (p.bytes || 0), 0); }

  // Make a project name safe (projects.py, safe_name).
  static safeName(name) {
    let n = String(name || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim().replace(/[. ]+$/, '');
    if (n.length > 100) n = n.slice(0, 100).replace(/[. ]+$/, '');
    if (!n) n = 'Untitled';
    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(n)) n += ' song';
    return n;
  }

  _newId(name) { return `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) || 'project'}-${Date.now().toString(36)}`; }

  // Save a song into a project. Never writes over the last good save: a new
  // numbered file is written, read back and compared, then marked current.
  async save(song, id, name) {
    let entry = id ? this.entry(id) : null;
    if (!entry) {
      entry = { id: this._newId(name || song.title), name: name || song.title, savedAt: 0, openedAt: 0, current: null, previous: null, bytes: 0 };
      this.index.projects.push(entry);
    }
    const dir = await this.projects.getDirectoryHandle(entry.id, { create: true });
    await dir.getDirectoryHandle('Recordings', { create: true });
    const n = entry.current ? num(entry.current) + 1 : 1;
    const fileName = `song-${n}.json`;
    const text = JSON.stringify(song);
    try {
      const fh = await dir.getFileHandle(fileName, { create: true });
      const w = await fh.createWritable();
      await w.write(text);
      await w.close();
    } catch (e) {
      if (e && (e.name === 'QuotaExceededError' || /quota/i.test(String(e)))) throw new Error('storage-full');
      throw e;
    }
    const back = await readText(dir, fileName);
    if (back !== text) { try { await dir.removeEntry(fileName); } catch (e) { /* ignore */ } throw new Error('read-back'); }
    // Drop the save before the previous one.
    if (entry.previous) { try { await dir.removeEntry(entry.previous); } catch (e) { /* ignore */ } }
    entry.previous = entry.current; entry.current = fileName;
    if (name) entry.name = name;
    entry.savedAt = Date.now(); entry.openedAt = Date.now();
    entry.bytes = await folderBytes(dir);
    await this.saveIndex();
    this._touchRecent(entry.id);
    return entry;
  }

  _touchRecent(id) {
    this.settings.recent = [id, ...this.settings.recent.filter((r) => r !== id)].slice(0, 8);
    this.saveSettings();
  }

  // Load a project. Returns { song, fromBackup } or throws 'damaged' with
  // hasBackup, so the caller can offer the backup.
  async load(id, useBackup = false) {
    const entry = this.entry(id);
    if (!entry) throw new Error('missing');
    const dir = await this.projects.getDirectoryHandle(entry.id);
    const file = useBackup ? entry.previous : entry.current;
    if (!file) throw Object.assign(new Error('damaged'), { hasBackup: false });
    try {
      const song = checkSong(JSON.parse(await readText(dir, file)));
      entry.openedAt = Date.now();
      await this.saveIndex();
      this._touchRecent(entry.id);
      return song;
    } catch (e) {
      throw Object.assign(new Error('damaged'), { hasBackup: !useBackup && !!entry.previous });
    }
  }

  async rename(id, name) {
    const entry = this.entry(id);
    if (entry) { entry.name = name; await this.saveIndex(); }
  }

  async delete(id) {
    const entry = this.entry(id);
    if (!entry) return;
    try { await this.projects.removeEntry(entry.id, { recursive: true }); } catch (e) { /* ignore */ }
    this.index.projects = this.index.projects.filter((p) => p.id !== id);
    this.settings.recent = this.settings.recent.filter((r) => r !== id);
    await this.saveIndex();
    await this.saveSettings();
  }

  async folderBytes(id) { return folderBytes(await this.projects.getDirectoryHandle(id)); }

  // Crash recovery copy.
  async writeRecovery(song, id) { await writeJson(this.root, 'recovery.json', { song, id, at: Date.now() }); }
  async readRecovery() {
    const r = await readJson(this.root, 'recovery.json');
    if (!r || !r.song || r.song.format !== FORMAT) return null;
    return r;
  }
  async clearRecovery() { try { await this.root.removeEntry('recovery.json'); } catch (e) { /* none */ } }

  async persisted() { try { return await navigator.storage.persisted(); } catch (e) { return false; } }
  async persist() { try { return await navigator.storage.persist(); } catch (e) { return false; } }
}

function num(name) { return parseInt(name.replace(/\D/g, ''), 10) || 0; }

async function folderBytes(dir) {
  let total = 0;
  for await (const [, h] of dir.entries()) {
    if (h.kind === 'file') total += (await h.getFile()).size;
    else total += await folderBytes(h);
  }
  return total;
}

export function sizeText(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function savedText(ms) {
  if (!ms) return 'never saved';
  const d = new Date(ms), now = new Date();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const sameDay = d.toDateString() === now.toDateString();
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (sameDay) return `saved today at ${time}`;
  if (d.toDateString() === yesterday.toDateString()) return `saved yesterday at ${time}`;
  return `saved ${d.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })} at ${time}`;
}
