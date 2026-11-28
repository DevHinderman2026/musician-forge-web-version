// Anvil, the drummer (players.py, _KitPieces and _perform_drums), ported line
// by line from Windows 0.9.13 (commit 2b3faea) for regions under rules 4 and
// later; web regions are at rules 7 (made before the eleventh build), 8 or 9.
// Hits are [step, note, velocity, origin] until the end of the bar, when they
// become notes.

import { PyRandom, pyRound, pyMod } from './pyrandom.js';
import * as C from './core.js';
import * as pp from './pieces.js';
import * as pv from './variations.js';
import { changesOnly, changesOnTheGrid, spansFrom } from './chords.js';

const { KICK, KICK2, SNARE, SNARE2, CLAP, RIM, HAT, PEDAL, OPEN_HAT, TOM_HIGH, TOM_MID, TOM_LOW, TOM_FLOOR, CRASH, CRASH2, RIDE, RIDE_BELL, CHINA, SPLASH, TAMBOURINE, COWBELL, SHAKER, MARACAS, CONGA_MUTE, CONGA_OPEN, CONGA_LOW, BONGO_HIGH, BONGO_LOW, CLAVES, FORGE_SHAKER, FORGE_IMPACT, FORGE_RISER } = pv;
const { GROOVE, GHOST, ROW_GHOST, ROLL, BLAST, FILL, ACCENT, CHORD_KICK, FOLLOWED, HAND, CHOKE, STEP } = C;
const { RIDE2 } = pp;

export const GHOST_LOUDNESS = 50;
export const OVERLAYS = [ACCENT, CHORD_KICK, FOLLOWED];
export const OUTSIDE_THE_GROOVE = [FILL, ACCENT, CHOKE];
export const FILL_KEEPS = [KICK, HAT, OPEN_HAT, RIDE, PEDAL, SHAKER, FORGE_SHAKER];
export const LIVE_DRUMMER_STYLES = pp.LIVE_DRUMMER_STYLES;
const CRASHES = [CRASH, CRASH2, SPLASH, CHINA];
const TIMEKEEPING = [HAT, OPEN_HAT, RIDE, RIDE_BELL, RIDE2];
const HAND_ORDER = [[CRASHES, 0], [[SNARE, SNARE2, RIM], 1], [[TOM_HIGH, TOM_MID, TOM_LOW, TOM_FLOOR], 2], [[RIDE, RIDE_BELL, RIDE2], 3], [[HAT, OPEN_HAT], 4], [[COWBELL, TAMBOURINE, CLAVES], 5]];
const HAND_RANK = {};
for (const [notes, rank] of HAND_ORDER) for (const n of notes) HAND_RANK[n] = rank;
const SECOND_PLAYER = new Set([...pp.PIECE_BY_KEY.percussion.voices, ...pp.PIECE_BY_KEY.hand_drums.voices]);
const RIDES = [RIDE, RIDE_BELL, RIDE2];
const FEET = [KICK, KICK2, PEDAL];
const SIXTEENTH_VOICES = { ride: [RIDE, RIDE_BELL, RIDE2], hat: [HAT, OPEN_HAT] };

// Python's round(x, 6) on a float, used as a place key.
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const isInt = (x) => x === Math.trunc(x);
const eq = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
const includesHit = (list, h) => list.some((x) => eq(x, h));

// The rows of one piece out of an ordered table.
function rowsOf(table, voices) { return table.filter((r) => voices.includes(r[0])); }

class KitPieces {
  constructor(settings, styleKey, table, hitsIn, follow, sectionStarts, forSteps = false, kitLevels = null) {
    this.settings = settings;
    this.for_steps = forSteps;
    this.mix = forSteps ? {} : pp.cleanKitLevels(kitLevels);
    this.full = {};
    for (const p of pp.DRUM_PIECES) this.full[p.key] = pp.pieceSettings(settings, p.key);
    const intensity = settings.intensity;
    this.openness = KitPieces.opennessOf(this.full.hat.openness, intensity);
    const rim = this.full.snare.rim;
    this.rim = rim === 'always' || (rim === 'intensity' && intensity <= pp.RIM_AT);
    this.groove_only = !forSteps;
    this.off_keeps = true;
    if (this.groove_only || (forSteps && C.rules7(settings))) {
      for (const p of pp.DRUM_PIECES) this.full[p.key].on = pp.pieceOn(settings, p.key, pp.pieceRows(table, p).length > 0);
    }
    this.active = Object.keys(this.full).some((k) => !pp.sameAsDefaults(this.full[k])) || this.rim || this.openness !== 'closed' || Object.keys(this.mix).length > 0;
    this.voices = {};
    for (const p of pp.DRUM_PIECES) this.voices[p.key] = new Set(p.voices);
    this.custom = new Map(); // piece key -> [rows, other pattern?]
    for (const p of pp.DRUM_PIECES) {
      const full = this.full[p.key];
      const rows = pp.drumPatternRows(styleKey, settings.variation, p.key, full.pattern, C.DRUM_STYLES);
      if (rows !== null) this.custom.set(p.key, [rows, true]);
      else if (full.busy !== pp.BUSY_DEFAULT) this.custom.set(p.key, [pp.pieceRows(table, p), false]);
    }
    if (!this.custom.has('pedal') && this.full.pedal.pattern === 'style' && this.full.pedal.on) {
      const rows = pp.pedalRows(settings, C.DRUM_STYLES);
      if (rows.length && !pp.pieceRows(table, pp.PIECE_BY_KEY.pedal).length) this.custom.set('pedal', [rows, true]);
    }
    this.active = this.active || this.custom.size > 0;
    this.custom_voices = {};
    this.custom_busy = {};
    this.old_hat_own = null;
    this.section_starts = [...(sectionStarts || [])];
    this.follow = follow;
    this.accent_ticks = follow ? C.accents(hitsIn).filter((h) => h.weight >= 0.75).map((h) => h.tick) : [];
    this.crash_turn = 0;
    this.style_key = styleKey;
    this.fill_keeps = C.rules7(settings) && LIVE_DRUMMER_STYLES.includes(styleKey) ? FILL_KEEPS.concat([...SECOND_PLAYER].sort((a, b) => a - b)) : FILL_KEEPS;
    const hatRows = this.custom.has('hat') ? this.custom.get('hat')[0] : table;
    this.wash = C.rules7(settings) && (this.openness === 'open' || hatWash(hatRows));
    this.half_open = new Set();
    this.pedal_row = rowsOf(table, [PEDAL]);
    // rules 9: the cymbal the fills' free hand plays (fillCymbal), from what the Crash cymbals play in the groove (a
    // Pattern of your own, else the variation's); with the Crash off, the variation's still say which cymbal
    let crashRows = pp.pieceRows(table, pp.PIECE_BY_KEY.crash);
    if (this.custom.has('crash') && this.full.crash.on) crashRows = this.custom.get('crash')[0];
    const [cymbal, keeps] = C.fillCymbal(crashRows);
    this.fill_cymbal = [cymbal, keeps && !!this.full.crash.on && !this.full.crash.steps];
    this.stopped = null; // rules 9: where the bar's fill takes the kick over (see performDrums)
    // rules 9: what a piece adds as Complexity rises (variations.js BUSIER, busierHits) when it is worked out on its
    // own (this.custom): its variation's notes at the piece's own Complexity, and with another variation's pattern
    // chosen for it, that variation's
    this.busier = new Map();
    if (C.rules9(settings)) {
      for (const p of pp.DRUM_PIECES) {
        const pattern = this.full[p.key].pattern;
        const number = pattern === 'style' ? settings.variation : (pattern.startsWith('v') ? pp.number(pattern.slice(1)) : null);
        const mine = pv.busier(styleKey, number || 0).filter((entry) => p.voices.includes(entry[0]));
        if (mine.length && this.custom.has(p.key)) this.busier.set(p.key, mine);
      }
    }
  }

