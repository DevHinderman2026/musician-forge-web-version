// The song model: the same shape as Windows' Song.to_dict (song.py), field
// for field, with the web format name and file version. Ticks are 960 per
// quarter note, as in Windows and its MIDI files.

import { SCALE_NAMES, TONIC_NAMES, scaleWord, scaleIntervals, keyName as keyNameOf } from './players/theory.js';
import { QUALITY_KEYS } from './players/chords.js';
import { familyOf, DRUM_FAMILY } from './instruments.js';
import { cleanEffects, MAX_EFFECTS, pyRound } from './effects.js';
import { cleanLanes } from './automation.js';
import { Refusal } from './refusal.js';

export const FORMAT = 'musician-forge-web-song';
export const WINDOWS_FORMAT = 'musician-forge-song';
export const FILE_VERSION = 1;
export const PPQ = 960;

// Song limits (decided 28 October 2026).
export const LIMITS = {
  tracks: 24,
  minutes: 30,
  audioMinutes: 30,
  notes: 100000, // on all tracks together, counting written notes (a rhythm player's count once they are written out)
  effectsPerTrack: MAX_EFFECTS,
  bars: 9999,
};

// A song of exactly 30 minutes is allowed: sums of seconds are a hair off, so the limit is checked with this much room.
export const TIME_SLACK = 1e-6;

// The root notes offered when choosing a key, as Windows offers them ("C sharp or D flat"): the key's own name
// then uses whichever spelling its key signature needs.
export const KEY_ROOTS = TONIC_NAMES;
// The 15 scales, named as on Windows (theory.py): Major, Natural Minor, Dorian and so on.
export const KEY_SCALES = SCALE_NAMES;
export { scaleWord, scaleIntervals };

// General MIDI programs, 16 families of 8.
export const GM_FAMILIES = [
  'Piano', 'Chromatic Percussion', 'Organ', 'Guitar', 'Bass', 'Strings', 'Ensemble', 'Brass',
  'Reed', 'Pipe', 'Synth Lead', 'Synth Pad', 'Synth Effects', 'Ethnic', 'Percussive', 'Sound Effects',
];
export const GM_PROGRAMS = [
  'Acoustic Grand Piano', 'Bright Acoustic Piano', 'Electric Grand Piano', 'Honky-tonk Piano', 'Electric Piano 1', 'Electric Piano 2', 'Harpsichord', 'Clavinet',
  'Celesta', 'Glockenspiel', 'Music Box', 'Vibraphone', 'Marimba', 'Xylophone', 'Tubular Bells', 'Dulcimer',
  'Drawbar Organ', 'Percussive Organ', 'Rock Organ', 'Church Organ', 'Reed Organ', 'Accordion', 'Harmonica', 'Tango Accordion',
  'Acoustic Guitar (nylon)', 'Acoustic Guitar (steel)', 'Electric Guitar (jazz)', 'Electric Guitar (clean)', 'Electric Guitar (muted)', 'Overdriven Guitar', 'Distortion Guitar', 'Guitar Harmonics',
  'Acoustic Bass', 'Electric Bass (finger)', 'Electric Bass (pick)', 'Fretless Bass', 'Slap Bass 1', 'Slap Bass 2', 'Synth Bass 1', 'Synth Bass 2',
  'Violin', 'Viola', 'Cello', 'Contrabass', 'Tremolo Strings', 'Pizzicato Strings', 'Orchestral Harp', 'Timpani',
  'String Ensemble 1', 'String Ensemble 2', 'Synth Strings 1', 'Synth Strings 2', 'Choir Aahs', 'Voice Oohs', 'Synth Voice', 'Orchestra Hit',
  'Trumpet', 'Trombone', 'Tuba', 'Muted Trumpet', 'French Horn', 'Brass Section', 'Synth Brass 1', 'Synth Brass 2',
  'Soprano Sax', 'Alto Sax', 'Tenor Sax', 'Baritone Sax', 'Oboe', 'English Horn', 'Bassoon', 'Clarinet',
  'Piccolo', 'Flute', 'Recorder', 'Pan Flute', 'Blown Bottle', 'Shakuhachi', 'Whistle', 'Ocarina',
  'Lead 1 (square)', 'Lead 2 (sawtooth)', 'Lead 3 (calliope)', 'Lead 4 (chiff)', 'Lead 5 (charang)', 'Lead 6 (voice)', 'Lead 7 (fifths)', 'Lead 8 (bass + lead)',
  'Pad 1 (new age)', 'Pad 2 (warm)', 'Pad 3 (polysynth)', 'Pad 4 (choir)', 'Pad 5 (bowed)', 'Pad 6 (metallic)', 'Pad 7 (halo)', 'Pad 8 (sweep)',
  'FX 1 (rain)', 'FX 2 (soundtrack)', 'FX 3 (crystal)', 'FX 4 (atmosphere)', 'FX 5 (brightness)', 'FX 6 (goblins)', 'FX 7 (echoes)', 'FX 8 (sci-fi)',
  'Sitar', 'Banjo', 'Shamisen', 'Koto', 'Kalimba', 'Bag pipe', 'Fiddle', 'Shanai',
  'Tinkle Bell', 'Agogo', 'Steel Drums', 'Woodblock', 'Taiko Drum', 'Melodic Tom', 'Synth Drum', 'Reverse Cymbal',
  'Guitar Fret Noise', 'Breath Noise', 'Seashore', 'Bird Tweet', 'Telephone Ring', 'Helicopter', 'Applause', 'Gunshot',
];
// Drum kits: bank 128, General MIDI programs.
export const DRUM_KITS = [
  { name: 'Standard', program: 0 }, { name: 'Room', program: 8 }, { name: 'Power', program: 16 },
  { name: 'Electronic', program: 24 }, { name: 'Analog', program: 25 }, { name: 'Jazz', program: 32 },
  { name: 'Brush', program: 40 }, { name: 'Orchestra', program: 48 }, { name: 'SFX', program: 56 },
];

