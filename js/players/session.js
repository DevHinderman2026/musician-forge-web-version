// The rhythm players in a song (Windows' session_music.py): what a player
// region plays, and the commands that add and change one. The notes
// themselves come from perform.js, the port that matches Windows note for note.

import * as C from './core.js';
import * as pp from './pieces.js';
import { perform, humanize, humanFeel, cleanSettings, wholeBars } from './perform.js';
import { oneAtATime } from './melodic.js';
import * as T from './turns.js';
import * as W from './piecewords.js';
import { pyJson } from './seed.js';
import { pyRound } from './pyrandom.js';
import * as km from '../keyboardmap.js';
import { R, claim, noteRegionRepeats, audioRegionRepeats, normalize } from '../regions.js';
import { soundingNotes } from '../engine/plan.js';
import * as S from '../song.js';
import { PACK_WORDS, PACK_BANKS } from '../packs.js';

// The players offered: all five are checked against Windows note for note. Hammer, the guitar player, is offered
// only when both guitar packs are added and loaded (decided 24 October 2026; js/packs.js): the web edition has
// no stand-in guitar. app: the page's App (anything without an engine, the checks say, has the packs).
export const guitarPacksLoaded = (app) => !app || !app.engine || app.engine.guitarPacks !== false;
export function availablePlayers(app) { return C.PLAYER_ORDER.filter((key) => key !== 'hammer' || guitarPacksLoaded(app)); }
export const HAMMER_NOTE = PACK_WORDS.hammerNote;
export const FOLLOW_CHOICES = ['chords', 'track', 'none'];
export const FOLLOW_NAMES = { chords: 'Chord track', track: 'Another track', none: 'Nothing (the style alone)' };
export const REFORGE_WORDS = 'Regenerated performance';
const COALESCE = ['intensity', 'complexity', 'fills', 'fill_complexity', 'swing', 'follow_amount', 'sensitivity'];
const PIECE_COALESCE = ['busy', 'level', 'ghost_level', 'octave']; // sliders: one undo step for each run
const SETTING_WORDS = { style: 'style', intensity: 'intensity', complexity: 'complexity', fills: 'fill amount', fill_complexity: 'fill complexity', swing: 'swing', swing_note: 'swing feel', follow: 'follow', follow_track: 'track to follow', follow_amount: 'follow amount', sensitivity: 'hit sensitivity', play_after_reforge: 'play after Reforge' };

export class PlayerError extends Error {}
export class HandMadeSteps extends PlayerError {}

