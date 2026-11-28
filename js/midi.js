// Standard MIDI Files: the bridge between the web edition and Musician Forge for Windows.
// This file is a port of the Windows midifile.py (export) and midiimport.py (reading), and
// shares every Musician Forge convention with them, so a file one edition writes the other
// reads back whole.
//
// Export writes a type 1 MIDI file at 960 ticks per quarter note:
// - Track 1 (the "conductor") holds the song title, every tempo change, every time signature
//   change, every key signature change, and a marker at the start of each song section: only
//   what other programs put on their own tempo, signature and marker tracks.
// - Then one track per instrument track, with its name, instrument (program change), volume,
//   pan and notes. Drum kit tracks use MIDI channel 10; other tracks use the remaining channels.
// - Instruments are written as their General MIDI numbers and names, so other programs choose
//   the right kind of sound; a text event keeps the exact instrument, for Musician Forge's own
//   import.
// - Drum tracks: the splash and the china are written as the crash, and the second ride as the
//   ride, since other programs' kits often lack them.
// - The chord track, if the song has one, is a silent track of its own: each chord held as
//   notes and named in a lyric event.
// - No note sounds after the music ends: the chord track stops with the last note (or
//   recording). Sections, tempos and keys all come across.
//
// Import reads type 0 and type 1 MIDI files (and RIFF RMID files, which wrap one), at any
// timing resolution: a track for each MIDI track that has notes, split by channel when a track
// holds several; channel 10 becomes a drum track; and the song's timeline, from the file's
// tempos, time signatures, key signatures and markers.

import { PPQ, barStartTick, sectionStartBar, songEndTick, sectionName, positionToTick, Timing, audioEndTick, formatNumber, LIMITS } from './song.js';
import { accidentals, isMinorLike, SCALE_NAMES } from './players/theory.js';
import * as Ch from './players/chords.js';
import { valueAt } from './automation.js';
import { pyRound } from './effects.js';
import { audioRegionRepeats } from './regions.js';

export const DRUM_CHANNEL = 9;
const MELODIC_CHANNELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];

export const GM_NAMES = [
  'Acoustic Grand Piano', 'Bright Acoustic Piano', 'Electric Grand Piano', 'Honky-tonk Piano', 'Electric Piano 1',
  'Electric Piano 2', 'Harpsichord', 'Clavi', 'Celesta', 'Glockenspiel', 'Music Box', 'Vibraphone', 'Marimba',
  'Xylophone', 'Tubular Bells', 'Dulcimer', 'Drawbar Organ', 'Percussive Organ', 'Rock Organ', 'Church Organ',
  'Reed Organ', 'Accordion', 'Harmonica', 'Tango Accordion', 'Acoustic Guitar (nylon)', 'Acoustic Guitar (steel)',
  'Electric Guitar (jazz)', 'Electric Guitar (clean)', 'Electric Guitar (muted)', 'Overdriven Guitar',
  'Distortion Guitar', 'Guitar Harmonics', 'Acoustic Bass', 'Electric Bass (finger)', 'Electric Bass (pick)',
  'Fretless Bass', 'Slap Bass 1', 'Slap Bass 2', 'Synth Bass 1', 'Synth Bass 2', 'Violin', 'Viola', 'Cello',
  'Contrabass', 'Tremolo Strings', 'Pizzicato Strings', 'Orchestral Harp', 'Timpani', 'String Ensemble 1',
  'String Ensemble 2', 'SynthStrings 1', 'SynthStrings 2', 'Choir Aahs', 'Voice Oohs', 'Synth Voice',
  'Orchestra Hit', 'Trumpet', 'Trombone', 'Tuba', 'Muted Trumpet', 'French Horn', 'Brass Section', 'SynthBrass 1',
  'SynthBrass 2', 'Soprano Sax', 'Alto Sax', 'Tenor Sax', 'Baritone Sax', 'Oboe', 'English Horn', 'Bassoon',
  'Clarinet', 'Piccolo', 'Flute', 'Recorder', 'Pan Flute', 'Blown Bottle', 'Shakuhachi', 'Whistle', 'Ocarina',
  'Lead 1 (square)', 'Lead 2 (sawtooth)', 'Lead 3 (calliope)', 'Lead 4 (chiff)', 'Lead 5 (charang)',
  'Lead 6 (voice)', 'Lead 7 (fifths)', 'Lead 8 (bass + lead)', 'Pad 1 (new age)', 'Pad 2 (warm)',
  'Pad 3 (polysynth)', 'Pad 4 (choir)', 'Pad 5 (bowed)', 'Pad 6 (metallic)', 'Pad 7 (halo)', 'Pad 8 (sweep)',
  'FX 1 (rain)', 'FX 2 (soundtrack)', 'FX 3 (crystal)', 'FX 4 (atmosphere)', 'FX 5 (brightness)',
  'FX 6 (goblins)', 'FX 7 (echoes)', 'FX 8 (sci-fi)', 'Sitar', 'Banjo', 'Shamisen', 'Koto', 'Kalimba', 'Bag pipe',
  'Fiddle', 'Shanai', 'Tinkle Bell', 'Agogo', 'Steel Drums', 'Woodblock', 'Taiko Drum', 'Melodic Tom',
  'Synth Drum', 'Reverse Cymbal', 'Guitar Fret Noise', 'Breath Noise', 'Seashore', 'Bird Tweet',
  'Telephone Ring', 'Helicopter', 'Applause', 'Gunshot',
];
const DRUM_BANKS = [128, 120]; // GeneralUser GS's kits, and its copies of them on bank 120
export const GUITAR_PACK_BANKS = [40, 41]; // the distorted guitar packs: program 0 on their own banks
export const DISTORTION_GUITAR = 30;
// General MIDI 2 drum kit numbers. Acoustic kits are written as the Standard kit, the one every program knows as acoustic.
const STANDARD_KIT = 0, ELECTRONIC_KIT = 24, ANALOG_KIT = 25, ORCHESTRA_KIT = 48, SFX_KIT = 56;
const KIT_NAMES = { [STANDARD_KIT]: 'Standard Kit', [ELECTRONIC_KIT]: 'Electronic Kit', [ANALOG_KIT]: 'Analog Kit (808)', [ORCHESTRA_KIT]: 'Orchestra Kit', [SFX_KIT]: 'SFX Kit' };
// Electronic, 808/909, Dance (909), Orchestral, SFX, and the Forge Dubstep, House and Trap kits; every other kit: Standard
const GM_KITS = { 24: ELECTRONIC_KIT, 25: ANALOG_KIT, 26: ELECTRONIC_KIT, 48: ORCHESTRA_KIT, 56: SFX_KIT, 100: ELECTRONIC_KIT, 101: ELECTRONIC_KIT, 102: ANALOG_KIT };