export function isDrumKit(instrument) { return instrument && instrument.bank === 128; }

// A new track's volume (Windows 0.9.15; Russell, 16 Nov 2026: "quieter starting levels for new tracks in new
// projects", with the safety limiter): 70 in projects made from now on, 2.3 dB quieter than 80, so three or four
// instruments playing held chords stay under full scale. A project saved before has none and keeps 80 for the tracks
// added to it, so an older song's new tracks match its others.
export const NEW_TRACK_VOLUME = 70, OLD_TRACK_VOLUME = 80;
// A saved new-track volume (0 to 100), or OLD_TRACK_VOLUME for anything that is not a number (song.py, _track_volume).
export function cleanTrackVolume(raw) {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return OLD_TRACK_VOLUME;
  const r = Math.round(raw), whole = Math.abs(raw % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r; // (Python's round)
  return Math.max(0, Math.min(100, whole));
}
// The volume a track added to this song starts at.
export function trackVolumeOf(song) { return song && song.track_volume !== undefined ? cleanTrackVolume(song.track_volume) : OLD_TRACK_VOLUME; }

export function newSong(opts = {}) {
  const tempo = opts.tempo ?? 120, num = opts.beatsPerBar ?? 4, den = opts.beatUnit ?? 4;
  return {
    format: FORMAT,
    version: FILE_VERSION,
    title: opts.title || 'Untitled',
    next_track_id: 1,
    track_volume: NEW_TRACK_VOLUME, // the volume a track added to this song starts at (saved with it)
    timeline: {
      tempos: [{ bar: 1, beat: 1, bpm: tempo }],
      time_signatures: [{ bar: 1, num, den }],
      keys: [{ bar: 1, tonic: opts.keyRoot ?? 0, scale: KEY_SCALES.includes(opts.keyScale) ? opts.keyScale : 'Major' }],
    },
    sections: [[8, true, '']], // [length in bars, automatic, name]; an empty name reads as "Section N"
    chords: [],
    place: { tick: 0, track: 0 },
    strips: null, // your own 8 chord strips [root, chord type, bass or null], or null: the key's own chords
    tracks: [],
  };
}

export function newTrack(song, kind, instrument) {
  const id = song.next_track_id++;
  const t = {
    id, kind, // 'instrument' | 'audio' | 'player'
    name: '',
    instrument: instrument || { bank: 0, program: 0, name: GM_PROGRAMS[0] },
    volume: trackVolumeOf(song), pan: 0, mute: false, solo: false,
    notes: [], // [tick, length, pitch, velocity]
    regions: [], note_regions: [], effects: [], automation: [], kit_levels: {},
    stereo: false, monitor: false,
  };
  // A new track is named after its instrument's family (Piano, Guitar,
  // Bass), or Drums for a kit, with a number when the name is taken.
  if (kind === 'audio') { t.name = nextName(song, 'Audio'); t.instrument = null; }
  else { const f = familyOf(t.instrument); t.name = nextName(song, f === DRUM_FAMILY ? 'Drums' : f); }
  return t;
}

function nextName(song, base) {
  const taken = new Set(song.tracks.map((t) => t.name));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

// ---- Timing -------------------------------------------------------------

export function timeSigAt(song, bar) {
  let sig = song.timeline.time_signatures[0];
  for (const s of song.timeline.time_signatures) if (s.bar <= bar) sig = s;
  return sig;
}
export function ticksPerBeat(sig) { return PPQ * 4 / sig.den; }
export function ticksPerBar(sig) { return ticksPerBeat(sig) * sig.num; }

export function barStartTick(song, bar) {
  let tick = 0;
  for (let b = 1; b < bar; b++) tick += ticksPerBar(timeSigAt(song, b));
  return tick;
}
export function totalBars(song) { return song.sections.reduce((n, s) => n + s[0], 0); }
// The written notes on all tracks together.
export function noteCount(song) { let n = 0; for (const t of song.tracks) if (t.kind !== 'audio' && t.notes) n += t.notes.length; return n; }
// Why a song is past what the web edition allows, or null (decided 28 October 2026): at most 100,000 notes, 30
// minutes of playing time, and Windows' 9999 bars as an outer guard. Returns { kind: 'bars' | 'notes' | 'minutes',
// words, minutes (how long it would be, rounded up) }. The length is the end of the last section, which by then
// holds every note, recording and loop repeat; contentEnd: the tick where the last of those ends, for the one case
// in which the last section could not grow to hold it (the last bar a song can have).
export function overLimits(song, contentEnd = 0) {
  if (totalBars(song) > LIMITS.bars || contentEnd > barStartTick(song, LIMITS.bars + 1)) return { kind: 'bars', words: `A song can be at most ${LIMITS.bars} bars long, so that was not done: it would reach past bar ${LIMITS.bars}.` };
  if (noteCount(song) > LIMITS.notes) return { kind: 'notes', words: `A song can have up to ${LIMITS.notes.toLocaleString('en-US')} notes, so that was not done.` };
  const seconds = tickToSeconds(song, songEndTick(song));
  if (seconds > LIMITS.minutes * 60 + TIME_SLACK) { const minutes = Math.ceil(seconds / 60 - 1e-9); return { kind: 'minutes', minutes, seconds, words: `A song can be at most ${LIMITS.minutes} minutes long, so that was not done: it would reach ${minutes} minutes.` }; }
  return null;
}
export function songEndTick(song) { return barStartTick(song, totalBars(song) + 1); }

// Position from a tick: bar (1-based), beat (1-based, decimal).
export function positionAt(song, tick) {
  let bar = 1, t = 0;
  for (;;) {
    const tpb = ticksPerBar(timeSigAt(song, bar));
    if (tick < t + tpb || bar >= LIMITS.bars) {
      const sig = timeSigAt(song, bar);
      const beat = 1 + (tick - t) / ticksPerBeat(sig);
      return { bar, beat, sig };
    }
    t += tpb; bar++;
  }
}
// Beats are shown to two decimals at most: "1", "2.5", "4.24".
export function beatText(beat) { return String(Math.round(beat * 100) / 100); }

// ---- Positions in words, as Windows says them (timeline.py) -------------------
// 2.0 -> "2", 2.5 -> "2.5", 2.333333 -> "2.333".
export function formatNumber(value) {
  const text = pyRound(Number(value), 3).toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  return text === '-0' || text === '' ? '0' : text;
}
// The tick of a bar and beat (beat 1.5 is halfway through the first beat), rounded as Windows rounds it.
export function positionToTick(song, bar, beat = 1) {
  bar = Math.trunc(bar);
  return pyRound(barStartTick(song, bar) + (Number(beat) - 1) * ticksPerBeat(timeSigAt(song, bar)));
}
// "Bar 5, beat 2.5". A place between two ticks counts as its nearest tick.
export function describePosition(song, tick) {
  const p = positionAt(song, pyRound(tick));
  return `Bar ${p.bar}, beat ${formatNumber(p.beat)}`;
}
// (bar, beat) rounded to two decimals the way the beat boxes show them: a moment just before a bar line is beat 1
// of the next bar, not beat 5 of a bar of 4.
export function barAndBeat(song, tick) {
  let { bar, beat } = positionAt(song, pyRound(tick));
  beat = pyRound(beat, 2);
  if (beat >= timeSigAt(song, bar).num + 1) { bar += 1; beat = 1; }
  return [bar, beat];
}
// "bar 9" on a bar line, otherwise "bar 5 beat 2.5" (beats rounded to hundredths).
export function spokenBarPosition(song, tick) {
  const [bar, beat] = barAndBeat(song, tick);
  return beat === 1 ? `bar ${bar}` : `bar ${bar} beat ${formatNumber(beat)}`;
}

export function tempoAt(song, tick) {
  let bpm = song.timeline.tempos[0].bpm;
  for (const tp of song.timeline.tempos) {
    const st = barStartTick(song, tp.bar) + (tp.beat - 1) * ticksPerBeat(timeSigAt(song, tp.bar));
    if (st <= tick) bpm = tp.bpm;
  }
  return bpm;
}
export function keyAt(song, bar) {
  let k = song.timeline.keys[0];
  for (const key of song.timeline.keys) if (key.bar <= bar) k = key;
  return k;
}
export function keyName(k) { return keyNameOf(k.tonic, k.scale); }

// Seconds from the start for a tick, following every tempo change.
export function tickToSeconds(song, tick) {
  const changes = song.timeline.tempos.map((tp) => ({
    tick: barStartTick(song, tp.bar) + (tp.beat - 1) * ticksPerBeat(timeSigAt(song, tp.bar)), bpm: tp.bpm,
  })).sort((a, b) => a.tick - b.tick);
  let secs = 0, at = 0, bpm = changes[0]?.bpm ?? 120;
  for (const c of changes) {
    if (c.tick >= tick) break;
    if (c.tick > at) { secs += (c.tick - at) / PPQ * 60 / bpm; at = c.tick; }
    bpm = c.bpm;
  }
  secs += (tick - at) / PPQ * 60 / bpm;
  return secs;
}
export function secondsToTick(song, secs) {
  // Simple search; songs are at most 30 minutes.
  let lo = 0, hi = songEndTick(song) + PPQ * 4;
  while (lo < hi) { const mid = Math.floor((lo + hi) / 2); if (tickToSeconds(song, mid) < secs) lo = mid + 1; else hi = mid; }
  return lo;
}

// ---- Sections -----------------------------------------------------------

export function sectionAt(song, bar) {
  let start = 1;
  for (let i = 0; i < song.sections.length; i++) {
    const [len, automatic, name] = song.sections[i];
    if (bar < start + len || i === song.sections.length - 1) return { index: i, start, end: start + len - 1, length: len, automatic, name: sectionName(song, i) };
    start += len;
  }
  return null;
}
export function sectionName(song, i) { return song.sections[i][2] || `Section ${i + 1}`; }


export function sectionStartBar(song, index) {
  let start = 1;
  for (let i = 0; i < index; i++) start += song.sections[i][0];
  return start;
}

// Windows' describe_bar: where a bar sits in its section.
export function describeBar(song, bar) {
  const s = sectionAt(song, bar);
  if (!s) return `Bar ${bar}`;
  if (s.length === 1 && bar === s.start) return `Bar ${bar}, start and end of ${s.name}`;
  if (bar === s.start) return `Bar ${bar}, start of ${s.name}`;
  if (bar === s.end) return `Bar ${bar}, end of ${s.name}`;
  return `Bar ${bar}`;
}

// Grow the last Automatic section so it holds a tick (as Windows does when a
// take runs past the end). Returns true when the song grew.
export function growToHold(song, tick) {
  const last = song.sections[song.sections.length - 1];
  if (!last[1]) return false;
  let grew = false;
  while (songEndTick(song) < tick && totalBars(song) < LIMITS.bars) { last[0] += 1; grew = true; }
  return grew;
}

// ---- Describing tracks (song.py, describe) ------------------------------

export function panText(pan) {
  if (pan === 0) return 'center';
  return `${Math.abs(pan)} percent ${pan < 0 ? 'left' : 'right'}`;
}

// silent: the track's instrument is a guitar pack's while the packs are not both added (js/players/session.js).
export function describeTrack(song, index, selected, silent = false) {
  const t = song.tracks[index];
  const parts = [`${index + 1}. ${t.name}`];
  if (t.kind === 'audio') {
    parts.push('audio track');
    parts.push(`${t.regions.length} recording${t.regions.length === 1 ? '' : 's'}`);
  } else {
    parts.push(silent ? `${t.instrument.name}, silent: needs guitar packs` : t.instrument.name);
    const players = t.note_regions.filter((r) => r[4]).length;
    if (players) parts.push(`${players} rhythm player region${players === 1 ? '' : 's'}`);
    if (!players || t.notes.length) parts.push(`${t.notes.length} note${t.notes.length === 1 ? '' : 's'}`);
  }
  parts.push(`volume ${t.volume}`, `pan ${panText(t.pan)}`);
  if (t.effects.length) {
    const off = t.effects.filter((e) => e.on === false).length;
    parts.push(`${t.effects.length} effect${t.effects.length === 1 ? '' : 's'}${off ? `, ${off} off` : ''}`);
  }
  const kinds = []; // the lanes that are on and have points
  for (const lane of t.automation || []) {
    const word = lane.target === 'volume' || lane.target === 'pan' ? lane.target : 'effects';
    if (lane.points.length && lane.on !== false && !kinds.includes(word)) kinds.push(word);
  }
  if (kinds.length) parts.push(`automation: ${kinds.join(', ')}`);
  if (t.mute) parts.push('muted');
  if (t.solo) parts.push('solo');
  if (selected) parts.push('selected');
  return parts.join(', ');
}

// What a track holds, for the Delete question.
// (ui/main_window.py, delete_track: a rhythm player's notes are made as it plays, so its regions are counted
// instead; a plain region of notes is not a rhythm player region.)
export function trackHolds(t) {
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (t.kind === 'audio') return count(t.regions.length, 'recording');
  const players = t.note_regions.filter((r) => r[4]).length;
  const holds = t.notes.length || !players ? [count(t.notes.length, 'note')] : [];
  if (players) holds.push(count(players, 'rhythm player region'));
  return holds.join(' and ');
}

// ---- Checking a loaded song (song.py, from_dict) -----------------------

// A song's tempo, time signature and key changes as they are when it is opened: every one checked, in order and one
// for each place, as Windows does (timeline.py, rebuild); a timeline that makes no sense is damaged. One thing is
// mended instead: a tempo change on a beat its bar does not have (an earlier build could leave one behind a time
// signature change) goes to that bar's last beat.
function checkTimeline(tl) {
  const whole = (x) => Number.isInteger(x);
  for (const name of ['tempos', 'time_signatures', 'keys']) if (!Array.isArray(tl[name]) || tl[name].some((c) => !c || typeof c !== 'object')) throw new Error('damaged');
  if (!tl.tempos.length) tl.tempos = [{ bar: 1, beat: 1, bpm: 120 }];
  if (!tl.time_signatures.length) tl.time_signatures = [{ bar: 1, num: 4, den: 4 }];
  if (!tl.keys.length) tl.keys = [{ bar: 1, tonic: 0, scale: 'Major' }];
  if (tl.time_signatures.some((t) => !whole(t.bar) || t.bar < 1 || !whole(t.num) || t.num < 1 || t.num > 32 || ![1, 2, 4, 8, 16, 32].includes(t.den))) throw new Error('damaged');
  if (tl.keys.some((k) => !whole(k.bar) || k.bar < 1 || !whole(k.tonic) || k.tonic < 0 || k.tonic > 11 || !KEY_SCALES.includes(k.scale))) throw new Error('damaged');
  if (tl.tempos.some((t) => !whole(t.bar) || t.bar < 1 || !Number.isFinite(t.beat) || t.beat < 1 || !Number.isFinite(t.bpm) || t.bpm < 20 || t.bpm > 400)) throw new Error('damaged');
  const sigs = [...tl.time_signatures].sort((a, b) => a.bar - b.bar);
  const beatsAt = (bar) => { let found = sigs[0].bar === 1 ? sigs[0] : { num: 4 }; for (const t of sigs) if (t.bar <= bar) found = t; return found.num; };
  for (const t of tl.tempos) { const beats = beatsAt(t.bar); if (t.beat >= beats + 1) t.beat = beats; }
  try { rebuildTimeline(tl); } catch (e) { throw new Error('damaged'); }
}

export function checkSong(data) {
  if (!data || typeof data !== 'object') throw new Error('not an object');
  if (data.format === WINDOWS_FORMAT) throw new Error('windows');
  if (data.format !== FORMAT) throw new Error('not a project');
  if (typeof data.version !== 'number') throw new Error('damaged');
  if (data.version > FILE_VERSION) throw new Error('newer');
  const song = upgrade(data);
  if (!Array.isArray(song.tracks) || !song.timeline || !Array.isArray(song.sections)) throw new Error('damaged');
  checkTimeline(song.timeline);
  if (song.tracks.length > LIMITS.tracks) throw new Error('damaged');
  if (totalBars(song) > LIMITS.bars) throw new Error('damaged');
  if (song.tracks.some((t) => !t || !Array.isArray(t.notes))) throw new Error('damaged');
  if (noteCount(song) > LIMITS.notes) throw new Error('damaged');
  for (const t of song.tracks) {
    if (!Array.isArray(t.effects) || t.effects.length > LIMITS.effectsPerTrack) throw new Error('damaged');
    t.regions ??= []; t.note_regions ??= []; t.automation ??= []; t.kit_levels ??= {};
    // unknown or damaged effects and lanes are dropped, and damaged values become defaults, as on Windows
    t.effects = cleanEffects(t.effects, t.kind === 'audio' ? 'audio' : 'instrument');
    t.automation = cleanLanes(t.automation, t);
  }
  if (tickToSeconds(song, songEndTick(song)) > LIMITS.minutes * 60 + TIME_SLACK) throw new Error('damaged');
  song.chords = cleanChords(song.chords);
  if (song.chords.some((c) => c.tick > barStartTick(song, LIMITS.bars + 1))) throw new Error('damaged');
  song.strips = validStrips(song.strips);
  // (a project saved before has none: its new tracks start at 80, as its others did)
  song.track_volume = cleanTrackVolume(song.track_volume);
  return song;
}

// The chord track of a file: one change for each moment, in song order (chords.py, ChordChange.from_list). A chord
// type this edition does not know becomes major, as on Windows; a change before the song makes the file damaged.
export function cleanChords(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('damaged');
  const byTick = new Map();
  for (const item of raw) {
    const c = Array.isArray(item) ? { tick: item[0], root: item[1], quality: item[2], bass: item[3] } : item;
    if (!c || typeof c !== 'object' || !Number.isFinite(c.tick) || !Number.isFinite(c.root)) throw new Error('damaged');
    const tick = Math.trunc(c.tick);
    if (tick < 0) throw new Error('damaged');
    const mod = (n) => ((Math.trunc(n) % 12) + 12) % 12;
    if (c.bass !== null && c.bass !== undefined && !Number.isFinite(c.bass)) throw new Error('damaged');
    byTick.set(tick, { tick, root: mod(c.root), quality: QUALITY_KEYS.includes(c.quality) ? c.quality : 'major', bass: c.bass === null || c.bass === undefined ? null : mod(c.bass) });
  }
  return [...byTick.keys()].sort((a, b) => a - b).map((t) => byTick.get(t));
}
// Your own 8 chord strips [root 0 to 11, chord type, bass 0 to 11 or null], or null: the key's own chords
// (anything damaged: the key's, as on Windows).
export function validStrips(raw) {
  if (!Array.isArray(raw) || raw.length !== 8) return null;
  const strips = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length !== 3) return null;
    const [root, quality, bass] = item;
    if (typeof root !== 'number' || !Number.isFinite(root) || !QUALITY_KEYS.includes(quality)) return null;
    if (bass !== null && (typeof bass !== 'number' || !Number.isFinite(bass))) return null;
    const mod = (n) => ((Math.trunc(n) % 12) + 12) % 12;
    strips.push([mod(root), quality, bass === null ? null : mod(bass)]);
  }
  return strips;
}