  _rng(name, bar) { return new PyRandom(C.pieceSeed(this.settings, name, bar.index)); }
  rngNamed(name, bar) { return this._rng(name, bar); }

  ghostLoudness(hits) {
    const snare = this.full.snare;
    const level = snare.ghost_level ?? pp.LEVEL_DEFAULT;
    if (level === pp.LEVEL_DEFAULT || snare.ghosts === 'none') return hits;
    const factor = 0.4 + 1.2 * level / 100.0;
    return hits.map((h) => ((h[1] === SNARE || h[1] === SNARE2) && (h[3] === GHOST || h[3] === ROW_GHOST) ? [h[0], h[1], Math.max(1, Math.min(127, pyRound(h[2] * factor))), h[3]] : h));
  }

  threeEightFoot(bar, hits) {
    if (!C.rules7(this.settings) || bar.meter[0] !== 3 || bar.meter[1] !== 8 || this.full.pedal.steps) return hits;
    let rows = this.custom.has('pedal') ? this.custom.get('pedal')[0] : this.pedal_row;
    const pedal = rows.find((r) => r[0] === PEDAL);
    if (!pedal) return hits;
    rows = [pedal];
    const asThreeFour = new C.Bar(bar.number, bar.start, bar.end, 2 * bar.steps, 4, bar.index, bar.phrase_position, bar.last_in_region, [3, 4]);
    const busy = this.full.pedal.busy;
    const rng = this._rng('pedal', bar);
    let mine = C.tableHits(asThreeFour, rows, this.settings, rng, pp.busyComplexity(this.settings.complexity, busy) / 100.0);
    if (busy !== pp.BUSY_DEFAULT) mine = C.pieceDensity(asThreeFour, mine, rows, busy, rng, this.settings.intensity);
    const kept = hits.filter((h) => !(h[1] === PEDAL && (h[3] === GROOVE || h[3] === ROW_GHOST)));
    return kept.concat(mine.filter((h) => isInt(h[0]) && Math.trunc(h[0]) % 2 === 0).map((h) => [Math.floor(Math.trunc(h[0]) / 2), PEDAL, h[2], h[3]]));
  }

  groove(bar, hits) {
    if (!this.active) return hits;
    for (const [pieceKey, [rows, otherPattern]] of this.custom) {
      const voices = this.custom_voices[pieceKey] || this.voices[pieceKey] || new Set();
      const dropped = otherPattern ? [GROOVE, ROW_GHOST, ROLL, BLAST] : [GROOVE, ROW_GHOST];
      hits = hits.filter((h) => !(voices.has(h[1]) && dropped.includes(h[3])));
      const busy = pieceKey in this.custom_busy ? this.custom_busy[pieceKey] : (pieceKey in this.full ? this.full[pieceKey].busy : pp.BUSY_DEFAULT);
      const complexity = pp.busyComplexity(this.settings.complexity, busy) / 100.0;
      const rng = this._rng(pieceKey, bar);
      let mine = C.tableHits(bar, rows, this.settings, rng, complexity);
      if (this.busier.has(pieceKey)) { // rules 9: what its groove adds as Complexity rises
        const added = C.busierHits(bar, this.busier.get(pieceKey), this.settings, complexity);
        if (added.length && C.linear(this.settings)) hits = C.linearGivesWay(hits, added);
        mine = mine.concat(added);
      }
      if (busy !== pp.BUSY_DEFAULT && C.newRules(this.settings)) mine = C.pieceDensity(bar, mine, rows, busy, rng, this.settings.intensity, pieceKey === 'kick', pieceKey === 'snare' && C.rules9(this.settings));
      hits = hits.concat(mine);
    }
    const snare = this.full.snare;
    if (snare.ghosts === 'none') hits = hits.filter((h) => h[3] !== GHOST && h[3] !== ROW_GHOST);
    else if (snare.ghosts === 'more') {
      const rng = this._rng('ghosts', bar);
      const lin = C.linear(this.settings);
      const taken = new Set(hits.filter((h) => h[1] === SNARE || h[1] === SNARE2 || lin).map((h) => h[0]));
      const chance = 0.3 + 0.4 * this.settings.complexity / 100.0;
      for (let step = 0; step < bar.steps; step++) {
        if ([1, 3].includes(bar.map[step] % 4) && !taken.has(step) && rng.random() < chance) hits.push([step, SNARE, C.velocity(36, C.newRules(this.settings) ? this.settings.intensity : 50, rng, 6), GHOST]);
      }
    }
    for (const pieceKey of ['kick', 'snare']) {
      if (this.full[pieceKey].time !== 'normal') hits = KitPieces.retime(bar, hits, this.voices[pieceKey], this.full[pieceKey].time, C.rules3(this.settings));
    }
    return hits;
  }