export const KEY_TEXT_PREFIX = 'Musician Forge key: '; // written next to each key signature
export const CHORD_TRACK_NAME = 'Chord track'; // the chord track as a MIDI track of this name
export const CHORD_TEXT_PREFIX = 'Musician Forge chord: '; // ... with this text event at each chord
export const INSTRUMENT_TEXT_PREFIX = 'Musician Forge instrument: '; // the exact instrument of a track
const MIN_NOTE_TICKS = 30;
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
const REPORT_BYTES = 64 * 1024, REPORT_EVENTS = 16384;
const READ_SHARE = 0.5, SETTINGS_SHARE = 0.05, NOTES_SHARE = 0.45;
const MIN_BPM = 20, MAX_BPM = 400, MAX_NUMERATOR = 32;
const VALID_DENOMINATORS = [1, 2, 4, 8, 16, 32];

// Drum sounds other programs' kits most often lack go out as the crash and the ride (drummap.py).
const EXPORT_ROUTES = { 55: 49, 52: 49, 59: 51 }; // splash and china: the crash; the second ride: the ride
export function drumForExport(pitch) { return EXPORT_ROUTES[pitch] ?? pitch; }

export class MidiFileError extends Error {}
// The file cannot be imported; the message says why in plain words.
export class MidiImportError extends Error {}

export function isKit(instrument) { return !!instrument && DRUM_BANKS.includes(instrument.bank); }
// [program, name] of the General MIDI instrument another program should use for this one.
export function generalMidi(instrument) {
  if (isKit(instrument)) { const kit = GM_KITS[instrument.program] ?? STANDARD_KIT; return [kit, KIT_NAMES[kit]]; }
  const program = GUITAR_PACK_BANKS.includes(instrument.bank) ? DISTORTION_GUITAR : instrument.program & 0x7f;
  return [program, GM_NAMES[program]];
}

// ---------------------------------------------------------------------------
// low-level helpers
// ---------------------------------------------------------------------------
export function encodeVarlen(value) {
  if (value < 0) throw new Error('delta times cannot be negative');
  const out = [value & 0x7f];
  value = Math.floor(value / 128);
  while (value) { out.unshift(0x80 | (value & 0x7f)); value = Math.floor(value / 128); }
  return out;
}
const meta = (kind, payload) => [0xff, kind, ...encodeVarlen(payload.length), ...payload];
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n) => [(n >>> 8) & 255, n & 255];
const ascii = (text) => [...text].map((c) => c.charCodeAt(0));
const chunk = (kind, payload) => [...ascii(kind), ...u32(payload.length), ...payload];

// events: [tick, order, bytes]. Sorted, delta-encoded, ended (at endTick, if later).
function trackBytes(events, endTick = null) {
  const sorted = events.map((e, i) => [e, i]).sort((a, b) => a[0][0] - b[0][0] || a[0][1] - b[0][1] || a[1] - b[1]).map((x) => x[0]);
  const out = [];
  let last = 0;
  for (const [tick, , raw] of sorted) {
    const delta = encodeVarlen(tick - last);
    for (const b of delta) out.push(b);
    for (const b of raw) out.push(b);
    last = tick;
  }
  out.push(...encodeVarlen(Math.max(0, (endTick || 0) - last)), ...meta(0x2f, []));
  return out;
}

// Windows' own letters (code page 1252) beyond Latin-1: a curly apostrophe or a dash survives.
const CP1252 = { 0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f };
const CP1252_BACK = Object.fromEntries(Object.entries(CP1252).map(([code, byte]) => [byte, Number(code)]));
// Words for a name or text event: code page 1252 first, a letter it lacks as Latin-1, or as "?". At most 127 bytes.
export function textBytes(value) {
  const out = [];
  for (const char of String(value)) {
    const code = char.codePointAt(0);
    if (code in CP1252) out.push(CP1252[code]);
    else if (code <= 0xff) out.push(code);
    else out.push(0x3f);
  }
  return out.slice(0, 127);
}

// ---------------------------------------------------------------------------
// export
// ---------------------------------------------------------------------------
export function tempoMicroseconds(bpm) { return pyRound(60000000 / Number(bpm)); }
export function volumeToCc(percent) { return Math.max(0, Math.min(127, pyRound(percent * 127 / 100.0))); }
export function panToCc(pan) { return Math.max(0, Math.min(127, pyRound(64 + pan * 63 / 100.0))); }

const notesOf = (track, notesByTrack) => (notesByTrack && notesByTrack.has(track.id) ? notesByTrack.get(track.id) : track.notes);

// Map {track id: [MIDI port, channel]} for each instrument track that plays notes: drums on channel 10, the others
// on the other 15 channels. A track without notes takes no channel, and from the 16th instrument track on the
// tracks go on a second MIDI port (a third from the 31st, and so on), so no two share a channel on one port. A
// second drum track goes on channel 10 of the second port, a third on the third, and so on.
export function midiPlaces(song, notesByTrack = null) {
  const places = new Map();
  let melodicIndex = 0, drumIndex = 0;
  for (const track of song.tracks) {
    if (track.kind === 'audio') continue; // recordings cannot go into a MIDI file
    if (!notesOf(track, notesByTrack).length) continue;
    if (isKit(track.instrument)) { places.set(track.id, [drumIndex, DRUM_CHANNEL]); drumIndex += 1; } else {
      places.set(track.id, [Math.floor(melodicIndex / MELODIC_CHANNELS.length), MELODIC_CHANNELS[melodicIndex % MELODIC_CHANNELS.length]]);
      melodicIndex += 1;
    }
  }
  return places;
}
// How many MIDI ports an export of the song uses (more than 1: more than 15 instrument tracks play notes).
export function portsUsed(song, notesByTrack = null) {
  let most = 0;
  for (const [port] of midiPlaces(song, notesByTrack).values()) most = Math.max(most, port);
  return 1 + most;
}

// The text event that keeps a track's exact instrument, for Musician Forge's own import.
export function instrumentText(bank, program) { return `${INSTRUMENT_TEXT_PREFIX}bank=${Math.trunc(bank)} program=${Math.trunc(program)}`; }
// The text event beside a key signature: the exact key, mode and all. at: the tick of the key signature it belongs
// to, when the text has to be written somewhere else (a key change after the last note).
export function keyText(tonic, scale, at = null) {
  return `${KEY_TEXT_PREFIX}${at !== null ? `at=${Math.trunc(at)} ` : ''}tonic=${((Math.trunc(tonic) % 12) + 12) % 12} scale=${scale}`;
}

// The notes as Musician Forge plays them: one that is still sounding when the same pitch is struck again ends there
// (of two starting together, the longer one plays), so another program plays the file the same way.
export function endAtRestrike(notes) {
  const ordered = notes.map((n, i) => [n, i]).sort((a, b) => a[0][2] - b[0][2] || a[0][0] - b[0][0] || a[0][1] - b[0][1] || a[1] - b[1]).map((x) => x[0]);
  const result = [];
  for (let k = 0; k < ordered.length; k++) {
    let note = ordered[k];
    const next = k + 1 < ordered.length ? ordered[k + 1] : null;
    if (next !== null && next[2] === note[2] && note[0] + note[1] > next[0]) {
      if (next[0] === note[0]) continue; // the same note twice: the longer one plays
      note = [note[0], next[0] - note[0], note[2], note[3]];
    }
    result.push(note);
  }
  return result.map((n, i) => [n, i]).sort((a, b) => a[0][0] - b[0][0] || a[0][2] - b[0][2] || a[1] - b[1]).map((x) => x[0]);
}

