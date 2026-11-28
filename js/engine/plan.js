// Playback data: an unchangeable snapshot of what the song should play,
// built on the page whenever the song changes and handed to the engine, which
// swaps it in between two blocks (Windows' PlaybackData and arrangement.py).

import { PPQ, Timing, audibleTracks, A, audioTake, audioFrames, AUDIO_RATE } from '../song.js';
import { R, noteRegionRepeats, audioRegionRepeats } from '../regions.js';
import { lanesForEngine } from '../automation.js';
import { PACK_RELEASE, PACK_ATTENUATION } from '../packs.js';

const byTickPitch = (a, b) => a[0] - b[0] || a[2] - b[2];
// The same settings, whatever order their keys are in (as two Python dicts compare).
export function sameValue(a, b) {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((item, i) => sameValue(item, b[i]));
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameValue(a[key], b[key]));
}
const samePlayer = sameValue;

// Every note an instrument track plays, in order: muted regions are left
// out, looped regions are repeated, and rhythm player regions are performed
// (performanceFor(track, region, leadInto) gives a player region's notes).
export function soundingNotes(song, track, performanceFor, songEnd) {
  if (track.kind === 'audio') return [];
  const notes = [];
  const regions = track.note_regions;
  regions.forEach((region, index) => {
    if (region[R.MUTE]) return;
    const start = region[R.START], end = region[R.END], length = Math.max(1, end - start), player = region[R.PLAYER];
    const own = track.notes.filter((n) => n[0] >= start && n[0] < end);
    let inside = own, looping = null;
    const [count, stop] = noteRegionRepeats(track, index, songEnd);
    let heard = count;
    if (player) {
      // the repeats heard: the next region may cut the loop before all of them have played, and the last one heard leads into what comes next
      // (rules 7: a region of older rules keeps counting the repeats it was set to, as on Windows)
      const rules7 = (player.rules ?? 1) >= 7;
      if (rules7) heard = Math.max(1, Math.min(count, Math.ceil((stop - start) / length)));
      const goesOn = region[R.LOOPS] !== 1 && rules7 && (stop - start) % length === 0
        && regions.some((r) => r !== region && r[R.START] === stop && (!r[R.PLAYER] || samePlayer(r[R.PLAYER], player)));
      const performed = goesOn ? performanceFor(track, region, start) : heard === 1 ? performanceFor(track, region, null) : performanceFor(track, region, stop);
      inside = [...own, ...performed].sort(byTickPitch);
      if (heard > 1) looping = [...own, ...performanceFor(track, region, start)].sort(byTickPitch);
    }
    for (let k = 0; k < count; k++) {
      const shift = k * length;
      for (const note of (looping !== null && k < heard - 1 ? looping : inside)) {
        const tick = note[0] + shift;
        if (tick >= stop) break;
        notes.push(k === 0 ? note : [tick, note[1], note[2], note[3]]);
      }
    }
  });
  for (const n of track.notes) if (!regions.some((r) => n[0] >= r[R.START] && n[0] < r[R.END])) notes.push(n);
  notes.sort(byTickPitch);
  return notes;
}

// Note-off samples, each moved no later than the next note-on of the same
// pitch on the track: a key struck again ends the note before it, so the
// first note's own note-off, coming later, must not stop the second early.
function endAtRestrike(on, off, pitches) {
  const n = on.length;
  if (n < 2) return off;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => pitches[a] - pitches[b] || on[a] - on[b] || off[a] - off[b]);
  for (let k = 0; k < n - 1; k++) {
    const i = order[k], j = order[k + 1];
    if (pitches[i] === pitches[j] && off[i] > on[j]) off[i] = on[j];
  }
  return off;
}

// The sample ranges a track's newer recordings already take, merged and in order.
class Covered {
  constructor() { this.starts = []; this.ends = []; }
  uncovered(start, end) {
    const parts = [];
    let k = 0;
    while (k < this.ends.length && this.ends[k] <= start) k++;
    while (k < this.starts.length && this.starts[k] < end) {
      if (this.starts[k] > start) parts.push([start, this.starts[k]]);
      start = Math.max(start, this.ends[k]); k++;
    }
    if (start < end) parts.push([start, end]);
    return parts;
  }
  add(start, end) {
    let low = 0; while (low < this.ends.length && this.ends[low] < start) low++;
    let high = low; while (high < this.starts.length && this.starts[high] <= end) high++;
    if (low < high) { start = Math.min(start, this.starts[low]); end = Math.max(end, this.ends[high - 1]); }
    this.starts.splice(low, high - low, start); this.ends.splice(low, high - low, end);
  }
}