  static retime(bar, hits, voices, mode, r3 = false) {
    const steps = bar.steps;
    const moving = hits.filter((h) => voices.has(h[1]) && (h[3] === GROOVE || h[3] === BLAST) && isInt(h[0]));
    const kept = hits.filter((h) => !includesHit(moving, h));
    let moved = [];
    const half = Math.max(1, Math.floor(steps / 2));
    if (mode === 'half') {
      const first = bar.index % 2 === 0 ? 0 : half;
      moved = moving.filter((h) => first <= h[0] && h[0] < first + half).map((h) => [(h[0] - first) * 2, h[1], h[2], h[3]]);
    } else {
      for (const h of moving) {
        if (Math.trunc(h[0]) % 2 === 0) {
          moved.push([Math.floor(Math.trunc(h[0]) / 2), h[1], h[2], h[3]]);
          if (Math.floor(Math.trunc(h[0]) / 2) + half < steps) moved.push([Math.floor(Math.trunc(h[0]) / 2) + half, h[1], h[2], h[3]]);
        }
      }
      if (r3 && bar.pulses.some(([, length]) => length !== 4)) {
        const placed = new Map();
        for (let h of moved) {
          if (h[0] < steps) {
            const first = bar.pulseAt(h[0])[0];
            h = [h[0] - pyMod(h[0] - first, 2), h[1], h[2], h[3]];
            const key = `${h[0]}|${h[1]}`;
            if (!placed.has(key) || h[2] > placed.get(key)[2]) placed.set(key, h);
          }
        }
        moved = [...placed.values()];
      }
    }
    return kept.concat(moved.filter((h) => h[0] < steps));
  }

  finish(bar, hits, fillStart, fillBars, thinned = new Set()) {
    if (!this.active) {
      hits = this.kickUnderTheCrash(bar, hits);
      return this.for_steps ? hits.filter((h) => !OVERLAYS.includes(h[3])) : hits;
    }
    const full = this.full;
    if (!full.toms.in_fills) hits = hits.map((h) => (this.voices.toms.has(h[1]) && h[3] === FILL ? [h[0], SNARE, h[2], h[3]] : h));
    const crash = full.crash;
    if (crash.when !== 'start_and_fills') hits = this._crashWhen(bar, hits, crash.when, fillBars);
    for (const p of pp.DRUM_PIECES) {
      const settings = full[p.key], voices = this.voices[p.key];
      if (!settings.on) {
        hits = hits.filter((h) => !voices.has(h[1]) || (this.off_keeps && OUTSIDE_THE_GROOVE.includes(h[3])) || (p.key === 'pedal' && h[3] === CHOKE && full.hat.on));
        continue;
      }
      const steps = settings.steps;
      if (steps) {
        const rollSounds = new Set(hits.filter((h) => voices.has(h[1]) && h[3] === ROLL).map((h) => h[1]));
        // rules 9: the fill plays the kick itself, so kick steps set by hand give way to it, as the groove's do
        const keeps = this.stopped !== null ? this.fill_keeps.filter((k) => k !== KICK && k !== KICK2) : this.fill_keeps;
        hits = KitPieces.handMade(bar, hits, voices, steps, fillStart, thinned, rollSounds, keeps);
      }
      if (settings.level !== pp.LEVEL_DEFAULT) {
        const scaled = [];
        for (let h of hits) {
          if (voices.has(h[1]) && h[3] !== HAND && !(h[3] === CHOKE && C.rules7(this.settings))) {
            const v = pp.levelVelocity(h[2], settings.level);
            if (v === null) continue;
            h = [h[0], h[1], v, h[3]];
          }
          scaled.push(h);
        }
        hits = scaled;
      }
    }
    hits = this.kickUnderTheCrash(bar, hits);
    if (this.for_steps) return hits.filter((h) => !OVERLAYS.includes(h[3]));
    let rimDone = false;
    if (Object.keys(this.mix).length) { hits = this._kitMix(hits); rimDone = true; }
    if (crash.which !== 'crash1') hits = this._crashWhich(hits, crash.which);
    const hat = full.hat;
    const sound = full.ride.ride_sound;
    if (sound !== 'ride') {
      const target = pp.RIDE_SOUNDS.find((r) => r[0] === sound)[2];
      hits = hits.map((h) => (h[1] === RIDE ? [h[0], target, h[2], h[3]] : h));
    }
    if (full.ride.bell) hits = hits.map((h) => ((h[1] === RIDE || h[1] === RIDE2) && isInt(h[0]) && bar.beats.has(Math.trunc(h[0])) ? [h[0], RIDE_BELL, h[2], h[3]] : h));
    const offbeats = hat.open_offbeats || hat.pattern.split('+').includes('g:disco');
    if (hat.on && (this.openness !== 'closed' || offbeats)) {
      const [feet, lock, halfOpen] = this._hats7(bar, hits);
      hits = KitPieces.openHats(bar, hits, { ...hat, openness: this.openness, open_offbeats: offbeats, soften: hat.openness !== 'intensity' }, feet, lock, halfOpen);
    }
    if (this.rim && !rimDone) hits = hits.map((h) => (this._rimClick(h) ? [h[0], RIM, h[2], h[3]] : h));
    return hits;
  }

  kickUnderTheCrash(bar, hits) {
    if (!C.rules6(this.settings) || ['hand_percussion', 'shakers'].includes(this.style_key)) return hits;
    const crashed = [...new Set(hits.filter((h) => h[3] === ACCENT && (h[1] === CRASH || h[1] === CRASH2)).map((h) => h[0]))].sort((a, b) => a - b);
    if (!crashed.length) return hits;
    const rng = this._rng('crash kick', bar);
    const kick = this.full.kick;
    for (const step of crashed) {
      let loud = C.velocity(110, this.settings.intensity, rng);
      if (kick.on && kick.level !== pp.LEVEL_DEFAULT) {
        loud = pp.levelVelocity(loud, kick.level);
        if (loud === null) continue;
      }
      const there = hits.filter((h) => h[0] === step && (h[1] === KICK || h[1] === KICK2));
      if (!there.length) hits.push([step, KICK, loud, ACCENT]);
      else if (there.every((h) => h[3] !== HAND) && Math.max(...there.map((h) => h[2])) < loud) {
        let loudest = there[0];
        for (const h of there) if (h[2] > loudest[2]) loudest = h;
        hits = hits.map((h) => (h === loudest ? [h[0], h[1], loud, h[3]] : h));
      }
    }
    return hits;
  }