// [tick, value] for a lane: each point, and every sixteenth note along a glide.
export function automationSteps(points, step = PPQ / 4) {
  const result = [[0, points[0][1]]];
  points.forEach(([tick, value, glide], i) => {
    result.push([tick, value]);
    if (glide && i + 1 < points.length) for (let t = tick + step; t < points[i + 1][0]; t += step) result.push([t, valueAt(points, t)]);
  });
  const cleaned = [];
  let last = null;
  for (const [tick, value] of result.map((r, i) => [r, i]).sort((a, b) => a[0][0] - b[0][0] || a[1] - b[1]).map((x) => x[0])) {
    const key = pyRound(value, 3);
    if (key !== last) { cleaned.push([tick, value]); last = key; }
  }
  return cleaned;
}

// Where the music ends: the end of the last note any track plays, or of the last recording (0 if none).
export function musicEnd(song, notesByTrack = null) {
  let end = 0;
  for (const track of song.tracks) {
    if (track.kind === 'audio') continue;
    for (const n of notesOf(track, notesByTrack)) if (n[0] + n[1] > end) end = n[0] + n[1];
  }
  let timing = null;
  for (const track of song.tracks) {
    if (track.kind !== 'audio') continue;
    track.regions.forEach((region, i) => {
      timing ||= new Timing(song);
      end = Math.max(end, audioEndTick(timing, region));
      if (region[4] > 1) end = Math.max(end, audioRegionRepeats(track, i, timing, 0)[1]);
    });
  }
  return end;
}

// The chord track as a MIDI track of its own. MIDI has no chord events, so each chord is held as notes (the bass
// note low, the chord above middle C) and named in a lyric event, which other programs show beside the notes; a
// text event beside it lets Musician Forge's own import bring the chord track back exactly. It is on a channel no
// other track uses (none free: names only), with its volume all the way down, since a chord track guides and does
// not play. No chord sounds after the music ends.
function chordTrackEvents(song, usedChannels, end = null, port = null) {
  const free = MELODIC_CHANNELS.filter((c) => !usedChannels.has(c));
  const ch = free.length ? free[free.length - 1] : null;
  const events = [[0, 0, meta(0x03, textBytes(CHORD_TRACK_NAME))]];
  if (port !== null) events.push([0, 0, meta(0x21, [port])]); // the export uses several MIDI ports
  if (ch !== null) {
    events.push([0, 0, meta(0x04, textBytes(GM_NAMES[0]))]);
    events.push([0, 3, [0xc0 | ch, 0]]); // a piano, if someone turns it up
    events.push([0, 4, [0xb0 | ch, 7, 0]]); // silent, like Musician Forge's chord track
  }
  const changes = Ch.sortChanges(song.chords);
  const stopAt = end || Math.max(0, ...changes.map((c) => c.tick)) + 4 * PPQ;
  for (let k = 0; k < changes.length; k++) {
    const c = changes[k], start = c.tick;
    if (start >= stopAt) break; // a chord where the music has ended is not played
    const stop = k + 1 < changes.length ? Math.min(changes[k + 1].tick, stopAt) : stopAt;
    if (stop <= start) continue;
    events.push([start, 1, meta(0x05, textBytes(Ch.shortName(c, false)))]);
    events.push([start, 2, meta(0x01, textBytes(`${CHORD_TEXT_PREFIX}${c.tick} ${c.root} ${c.quality} ${c.bass === null || c.bass === undefined ? '' : c.bass}`))]);
    if (ch === null) continue;
    const pitches = [...new Set([36 + Ch.bassClass(c), ...Ch.intervals(c).filter((i) => i < 24).map((i) => 60 + c.root + i)])].sort((a, b) => a - b);
    for (let pitch of pitches) {
      pitch = Math.max(0, Math.min(127, pitch));
      events.push([stop, 6, [0x80 | ch, pitch, 64]]);
      events.push([start, 7, [0x90 | ch, pitch, 70]]);
    }
  }
  return trackBytes(events, end);
}