// Older files are upgraded one version at a time; nothing is written until saved.
function upgrade(data) {
  const song = structuredClone(data);
  // Version 1 is the first version, so there is nothing to upgrade yet.
  return song;
}

// ---- Timing, worked out once ------------------------------------------------
// The functions above walk the bars each time they are asked, which is fine
// for one answer. Building the playback data asks thousands of times, so this
// keeps the bar and tempo tables of a song as it is at one moment. Make a new
// one after the song changes.
export class Timing {
  constructor(song, rate = 48000) {
    this.rate = rate;
    const sigs = [...song.timeline.time_signatures].sort((a, b) => a.bar - b.bar);
    if (!sigs.length || sigs[0].bar > 1) sigs.unshift({ bar: 1, num: sigs[0]?.num ?? 4, den: sigs[0]?.den ?? 4 });
    this.sigs = sigs; this.sigTick = [];
    let tick = 0;
    for (let i = 0; i < sigs.length; i++) {
      if (i) tick += (sigs[i].bar - sigs[i - 1].bar) * ticksPerBar(sigs[i - 1]);
      this.sigTick.push(tick);
    }
    this.bars = totalBars(song);
    this.endTick = this.barTick(this.bars + 1);
    // (the sums below are done exactly as Windows' timeline.py does them, so a tick lands on the same sample in both editions)
    const tempos = song.timeline.tempos.map((tp) => ({ tick: pyRound(this.barTick(tp.bar) + (tp.beat - 1) * ticksPerBeat(this.sigAt(tp.bar))), bpm: tp.bpm })).sort((a, b) => a.tick - b.tick);
    if (!tempos.length) tempos.push({ tick: 0, bpm: 120 });
    tempos[0] = { tick: Math.min(0, tempos[0].tick), bpm: tempos[0].bpm };
    this.tempoTicks = tempos.map((t) => t.tick); this.tempoBpms = tempos.map((t) => t.bpm);
    this.tempoSpt = tempos.map((t) => 60.0 / (t.bpm * PPQ)); // seconds per tick
    this.tempoSecs = [];
    let secs = 0;
    for (let i = 0; i < tempos.length; i++) {
      if (i) secs += (tempos[i].tick - tempos[i - 1].tick) * this.tempoSpt[i - 1];
      this.tempoSecs.push(secs);
    }
  }
  sigAt(bar) { let k = this.sigs.length - 1; while (k > 0 && this.sigs[k].bar > bar) k--; return this.sigs[k]; }
  // The tick a bar starts on. Bars before bar 1 (a count-in) carry on backwards in the first time signature.
  barTick(bar) { let k = this.sigs.length - 1; while (k > 0 && this.sigs[k].bar > bar) k--; return this.sigTick[k] + (bar - this.sigs[k].bar) * ticksPerBar(this.sigs[k]); }
  barAt(tick) { let k = this.sigs.length - 1; while (k > 0 && this.sigTick[k] > tick) k--; return this.sigs[k].bar + Math.floor((tick - this.sigTick[k]) / ticksPerBar(this.sigs[k])); }
  position(tick) { const bar = this.barAt(tick), sig = this.sigAt(bar); return { bar, beat: 1 + (tick - this.barTick(bar)) / ticksPerBeat(sig), sig }; }
  tickToSeconds(tick) { let k = this.tempoTicks.length - 1; while (k > 0 && this.tempoTicks[k] > tick) k--; return this.tempoSecs[k] + (tick - this.tempoTicks[k]) * this.tempoSpt[k]; }
  secondsToTick(secs) { let k = this.tempoSecs.length - 1; while (k > 0 && this.tempoSecs[k] > secs) k--; return this.tempoTicks[k] + (secs - this.tempoSecs[k]) / this.tempoSpt[k]; }
  tickToSample(tick) { return pyRound(this.tickToSeconds(tick) * this.rate); }
  sampleToTick(sample) { return this.secondsToTick(sample / this.rate); }
  tempoAt(tick) { let k = this.tempoTicks.length - 1; while (k > 0 && this.tempoTicks[k] > tick) k--; return this.tempoBpms[k]; }
}