export function joinWords(items) {
  if (!items.length) return '';
  if (items.length === 1) return items[0];
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// 'Off: Ride. Hand-made: Snare. Changed: Hi-hat.' (empty when every piece is as the style plays it)
export function piecesWords(settings) {
  const stored = settings.pieces || {};
  const off = [], hand = [], changed = [];
  for (const piece of pp.piecesFor(settings.player)) {
    const own = stored[piece.key];
    if (!own || !Object.keys(own).length) continue;
    const name = piece.kind !== 'part' ? piece.name : 'the part';
    if (own.on === false) off.push(name); else if (own.steps) hand.push(name); else changed.push(name);
  }
  const parts = [];
  if (off.length) parts.push(`Off: ${joinWords(off)}.`);
  if (hand.length) parts.push(`Hand-made: ${joinWords(hand)}.`);
  if (changed.length) parts.push(`Changed: ${joinWords(changed)}.`);
  return parts.join(' ');
}

// 'Anvil, dubstep, variation 2 of 6, 8 bars, 31 notes. Fills in bars 4 and 8.' plus how Follow went, and the pieces
export function summary(settings, performance, bars, followText = '') {
  const player = C.PLAYERS[settings.player], style = player.style(settings.style), n = performance.notes.length;
  let text = `${player.name}, ${style.name.toLowerCase()}, variation ${settings.variation} of ${C.variationCount(settings)}, ${bars} bar${bars === 1 ? '' : 's'}, ${n} note${n === 1 ? '' : 's'}.`;
  if (performance.fill_bars && performance.fill_bars.length) {
    const numbers = performance.fill_bars.map(String), many = numbers.length > 1;
    text += ` Fill${many ? 's' : ''} in bar${many ? 's' : ''} ${joinWords(numbers)}.`;
  }
  if (followText) text += ` ${followText}`;
  const pieces = piecesWords(settings);
  if (pieces) text += ` ${pieces}`;
  return text;
}

const buildsInto = (settings) => !!settings && settings.player === 'anvil' && C.rules7(settings);
const leadsIntoAChord = (settings) => !!settings && settings.player !== 'anvil' && C.rules4(settings);
const asList = (n) => [n.tick, n.length, n.pitch, n.velocity];
const sameNotes = (a, b) => a.length === b.length && a.every((n, i) => n.tick === b[i].tick && n.length === b[i].length && n.pitch === b[i].pitch && n.velocity === b[i].velocity);

export class PlayerSession {
  constructor(app) {
    this.app = app; this.cache = new Map(); this.turnWords = null; this.intensityWords = null;
    // { trackId, starts: Set of region starts }: the regions the rhythm player editor changes together (the editor
    // opened on several selected regions), or null
    this.playerGroup = null;
    this.stayedWords = null; // after a change to several regions: how many could not take it, in words, or null
    this.groupSize = 0; // how many regions the last change went to together (0: one region, as usual)
  }
  get song() { return this.app.song; }

  clean(region) { return region[R.PLAYER] ? cleanSettings(region[R.PLAYER]) : null; }

  // ---- What a region plays -------------------------------------------------------
  _sectionStarts(region) {
    const song = this.song, out = [];
    for (let i = 0; i < song.sections.length; i++) { const tick = S.barStartTick(song, S.sectionStartBar(song, i)); if (region[R.START] <= tick && tick < region[R.END]) out.push(tick); }
    return out;
  }
  _nextIntensity(track, region, at = null) {
    const end = at === null ? region[R.END] : at;
    for (const other of track.note_regions) {
      if (other === region || other[R.START] !== end || other[R.MUTE] || !other[R.PLAYER]) continue;
      const found = cleanSettings(other[R.PLAYER]);
      if (found && found.player === 'anvil') return found.intensity;
    }
    return null;
  }
  _cutByTheNextPart(track, region, settings, leadInto) {
    if (!settings || !C.rules7(settings) || leadInto === null || leadInto <= region[R.END]) return null;
    const part = (leadInto - region[R.START]) % Math.max(1, region[R.END] - region[R.START]);
    const after = track.note_regions.find((r) => r !== region && r[R.START] === leadInto);
    if (!part || !after || !after[R.PLAYER] || JSON.stringify(after[R.PLAYER]) === JSON.stringify(region[R.PLAYER])) return null;
    return region[R.START] + part;
  }
  _leadInWhereCut(settings, cut, coming, play) {
    if (cut === null) return null;
    if (settings.player !== 'anvil') return play(cut, coming);
    if (coming === null) return null;
    const built = play(cut, coming);
    return sameNotes(built.notes, play(cut, null).notes) ? null : built;
  }
  _cutOnTheGrid(region, settings, leadInto, cut) {
    if (cut !== null) return cut;
    if (!settings || !C.rules7(settings) || leadInto === null || leadInto <= region[R.END] || leadInto < S.songEndTick(this.song)) return null;
    const part = (leadInto - region[R.START]) % Math.max(1, region[R.END] - region[R.START]);
    return part ? region[R.START] + part : null;
  }
  _playedWhole(settings, region, where, coming, play, human, timeline) {
    const whole = play(region[R.END], coming);
    if (where === null) return whole;
    const melodic = settings.player !== 'anvil';
    let notes = whole.notes;
    if (human && humanFeel(settings)) {
      const grid = [...play(region[R.END], coming, false).notes].sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
      if (melodic) {
        // each note's place on the grid, from the human feel itself: a note's length never moves it, so it
        // carries the note's place in the grid; the lengths are the ones heard
        const lengths = new Map(), keyOf = (n) => `${n.tick}|${n.pitch}|${n.velocity}`;
        for (const n of notes) { if (!lengths.has(keyOf(n))) lengths.set(keyOf(n), []); lengths.get(keyOf(n)).push(n.length); }
        const tagged = grid.map((n, i) => ({ tick: n.tick, length: i + 1, pitch: n.pitch, velocity: n.velocity }));
        let kept = [];
        for (const moved of humanize(tagged, settings, timeline, region[R.START], region[R.END])) {
          const found = lengths.get(keyOf(moved));
          if (!found || !found.length) { kept = null; break; } // (never so: the notes heard are these, moved)
          const length = found.shift();
          if (grid[moved.length - 1].tick < where) kept.push({ tick: Math.min(moved.tick, where - 1), length, pitch: moved.pitch, velocity: moved.velocity });
        }
        if (kept !== null) notes = oneAtATime(kept, settings.player);
      } else notes = humanize(grid.filter((n) => n.tick < where), settings, timeline, region[R.START], where);
    }
    if (melodic) notes = notes.map((n) => (n.tick + n.length <= where ? n : { ...n, length: Math.max(1, where - n.tick) }));
    return { ...whole, notes };
  }
  kitLevels(track) { return track ? pp.cleanKitLevels(track.kit_levels) : {}; }
  // True when the track has a drummer (Anvil) rhythm player region.
  trackHasDrummer(trackId) {
    const track = this.song.tracks.find((t) => t.id === trackId);
    if (!track || track.kind === 'audio') return false;
    return track.note_regions.some((region) => { const settings = region[R.PLAYER] ? cleanSettings(region[R.PLAYER]) : null; return !!settings && settings.player === 'anvil'; });
  }

  _followHits(track, region, settings, chain, timeline) {
    if (settings.follow !== 'track') return null;
    const other = this.song.tracks.find((t) => t.id === settings.follow_track);
    if (!other || other.id === track.id) return null;
    if (other.kind === 'audio') return this._recordingHits(other, region, settings);
    // the followed player's notes on the grid: with its human feel each note of a rolled chord was a hit of its own
    const notes = this.soundingNotes(other, new Set([...chain, track.id]), false).map(([tick, length, pitch, velocity]) => ({ tick, length, pitch, velocity }));
    return C.hitsFromNotes(notes, region[R.START], region[R.END], timeline);
  }

  // The hits of a recorded track in a region: where each hit found in its recordings falls in the song (Windows'
  // _follow_hits). this.recordingHits(recording, sensitivity) gives the hits found in one recording, in the part of
  // its take that plays: [{ sample, loudness, low }], or null while they are not known (the page is still finding
  // them, or nothing finds them here). Rules 8 (Windows 0.9.12): a recording that loops is followed through every
  // repeat that plays in the region; until then only its first time through was heard.
  _recordingHits(other, region, settings) {
    const hits = [];
    const repeats = C.rules8(settings);
    const timing = new S.Timing(this.song);
    const songEnd = repeats ? S.songEndTick(this.song) : 0;
    other.regions.forEach((recording, number) => {
      if (recording[S.A.MUTE] || !S.audioTake(recording)) return;
      const found = this.recordingHits ? this.recordingHits(recording, settings.sensitivity) : null;
      if (!found) return;
      const began = timing.tickToSeconds(recording[S.A.TICK]);
      const each = S.audioFrames(recording) / S.AUDIO_RATE;
      let first = 0, last = 0, stop = null;
      if (repeats && recording[S.A.LOOPS] !== 1 && each > 0 && found.length) {
        let count;
        [count, stop] = audioRegionRepeats(other, number, timing, songEnd);
        // (only the repeats that can reach the region: a loop to the end of a long song has thousands)
        first = Math.max(0, Math.trunc((timing.tickToSeconds(region[R.START]) - began) / each) - 1);
        last = Math.min(count - 1, Math.trunc((timing.tickToSeconds(region[R.END]) - began) / each) + 1);
      }
      for (let k = first; k <= last; k++) {
        for (const hit of found) {
          const tick = pyRound(timing.secondsToTick(began + k * each + hit.sample / S.AUDIO_RATE));
          if (region[R.START] <= tick && tick < region[R.END] && (stop === null || tick < stop)) hits.push(C.Hit(tick, 0.5 * hit.loudness + 0.3 * hit.low + 0.2, hit.low));
        }
      }
    });
    return hits.map((hit, i) => [hit, i]).sort((a, b) => a[0].tick - b[0].tick || a[1] - b[1]).map(([hit]) => hit);
  }

  // A rhythm player region's performance (worked out once for each set of inputs).
  performance(track, region, chain = new Set(), human = true, leadInto = null) {
    const song = this.song;
    let settings = cleanSettings(region[R.PLAYER]);
    if (!(leadsIntoAChord(settings) || buildsInto(settings)) || leadInto === region[R.END]) leadInto = null;
    const timeline = C.timelineOf(song);
    const start = region[R.START], end = region[R.END];
    const hits = this._followHits(track, region, settings, chain, timeline);
    const sections = this._sectionStarts(region);
    const coming = settings.player === 'anvil' ? this._nextIntensity(track, region, leadInto) : null;
    const mix = settings.player === 'anvil' ? this.kitLevels(track) : {};
    const cut = this._cutByTheNextPart(track, region, settings, leadInto);
    const where = this._cutOnTheGrid(region, settings, leadInto, cut);
    const chordsUpTo = (tick) => song.chords.filter((c) => c.tick <= tick).map((c) => [c.tick, c.root, c.quality, c.bass]);
    const key = JSON.stringify([settings, start, end, chordsUpTo(end), song.timeline, sections, coming, human, hits === null ? null : hits.map((h) => [h.tick, Math.round(h.weight * 1000) / 1000]), mix, leadInto, leadInto === null ? null : chordsUpTo(leadInto), cut, where]);
    let found = this.cache.get(key);
    if (!found) {
      if (hits === null && settings.follow === 'track') settings = { ...settings, follow: 'chords' }; // the followed track is gone
      const play = (to, nextIntensity, humanizeIt = human) => perform(settings, start, to, timeline, song.chords, hits, sections, false, nextIntensity, humanizeIt, mix, leadInto);
      found = this._leadInWhereCut(settings, cut, coming, play) || this._playedWhole(settings, region, where, coming, play, human, timeline);
      if (this.cache.size > 256) this.cache.clear();
      this.cache.set(key, found);
    }
    return found;
  }

  // What an instrument track really plays (loops repeated, rhythm players performed).
  soundingNotes(track, avoid = new Set(), human = true) {
    const song = this.song;
    const performFor = (t, region, leadInto = null) => {
      let settings = cleanSettings(region[R.PLAYER]);
      if (!settings) return [];
      if (settings.follow === 'track' && avoid.has(settings.follow_track)) {
        // a player that would follow one of the tracks waiting for this one follows the chords instead
        const copy = [...region]; copy[R.PLAYER] = { ...region[R.PLAYER], follow: 'chords' };
        const shadow = { ...track, note_regions: track.note_regions.map((r) => (r === region ? copy : r)) };
        return this.performance(shadow, copy, avoid, human, leadInto).notes.map(asList);
      }
      return this.performance(t, region, avoid, human, leadInto).notes.map(asList);
    };
    return soundingNotes(song, track, performFor, new S.Timing(song).endTick);
  }
  // Map {track id: notes} for every instrument track of the song (for exports).
  allSoundingNotes() { return new Map(this.song.tracks.filter((t) => t.kind !== 'audio').map((t) => [t.id, this.soundingNotes(t)])); }
  // For the playback plan and exports.
  performanceFor(track, region, leadInto) {
    if (this.silent(region)) return []; // (kept, but not heard)
    try { return this.performance(track, region, new Set(), true, leadInto).notes.map(asList); } catch (e) { console.error('A rhythm player could not play', e); return []; }
  }

  // A guitar player region while a guitar pack is missing: it is kept as it is and saved back as it is, but it is
  // silent until both packs are added (decided 24 October 2026). Its notes are still there to read, to follow and
  // to export as MIDI; only the sound is not.
  silent(region) {
    if (guitarPacksLoaded(this.app) || !region || !region[R.PLAYER]) return false;
    const settings = cleanSettings(region[R.PLAYER]);
    return !!settings && settings.player === 'hammer';
  }
  // How many guitar player regions the song keeps silent.
  silentRegions(song = this.song) {
    let count = 0;
    if (song && !guitarPacksLoaded(this.app)) for (const track of song.tracks) if (track.kind !== 'audio') for (const region of track.note_regions) if (this.silent(region)) count++;
    return count;
  }
  // A track whose instrument is one of the guitar packs', while the packs are not both added: the web edition has
  // no stand-in guitar, so nothing on it is heard until the packs are added or another instrument is chosen. Its
  // line in the Tracks list says so.
  silentTrack(track) { return !!track && track.kind !== 'audio' && !!track.instrument && PACK_BANKS.includes(track.instrument.bank) && !guitarPacksLoaded(this.app); }
  // How many such tracks have notes of their own (what the sentence about guitar player regions does not cover).
  silentTracks(song = this.song) { return song && !guitarPacksLoaded(this.app) ? song.tracks.filter((t) => this.silentTrack(t) && t.notes.length > 0).length : 0; }
  // What a project keeps silent, in words ('' when nothing is).
  silentWords(song = this.song) { return PACK_WORDS.silentWords(this.silentRegions(song), this.silentTracks(song)); }

  // ---- Looking a region up ---------------------------------------------------------
  region(trackId, index) {
    const track = this.song.tracks.find((t) => t.id === trackId);
    if (!track || track.kind === 'audio' || !(index >= 0 && index < track.note_regions.length)) throw new PlayerError('That region is not there any more');
    const region = track.note_regions[index];
    if (!region[R.PLAYER]) throw new PlayerError('This is not a rhythm player region. Add one with New rhythm player.');
    return [track, region];
  }
  isPlayerRegion(trackId, index) { const t = this.song.tracks.find((x) => x.id === trackId); return !!(t && t.kind !== 'audio' && t.note_regions[index] && t.note_regions[index][R.PLAYER]); }
  settings(trackId, index) { return cleanSettings(this.region(trackId, index)[1][R.PLAYER]); }
  indexAt(trackId, start) { const t = this.song.tracks.find((x) => x.id === trackId); if (!t || t.kind === 'audio') return null; const i = t.note_regions.findIndex((r) => r[R.PLAYER] && r[R.START] === start); return i < 0 ? null : i; }

  // The patch a style starts with (an instrument the sound set lacks falls back to its bank 0 version).
  playerPatch(playerKey, styleKey) {
    const style = C.PLAYERS[playerKey].style(styleKey), presets = this.app.engine.presets || [];
    let [bank, program, name] = style.patch;
    if (playerKey === 'hammer') return style.patch;
    const has = (b, p) => presets.find((x) => x.bank === b && x.program === p);
    if (presets.length && !has(bank, program)) { const fb = bank === 128 ? has(128, 0) : has(0, program); if (fb) return [fb.bank, fb.program, fb.name]; }
    const found = has(bank, program);
    return found ? [bank, program, found.name] : [bank, program, name];
  }

  bars(region) { const song = this.song; return S.positionAt(song, region[R.END] - 1).bar - S.positionAt(song, region[R.START]).bar + 1; }

  trackLabel(track) { const number = this.song.tracks.indexOf(track) + 1; return track.kind === 'audio' ? `Track ${number}, recorded audio` : `Track ${number}, ${track.instrument.name}`; }

  _followWords(track, region, settings, result) {
    const player = C.PLAYERS[settings.player];
    if (settings.follow === 'none') return '';
    const own = pp.pieceSettings(settings, player.key === 'anvil' ? 'kick' : 'part');
    if (player.key === 'anvil' && !pp.pieceOn(settings, 'kick', this.inTheGroove(settings, 'kick'))) return 'The kick is off, so Follow has nothing to move.';
    if (player.key !== 'anvil' && own.steps && settings.follow === 'track') return 'The part is hand-made, so Follow does not move its steps.';
    if (settings.follow === 'chords') {
      if (player.key === 'anvil') return 'Kicks land on the chord changes.';
      if (!own.chords) return "It plays the key's own chord: the part does not follow the chord track.";
      return this.song.chords.length ? 'Plays the chord track.' : "The chord track is empty, so it plays the key's own chord.";
    }
    const followed = this.song.tracks.find((t) => t.id === settings.follow_track);
    if (!followed) return 'The followed track is gone, so it follows the chord track.';
    const name = this.trackLabel(followed);
    if (result.hits === 0) return `${player.name} follows ${name}, but it has no hits here, so it plays its own style.`;
    const what = player.key === 'anvil' ? 'Kicks land on' : 'It plays along with';
    if (followed.kind === 'audio') {
      let text = `${player.name} follows ${name}. ${result.hits} hit${result.hits === 1 ? '' : 's'} found. ${what} ${result.matched} of them.`;
      if (result.hits < this.bars(region)) text += ' Few clear hits found; try raising the sensitivity, or follow the chord track.';
      return text;
    }
    // ("the hits it follows": from Windows 0.9.12 every hit of a bar with few of them, and the stronger half of a
    // busy bar's, core.js followed; until 0.9.13 this still said "of its N accents")
    return `${player.name} follows ${name}. ${what} ${result.matched} of the ${result.accents} hits it follows.`;
  }
  inTheGroove(settings, pieceKey) { return T.inTheGroove(settings, pieceKey); }

  // 'Anvil, dubstep, 8 bars, 31 notes. Fills in bars 4 and 8.' and what Follow did.
  playerSummary(trackId, index) {
    const [track, region] = this.region(trackId, index);
    const settings = cleanSettings(region[R.PLAYER]);
    const result = this.performance(track, region);
    return summary(settings, result, this.bars(region), this._followWords(track, region, settings, result));
  }

  // Tracks a rhythm player region can follow: [[track id, label]].
  followCandidates(trackId, index) {
    const [track, region] = this.region(trackId, index);
    const song = this.song, timing = new S.Timing(song), found = [];
    const songEnd = S.songEndTick(song);
    // Whether a region or recording of another track plays inside this region, its loop's repeats too (Windows
    // 0.9.12: a track was offered only where its region itself lay, so a region under a looping riff's or a looping
    // recording's repeats could not choose it).
    const playsHere = (other, number, part) => {
      if (other.kind === 'audio') {
        const stop = part[S.A.LOOPS] === 1 ? S.audioEndTick(timing, part) : audioRegionRepeats(other, number, timing, songEnd)[1];
        return part[S.A.TICK] < region[R.END] && stop > region[R.START];
      }
      if (part[R.LOOPS] === 1) return !!part[R.PLAYER] && part[R.START] < region[R.END] && part[R.END] > region[R.START];
      const stop = noteRegionRepeats(other, number, songEnd)[1];
      return part[R.START] < region[R.END] && stop > region[R.START] && (!!part[R.PLAYER] || other.notes.some((n) => part[R.START] <= n[0] && n[0] < part[R.END]));
    };
    for (const other of song.tracks) {
      if (other.id === track.id) continue;
      let busy;
      if (other.kind === 'audio') busy = other.regions.some((r, number) => playsHere(other, number, r));
      else busy = other.notes.some((n) => region[R.START] <= n[0] && n[0] < region[R.END]) || other.note_regions.some((r, number) => playsHere(other, number, r));
      if (busy) found.push([other.id, this.trackLabel(other)]);
    }
    return found;
  }
  _followedTracks(track) {
    const found = [];
    for (const region of track.note_regions) { const s = region[R.PLAYER] ? cleanSettings(region[R.PLAYER]) : null; if (s && s.follow === 'track' && s.follow_track !== null && !found.includes(s.follow_track)) found.push(s.follow_track); }
    return found;
  }
  _followLoop(startId, backId) {
    const seen = new Set();
    const walk = (tid, path) => {
      if (seen.has(tid)) return [];
      seen.add(tid);
      const current = this.song.tracks.find((t) => t.id === tid);
      if (!current || current.kind === 'audio') return [];
      const followed = this._followedTracks(current);
      if (followed.includes(backId)) return [...path, tid];
      for (const next of followed) { const found = walk(next, [...path, tid]); if (found.length) return found; }
      return [];
    };
    return walk(startId, []);
  }
  _followProblem(track, followId) {
    if (followId === null || followId === undefined) return 'Choose the track to follow';
    if (followId === track.id) return 'A rhythm player cannot follow its own track';
    const other = this.song.tracks.find((t) => t.id === followId);
    if (!other) return 'That track is not there any more';
    const loop = this._followLoop(followId, track.id);
    if (loop.length === 1) return `${other.name} already follows this track, and two players cannot follow each other. Change that one first.`;
    if (loop.length) {
      const names = loop.map((tid) => this.song.tracks.find((t) => t.id === tid).name);
      const links = names.map((a, i) => `${a} follows ${i + 1 < names.length ? names[i + 1] : 'this track'}`);
      return `That would make a loop: ${links.slice(0, -1).join(', ')} and ${links[links.length - 1]}. Players in a loop cannot follow each other. Change one of them first.`;
    }
    return '';
  }

  // ---- Commands. Each changes the song; the caller takes the undo snapshot first. ----
  // A rhythm player region on a new track (trackId null) or on an instrument track. Returns [track, region index, words].
  addPlayerRegion(playerKey, styleKey, startTick, endTick, trackId, at) {
    const song = this.song;
    if (!C.PLAYERS[playerKey]) throw new PlayerError('Unknown rhythm player');
    const player = C.PLAYERS[playerKey];
    const settings = C.newSettings(playerKey, styleKey);
    if (endTick <= startTick) throw new PlayerError('A rhythm player region needs at least one beat');
    const [bank, program, patchName] = this.playerPatch(playerKey, settings.style);
    let track;
    const barsBefore = S.totalBars(song);
    if (trackId === null || trackId === undefined) {
      if (song.tracks.length >= S.LIMITS.tracks) throw new PlayerError(this.app.M.trackLimit);
      track = S.newTrack(song, 'instrument', { bank, program, name: patchName });
      track.name = this._freeName(`${player.title.replace(', ', ' (')})`);
      song.tracks.splice(Math.min(song.tracks.length, at ?? song.tracks.length), 0, track);
    } else {
      track = song.tracks.find((t) => t.id === trackId);
      if (!track || track.kind === 'audio') throw new PlayerError('Rhythm players go on instrument tracks');
    }
    track.notes = track.notes.filter((n) => !(startTick <= n[0] && n[0] < endTick));
    const region = claim(track, startTick, endTick, '', false, settings, 1);
    normalize(song);
    const index = track.note_regions.indexOf(region);
    let words = `Added a rhythm player region on ${track.name}. ${this.playerSummary(track.id, index)}`;
    if (S.totalBars(song) > barsBefore) words += ` The song is now ${S.totalBars(song)} bar${S.totalBars(song) === 1 ? '' : 's'} long.`;
    return [track, index, words];
  }
  // The name of the undo step, as Windows names it: "add Anvil", and "add Anvil region" for New player region.
  addStepName(playerKey, region = false) { return `add ${C.PLAYERS[playerKey].name}${region ? ' region' : ''}`; }
  _freeName(base) { const taken = new Set(this.song.tracks.map((t) => t.name)); if (!taken.has(base)) return base; for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`; }

  // New rhythm player region: fills the empty stretch of the section at the playhead with the track's player and style.
  // Returns { check() } first so the caller can refuse before taking an undo snapshot.
  planRegionHere(track, tick, regionName) {
    const song = this.song;
    const here = track && track.kind !== 'audio' ? track.note_regions.filter((r) => r[R.PLAYER]) : [];
    if (!here.length) throw new PlayerError(`${track.name} has no rhythm player yet, so New player region has nothing to play on. Use New track and choose Rhythm player for a new rhythm player.`);
    const songEnd = S.songEndTick(song);
    const sounding = track.note_regions.map((region, i) => [region[R.START], Math.max(region[R.END], noteRegionRepeats(track, i, songEnd)[1]), region]);
    sounding.forEach(([first, stop], i) => { if (first <= tick && tick < stop) throw new PlayerError(`There is already a region here: ${regionName(i)}. Move the playhead to an empty stretch, for example into the new section.`); });
    const sec = S.sectionAt(song, S.positionAt(song, tick).bar);
    const sectionStart = S.barStartTick(song, sec.start), sectionEnd = S.barStartTick(song, sec.end + 1);
    const start = Math.max(sectionStart, ...sounding.filter(([, stop]) => stop <= tick).map(([, stop]) => stop));
    const end = Math.min(sectionEnd, ...sounding.filter(([first]) => first > tick).map(([first]) => first));
    if (end <= start) throw new PlayerError('There is no empty stretch at the end of the song. Add a section first.');
    const before = sounding.filter(([first, , r]) => r[R.PLAYER] && first <= tick).map((x) => x[2]);
    const source = before.length ? before[before.length - 1] : sounding.find((x) => x[2][R.PLAYER])[2];
    const nearest = cleanSettings(source[R.PLAYER]);
    if (!nearest) throw new PlayerError(`The rhythm player on ${track.name} could not be read`);
    return { start, end, settings: C.newSettings(nearest.player, nearest.style) };
  }
  addRegionHere(track, plan) {
    const song = this.song;
    const region = claim(track, plan.start, plan.end, '', false, structuredClone(plan.settings), 1);
    normalize(song);
    const index = track.note_regions.indexOf(region);
    const first = S.positionAt(song, plan.start).bar, last = S.positionAt(song, plan.end - 1).bar;
    const where = first === last ? `bar ${first}` : `bars ${first} to ${last}`;
    return [index, `Added a rhythm player region on ${track.name}, ${where}: ${C.describeSettings(plan.settings)}, variation 1 of ${C.variationCount(plan.settings)}`];
  }

  // While the rhythm player editor is open on several selected regions (playerGroup), a change to the region the
  // editor is on is made to every one of them too, as one undo step (Windows' for_each_selected_region). A change one
  // of the others cannot take (a variation its style does not have, hand-made steps that would be reset) leaves that
  // one as it was, and stayedWords says how many stayed. words: the command in words, for the undo step's name
  // ("update player in 3 regions"). run(index): the command on one region.
  _together(trackId, index, words, extra, run) {
    this.stayedWords = null; this.groupSize = 0;
    const group = this.playerGroup;
    if (!group || this._inGroup || group.trackId !== trackId) return run(index);
    const track = this.song.tracks.find((t) => t.id === trackId);
    const here = track && index >= 0 && index < track.note_regions.length ? track.note_regions[index][R.START] : null;
    const others = [...group.starts].filter((start) => start !== here);
    if (!group.starts.has(here) || !others.length) return run(index);
    this._inGroup = true;
    try {
      const result = run(index);
      const turnWords = this.turnWords, intensityWords = this.intensityWords; // what the editor's region said
      let stayed = 0, changed = false;
      for (const start of others) {
        const other = track.note_regions.findIndex((r) => r[R.START] === start && r[R.PLAYER]);
        if (other < 0) continue;
        try { const out = run(other); if (out && out.changed) changed = true; } catch (e) { if (e instanceof PlayerError) stayed++; else throw e; }
      }
      this.turnWords = turnWords; this.intensityWords = intensityWords;
      this.groupSize = group.starts.size;
      // said, so a change that missed some regions is never a surprise
      if (stayed) this.stayedWords = `${stayed} of the ${group.starts.size} regions could not take that and stayed as ${stayed === 1 ? 'it' : 'they'} ${stayed === 1 ? 'was' : 'were'}`;
      if (result && typeof result === 'object' && 'label' in result) {
        result.changed = result.changed || changed;
        result.label = `${words} in ${group.starts.size} regions`;
        if (result.merge) result.mergeKey = `${words}:${trackId}:${[...group.starts].sort((a, b) => a - b).join(',')}:${extra}`;
      }
      return result;
    } finally { this._inGroup = false; }
  }
  // The name of the undo step for a change that went to several regions together, or `alone` for one region.
  stepName(words, alone) { return this.groupSize ? `${words} in ${this.groupSize} regions` : alone; }

  // Change a rhythm player's settings. Returns { changed, label, merge, patchNote, resetNote, intensityNote } (the
  // words Windows adds to the summary, in its order).
  updatePlayer(trackId, index, changes, apply = true) { return this._together(trackId, index, 'update player', Object.keys(changes).sort().join(','), (i) => this._updatePlayer(trackId, i, changes, apply)); }
  _updatePlayer(trackId, index, changes, apply = true) {
    const [track, region] = this.region(trackId, index);
    const settings = cleanSettings(region[R.PLAYER]);
    const before = JSON.stringify(settings), oldStyle = settings.style;
    const settingsBefore = structuredClone(settings);
    let resetNote = '';
    for (const [key, value] of Object.entries(changes)) {
      if (key === 'style') {
        if (!C.PLAYERS[settings.player].styles.some((s) => s.key === value)) throw new PlayerError('Unknown style');
        settings.style = value;
        if (settings.variation > C.variationCount(settings)) { settings.variation = 1; resetNote = ` This style has ${C.variationCount(settings)} variations, so it is on variation 1.`; }
      } else if (key === 'follow') { if (!FOLLOW_CHOICES.includes(value)) throw new PlayerError('Unknown Follow choice'); settings.follow = value; }
      else if (key === 'follow_track') settings.follow_track = value === null ? null : Math.trunc(value);
      else if (key === 'play_after_reforge') settings.play_after_reforge = !!value;
      else if (key === 'swing_note') { if (!C.SWING_NOTES.includes(value)) throw new PlayerError('Swing feel is eighth notes or sixteenth notes'); settings.swing_note = value; }
      else if (C.SETTING_RANGES[key]) { const [low, high] = C.SETTING_RANGES[key]; settings[key] = Math.trunc(Math.max(low, Math.min(high, Math.trunc(value)))); }
      else throw new PlayerError(`Unknown setting ${key}`);
    }
    if (settings.follow === 'track') { const problem = this._followProblem(track, settings.follow_track); if (problem) throw new PlayerError(problem); }
    let patchNote = '', newPatch = null;
    if (settings.style !== oldStyle) {
      const oldPatch = this.playerPatch(settings.player, oldStyle);
      if (track.instrument.bank === oldPatch[0] && track.instrument.program === oldPatch[1]) {
        newPatch = this.playerPatch(settings.player, settings.style);
        if (newPatch[0] !== oldPatch[0] || newPatch[1] !== oldPatch[1]) patchNote = ` Patch ${newPatch[2]}.`; else newPatch = null;
      }
      settings.swing = C.PLAYERS[settings.player].style(settings.style).swing;
      if (!('swing_note' in changes)) settings.swing_note = C.naturalSwingNote(settings.player, settings.style);
    }
    // a change of style puts the hi-hat, the ride and the crash back to what the new groove plays; turnWords says
    // what changed ("Hi-hat off, ride on"), or null
    this.turnWords = null;
    if (settings.style !== oldStyle && settings.player === 'anvil') this.turnWords = T.turnsAfterAChange(settingsBefore, settings);
    // Windows 0.9.15: metal and hard rock drummers at Intensity 100, and back to 60 when leaving them untouched; an
    // Intensity moved by hand is the user's own
    let intensityNote = '';
    if ('intensity' in changes) delete settings.intensity_auto;
    else intensityNote = C.intensityAfterStyleChange(settings, oldStyle);
    // for the player editor, which says them after the Style list's own reading (as turnWords)
    this.intensityWords = intensityNote.trim().replace(/\.+$/, '') || null;
    const keys = Object.keys(changes);
    const merge = keys.length === 1 && COALESCE.includes(keys[0]);
    const what = keys.length === 1 ? (SETTING_WORDS[keys[0]] || 'settings') : 'settings';
    const changed = JSON.stringify(settings) !== before || newPatch !== null;
    if (changed && apply) {
      C.toTodaysRules(settings);
      region[R.PLAYER] = settings;
      if (newPatch) track.instrument = { bank: newPatch[0], program: newPatch[1], name: newPatch[2] };
    }
    return { changed, label: `${C.PLAYERS[settings.player].name} ${what}`, merge, mergeKey: merge ? `${trackId}:${region[R.START]}:${keys[0]}` : null, patchNote, resetNote, intensityNote };
  }

  // A new performance of the same region: the fills and the small details change.
  reforge(trackId, index) { return this._together(trackId, index, 'reforge', '', (i) => this._reforge(trackId, i)); }
  _reforge(trackId, index) {
    const [, region] = this.region(trackId, index);
    const settings = cleanSettings(region[R.PLAYER]);
    settings.performance = C.randomPerformance(settings.performance);
    delete settings.feel_from;
    C.toTodaysRules(settings);
    region[R.PLAYER] = settings;
    return settings;
  }

  variationWords(settings) { return `Variation ${settings.variation} of ${C.variationCount(settings)}`; }
  variationWarning(trackId, index, variation) {
    const settings = this.settings(trackId, index);
    const made = pp.handMade(settings);
    if (!made.length || Math.trunc(variation) === settings.variation) return '';
    return `Changing to variation ${Math.trunc(variation)} resets your hand-made steps on ${joinWords(made.map((p) => (p.kind !== 'part' ? p.name : 'the part')))}. Change the variation?`;
  }
  setVariation(trackId, index, variation, resetSteps = false) { return this._together(trackId, index, 'set variation', '', (i) => this._setVariation(trackId, i, variation, resetSteps)); }
  _setVariation(trackId, index, variation, resetSteps = false) {
    const [, region] = this.region(trackId, index);
    const settings = cleanSettings(region[R.PLAYER]);
    const count = C.variationCount(settings);
    variation = Math.trunc(variation);
    if (!(variation >= 1 && variation <= count)) throw new PlayerError(`This style has variations 1 to ${count}`);
    if (variation === settings.variation) return this.variationWords(settings);
    const warning = this.variationWarning(trackId, index, variation);
    if (warning && !resetSteps) throw new HandMadeSteps(warning);
    const before = structuredClone(settings);
    settings.variation = variation;
    for (const stored of Object.values(settings.pieces)) delete stored.steps;
    settings.pieces = Object.fromEntries(Object.entries(settings.pieces).filter(([, v]) => v && Object.keys(v).length));
    // The hi-hat, the ride and the crash go back to what the new groove plays (turns.js, turnsAfterAChange; Windows
    // 0.9.12), so the cymbal the variation keeps time on always plays. turnWords says what changed ("Ride off,
    // hi-hat on"), or null.
    this.turnWords = null;
    const words = T.turnsAfterAChange(before, settings);
    C.toTodaysRules(settings);
    region[R.PLAYER] = settings;
    this.turnWords = words || null;
    return this.variationWords(settings);
  }

  // ---- The pieces of a rhythm player (Windows' session_music.py) ---------------------------------------------
  // The drum kit's program number when the track plays a drum kit (for the Forge kits' own sound names).
  kitProgram(trackId) {
    const track = this.song.tracks.find((t) => t.id === trackId);
    return track && track.kind !== 'audio' && track.instrument && track.instrument.bank === 128 ? track.instrument.program : null;
  }
  // The drum notes the track's kit has, or null when it has every one (a General MIDI kit).
  kitNotes(trackId) { return km.KIT_NOTES[this.kitProgram(trackId)] ?? null; }
  // Every setting of one piece, with "on" as it plays (off when the groove has nothing for it, unless turned on by hand).
  pieceSettings(trackId, index, pieceKey) {
    const settings = this.settings(trackId, index);
    const full = pp.pieceSettings(settings, pieceKey);
    full.on = pp.pieceOn(settings, pieceKey, T.inTheGroove(settings, pieceKey));
    return full;
  }
  // The Kit pieces list (or the part's line): [[piece key, words]].
  describePieces(trackId, index) {
    const [, region] = this.region(trackId, index);
    const settings = cleanSettings(region[R.PLAYER]);
    const drums = settings.player === 'anvil';
    const table = drums ? pp.styleTable(settings.style, settings.variation, C.DRUM_STYLES) : null;
    const kit = this.kitProgram(trackId), notes = this.kitNotes(trackId);
    let meter = null;
    if (drums) { // (the Hi-hat pedal's line is worked out in the region's first bar's meter)
      const sig = S.timeSigAt(this.song, S.positionAt(this.song, region[R.START]).bar);
      meter = [sig.num, sig.den];
    }
    return pp.piecesFor(settings.player).map((piece) => [piece.key, W.describePiece(settings, piece.key, table === null ? true : pp.pieceRows(table, piece).length > 0, kit, notes, meter)]);
  }
  describePiece(trackId, index, pieceKey) { return this.describePieces(trackId, index).find(([key]) => key === pieceKey)[1]; }

  // Change one piece's settings. On a drummer a real drummer plays, the cymbals and the toms take turns in the same
  // change (turns.js), and turnWords is what the windows say for it ("Ride on, hi-hat off"), or null when no other
  // piece changed. Returns { changed, label, merge, mergeKey, text }: text is the piece's line, with what the
  // change did to the others ("Ride: on, the hi-hat's rhythm. Hi-hat off"). The caller takes the undo snapshot first.
  updatePiece(trackId, index, pieceKey, changes) { return this._together(trackId, index, 'update piece', `${pieceKey}:${Object.keys(changes).sort().join(',')}`, (i) => this._updatePiece(trackId, i, pieceKey, changes)); }
  _updatePiece(trackId, index, pieceKey, changes) {
    const [, region] = this.region(trackId, index);
    const settings = cleanSettings(region[R.PLAYER]);
    const states = T.turnStates(settings);
    let after, rhythm;
    try { ({ settings: after, rhythm } = T.applyPieceChange(settings, pieceKey, changes, this.kitNotes(trackId))); } catch (e) { throw new PlayerError(e.message); }
    const piece = pp.PIECE_BY_KEY[pieceKey];
    const keys = Object.keys(changes);
    const merge = keys.length === 1 && PIECE_COALESCE.includes(keys[0]);
    // (in words: "Undo part root only", never the setting's own name, "root_only")
    const label = `${piece.kind !== 'part' ? piece.name : 'part'} ${keys.length === 1 ? keys[0].replaceAll('_', ' ') : 'settings'}`;
    const changed = pyJson(after.pieces) !== pyJson(settings.pieces); // nothing changed: no undo step
    if (changed) { C.toTodaysRules(after); region[R.PLAYER] = after; } // changed by hand: it plays by today's rules
    let text = this.describePiece(trackId, index, pieceKey);
    this.turnWords = null;
    if (piece.kind !== 'part') {
      const now = T.turnStates(after);
      this.turnWords = pp.turnsWords(pieceKey, states, now, rhythm);
      const others = pp.othersWords(pieceKey, states, now);
      if (others) text += `. ${others[0].toUpperCase()}${others.slice(1)}`;
    }
    return { changed, label, merge, mergeKey: merge ? `${trackId}:${region[R.START]}:${pieceKey}:${keys[0]}` : null, text };
  }
  // Space in the Kit pieces list: a piece on or off, as it stands now.
  togglePiece(trackId, index, pieceKey) { return this.updatePiece(trackId, index, pieceKey, { on: !this.pieceSettings(trackId, index, pieceKey).on }); }
  // What turning this piece on, or another change, would stop the hand playing in this region: [piece key].
  piecesTurnedOff(trackId, index, pieceKey, changes = { on: true }) { return T.piecesTurnedOff(this.settings(trackId, index), pieceKey, changes, this.kitNotes(trackId)); }

  // A piece's steps for the Step pattern view: { bars: [[[step, velocity, sound], ...], ...] }. Hand-made steps when
  // there are some; otherwise exactly what the piece plays in the region's first bars now, without fills, swing or
  // passing notes (perform with forSteps; the same random choices as what is heard), so changing one step changes
  // only that step: a drum step lists every sound on it, and a part's steps start as "as the style plays it". A
  // piece that is off shows what it plays when it is on. bars: how many bars (1 to 4) when starting afresh.
  pieceSteps(trackId, index, pieceKey, bars = null) {
    const [track, region] = this.region(trackId, index);
    const song = this.song;
    const settings = cleanSettings(region[R.PLAYER]);
    const own = pp.pieceSettings(settings, pieceKey).steps;
    if (own && bars === null) return own;
    bars = Math.max(1, Math.min(pp.MAX_STEP_BARS, Math.trunc(bars || 1)));
    const viewed = structuredClone(settings);
    const mine = viewed.pieces[pieceKey] ??= {};
    delete mine.steps;
    // a piece turned off shows what it plays when it is on (the style's own); one turned on by hand keeps its "on",
    // which a piece the style leaves off needs to play at all
    if (!mine.on) delete mine.on;
    const timeline = C.timelineOf(song);
    const result = perform(viewed, region[R.START], region[R.END], timeline, song.chords, this._followHits(track, region, settings, new Set(), timeline), this._sectionStarts(region), true);
    const piece = pp.PIECE_BY_KEY[pieceKey];
    const out = [];
    for (const bar of wholeBars(timeline, region[R.START], region[R.END]).slice(0, bars)) { // bar 1: the first whole one
      const found = new Map();
      for (const note of result.notes) {
        if (!(bar.start <= note.tick && note.tick < bar.end)) continue;
        const step = pyRound((note.tick - bar.start) / C.STEP);
        if (!(step >= 0 && step < bar.steps)) continue;
        let key, sound;
        if (piece.kind === 'part') { key = step * 1000; sound = 'style'; }
        else if (piece.voices.includes(note.pitch) && note.velocity > 1 && (note.tick - bar.start) % C.STEP === 0) { key = step * 1000 + note.pitch; sound = note.pitch; } // (a roll's notes between the steps stay a roll)
        else continue;
        if (!found.has(key) || note.velocity > found.get(key)[1]) found.set(key, [step, note.velocity, sound]);
      }
      out.push([...found.keys()].sort((a, b) => a - b).map((key) => found.get(key)));
    }
    while (out.length < bars) out.push([]);
    return { bars: out };
  }

  // Make a rhythm player region's performance into ordinary notes you can edit. Returns the words.
  turnIntoNotes(trackId, index) {
    const [track, region] = this.region(trackId, index);
    const song = this.song;
    let notes, stop = null;
    if (region[R.LOOPS] === 1) notes = this.performance(track, region).notes.map(asList);
    else {
      const songEnd = S.songEndTick(song);
      stop = noteRegionRepeats(track, index, songEnd)[1];
      const own = new Set(track.notes.filter((n) => region[R.START] <= n[0] && n[0] < region[R.END]));
      let heardOn = track;
      if (region[R.MUTE]) { const unmuted = [...region]; unmuted[R.MUTE] = false; heardOn = { ...track, note_regions: track.note_regions.map((r) => (r === region ? unmuted : r)) }; }
      notes = this.soundingNotes(heardOn).filter((n) => region[R.START] <= n[0] && n[0] < stop && !own.has(n)).map((n) => (n[0] + n[1] <= songEnd ? [...n] : [n[0], songEnd - n[0], n[2], n[3]]));
    }
    track.notes.push(...notes.map((n) => [...n]));
    track.notes.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
    const startBar = S.positionAt(song, region[R.START]).bar;
    region[R.PLAYER] = null;
    if (stop !== null) { region[R.END] = stop; region[R.LOOPS] = 1; }
    const count = `${notes.length} note${notes.length === 1 ? '' : 's'}`;
    if (stop === null) return `Turned into ${count}. The region is now ordinary notes; Enter lists them.`;
    const bars = S.positionAt(song, stop - 1).bar - startBar + 1;
    return `Turned into ${count} over ${bars} bar${bars === 1 ? '' : 's'}. The region is now ordinary notes; Enter lists them.`;
  }
}