// The whole song as the bytes of a MIDI file. notesByTrack: Map {track id: notes} a track really plays (loops and
// rhythm players included).
export function songToMidiBytes(song, notesByTrack = null, includeChords = true) {
  const tl = song.timeline;
  const conductor = [[0, 0, meta(0x03, textBytes(song.title || 'Musician Forge song'))]];
  for (const ts of [...tl.time_signatures].sort((a, b) => a.bar - b.bar)) {
    const clocks = Math.floor(24 * 4 / ts.den);
    conductor.push([barStartTick(song, ts.bar), 1, meta(0x58, [ts.num, Math.round(Math.log2(ts.den)), Math.max(1, clocks), 8])]);
  }
  const keyTexts = [], exactKeys = [];
  for (const key of [...tl.keys].sort((a, b) => a.bar - b.bar)) {
    const tick = barStartTick(song, key.bar);
    conductor.push([tick, 2, meta(0x59, [accidentals(key.tonic, key.scale) & 0xff, isMinorLike(key.scale) ? 1 : 0])]);
    // the exact key too (a key signature cannot say "Dorian"), for Musician Forge's own import. It goes in a track
    // of music, not here: this track holds only what other programs put on their tempo, signature and marker tracks
    keyTexts.push([tick, 2, meta(0x01, textBytes(keyText(key.tonic, key.scale)))]);
    exactKeys.push([tick, key.tonic, key.scale]);
  }
  for (const tempo of tl.tempos) {
    const micros = tempoMicroseconds(tempo.bpm);
    conductor.push([positionToTick(song, tempo.bar, tempo.beat), 3, meta(0x51, [(micros >> 16) & 255, (micros >> 8) & 255, micros & 255])]);
  }
  song.sections.forEach((section, index) => { conductor.push([barStartTick(song, sectionStartBar(song, index)), 4, meta(0x06, textBytes(sectionName(song, index)))]); });
  // the conductor track ends where the song ends, so the last section keeps its length when imported again
  const end = songEndTick(song);
  const chunks = [trackBytes(conductor, end)];

  const places = midiPlaces(song, notesByTrack);
  const severalPorts = [...places.values()].some(([port]) => port > 0);
  // the exact keys ride along in the track that plays longest, so they never make a track longer than its music
  let host = null, hostEnd = -1;
  for (const track of song.tracks) {
    if (!places.has(track.id)) continue;
    let last = 0;
    for (const n of notesOf(track, notesByTrack)) if (n[0] + n[1] > last) last = n[0] + n[1];
    if (last > hostEnd) { host = track.id; hostEnd = last; }
  }
  if (host === null) { conductor.push(...keyTexts); chunks[0] = trackBytes(conductor, end); }
  for (const track of song.tracks) {
    if (track.kind === 'audio') continue;
    const inst = track.instrument, [program, gmName] = generalMidi(inst);
    const events = [[0, 0, meta(0x03, textBytes(track.name))], [0, 0, meta(0x04, textBytes(gmName))], [0, 0, meta(0x01, textBytes(instrumentText(inst.bank, inst.program)))]];
    if (!places.has(track.id)) { // no notes: its name and instrument only; it takes no channel
      chunks.push(trackBytes(events));
      continue;
    }
    const [port, ch] = places.get(track.id);
    if (severalPorts) events.push([0, 0, meta(0x21, [port])]); // MIDI port: 16 channels per port
    if (!isKit(inst)) { events.push([0, 1, [0xb0 | ch, 0, 0]]); events.push([0, 2, [0xb0 | ch, 32, 0]]); } // General MIDI's own bank
    events.push([0, 3, [0xc0 | ch, program]]);
    events.push([0, 4, [0xb0 | ch, 7, volumeToCc(track.volume)]]);
    events.push([0, 5, [0xb0 | ch, 10, panToCc(track.pan)]]);
    for (const lane of track.automation || []) { // volume and pan automation as controller changes
      if (lane.on !== false && lane.points.length && (lane.target === 'volume' || lane.target === 'pan')) {
        const [controller, convert, order] = lane.target === 'volume' ? [7, volumeToCc, 4] : [10, panToCc, 5];
        for (const [tick, value] of automationSteps(lane.points)) events.push([tick, order, [0xb0 | ch, controller, convert(value)]]);
      }
    }
    let trackEnd = 0;
    let notes = notesOf(track, notesByTrack);
    if (isKit(inst)) notes = notes.map((n) => [n[0], n[1], drumForExport(n[2]), n[3]]);
    for (const note of endAtRestrike(notes)) {
      // note-offs (order 6) sort before note-ons (order 7) on the same tick
      events.push([note[0] + note[1], 6, [0x80 | ch, note[2], 64]]);
      events.push([note[0], 7, [0x90 | ch, note[2], note[3]]]);
      trackEnd = Math.max(trackEnd, note[0] + note[1]);
    }
    if (track.id === host) {
      keyTexts.forEach(([tick, order, raw], k) => {
        if (tick < trackEnd || tick === 0) events.push([tick, order, raw]);
        // a key change after the last note: written before the music ends, so the track is no longer than its
        // music, saying which key signature it belongs to
        else events.push([Math.max(0, trackEnd - 1), order, meta(0x01, textBytes(keyText(exactKeys[k][1], exactKeys[k][2], tick)))]);
      });
    }
    if (events.some((e) => e[0] < 0)) throw new MidiFileError(`Track '${track.name}' has notes before the start of the song`);
    chunks.push(trackBytes(events));
  }
  if (includeChords && song.chords && song.chords.length) {
    // no note after the music ends (a chord where the song ended played on its own)
    const portZero = new Set([...places.values()].filter(([port]) => port === 0).map(([, ch]) => ch));
    chunks.push(chordTrackEvents(song, portZero, musicEnd(song, notesByTrack) || end, severalPorts ? 0 : null));
  }
  const header = [...u16(1), ...u16(chunks.length), ...u16(PPQ)];
  const size = 14 + chunks.reduce((n, c) => n + 8 + c.length, 0);
  const out = new Uint8Array(size);
  let at = 0;
  const put = (bytes) => { out.set(bytes, at); at += bytes.length; };
  put(chunk('MThd', header));
  for (const c of chunks) { put([...ascii('MTrk'), ...u32(c.length)]); put(c); }
  return out;
}

// ---------------------------------------------------------------------------
// reading the bytes
// ---------------------------------------------------------------------------
const CUT_SHORT = 'the file is cut short in the middle of a track';
class Reader {
  constructor(data) { this.data = data; this.pos = 0; }
  byte() {
    if (this.pos >= this.data.length) throw new MidiImportError(CUT_SHORT);
    return this.data[this.pos++];
  }
  take(count) {
    if (count < 0 || this.pos + count > this.data.length) throw new MidiImportError(CUT_SHORT);
    const piece = this.data.subarray(this.pos, this.pos + count);
    this.pos += count;
    return piece;
  }
  varlen() {
    let value = 0;
    for (let k = 0; k < 4; k++) {
      const byte = this.byte();
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
    throw new MidiImportError('the file has a number that is too long, so it is damaged');
  }
}

// What Python's str.strip() takes off both ends.
const PY_SPACE = new RegExp('^[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+|[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+$', 'g');
const pyStrip = (text) => text.replace(PY_SPACE, '');
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }); // (a byte order mark stays, as a letter, as in Python)
// The words of a text event: UTF-8 when it is that, else Windows' code page 1252, else Latin-1.
export function decodeText(payload) {
  let text = null;
  try { text = UTF8.decode(payload); } catch (e) { /* not UTF-8 */ }
  if (text === null) {
    let cp1252 = true;
    for (const b of payload) if (b === 0x81 || b === 0x8d || b === 0x8f || b === 0x90 || b === 0x9d) { cp1252 = false; break; }
    text = '';
    for (const b of payload) text += String.fromCharCode(cp1252 && b in CP1252_BACK ? CP1252_BACK[b] : b);
  }
  return pyStrip(pyStrip(text).replace(/^\0+|\0+$/g, ''));
}

// The file's chunks: [kind, body, cut short].
function fileChunks(data) {
  const tag = (pos) => String.fromCharCode(data[pos], data[pos + 1], data[pos + 2], data[pos + 3]);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length >= 12 && tag(0) === 'RIFF' && tag(8) === 'RMID') { // a RIFF MIDI file wraps a standard one
    let pos = 12;
    while (pos + 8 <= data.length) {
      const kind = tag(pos), size = view.getUint32(pos + 4, true);
      if (kind === 'data') { data = data.subarray(pos + 8, pos + 8 + size); break; }
      pos += 8 + size + (size & 1);
    }
  }
  const tag2 = (pos) => String.fromCharCode(data[pos], data[pos + 1], data[pos + 2], data[pos + 3]);
  if (data.length < 4 || tag2(0) !== 'MThd') throw new MidiImportError('it is not a MIDI file (it does not start the way MIDI files do)');
  const view2 = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const chunks = [];
  let pos = 0;
  while (pos + 8 <= data.length) {
    const kind = tag2(pos), size = view2.getUint32(pos + 4, false);
    const body = data.subarray(pos + 8, Math.min(data.length, pos + 8 + size));
    if (body.length < size) {
      if (kind === 'MTrk' && body.length) chunks.push([kind, body, true]); // the last track is cut short: read what is there
      break;
    }
    chunks.push([kind, body, false]);
    pos += 8 + size;
  }
  return chunks;
}