// Build the playback data.
//   channelOf(track): the track's channel in the engine
//   performanceFor(track, region, leadInto): a rhythm player region's notes
//   effectsOverride: Map of track id to the effect list to hear instead (while an effect is being changed)
//   notesByTrack: Map of track id to the notes to play instead of working them out
//   takeSound(song, timing, track, region, k): the pitch-corrected sound that play k of a recording plays, as
//     { id, file, params, spans } (js/pitchstore.js), or null for the recording as it is
export function buildPlan(song, { rate = 48000, channelOf, performanceFor = () => [], effectsOverride = null, notesByTrack = null, packs = null, takeSound = null } = {}) {
  const timing = new Timing(song, rate);
  const songEnd = timing.endTick;
  const audible = new Set(audibleTracks(song).map((t) => t.id));
  const setups = [], mix = [], audio = [];
  const corrected = {}; // the pitch-corrected sounds the plan plays, by id: { file, params, spans } (an export works them out itself)
  const parts = []; // per track: { on, off, pitch, vel, chan }
  let total = 0;
  for (const track of song.tracks) {
    const channel = channelOf(track);
    const effects = (effectsOverride && effectsOverride.get(track.id)) || track.effects || [];
    mix.push({ channel, kind: track.kind === 'audio' ? 'audio' : 'instrument', volume: track.volume, pan: track.pan, trackId: track.id, effects: structuredClone(effects) });
    if (track.kind === 'audio') {
      if (audible.has(track.id)) addAudioTrack(song, track, channel, timing, songEnd, audio, takeSound, corrected);
      continue;
    }
    const inst = track.instrument;
    const pack = packs && packs.has(inst.bank);
    setups.push({ channel, bank: inst.bank, program: inst.program, drum: inst.bank === 128, trackId: track.id, release: pack ? PACK_RELEASE : 0, attenuation: pack ? PACK_ATTENUATION : 0 });
    if (!audible.has(track.id)) continue;
    const notes = notesByTrack && notesByTrack.has(track.id) ? notesByTrack.get(track.id) : soundingNotes(song, track, performanceFor, songEnd);
    const n = notes.length;
    if (!n) continue;
    const on = new Int32Array(n), off = new Int32Array(n), pitch = new Uint8Array(n), vel = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const note = notes[i];
      on[i] = timing.tickToSample(note[0]);
      off[i] = Math.max(timing.tickToSample(note[0] + note[1]), on[i] + 1);
      pitch[i] = note[2]; vel[i] = Math.max(1, Math.min(127, note[3]));
    }
    endAtRestrike(on, off, pitch);
    parts.push({ on, off, pitch, vel, channel });
    total += n;
  }
  // Every note as a whole, and every note-on and note-off in the order they happen (note-offs first at the same sample).
  const notes = { on: new Int32Array(total), off: new Int32Array(total), chan: new Uint8Array(total), pitch: new Uint8Array(total), vel: new Uint8Array(total) };
  const evSample = new Int32Array(total * 2), evKind = new Uint8Array(total * 2), evRef = new Int32Array(total * 2);
  let at = 0;
  for (const p of parts) {
    for (let i = 0; i < p.on.length; i++, at++) {
      notes.on[at] = p.on[i]; notes.off[at] = p.off[i]; notes.chan[at] = p.channel; notes.pitch[at] = p.pitch[i]; notes.vel[at] = p.vel[i];
      evSample[2 * at] = p.on[i]; evKind[2 * at] = 1; evRef[2 * at] = at;
      evSample[2 * at + 1] = p.off[i]; evKind[2 * at + 1] = 0; evRef[2 * at + 1] = at;
    }
  }
  const order = Array.from({ length: total * 2 }, (_, i) => i).sort((a, b) => evSample[a] - evSample[b] || evKind[a] - evKind[b] || a - b);
  const ev = { samples: new Int32Array(total * 2), kinds: new Uint8Array(total * 2), chans: new Uint8Array(total * 2), pitches: new Uint8Array(total * 2), vels: new Uint8Array(total * 2) };
  order.forEach((src, i) => {
    const ref = evRef[src];
    ev.samples[i] = evSample[src]; ev.kinds[i] = evKind[src]; ev.chans[i] = notes.chan[ref]; ev.pitches[i] = notes.pitch[ref]; ev.vels[i] = evKind[src] ? notes.vel[ref] : 0;
  });
  let endSample = total ? ev.samples[total * 2 - 1] : 0;
  audio.sort((a, b) => a.begin - b.begin);
  for (const p of audio) endSample = Math.max(endSample, p.begin + p.length);
  // The metronome's beats, from three bars before the song (a count-in) to a bar past its end.
  const beatTicks = [], beatDown = [];
  for (let bar = -2; bar <= timing.bars + 1; bar++) {
    const sig = timing.sigAt(bar), start = timing.barTick(bar), tpb = PPQ * 4 / sig.den;
    for (let b = 0; b < sig.num; b++) { beatTicks.push(start + b * tpb); beatDown.push(b === 0 ? 1 : 0); }
  }
  return {
    rate,
    tempos: { ticks: Float64Array.from(timing.tempoTicks), bpms: Float64Array.from(timing.tempoBpms) },
    beats: { ticks: Float64Array.from(beatTicks), down: Uint8Array.from(beatDown) },
    // the bars, for the arpeggiator: the bar each time signature starts at, that bar's tick, and the ticks in one of its bars
    sigs: { bars: timing.sigs.map((sig) => sig.bar), ticks: [...timing.sigTick], per: timing.sigs.map((sig) => sig.num * PPQ * 4 / sig.den) },
    ev, notes, endSample, songEnd: timing.tickToSample(songEnd), songEndTick: songEnd,
    setups, mix, audio, corrected,
    automationData: lanesForEngine(song, effectsOverride),
  };
}