  _rimClick(h) {
    const level = this.full.snare.level;
    const scale = C.newRules(this.settings) ? Math.max(0.05, 0.5 + 0.75 * this.settings.intensity / 100.0) : 1.0;
    return h[1] === SNARE && [GROOVE, BLAST, HAND].includes(h[3]) && (h[3] === HAND ? h[2] / scale : h[2] / scale * pp.LEVEL_DEFAULT / Math.max(1, level)) >= GHOST_LOUDNESS;
  }

  _kitMix(hits) {
    const out = [];
    for (let h of hits) {
      const rim = this.rim && this._rimClick(h);
      let level = this.mix[pp.VOICE_PIECE[h[1]]];
      if (h[1] === OPEN_HAT && pp.OLD_OPEN_HAT in this.mix) level = this.mix[pp.OLD_OPEN_HAT];
      if (level !== undefined && h[3] !== CHOKE) {
        const v = pp.levelVelocity(h[2], level);
        if (v === null) continue;
        h = [h[0], h[1], v, h[3]];
      }
      out.push(rim ? [h[0], RIM, h[2], h[3]] : h);
    }
    return out;
  }

  static opennessOf(chosen, intensity) {
    if (chosen !== 'intensity') return chosen;
    return intensity >= pp.OPEN_FROM ? 'open' : (intensity >= pp.HALF_OPEN_FROM ? 'half' : 'closed');
  }

  _hats7(bar, hits) {
    if (!C.rules7(this.settings)) return [new Set(), null, null];
    this.half_open = new Set();
    const feet = this.wash ? footPlaces(this.twoFeet(hits)) : new Set();
    const swing = this.settings.swing, grid = C.swingGrid(this.settings);
    if (grid !== 4 || swing < C.TRIPLET_LOCK_FROM) return [feet, null, this.half_open];
    const lock = (items) => C.tripletLock(items, bar, swing, grid, (h) => h[1], (h) => h[3] === CHOKE);
    return [feet, lock, this.half_open];
  }

  twoFeet(hits) { return C.rules7(this.settings) && LIVE_DRUMMER_STYLES.includes(this.style_key) ? twoFeet(hits) : hits; }

  closingNotes(bar, hits) {
    const places = this.half_open; this.half_open = new Set();
    if (!places.size) return hits;
    const opens = new Set(hits.filter((h) => h[1] === OPEN_HAT).map((h) => r6(h[0])));
    const taken = new Set(hits.filter((h) => [HAT, PEDAL, OPEN_HAT].includes(h[1])).map((h) => r6(h[0])));
    const closed = [];
    for (const place of [...places].filter((p) => opens.has(p)).sort((a, b) => a - b)) {
      const after = place + (isInt(place) ? 1 : 0.5);
      if (!taken.has(r6(after)) && after < bar.steps && !closed.includes(r6(after))) closed.push(r6(after));
    }
    return hits.concat(closed.map((c) => [c, PEDAL, 1, CHOKE]));
  }

  static openHats(bar, hits, hat, underTheFoot = new Set(), lock = null, halfOpen = null) {
    const taken = new Set(hits.filter((h) => [HAT, PEDAL, OPEN_HAT].includes(h[1])).map((h) => h[0]));
    const alreadyOpen = new Set(hits.filter((h) => h[1] === OPEN_HAT).map((h) => h[0]));
    const changed = [];
    const halves = [];
    const hatPlaces = lock !== null ? new Set(hits.filter((h) => h[1] === HAT || h[1] === OPEN_HAT).map((h) => h[0])) : new Set();
    for (const h of hits) {
      if (h[1] !== HAT || ![GROOVE, ROLL, HAND].includes(h[3]) || (underTheFoot.size && underTheFoot.has(r6(h[0])))) { changed.push(h); continue; }
      let offbeat = isInt(h[0]) && Math.trunc(h[0]) < bar.steps && bar.map[Math.trunc(h[0])] % 4 === 2;
      if (lock !== null && !offbeat && isInt(h[0]) && Math.trunc(h[0]) >= 0 && Math.trunc(h[0]) < bar.steps) {
        const [first, length] = bar.pulseAt(Math.trunc(h[0]));
        offbeat = length === 4 && Math.trunc(h[0]) - first === 3 && !hatPlaces.has(first + 2);
      }
      if (hat.openness === 'open' || hat.openness === 'half' || (hat.open_offbeats && offbeat)) { if (alreadyOpen.has(h[0])) continue; }
      if (hat.openness === 'open' || (hat.open_offbeats && offbeat)) changed.push([h[0], OPEN_HAT, h[2], h[3]]);
      else if (hat.openness === 'half') {
        changed.push([h[0], OPEN_HAT, Math.max(1, Math.trunc(h[2] * ((hat.soften ?? true) ? 0.8 : 1.0))), h[3]]);
        if (halfOpen !== null) { halves.push(changed.length - 1); continue; }
        const after = h[0] + (isInt(h[0]) ? 1 : 0.5);
        if (!taken.has(after) && after < bar.steps) changed.push([after, PEDAL, 1, CHOKE]);
      } else changed.push(h);
    }
    if (halves.length) for (const p of heardPlaces(changed, halves, lock)) halfOpen.add(p);
    return changed;
  }

  openedInView(bar, hits) {
    const hat = this.full.hat;
    const offbeats = hat.open_offbeats || hat.pattern.split('+').includes('g:disco');
    if (!(hat.on && (this.openness !== 'closed' || offbeats))) return new Set();
    const found = new Set(hits.filter((h) => h[1] === HAT && [GROOVE, ROLL, HAND].includes(h[3]) && (this.openness === 'open' || this.openness === 'half' || (offbeats && isInt(h[0]) && Math.trunc(h[0]) < bar.steps && bar.map[Math.trunc(h[0])] % 4 === 2))).map((h) => r6(h[0])));
    if (this.wash) for (const p of footPlaces(this.twoFeet(hits))) found.delete(p);
    return found;
  }