// [tick, kind, channel, values] for one track; kind is 'meta' (values [type, payload]), or a channel event's status.
// report(bytes read so far) is told how far it has got: at the start, then about every REPORT_BYTES.
function trackEvents(body, cutShort, report = null) {
  const reader = new Reader(body), events = [];
  let tick = 0, status = null;
  let nextReport = report !== null ? 0 : body.length + 1;
  try {
    while (reader.pos < body.length) {
      if (reader.pos >= nextReport) { report(reader.pos); nextReport = reader.pos + REPORT_BYTES; }
      tick += reader.varlen();
      const byte = reader.byte();
      if (byte === 0xff) {
        const kind = reader.byte();
        const payload = reader.take(reader.varlen());
        events.push([tick, 'meta', null, [kind, payload]]);
        if (kind === 0x2f) break; // end of track: anything after it is ignored
        continue;
      }
      if (byte === 0xf0 || byte === 0xf7) { reader.take(reader.varlen()); continue; } // system exclusive: skipped
      if (byte & 0x80) {
        if (byte >= 0xf0) continue; // a stray system message: skipped
        status = byte;
      } else {
        if (status === null) throw new MidiImportError('a track has data without saying what it is, so the file is damaged');
        reader.pos -= 1; // running status: the byte is data
      }
      const high = status & 0xf0, channel = status & 0x0f;
      const values = high === 0xc0 || high === 0xd0 ? [reader.byte() & 0x7f] : [reader.byte() & 0x7f, reader.byte() & 0x7f];
      events.push([tick, high, channel, values]);
    }
  } catch (e) {
    if (!(e instanceof MidiImportError) || !cutShort) throw e;
  }
  return events;
}

// Items (tick first) in time order, keeping only the last one given for each tick.
function lastAtEachTick(items) {
  const found = new Map();
  for (const item of items) found.set(item[0], item);
  return [...found.keys()].sort((a, b) => a - b).map((tick) => found.get(tick));
}
// The raw value in force when the first note starts: the last change at or before it, or null.
function atFirstNote(changes, firstNote) {
  let value = null;
  for (const [tick, raw] of changes || []) { if (tick > firstNote) break; value = raw; }
  return value;
}
// The tempo for microseconds per quarter note, with as few decimals as give back the same number (a file's 428571
// is 140 beats per minute, not 140.00005).
export function simplestBpm(micros) {
  const exact = 60000000.0 / micros;
  for (let decimals = 0; decimals < 5; decimals++) {
    const candidate = pyRound(exact, decimals);
    if (candidate > 0 && pyRound(60000000.0 / candidate) === micros) return candidate;
  }
  return pyRound(exact, 4);
}
const volumePercent = (value) => Math.max(0, Math.min(100, pyRound(value * 100 / 127.0)));
const panValue = (value) => Math.max(-100, Math.min(100, pyRound((value - 64) * 100 / 63.0)));

// [the track's own value, [[tick, value]] for the changes after it], for a channel's volume or pan changes. The
// track's own value is the one set at the very start; without one, the one in force when the first note starts;
// without that either, null (the track keeps its own, and every change becomes a point). Of several changes at the
// same moment the last one counts; repeats are left out.
function firstAndRest(changes, convert, firstNote = 0) {
  if (!changes || !changes.length) return [null, []];
  changes = lastAtEachTick(changes);
  let start;
  if (changes[0][0] === 0) start = 0;
  else { const before = changes.filter((c) => c[0] <= firstNote); start = before.length ? before[before.length - 1][0] : null; }
  let first = null;
  const points = [];
  for (const [tick, raw] of changes) {
    const value = convert(raw);
    if (start !== null && tick <= start) { first = value; continue; }
    if ((points.length && points[points.length - 1][1] === value) || (!points.length && first !== null && value === first)) continue;
    points.push([tick, value]);
  }
  return [first, points];
}

// [tick or null, the rest] of the words after KEY_TEXT_PREFIX: "at=7680 tonic=2 scale=Dorian" says which key
// signature it belongs to.
function keyTextPlace(words) {
  if (words.startsWith('at=')) {
    const space = words.indexOf(' ');
    const first = space < 0 ? words : words.slice(0, space), rest = space < 0 ? '' : words.slice(space + 1);
    const tick = pyInt(first.slice(3));
    if (tick !== null && tick >= 0) return [tick, rest];
  }
  return [null, words];
}
// A whole number as Python's int() reads it from text, or null.
function pyInt(text) {
  const t = pyStrip(String(text));
  if (!/^[+-]?\d+(_\d+)*$/.test(t)) return null;
  return Number(t.replace(/_/g, ''));
}
// The MIDI port a track says it plays on (a port meta event, 0x21), or 0.
function portOf(events) {
  for (const [, kind, , values] of events) if (kind === 'meta' && values[0] === 0x21 && values[1].length >= 1) return values[1][0];
  return 0;
}
// [bank, program] from the words after INSTRUMENT_TEXT_PREFIX ("bank=41 program=0"), or null.
export function instrumentFromText(text) {
  const t = pyStrip(text), space = t.indexOf(' ');
  if (space < 0) return null;
  const bankPart = t.slice(0, space), programPart = t.slice(space + 1);
  if (!bankPart.includes('=') || !programPart.includes('=')) return null;
  const bank = pyInt(bankPart.slice(bankPart.indexOf('=') + 1)), program = pyInt(programPart.slice(programPart.indexOf('=') + 1));
  if (bank === null || program === null) return null;
  if (!(bank >= 0 && bank <= 16383 && program >= 0 && program <= 127)) return null;
  return [bank, program];
}
// [tonic, scale] from the words after KEY_TEXT_PREFIX ("tonic=2 scale=Dorian"), or null.
export function keyFromText(text) {
  const t = pyStrip(text), space = t.indexOf(' ');
  if (space < 0) return null;
  const tonicPart = t.slice(0, space), scalePart = t.slice(space + 1);
  if (!tonicPart.includes('=') || !scalePart.includes('=')) return null;
  const tonic = pyInt(tonicPart.slice(tonicPart.indexOf('=') + 1));
  const scale = pyStrip(scalePart.slice(scalePart.indexOf('=') + 1));
  if (tonic === null || !SCALE_NAMES.includes(scale) || !(tonic >= 0 && tonic <= 11)) return null;
  return [tonic, scale];
}
// [tonic 0 to 11, scale] for a key signature: -7 to 7 sharps (flats negative), major or minor.
export function keyFromSignature(sharps, minor) {
  const majorTonic = (((7 * Math.trunc(sharps)) % 12) + 12) % 12;
  return minor ? [(majorTonic + 9) % 12, 'Natural Minor'] : [majorTonic, 'Major'];
}

// Chord changes from a track of held chords: one where new notes start, worked out from what sounds.
function chordsFromHeldNotes(notes) {
  const starts = [...new Set(notes.map((n) => n.tick))].sort((a, b) => a - b);
  const changes = [];
  starts.forEach((start, k) => {
    const stop = k + 1 < starts.length ? starts[k + 1] : Math.max(...notes.filter((n) => n.tick === start).map((n) => n.tick + n.length));
    const found = Ch.detect(notes.filter((n) => (n.tick <= start && start < n.tick + n.length) || n.tick === start), start, Math.max(stop, start + 1));
    if (found !== null) changes.push(found);
  });
  return changes;
}

