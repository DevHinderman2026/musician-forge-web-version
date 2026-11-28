// The stress song of the performance check (area 9): the heaviest song the web edition allows, to find out whether
// a computer and its browser can play it. Instrument tracks up to the limit of 24, each with 6 effects (EQ,
// Compressor, Distortion, Delay, Reverb and a second EQ), two of them a drummer and a bass player, 4 minutes long.
// It is not music to enjoy: it is every track playing all the time.
//
// stressSong() gives { song, players }: `players` is a rhythm player session for the song, whose performanceFor
// the playback plan needs (js/engine/plan.js).

import * as S from './song.js';
import { newEffect, ensureIds } from './effects.js';
import { claim, normalize } from './regions.js';
import { PlayerSession } from './players/session.js';

export const STRESS = { tracks: S.LIMITS.tracks, bars: 120, tempo: 120, effects: ['eq', 'compressor', 'distortion', 'delay', 'reverb', 'eq'] };
// one General MIDI instrument for each track that is played by hand: [program, name, lowest note of its chords]
const INSTRUMENTS = [
  [0, 'Piano 1', 48], [48, 'Strings', 48], [16, 'Organ 1', 48], [24, 'Nylon-str. Gt', 48], [4, 'E. Piano 1', 60], [61, 'Brass 1', 48],
  [89, 'Warm Pad', 48], [11, 'Vibraphone', 60], [26, 'Jazz Gt.', 48], [52, 'Choir Aahs', 60], [73, 'Flute', 72], [56, 'Trumpet', 60],
  [5, 'E. Piano 2', 48], [50, 'Syn. Strings 1', 48], [19, 'Church Org. 1', 36], [46, 'Harp', 60], [80, 'Square Wave', 60], [65, 'Alto Sax', 60],
  [88, 'Fantasia', 60], [12, 'Marimba', 60], [27, 'Clean Gt.', 48], [42, 'Cello', 36],
];
const PROGRESSION = [[0, 4, 7], [9, 12, 16], [5, 9, 12], [7, 11, 14]]; // C, A minor, F, G: a bar each

// tracks: how many tracks (24 unless a lighter song is wanted); bars: how long. app: what the rhythm players need of
// the page (its engine's instruments), or nothing.
export function stressSong({ tracks = STRESS.tracks, bars = STRESS.bars, app = {} } = {}) {
  const song = S.newSong({ title: 'Performance check', tempo: STRESS.tempo, beatsPerBar: 4, beatUnit: 4, keyRoot: 0, keyScale: 'Major' });
  song.sections = [[bars, false, '']];
  const bar = 4 * S.PPQ, end = bars * bar;
  const host = { song, engine: app.engine || { presets: [] }, M: app.M || { trackLimit: 'A song can have up to 24 tracks in the web edition' } };
  const players = new PlayerSession(host);
  song.chords = [];
  for (let b = 0; b < bars; b++) { const [root] = PROGRESSION[b % 4]; song.chords.push({ tick: b * bar, root: root % 12, quality: b % 4 === 1 ? 'minor' : 'major', bass: null }); }
  // a drummer and a bass player first, as the plan asks, then the tracks played by hand
  if (tracks >= 1) players.addPlayerRegion('anvil', null, 0, end, null);
  if (tracks >= 2) players.addPlayerRegion('bellows', null, 0, end, null);
  for (let i = 0; song.tracks.length < tracks; i++) {
    const [program, name, low] = INSTRUMENTS[i % INSTRUMENTS.length];
    const track = S.newTrack(song, 'instrument', { bank: 0, program, name });
    track.name = `Track ${song.tracks.length + 1}`;
    track.volume = 30; track.pan = ((i * 37) % 121) - 60;
    for (let b = 0; b < bars; b++) {
      const chord = PROGRESSION[b % 4];
      if (i % 2 === 0) for (const step of chord) track.notes.push([b * bar, bar - 10, low + step, 84]); // a held chord
      else for (let e = 0; e < 8; e++) track.notes.push([b * bar + e * (S.PPQ / 2), S.PPQ / 2 - 10, low + 12 + chord[e % 3], 92]); // eighth notes
    }
    song.tracks.push(track);
    claim(track, 0, end);
  }
  for (const track of song.tracks) { track.effects = ensureIds(STRESS.effects.map((type) => newEffect(type))); if (track.volume === 80) track.volume = 45; }
  normalize(song);
  return { song, players };
}