  soundAsHeard(bar, hits) {
    const opened = this.openedInView(bar, hits);
    if (!opened.size) return (h) => h[1];
    const heardOpen = new Set([...opened, ...hits.filter((h) => h[1] === OPEN_HAT).map((h) => r6(h[0]))]);
    return (h) => {
      if (h[1] !== HAT && h[1] !== OPEN_HAT) return h[1];
      if (isInt(h[0]) && Math.trunc(h[0]) >= 0 && Math.trunc(h[0]) < bar.steps) {
        const [first, length] = bar.pulseAt(Math.trunc(h[0]));
        if (length === 4 && Math.trunc(h[0]) - first === 3 && heardOpen.has(r6(first + 2))) return OPEN_HAT;
      }
      return h[1] === OPEN_HAT || opened.has(r6(h[0])) ? OPEN_HAT : HAT;
    };
  }

  _crashWhen(bar, hits, when, fillBars) {
    const cymbals = [CRASH, CRASH2];
    const others = hits.filter((h) => !(h[3] === ACCENT && cymbals.includes(h[1])));
    if (when === 'never') return others.filter((h) => !(h[3] === ACCENT && (h[1] === FORGE_IMPACT || h[1] === FORGE_RISER)));
    if (when === 'accents' && !this.follow) return hits;
    let steps = [];
    const afterFill = bar.index > 0 && fillBars.includes(bar.number - 1);
    if (afterFill && (when === 'fills' || when === 'sections' || C.rules5(this.settings))) steps.push(0);
    if (when === 'sections') steps = steps.concat(this.section_starts.filter((t) => bar.start <= t && t < bar.end && pyMod(t - bar.start, STEP) === 0).map((t) => Math.floor((t - bar.start) / STEP)));
    else if (when.startsWith('every_')) {
      if (bar.index % Number(when.split('_')[1]) === 0) steps.push(bar.index === 0 && bar.crash_step !== null ? bar.crash_step : 0);
    } else if (when === 'accents') steps = steps.concat(this.accent_ticks.filter((t) => bar.start <= t && t < bar.end).map((t) => pyRound((t - bar.start) / STEP)));
    const rng = this._rng('crash', bar);
    for (const step of [...new Set(steps.filter((st) => st >= 0 && st < bar.steps))].sort((a, b) => a - b)) others.push([step, CRASH, C.velocity(106, this.settings.intensity, rng), ACCENT]);
    return others;
  }

  _crashWhich(hits, which) {
    const entry = pp.WHICH.find((w) => w[0] === which);
    const notes = entry ? entry[1] : [CRASH];
    const out = [];
    for (const h of hits) {
      // (FILL: rules 9, the crash a fill's free hand plays; no older fill had one)
      if ((h[1] === CRASH || h[1] === CRASH2) && [GROOVE, ACCENT, HAND, FILL].includes(h[3])) { out.push([h[0], notes[this.crash_turn % notes.length], h[2], h[3]]); this.crash_turn++; }
      else out.push(h);
    }
    return out;
  }

  static handMade(bar, hits, voices, steps, fillStart, thinned = new Set(), rollSounds = null, fillKeeps = null) {
    const keepOrigins = [FILL, ROLL, CHOKE, ...OVERLAYS];
    const kept = hits.filter((h) => !voices.has(h[1]) || keepOrigins.includes(h[3]));
    const rolls = hits.filter((h) => voices.has(h[1]) && h[3] === ROLL).map((h) => h[0]);
    const rolled = rolls.length ? [Math.min(...rolls), Math.min(...rolls) + 2] : [0, 0];
    if (rollSounds === null) rollSounds = voices;
    const keeps = fillKeeps === null ? FILL_KEEPS : fillKeeps;
    const pattern = steps.bars[pyMod(bar.pattern_index, steps.bars.length)];
    for (const [step, velocity, sound] of pattern) {
      if ((fillStart === null || step < fillStart || keeps.includes(sound)) && !thinned.has(`${step}|${sound}`) && !(rolled[0] <= step && step < rolled[1] && rollSounds.has(sound))) kept.push([step, sound, velocity, HAND]);
    }
    return kept;
  }
}