// What a MIDI file holds, from its bytes (a Uint8Array); throws MidiImportError with words. progress(fraction from 0
// to 1) is told how far reading has got. The result:
//   { format, division, tracks: [{ name, channel, bank, program, notes: [[tick, length, pitch, velocity]], volume,
//     pan, volumePoints, panPoints, exact, drums }], tempos: [[tick, bpm]], timeSignatures: [[tick, numerator,
//     denominator]], keys: [[tick, sharps, minor, exact words or null]], markers: [[tick, text]], title, endTick,
//     warnings, chords: [{ tick, root, quality, bass }] }
export function parseMidi(data, progress = null) {
  if (data.length > MAX_FILE_BYTES) throw new MidiImportError(`it is larger than any song file should be (${Math.floor(data.length / 1000000)} megabytes)`);
  const chunks = fileChunks(data);
  if (!chunks.length || chunks[0][0] !== 'MThd' || chunks[0][1].length < 6) throw new MidiImportError('its header is damaged');
  const head = chunks[0][1];
  const fmt = (head[0] << 8) | head[1], division = (head[4] << 8) | head[5];
  if (![0, 1, 2].includes(fmt)) throw new MidiImportError(`it says it is MIDI file type ${fmt}, which does not exist`);
  if (division & 0x8000) throw new MidiImportError('it counts time in film frames (SMPTE), not in beats; save it again with beats (ticks per quarter note) in the program that made it');
  if (division === 0) throw new MidiImportError('its header says a beat lasts no time at all, so it is damaged');
  const tracks = chunks.slice(1).filter((c) => c[0] === 'MTrk').map((c) => [c[1], c[2]]);
  const contents = { format: fmt, division, tracks: [], tempos: [], timeSignatures: [], keys: [], markers: [], title: '', endTick: 0, warnings: [], chords: [] };
  if (!tracks.length) throw new MidiImportError('it has no tracks in it');
  if (tracks.some(([, short]) => short)) contents.warnings.push('the file is cut short at the end, so its last notes may be missing');
  if (fmt === 2) contents.warnings.push("it is a type 2 MIDI file (separate patterns), so its tracks are laid one after another's start, all at bar 1");
  const scale = PPQ / division;
  const at = (rawTick) => pyRound(rawTick * scale);

  // how far reading has got, by the bytes of the file's tracks
  const sizes = tracks.map(([body]) => body.length), total = Math.max(1, sizes.reduce((a, b) => a + b, 0));
  const before = sizes.map((_, i) => sizes.slice(0, i).reduce((a, b) => a + b, 0));
  const tell = (start, share, done) => { if (progress) progress(Math.min(1, start + share * done / total)); };
  const through = (number, start, share) => (progress ? (fraction) => tell(start, share, before[number] + fraction * sizes[number]) : null);
  const inSteps = (events, report, each) => {
    if (!report) { for (const e of events) each(e); return; }
    const count = Math.max(1, events.length);
    for (let start = 0; start < events.length; start += REPORT_EVENTS) {
      report(start / count);
      const stop = Math.min(events.length, start + REPORT_EVENTS);
      for (let k = start; k < stop; k++) each(events[k]);
    }
  };

  const keyTexts = new Map(), lateKeyTexts = new Map();
  let paddedEnd = 0;
  let ownFile = false; // written by Musician Forge (its own text events)
  const allEvents = tracks.map(([body, short], number) => trackEvents(body, short, progress ? (done) => tell(0, READ_SHARE, before[number] + done) : null));
  // Each channel's instrument, bank, volume and pan, from every track in time order: a type 1 file often sets them
  // up in a track of their own, apart from the notes. A file with more than 16 channels' worth of tracks puts them
  // on several MIDI ports: the same channel on two ports is two instruments.
  const ports = allEvents.map(portOf);
  const settings = new Map();
  const setting = (port, channel, what) => {
    const key = `${port}:${channel}`;
    if (!settings.has(key)) settings.set(key, {});
    const s = settings.get(key);
    return (s[what] ||= []);
  };
  allEvents.forEach((events, number) => {
    const port = ports[number];
    inSteps(events, through(number, READ_SHARE, SETTINGS_SHARE), ([tick, kind, channel, values]) => {
      if (kind === 0xc0) setting(port, channel, 'program').push([at(tick), values[0]]);
      else if (kind === 0xb0 && (values[0] === 0 || values[0] === 7 || values[0] === 10)) setting(port, channel, { 0: 'bank', 7: 'volume', 10: 'pan' }[values[0]]).push([at(tick), values[1]]);
    });
  });
  for (const changes of settings.values()) for (const key of Object.keys(changes)) changes[key] = changes[key].map((c, i) => [c, i]).sort((a, b) => a[0][0] - b[0][0] || a[1] - b[1]).map((x) => x[0]); // stable: at the same moment, the later track

  allEvents.forEach((events, number) => {
    const texts = events.map((e) => (e[1] === 'meta' && (e[3][0] === 0x01 || e[3][0] === 0x03 || e[3][0] === 0x04) ? decodeText(e[3][1]) : null));
    const names = [];
    events.forEach((e, i) => { if (e[1] === 'meta' && e[3][0] === 0x03 && e[0] === 0) names.push(texts[i]); });
    const ownChords = [];
    events.forEach((e, i) => { if (e[1] === 'meta' && e[3][0] === 0x01 && texts[i].startsWith(CHORD_TEXT_PREFIX)) ownChords.push([e[0], texts[i].slice(CHORD_TEXT_PREFIX.length)]); });
    if (ownChords.length && names.length && names[0] === CHORD_TRACK_NAME) {
      // Musician Forge's own chord track: it becomes the chord track again, not a track of notes
      ownFile = true;
      for (const [rawTick, raw] of ownChords) {
        const parts = raw.split(' '); // tick root quality bass (the tick is the event's own)
        if (parts.length < 3) continue;
        const root = pyInt(parts[1]);
        let bass = null;
        if (parts.length > 3 && parts[3]) { bass = pyInt(parts[3]); if (bass === null) continue; }
        if (root === null) continue;
        contents.chords.push(Ch.change(at(rawTick), root, parts[2], bass));
      }
      return;
    }
    const instrumentNames = [];
    events.forEach((e, i) => { if (e[1] === 'meta' && e[3][0] === 0x04) instrumentNames.push(texts[i]); });
    let exact = null;
    events.forEach((e, i) => {
      if (e[1] === 'meta' && e[3][0] === 0x01 && texts[i].startsWith(INSTRUMENT_TEXT_PREFIX)) { exact = instrumentFromText(texts[i].slice(INSTRUMENT_TEXT_PREFIX.length)); ownFile = true; }
    });
    const byChannel = new Map();
    let index = -1;
    inSteps(events, through(number, READ_SHARE + SETTINGS_SHARE, NOTES_SHARE), ([tick, kind, channel, values]) => {
      index += 1;
      const t = at(tick);
      if (kind === 'meta') {
        const [type, payload] = values;
        if (type === 0x2f) paddedEnd = Math.max(paddedEnd, t); // where a track says it ends: often empty time after the music
        else contents.endTick = Math.max(contents.endTick, t);
        if (type === 0x51 && payload.length >= 3) {
          const micros = (payload[0] << 16) | (payload[1] << 8) | payload[2];
          if (micros > 0) contents.tempos.push([t, simplestBpm(micros)]);
        } else if (type === 0x58 && payload.length >= 2) contents.timeSignatures.push([t, payload[0], payload[1] < 8 ? 2 ** payload[1] : 0]);
        else if (type === 0x59 && payload.length >= 2) contents.keys.push([t, payload[0] > 127 ? payload[0] - 256 : payload[0], payload[1] === 1]);
        else if (type === 0x06) contents.markers.push([t, decodeText(payload)]);
        else if (type === 0x01 && texts[index].startsWith(KEY_TEXT_PREFIX)) {
          const [placed, words] = keyTextPlace(texts[index].slice(KEY_TEXT_PREFIX.length));
          if (placed === null) keyTexts.set(t, words);
          // a key change after the last note: its exact key is written earlier, saying where it belongs; one
          // written at its own place wins
          else if (!lateKeyTexts.has(at(placed))) lateKeyTexts.set(at(placed), words);
        } else if (type === 0x03 && number === 0 && t === 0 && !contents.title) contents.title = texts[index];
        return;
      }
      if (kind !== 0x80 && kind !== 0x90) return;
      if (!byChannel.has(channel)) byChannel.set(channel, { open: new Map(), notes: [], firstNote: null, restruck: new Map() });
      const state = byChannel.get(channel);
      const [pitch, velocity] = values;
      if (kind === 0x90 && velocity > 0) {
        if (state.firstNote === null) state.firstNote = t;
        const struck = state.open.get(pitch);
        state.open.delete(pitch);
        if (struck !== undefined && t > struck[0]) {
          // struck again before it ended: the first one ends here, as a synthesizer plays it (and a single
          // note-off then ends the new one, instead of leaving it sounding to the end)
          state.notes.push({ tick: struck[0], length: Math.max(MIN_NOTE_TICKS, t - struck[0]), pitch, velocity: struck[1] });
          state.restruck.set(pitch, t);
        }
        state.open.set(pitch, [t, Math.max(1, velocity)]);
      } else {
        const was = state.restruck.get(pitch);
        state.restruck.delete(pitch);
        // the note-off of the note that has just ended there, written after the new note-on (many programs write a
        // repeated note that way): it does not end the new one
        if (was === t && state.open.has(pitch) && state.open.get(pitch)[0] === t) return;
        const struck = state.open.get(pitch);
        state.open.delete(pitch);
        if (struck !== undefined) state.notes.push({ tick: struck[0], length: Math.max(MIN_NOTE_TICKS, t - struck[0]), pitch, velocity: struck[1] });
      }
    });
    const last = events.length ? at(events[events.length - 1][0]) : 0;
    const channels = [...byChannel.keys()].sort((a, b) => a - b);
    for (const channel of channels) {
      const state = byChannel.get(channel);
      for (const [pitch, [start, velocity]] of state.open) state.notes.push({ tick: start, length: Math.max(MIN_NOTE_TICKS, last - start), pitch, velocity }); // notes never ended: they end with the track
      state.open = new Map();
    }
    if (names.length && pyStrip(names[0]).toLowerCase() === CHORD_TRACK_NAME.toLowerCase() && exact === null) {
      // A chord track that came back from another program without Musician Forge's chord texts: its held chords
      // become the chord track again. Not a track of Musician Forge's own that someone named "Chord track": that
      // one keeps its instrument text
      const held = [];
      for (const state of byChannel.values()) held.push(...state.notes);
      contents.chords.push(...chordsFromHeldNotes(held));
      for (const n of held) contents.endTick = Math.max(contents.endTick, n.tick + n.length);
      return;
    }
    const withNotes = channels.filter((c) => byChannel.get(c).notes.length).length;
    for (const channel of channels) {
      const state = byChannel.get(channel);
      if (!state.notes.length) continue;
      const notes = state.notes.map((n, i) => [n, i]).sort((a, b) => a[0].tick - b[0].tick || a[0].pitch - b[0].pitch || a[1] - b[1]).map((x) => x[0]);
      let name = names.length ? names[0] : (instrumentNames.length ? instrumentNames[0] : '');
      if (withNotes > 1 || !name) {
        const label = channel === DRUM_CHANNEL ? 'drums' : `channel ${channel + 1}`;
        name = name ? `${name}, ${label}` : `MIDI track ${number + 1}, ${label}`;
      }
      const changes = settings.get(`${ports[number]}:${channel}`) || {};
      const first = state.firstNote;
      let program = atFirstNote(changes.program, first);
      if (program === null && changes.program && changes.program.length) program = changes.program[0][1]; // set only after the first note: still the one meant
      const bank = atFirstNote(changes.bank, first);
      const [volume, volumePoints] = firstAndRest(changes.volume, volumePercent, first);
      const [pan, panPoints] = firstAndRest(changes.pan, panValue, first);
      contents.tracks.push({
        name: [...name].slice(0, 60).join(''), channel, bank: bank || 0, program: program || 0,
        notes: notes.map((n) => [n.tick, n.length, n.pitch, n.velocity]), volume, pan, volumePoints, panPoints, exact, drums: channel === DRUM_CHANNEL,
      });
    }
  });
  // one of each per moment (a file may repeat them, in several tracks): the last one counts
  contents.tempos = lastAtEachTick(contents.tempos);
  contents.timeSignatures = lastAtEachTick(contents.timeSignatures);
  contents.keys = lastAtEachTick(contents.keys);
  // Musician Forge's own export writes the exact key (a mode, say) in a text event beside each key signature
  for (const [tick, words] of lateKeyTexts) if (!keyTexts.has(tick)) keyTexts.set(tick, words);
  contents.keys = contents.keys.map(([tick, sharps, minor]) => [tick, sharps, minor, keyTexts.has(tick) ? keyTexts.get(tick) : null]);
  for (const track of contents.tracks) for (const n of track.notes) if (n[0] + n[1] > contents.endTick) contents.endTick = n[0] + n[1];
  // Musician Forge ends its file where the song ends (empty sections at the end included), so that end counts;
  // another program often pads its tracks with empty time, which would become empty bars after the music
  if (ownFile || keyTexts.size) contents.endTick = Math.max(contents.endTick, paddedEnd);
  if (progress) progress(1);
  return contents;
}
export const noteCountOf = (contents) => contents.tracks.reduce((n, t) => n + t.notes.length, 0);