// The timeline's changes in order, one for each place (the last one given wins), with a first one at the start of
// the song: what the Windows timeline does whenever it is rebuilt (timeline.py, rebuild). A tempo change on a beat
// its bar does not have is refused in the Windows words.
export function rebuildTimeline(tl) {
  const dedupe = (items, key) => { const out = []; for (const item of items) { if (out.length && key(out[out.length - 1]) === key(item)) out[out.length - 1] = item; else out.push(item); } return out; };
  const sigs = dedupe([...tl.time_signatures].sort((a, b) => a.bar - b.bar), (t) => t.bar);
  if (sigs[0].bar !== 1) sigs.unshift({ bar: 1, num: 4, den: 4 });
  const keys = dedupe([...tl.keys].sort((a, b) => a.bar - b.bar), (k) => k.bar);
  if (keys[0].bar !== 1) keys.unshift({ bar: 1, tonic: 0, scale: 'Major' });
  const bars = new Timing({ timeline: { time_signatures: sigs, tempos: [{ bar: 1, beat: 1, bpm: 120 }], keys }, sections: [[1, false, '']] });
  const tickOf = (t) => pyRound(bars.barTick(t.bar) + (t.beat - 1) * ticksPerBeat(bars.sigAt(t.bar)));
  for (const t of tl.tempos) {
    const beats = bars.sigAt(t.bar).num;
    if (!(t.beat >= 1 && t.beat < beats + 1)) throw new Refusal(`Bar ${t.bar} has ${beats} beats, so a tempo change there must be on beat 1 to ${beats}`);
  }
  const tempos = dedupe([...tl.tempos].sort((a, b) => tickOf(a) - tickOf(b)), tickOf);
  if (tickOf(tempos[0]) !== 0) tempos.unshift({ bar: 1, beat: 1, bpm: tempos[0].bpm });
  tl.time_signatures = sigs; tl.keys = keys; tl.tempos = tempos;
  return tl;
}