// ---- the drummer's hands and feet ---------------------------------------------
export function oneHatAStep(hits) {
  const opens = new Map();
  for (const h of hits) if (h[1] === OPEN_HAT) opens.set(h[0], h[3] === HAND);
  const closedByHand = new Set(hits.filter((h) => h[1] === HAT && h[3] === HAND).map((h) => h[0]));
  const kept = [];
  for (const h of hits) {
    if (h[1] === HAT && opens.has(h[0]) && h[3] !== HAND) continue;
    if (h[1] === OPEN_HAT && h[3] !== HAND && closedByHand.has(h[0])) continue;
    kept.push(h);
  }
  return kept;
}
export function hatWash(table) {
  const row = table.find((r) => r[0] === OPEN_HAT);
  return !!row && [0, 4, 8, 12].every((place) => row[1][place] > 0);
}
export function footPlaces(hits) { return new Set(hits.filter((h) => h[1] === PEDAL && h[3] !== CHOKE).map((h) => r6(h[0]))); }
export function heardPlaces(hits, halves, lock) {
  if (lock === null) return new Set(halves.map((k) => r6(hits[k][0])));
  const hs = new Set(halves);
  const tagged = [];
  hits.forEach((h, k) => { if ([HAT, PEDAL, OPEN_HAT].includes(h[1])) tagged.push([h[0], h[1], h[2], h[3], k]); });
  return new Set(lock(tagged).filter((it) => hs.has(it[4])).map((it) => r6(it[0])));
}
export function beatCounts(bar, steps) {
  const starts = bar.pulses.map((p) => p[0]);
  if (steps.every((s) => starts.includes(s))) return steps.map((s) => starts.indexOf(s) + 1);
  const unit = Math.max(1, Math.floor(16 / bar.meter[1]));
  if (steps.every((s) => s % unit === 0)) return steps.map((s) => Math.floor(s / unit) + 1);
  return steps.map((s) => s + 1);
}
export function noClosingNoteAlone(hits) {
  const opens = new Set(hits.filter((h) => h[1] === OPEN_HAT).map((h) => r6(h[0])));
  return hits.filter((h) => !(h[3] === CHOKE && !opens.has(r6(h[0] - 1)) && !opens.has(r6(h[0] - 0.5))));
}
export function theFootWaits(hits, opened = new Set(), wash = false) {
  const place = (h) => r6(h[0]);
  if (wash) {
    const atTheFoot = footPlaces(hits);
    hits = hits.map((h) => (h[1] === OPEN_HAT && h[3] !== HAND && atTheFoot.has(place(h)) ? [h[0], HAT, h[2], h[3]] : h));
  }
  const opens = new Set([...hits.filter((h) => h[1] === OPEN_HAT).map(place), ...opened]);
  const feet = new Set(hits.filter((h) => h[1] === PEDAL && h[3] === HAND).map(place));
  const gone = new Set(hits.filter((h) => h[1] === OPEN_HAT && h[3] !== HAND && feet.has(place(h))).map(place));
  const stillOpen = new Set(hits.filter((h) => h[1] === OPEN_HAT && !(h[3] !== HAND && feet.has(place(h)))).map(place));
  const closesOneGone = (at) => { const before = [r6(at - 1), r6(at - 0.5)]; return before.some((b) => gone.has(b)) && !before.some((b) => stillOpen.has(b)); };
  const kept = [];
  for (const h of hits) {
    const at = place(h);
    if (h[1] === PEDAL && h[3] !== HAND && h[3] !== CHOKE && opens.has(at)) continue;
    if ((h[1] === OPEN_HAT || (h[1] === HAT && opened.has(at))) && h[3] !== HAND && feet.has(at)) continue;
    if (h[1] === PEDAL && h[3] === CHOKE && closesOneGone(at)) continue;
    kept.push(h);
  }
  return kept;
}
export function noGhostUnderAStroke(hits) {
  const struck = new Set(hits.filter((h) => [SNARE, SNARE2, RIM].includes(h[1]) && h[3] !== GHOST && h[3] !== ROW_GHOST).map((h) => h[0]));
  return hits.filter((h) => !((h[3] === GHOST || h[3] === ROW_GHOST) && [SNARE, SNARE2, RIM].includes(h[1]) && struck.has(h[0])));
}
export function handsOnTheFill(hits) {
  const first = fillFrom(hits);
  if (first === null) return hits;
  return hits.filter((h) => !(h[0] >= first && TIMEKEEPING.includes(h[1]) && h[3] !== FILL));
}
export function fillFrom(hits) {
  const starts = hits.filter((h) => h[3] === FILL && !TIMEKEEPING.includes(h[1])).map((h) => h[0]);
  return starts.length ? Math.min(...starts) : null;
}
export function twoHands(hits, r3 = false, r7 = false) {
  const byTime = new Map();
  for (const h of hits) { const k = r6(h[0]); if (!byTime.has(k)) byTime.set(k, []); byTime.get(k).push(h); }
  const kept = [];
  for (let together of byTime.values()) {
    if (r3) {
      const loudest = new Map(), yours = new Set();
      for (const h of together) {
        if (h[3] === HAND) yours.add(h[1]);
        if (!loudest.has(h[1]) || h[2] > loudest.get(h[1])[2]) loudest.set(h[1], h);
      }
      together = together.filter((h) => loudest.get(h[1]) === h).map((h) => (!yours.has(h[1]) || h[3] === HAND ? h : [h[0], h[1], h[2], HAND]));
    }
    const hands = together.filter((h) => h[1] in HAND_RANK && !(r7 && SECOND_PLAYER.has(h[1])));
    if (hands.length < 2 && !hands.some((h) => CRASHES.includes(h[1]))) { kept.push(...together); continue; }
    const dropped = new Set();
    const crashes = hands.filter((h) => CRASHES.includes(h[1]));
    if (crashes.length) {
      const yours = crashes.every((h) => h[3] === HAND);
      for (const h of hands) if (TIMEKEEPING.includes(h[1]) && !(h[3] === HAND && yours)) dropped.add(h);
    }
    const left = hands.filter((h) => !dropped.has(h));
    left.sort((a, b) => ((a[3] !== HAND) - (b[3] !== HAND)) || (HAND_RANK[a[1]] - HAND_RANK[b[1]]) || (b[2] - a[2]));
    const room = Math.max(2, left.filter((h) => h[3] === HAND).length);
    for (const h of left.slice(room)) if (h[3] !== HAND) dropped.add(h);
    kept.push(...together.filter((h) => !dropped.has(h)));
  }
  return kept;
}
export function twoFeet(hits) {
  const byTime = new Map();
  for (const h of hits) if (FEET.includes(h[1])) { const k = r6(h[0]); if (!byTime.has(k)) byTime.set(k, []); byTime.get(k).push(h); }
  const gone = new Set();
  for (const together of byTime.values()) {
    if (new Set(together.map((h) => h[1])).size < 3) continue;
    const pedal = together.filter((h) => h[1] === PEDAL);
    const styleKicks = together.filter((h) => h[1] !== PEDAL && h[3] !== HAND);
    if (styleKicks.length && pedal.some((h) => h[3] === HAND)) for (const h of styleKicks) gone.add(h);
    else for (const h of pedal) gone.add(h);
  }
  return gone.size ? hits.filter((h) => !gone.has(h)) : hits;
}
export function ridingTheCrash(bar, hits) {
  // (a fill's own cymbals, rules 9, are not the groove keeping time; no older fill had a cymbal in it)
  const crashes = hits.filter((h) => CRASHES.includes(h[1]) && h[3] !== ACCENT && h[3] !== FILL).length;
  if (crashes < bar.pulses.length) return hits;
  return hits.filter((h) => !(TIMEKEEPING.includes(h[1]) && h[3] !== HAND));
}
export function eighthsWhenFast(bar, hits, styleKey) {
  for (const [key, voices] of Object.entries(SIXTEENTH_VOICES)) {
    if (!pp.tooFastForSixteenths(key, styleKey, bar.tempo)) continue;
    const places = hits.filter((h) => voices.includes(h[1]) && h[3] !== CHOKE).map((h) => h[0]);
    const inARun = (step) => {
      const whole = Math.trunc(step);
      const between = step !== whole || !(whole >= 0 && whole < bar.steps) || bar.map[whole] % 2 === 1;
      return between && places.filter((other) => Math.abs(other - step) < 1.01).length > 1;
    };
    hits = hits.filter((h) => !(voices.includes(h[1]) && h[3] !== HAND && h[3] !== CHOKE && inARun(h[0])));
  }
  return hits;
}