// ---------------------------------------------------------------------------
// the song's timeline, from the file's tempos, meters, keys and markers
// ---------------------------------------------------------------------------
const timingOf = (meters) => new Timing({ timeline: { tempos: [{ bar: 1, beat: 1, bpm: 120 }], time_signatures: meters, keys: [] }, sections: [[1, false, '']] });

// [timeline, [[start bar, name]] for the sections, [notes about changes that moved]] for a file. The timeline is
// the web edition's own: { tempos: [{ bar, beat, bpm }], time_signatures: [{ bar, num, den }], keys: [{ bar, tonic, scale }] }.
export function buildTimeline(contents) {
  const notes = [];
  let meters = [{ bar: 1, num: 4, den: 4 }];
  let timing = timingOf(meters);
  const byTick = (items) => items.map((x, i) => [x, i]).sort((a, b) => a[0][0] - b[0][0] || a[1] - b[1]).map((x) => x[0]);
  for (const [tick, numerator, denominator] of byTick(contents.timeSignatures)) {
    if (!(numerator >= 1 && numerator <= MAX_NUMERATOR) || !VALID_DENOMINATORS.includes(denominator)) {
      notes.push(`a time signature of ${numerator} over ${denominator} was left out (Musician Forge allows 1 to ${MAX_NUMERATOR} beats of 1, 2, 4, 8, 16 or 32)`);
      continue;
    }
    let bar = timing.barAt(tick);
    if (timing.barTick(bar) !== tick) { bar += 1; notes.push(`the ${numerator}/${denominator} time signature moved to the start of bar ${bar}`); }
    meters = [...meters.filter((m) => m.bar !== bar), { bar, num: numerator, den: denominator }].sort((a, b) => a.bar - b.bar);
    timing = timingOf(meters);
  }
  const tempos = [];
  const fileTempos = byTick(contents.tempos);
  if (fileTempos.length && fileTempos[0][0] > 0) tempos.push({ bar: 1, beat: 1, bpm: 120 }); // a MIDI file plays at 120 until its first tempo says otherwise
  for (let [tick, bpm] of fileTempos) {
    if (!(bpm >= MIN_BPM && bpm <= MAX_BPM)) {
      const clamped = Math.max(MIN_BPM, Math.min(MAX_BPM, bpm));
      notes.push(`a tempo of ${formatNumber(pyRound(bpm, 2))} beats per minute became ${formatNumber(clamped)}`);
      bpm = clamped;
    }
    const p = timing.position(tick);
    tempos.push({ bar: p.bar, beat: pyRound(p.beat, 6), bpm: pyRound(bpm, 4) });
  }
  let keys = [];
  for (const [tick, sharps, minor, exact] of byTick(contents.keys)) {
    const known = exact ? keyFromText(exact) : null;
    const [tonic, scale] = known || keyFromSignature(sharps, minor);
    let bar = timing.barAt(tick);
    if (timing.barTick(bar) !== tick) { bar += 1; notes.push(`a key change moved to the start of bar ${bar}`); }
    keys = [...keys.filter((k) => k.bar !== bar), { bar, tonic, scale }];
  }
  keys.sort((a, b) => a.bar - b.bar);
  if (!keys.length || keys[0].bar > 1) keys.unshift({ bar: 1, tonic: 0, scale: 'Major' });
  // (as the Windows timeline does: one tempo for each moment, the last one given; the first one from the song's start)
  const tempoAt = new Map();
  for (const t of tempos) tempoAt.set(`${t.bar}|${t.beat}`, t);
  let cleanTempos = [...tempoAt.values()].sort((a, b) => a.bar - b.bar || a.beat - b.beat);
  if (!cleanTempos.length) cleanTempos = [{ bar: 1, beat: 1, bpm: 120 }];
  const timeline = { tempos: cleanTempos, time_signatures: meters, keys };
  const sections = [];
  for (const [tick, text] of byTick(contents.markers)) {
    let bar = timing.barAt(tick);
    if (timing.barTick(bar) !== tick) bar += 1;
    if (sections.length && sections[sections.length - 1][0] === bar) sections[sections.length - 1] = [bar, text];
    else sections.push([bar, text]);
  }
  return [timeline, sections, notes];
}