// The tick of the last bar line at or before `seconds` of playing time (for a Timing): where something brought in
// is cut so the song stays within its longest playing time.
export function barLineWithin(timing, seconds) {
  let bar = timing.barAt(Math.max(0, Math.floor(timing.secondsToTick(seconds))));
  while (timing.tickToSeconds(timing.barTick(bar + 1)) <= seconds + TIME_SLACK) bar += 1; // (exactly on the next bar line)
  while (bar > 1 && timing.tickToSeconds(timing.barTick(bar)) > seconds + TIME_SLACK) bar -= 1;
  return timing.barTick(bar);
}

// The tracks that are heard: solo wins over mute.
export function audibleTracks(song) {
  const anySolo = song.tracks.some((t) => t.solo);
  return song.tracks.filter((t) => (anySolo ? t.solo && !t.mute : !t.mute));
}

// Recordings on audio tracks are kept in the same list form as Windows:
// [tick, takes, active take, gain in dB, layer, mute, offset, length, loops].
// A take is [file name in the project, frames, channels].
export const A = { TICK: 0, TAKES: 1, ACTIVE: 2, GAIN: 3, LAYER: 4, MUTE: 5, OFFSET: 6, LENGTH: 7, LOOPS: 8 };
export const AUDIO_RATE = 48000;
export function audioTake(region) { return region[A.TAKES][region[A.ACTIVE]] || null; }
// How many frames of the recording play once (after trimming).
export function audioFrames(region) {
  const take = audioTake(region); if (!take) return 0;
  const available = Math.max(0, take[1] - region[A.OFFSET]);
  return region[A.LENGTH] ? Math.min(available, region[A.LENGTH]) : available;
}
export function audioEndTick(timing, region) { return pyRound(timing.secondsToTick(timing.tickToSeconds(region[A.TICK]) + audioFrames(region) / AUDIO_RATE)); }