// Sorted, no two notes of the same pitch starting together.
export function tidy(notes) {
  const seen = new Map();
  for (const n of notes) { const key = `${n.tick}|${n.pitch}`; if (!seen.has(key) || n.velocity > seen.get(key).velocity) seen.set(key, n); }
  return [...seen.values()].sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
}

// ---- the drummer's performance --------------------------------------------------
export function performDrums(settingsIn, bars, chordSpans, hitsIn, follow, rngFor, sectionStarts = [], forSteps = false, nextIntensity = null, kitLevels = null) {
  let settings = settingsIn;
  const styleKey = settings.style;
  const fillsAmount = settings.fills / 100.0;
  const fillSize = (settings.fill_complexity ?? 50) / 100.0;
  const feel = new PyRandom(C.seed(settings, 'feel'));
  const hatAccents = feel.choice(C.HAT_ACCENTS);
  const pickups = feel.choice([0.0, 0.1, 0.2]) * Math.min(1.0, settings.complexity / 50.0);
  const swing = forSteps ? 0 : settings.swing;
  const grid = C.swingGrid(settings);
  const table = pp.styleTable(styleKey, settings.variation, C.DRUM_STYLES);
  const kit = new KitPieces(settings, styleKey, table, hitsIn, follow, sectionStarts, forSteps, kitLevels);
  const rulesNow = C.newRules(settings);
  const chosenIntensity = settings.intensity;
  let buildsAtAll = rulesNow && C.HAT_BUILD_STYLES.includes(styleKey) && chosenIntensity < 100 && !forSteps;
  buildsAtAll = buildsAtAll && pp.pieceSettings(settings, 'hat').on;
  const buildsUp = buildsAtAll && nextIntensity !== null && nextIntensity !== undefined && nextIntensity - chosenIntensity >= C.BUILD_RISE;
  if (rulesNow) settings = { ...settings, intensity: C.drumIntensity(settings.intensity) };
  kit.settings = settings;
  const r3 = C.rules3(settings), r8 = C.rules8(settings), r9 = C.rules9(settings);
  const regionStart = bars.length ? bars[0].start : 0;
  const secondPlayer = C.rules7(settings) && LIVE_DRUMMER_STYLES.includes(styleKey) ? SECOND_PLAYER : new Set();
  let changing = r3 ? changesOnly(chordSpans) : chordSpans;
  if (C.rules4(settings)) changing = changesOnly(changesOnTheGrid(chordSpans, bars));
  const notes = [];
  const fillBars = [];
  const followed = follow ? C.followed(hitsIn, bars, settings) : [];
  const matched = new Set();
  for (const bar of bars) {
    const rng = rngFor(bar.index);
    let hits = kit.threeEightFoot(bar, kit.groove(bar, C.drumBar(bar, styleKey, table, settings, rng)));
    if (rulesNow && LIVE_DRUMMER_STYLES.includes(styleKey)) {
      const own = (key) => kit.full[key].pattern === 'style' && !kit.full[key].steps;
      hits = C.performanceTouches(bar, hits, own('hat') ? hatAccents : C.HAT_ACCENTS[0], own('kick') && kit.full.kick.busy >= pp.BUSY_DEFAULT ? pickups : 0.0, kit.rngNamed('touches', bar), settings.intensity, C.linear(settings));
    }
    let fillStart = null;
    let stopped = null; // rules 9: where a fill that plays the kick itself starts (null: it does not)
    let thinned = new Set();
    const chance = C.fillChance(bar, fillsAmount);
    if (chance > 0 && rng.random() < chance) {
      const start = C.fillStart(bar, fillSize, rng, r3);
      let filled = hits.filter((h) => h[0] < start || FILL_KEEPS.includes(h[1]) || secondPlayer.has(h[1]));
      const keptThrough = filled.filter((h) => !(h[0] >= start && [HAT, OPEN_HAT, SHAKER, FORGE_SHAKER].includes(h[1]) && rng.random() < 0.5 && !secondPlayer.has(h[1])));
      thinned = new Set(filled.filter((h) => !includesHit(keptThrough, h)).map((h) => `${h[0]}|${h[1]}`));
      filled = keptThrough;
      const played = r3 ? C.playedBar(bar) : bar;
      let fillHits;
      if (r9) {
        // rules 9: the fills as drummers build them (drumFill9). A fill that plays the kick itself (a stop break, the
        // hands and the feet in turn, flams with the kick after them) takes the groove's own kick out from where it
        // starts; the others are played over it, as before.
        const endsSection = bar.last_in_region || (sectionStarts || []).some((tick) => bar.start < tick && tick <= bar.end && tick > regionStart);
        let ownFeet;
        [fillHits, ownFeet] = C.drumFill9(played, styleKey, settings, rng, start, endsSection, kit.fill_cymbal[0], kit.fill_cymbal[1]);
        if (ownFeet) { filled = filled.filter((h) => h[0] < start || (h[1] !== KICK && h[1] !== KICK2)); stopped = start; }
      } else fillHits = (r8 ? C.drumFill8 : C.drumFill)(played, styleKey, settings, rng, start);
      filled = filled.concat(fillHits.map(([step, note, velocity]) => [step, note, velocity, FILL]));
      if (!r3 || fillHits.length) fillBars.push(bar.number);
      if (!forSteps) { hits = filled; fillStart = start; }
    }
    const fromEnd = bars.length - 1 - bar.index;
    if (buildsUp && fromEnd < C.BUILD_BARS) {
      const length = Math.min(C.BUILD_BARS, bars.length);
      const which = length - 1 - fromEnd;
      hits = hits.filter((h) => ![HAT, OPEN_HAT, PEDAL].includes(h[1]));
      if (r3) hits = hits.filter((h) => !(RIDES.includes(h[1]) && h[3] !== HAND));
      thinned = new Set(thinned);
      for (let st = 0; st < bar.steps; st++) for (const sound of [HAT, OPEN_HAT, PEDAL]) thinned.add(`${st}|${sound}`);
      const places = [];
      for (let st = 0; st < (r3 ? C.playedSteps(bar) : bar.steps); st += 2) places.push(st);
      const built = C.buildHits(places.map((step, k) => [step, (which + (k + 1) / places.length) / length, 2]), settings.intensity, kit.rngNamed('region build', bar));
      const first = LIVE_DRUMMER_STYLES.includes(styleKey) ? fillFrom(hits) : null;
      hits = hits.concat(built.filter((h) => first === null || h[0] < first));
    }
    if (!['hand_percussion', 'shakers', 'jazz'].includes(styleKey) || C.rules5(settings)) {
      if (bar.crash_step !== null) hits.push([bar.crash_step, CRASH, C.velocity(105, settings.intensity, rng), ACCENT]);
      else if (bar.index > 0 && fillBars.includes(bar.number - 1)) {
        let crash = rng.random() < 0.7 ? CRASH : CRASH2;
        if (r3) crash = CRASH;
        hits.push([0, crash, C.velocity(108, settings.intensity, rng), ACCENT]);
        if (styleKey === 'dubstep' && fillsAmount > 0.5) hits.push([0, FORGE_IMPACT, C.velocity(100, settings.intensity, rng), ACCENT]);
      }
    }
    if (styleKey === 'dubstep' && bar.last_in_region && fillsAmount > 0.6 && bar.steps >= 16) hits.push([0, FORGE_RISER, C.velocity(90, settings.intensity, rng), ACCENT]);
    if (settings.follow === 'chords') {
      for (const [start] of spansFrom(changing, bar.start, bar.end)) {
        if (bar.start <= start && start < bar.end && pyMod(start - bar.start, STEP) === 0) {
          const step = Math.floor((start - bar.start) / STEP);
          if (!hits.some((h) => h[0] === step && (h[1] === KICK || h[1] === KICK2))) hits.push([step, KICK, C.velocity(105, settings.intensity, rng), CHORD_KICK]);
        }
      }
    }
    const silent = C.rules7(settings) && !hitsIn.some((h) => bar.start <= h.tick && h.tick < bar.end);
    if (follow && !silent) {
      const amount = settings.follow_amount / 100.0;
      const inBar = followed.filter((h) => bar.start <= h.tick && h.tick < bar.end);
      const kicks = hits.filter((h) => h[1] === KICK || h[1] === KICK2);
      let others = hits.filter((h) => h[1] !== KICK && h[1] !== KICK2);
      let keptKicks = [];
      for (const kick of kicks) {
        const tick = bar.start + kick[0] * STEP;
        const near = inBar.some((h) => Math.abs(h.tick - tick) <= Math.floor(STEP / 2));
        // rules 9: a fill's own kicks are part of its figure (the feet of the hands and the feet in turn, the kick
        // after a flam, a stop break's kick) and stay whatever the Follow amount. Until Windows 0.9.13 they were
        // thinned out with the groove's, so at Follow amount 100 such a fill lost its feet.
        if (near || (r9 && kick[3] === FILL) || rng.random() >= amount) keptKicks.push(kick);
      }
      const placed = [];
      for (const accent of inBar) {
        if (rng.random() < amount) {
          let step = (accent.tick - bar.start) / STEP;
          if (Math.abs(step - pyRound(step)) * STEP <= 30) step = pyRound(step);
          keptKicks = keptKicks.filter((k) => Math.abs(k[0] - step) > 0.5);
          placed.push([step, KICK, C.velocity(80 + 40 * accent.weight, settings.intensity, rng), FOLLOWED]);
          matched.add(accent.tick);
        }
      }
      others = others.filter((h) => !(fillBars.includes(bar.number) && [SNARE, TOM_HIGH, TOM_MID, TOM_LOW, TOM_FLOOR].includes(h[1]) && inBar.some((a) => Math.abs(bar.start + h[0] * STEP - a.tick) < Math.floor(STEP / 2))));
      hits = others.concat(keptKicks, placed);
    }
    kit.stopped = forSteps ? null : stopped;
    hits = kit.finish(bar, hits, fillStart, fillBars, forSteps ? new Set() : thinned);
    if (LIVE_DRUMMER_STYLES.includes(styleKey)) hits = handsOnTheFill(hits);
    hits = kit.ghostLoudness(hits);
    if (rulesNow) {
      hits = eighthsWhenFast(bar, hits, styleKey);
      if (LIVE_DRUMMER_STYLES.includes(styleKey) && !forSteps) hits = ridingTheCrash(bar, hits);
    }
    const sound = forSteps && C.rules7(settings) ? kit.soundAsHeard(bar, hits) : (h) => h[1];
    hits = C.tripletLock(hits, bar, settings.swing, grid, sound, (h) => h[3] === CHOKE);
    if (grid === 4 && settings.swing >= C.TRIPLET_LOCK_FROM) { // a fill's doubled 32nds have no place in triplets
      // (rules 8: a flam's grace note is no doubled note: it stays with its stroke)
      const kept = r8 ? C.graces(hits) : new Map();
      hits = hits.filter((h) => !(h[3] === FILL && !isInt(h[0])) || kept.has(`${h[0]}|${h[1]}`));
    }
    if (r3) hits = noGhostUnderAStroke(oneHatAStep(hits));
    if (LIVE_DRUMMER_STYLES.includes(styleKey)) hits = twoHands(hits, r3, C.rules7(settings));
    if (C.rules7(settings)) {
      hits = kit.twoFeet(hits);
      hits = noClosingNoteAlone(theFootWaits(hits, forSteps ? kit.openedInView(bar, hits) : new Set(), kit.wash));
      hits = kit.twoFeet(kit.closingNotes(bar, hits));
    }
    const graceNotes = r8 && LIVE_DRUMMER_STYLES.includes(styleKey) ? C.graces(hits) : new Map();
    for (const [step, note, velocity, origin] of hits) {
      let tick = C.swingTick(bar, step, swing, grid);
      // rules 8: a flam's grace note is as long before its stroke wherever the swing puts the stroke (notes between
      // the sixteenths are not swung, so it was left far before a stroke that swung late)
      const stroke = graceNotes.get(`${step}|${note}`);
      if (stroke !== undefined) tick = Math.max(bar.start, C.swingTick(bar, stroke, swing, grid) - pyRound((stroke - step) * STEP));
      if (tick >= bar.end) continue;
      let length = [CRASH, CRASH2, RIDE, CHINA, OPEN_HAT, FORGE_IMPACT, FORGE_RISER].includes(note) ? 480 : STEP;
      if (origin === CHOKE) length = 30;
      notes.push({ tick, length, pitch: note, velocity });
    }
  }
  return [tidy(notes), fillBars, followed.length, matched.size];
}

export { KitPieces, SECOND_PLAYER, TIMEKEEPING, CRASHES };