// The timeline and the section markers without the changes past bar 9999, the longest a song can be.
export function withinMaxBars(timeline, markers) {
  const MAX = LIMITS.bars;
  return [{ tempos: timeline.tempos.filter((t) => t.bar <= MAX), time_signatures: timeline.time_signatures.filter((t) => t.bar <= MAX), keys: timeline.keys.filter((k) => k.bar <= MAX) },
    markers.filter(([bar]) => bar <= MAX)];
}

// The file's contents up to tick `limit`: a note that starts there or later is left out, and one held past it ends
// there; volume and pan changes and chords from there on are left out too. Returns [contents, how many notes were
// left out].
export function cutAt(contents, limit) {
  let leftOut = 0;
  const tracks = [];
  for (const track of contents.tracks) {
    const kept = track.notes.filter((n) => n[0] < limit).map((n) => (n[0] + n[1] <= limit ? n : [n[0], limit - n[0], n[2], n[3]]));
    leftOut += track.notes.length - kept.length;
    if (kept.length) tracks.push({ ...track, notes: kept, volumePoints: track.volumePoints.filter((p) => p[0] < limit), panPoints: track.panPoints.filter((p) => p[0] < limit) });
  }
  if (!leftOut && contents.endTick <= limit && contents.chords.every((c) => c.tick < limit)) return [contents, 0];
  return [{ ...contents, tracks, chords: contents.chords.filter((c) => c.tick < limit), endTick: Math.min(contents.endTick, limit) }, leftOut];
}

// Song sections [[length, automatic, name]] from [[start bar, name]]: the first starts at bar 1; the last runs to
// endBar (the bar after the music ends). A name like "Section 3" that is just its number is left empty, so it keeps
// counting with the others.
export function sectionsFromMarkers(markers, endBar) {
  const starts = markers.filter(([bar]) => bar >= 1);
  if (!starts.length || starts[0][0] !== 1) starts.unshift([1, '']);
  const sections = [];
  starts.forEach(([bar, name], i) => {
    const next = i + 1 < starts.length ? starts[i + 1][0] : Math.max(endBar, bar + 1);
    if (next <= bar) return;
    let plain = pyStrip(name);
    if (plain.toLowerCase() === `section ${sections.length + 1}`) plain = '';
    sections.push([next - bar, false, [...plain].slice(0, 60).join('')]);
  });
  return sections;
}

// "Night Drive.mid: 5 tracks with notes, 1234 notes, 3 tempo changes, 2 time signatures, 1 key signature, 4 markers."
export function describeMidi(contents, fileName = '') {
  const count = (n, noun, plural = null) => `${n} ${n === 1 ? noun : (plural || `${noun}s`)}`;
  const parts = [count(contents.tracks.length, 'track with notes', 'tracks with notes'), count(noteCountOf(contents), 'note'), count(contents.tempos.length, 'tempo change'),
    count(contents.timeSignatures.length, 'time signature'), count(contents.keys.length, 'key signature'), count(contents.markers.length, 'marker')];
  return `${fileName ? `${fileName}: ` : ''}${parts.join(', ')}.`;
}