// The plays of a recording that are heard (a looping recording plays again and again): [[k, the song sample play k
// begins at, how many samples of the recording it plays]]. frames: how many samples one play is, at the plan's rate.
export function playedRepeats(track, order, timing, songEnd, frames) {
  const region = track.regions[order], plays = [];
  const start = timing.tickToSample(region[A.TICK]);
  const [count, stop] = audioRegionRepeats(track, order, timing, songEnd);
  const stopSample = timing.tickToSample(stop);
  for (let k = 0; k < count; k++) {
    const begin = start + k * frames;
    if (begin >= stopSample && k) break;
    const length = (k || count > 1) ? Math.max(0, Math.min(frames, stopSample - begin)) : frames;
    if (length) plays.push([k, begin, length]);
  }
  return plays;
}

// The parts of a track's recordings that are heard: where recordings
// overlap, the newest (highest layer) plays, and an older one plays again
// where it ends. The track's volume and pan are applied later, after its effects.
function addAudioTrack(song, track, channel, timing, songEnd, audio, takeSound, corrected) {
  const placed = [];
  track.regions.forEach((region, order) => {
    if (region[A.MUTE]) return;
    const take = audioTake(region);
    // recordings are kept at 48 kHz; an export at another rate plays them converted to it
    const scale = timing.rate / AUDIO_RATE;
    const frames = scale === 1 ? audioFrames(region) : Math.round(audioFrames(region) * scale);
    if (!take || frames <= 0) return;
    const gain = Math.pow(10, region[A.GAIN] / 20);
    const skip = scale === 1 ? region[A.OFFSET] : Math.round(region[A.OFFSET] * scale);
    for (const [k, begin, length] of playedRepeats(track, order, timing, songEnd, frames)) {
      // (with pitch correction each play is corrected for the keys where it plays: plays in the same keys share one sound)
      const sound = takeSound ? takeSound(song, timing, track, region, k) : null;
      if (sound) corrected[sound.id] = { file: sound.file, params: sound.params, spans: sound.spans };
      placed.push({ layer: region[A.LAYER], order: order + k * 1e-3, begin, length, id: sound ? sound.id : take[0], skip, gain });
    }
  });
  const covered = new Covered();
  placed.sort((a, b) => b.layer - a.layer || b.order - a.order);
  for (const p of placed) {
    const end = p.begin + p.length;
    for (const [a, b] of covered.uncovered(p.begin, end)) audio.push({ begin: a, length: b - a, id: p.id, skip: p.skip + (a - p.begin), gain: p.gain, trackId: track.id, channel });
    covered.add(p.begin, end);
  }
}


// The recordings a song plays: the file names the engine needs to have loaded.
export function audioFiles(song) {
  const files = new Set();
  for (const t of song.tracks) if (t.kind === 'audio') for (const r of t.regions) { const take = audioTake(r); if (take) files.add(take[0]); }
  return files;
}

export { PPQ, noteRegionRepeats, audioRegionRepeats };
