// The Kit pieces list's lines (Windows' player_pieces.py, describe_piece, and players.py, pedal_heard): what each
// piece of a rhythm player is doing, in the words the Windows version uses. The plain words (where a row plays, a
// sound's name, what stands in for a sound the kit lacks) are in pieces.js; this file holds what needs the players
// themselves: the Hi-hat pedal's line is worked out by playing eight bars of the groove.

import * as C from './core.js';
import * as pp from './pieces.js';
import { perform, cleanSettings } from './perform.js';
import { KitPieces, beatCounts } from './drums.js';
import * as S from '../song.js';

const { PEDAL, CRASH, CRASH2, RIDE_BELL } = C;

// A plain timeline in one meter: 120 beats a minute, C major (Windows' Timeline() with one time signature).
const plainTimelines = new Map();
function plainTimeline(meter) {
  const key = `${meter[0]}/${meter[1]}`;
  if (!plainTimelines.has(key)) plainTimelines.set(key, C.timelineOf(S.newSong({ tempo: 120, beatsPerBar: meter[0], beatUnit: meter[1] })));
  return plainTimelines.get(key);
}

// For the Hi-hat pedal's Kit pieces line: what its foot is heard playing, worked out from eight bars of the region's
// groove with no fills in the region's meter (meter: its first bar's [numerator, denominator]; null: four four).
// { beats: the beats of the bar its foot plays when it has nothing to wait for, counted as the line counts them
// ([] where it rests), waits: rules 7, whether it waits for an open hi-hat on every one of them ('every'), on some
// ('some') or on none (null), against the same with the hi-hat off, where the foot never waits, hat: 'half-open'
// where How open the hi-hat is half open, else 'open' }.
const heardCache = new Map();
export function pedalHeard(settingsIn, meter = null) {
  const settings = cleanSettings(settingsIn);
  const signature = meter && !(meter[0] === 4 && meter[1] === 4) ? [Math.trunc(meter[0]), Math.trunc(meter[1])] : [4, 4];
  const cacheKey = JSON.stringify([settings, signature]);
  const cached = heardCache.get(cacheKey);
  if (cached) return cached;
  const timeline = plainTimeline(signature);
  const length = 8 * timeline.ticksPerBar(1);
  const groove = { ...settings, fills: 0, follow: 'none' };
  const feet = (chosen) => perform(chosen, 0, length, timeline, [], null, []).notes.filter((n) => n.pitch === PEDAL && n.velocity > 1).map((n) => n.tick);
  const heard = feet(groove);
  let planned = heard, waits = null;
  if (C.rules7(settings)) {
    const pieces = structuredClone(groove.pieces || {});
    pieces.hat = { ...(pieces.hat || {}), on: false };
    planned = feet({ ...groove, pieces });
    if (planned.length && heard.length < planned.length) waits = heard.length ? 'some' : 'every';
  }
  const first = C.bars(timeline, 0, length)[0];
  const steps = [...new Set(planned.filter((t) => first.start <= t && t < first.end).map((t) => Math.floor((t - first.start) / C.STEP)))].sort((a, b) => a - b);
  const hat = pp.pieceSettings(settings, 'hat');
  const word = KitPieces.opennessOf(hat.openness, settings.intensity) === 'half' ? 'half-open' : 'open';
  const found = { beats: beatCounts(first, steps), waits, hat: word };
  if (heardCache.size > 400) heardCache.clear();
  heardCache.set(cacheKey, found);
  return found;
}

// The line in the Kit pieces list: 'Crash cymbals: on, where the region starts and after fills, crash'.
// kitNotes: the notes the kit has (null: every drum note), so a piece or sound the kit lacks is said.
// meter: [numerator, denominator] of the region's first bar, where the Hi-hat pedal's line is worked out (null:
// four four).
export function describePiece(settings, pieceKey, hasGroove = true, kitProgram = null, kitNotes = null, meter = null) {
  const piece = pp.PIECE_BY_KEY[pieceKey];
  const full = pp.pieceSettings(settings, pieceKey);
  const words = [];
  let state = null;
  const inKit = pp.kitVoices(piece, kitNotes).length > 0;
  if (piece.kind !== 'part') {
    state = pp.turnState(settings, pieceKey, hasGroove);
    words.push(state);
    // Toms that are off still play in the fills, whatever turned them off (Windows 0.9.13)
    if (piece.kind === 'toms' && state === 'off' && full.in_fills && inKit) words.push('in fills only');
    if (state === 'off' && pp.OFF_FOR[pieceKey] && full.off_for) {
      // the other took its turn; where that one has given its own turn on (the hi-hat that took the crash's turn is
      // off for the toms), the line names the piece that keeps time now
      let keeper = full.off_for;
      for (let k = 0; k < Object.keys(pp.OFF_FOR).length; k++) {
        const stored = (settings.pieces || {})[keeper] || {};
        if (stored.on === false && (pp.OFF_FOR[keeper] || []).includes(stored.off_for)) keeper = stored.off_for; else break;
      }
      words.push(pp.KEEPS_TIME_WORDS[keeper] || `the ${pp.TURN_NAMES[keeper]} keeps time`);
    }
    if (!inKit) words.push('not in this kit');
  }
  // a piece's pattern is said only while it plays; a piece that is off says why, not what it would play
  const off = piece.kind !== 'part' && state === 'off';
  if (full.pattern.startsWith(pp.HAT_RHYTHM) && pieceKey === 'ride') { if (!off) words.push("the hi-hat's rhythm"); }
  else if (full.pattern !== 'style') { if (!off) words.push('pattern changed'); }
  else if (!['part', 'crash'].includes(piece.kind) && !hasGroove && !full.steps && inKit) {
    if (pieceKey === 'pedal' && state === 'on') words.push('the foot on two and four'); // by itself (PEDAL_STYLES)
  }
  if (pieceKey === 'pedal' && !off && !full.steps && inKit) {
    // what the foot is heard playing in the region's meter: the beats it really plays, that it rests where it has
    // no place, and, from rules 7, that it waits for an open hi-hat
    const heard = pedalHeard(settings, meter);
    const byItself = words.includes('the foot on two and four');
    for (let i = words.length - 1; i >= 0; i--) if (words[i] === 'the foot on two and four') words.splice(i, 1);
    if (!heard.beats.length) words.push(`the foot rests in ${(meter || [4, 4])[0]}/${(meter || [4, 4])[1]}`);
    else if (heard.waits === 'every') words.push(`the foot waits for the ${heard.hat} hi-hat`);
    else {
      if (byItself) words.push(`the foot on ${pp.beatsWords(heard.beats)}`);
      if (heard.waits === 'some') {
        const where = heard.hat === 'half-open' ? 'half open' : 'open';
        words.push(byItself ? `waiting where the hi-hat is ${where}` : `the foot waits where the hi-hat is ${where}`);
      }
    }
  }
  if (piece.kind === 'crash') {
    let when = pp.choiceWords('when', full.when);
    if (full.when === 'accents' && settings.follow !== 'track') when += ' (nothing is followed, so where the style plays them)';
    words.push(when);
    const cymbals = (pp.WHICH.find(([key]) => key === full.which) || [null, [CRASH]])[1];
    words.push(pp.whichWords(full.which, kitProgram) + pp.missingWords(cymbals, kitNotes, kitProgram));
    if (full.which === 'crash1' && (settings.rules ?? 1) < 3 && pp.CRASH_AFTER_FILLS.includes(settings.style) && full.when === 'start_and_fills') {
      // a region from before Windows 0.9.7 plays as it did: 3 crashes after a fill in 10 on the second crash
      words[words.length - 1] += ` (after a fill now and then the ${pp.noteName(CRASH2, kitProgram)})`;
    }
  }
  for (const key of pp.EXTRAS[piece.kind] || []) {
    if (['when', 'which', 'ghost_level', ...pp.TURN_KEYS].includes(key) || full[key] === pp.DRUM_DEFAULTS[key]) continue;
    if (key === 'ride_sound') {
      let text = `played on ${pp.choiceWords(key, full[key])}`;
      const sound = pp.RIDE_SOUNDS.find(([k]) => k === full[key]);
      if (sound) text += pp.missingWords(sound[2], kitNotes, kitProgram);
      words.push(text);
    } else if (pp.CHOICES[key]) words.push(pp.choiceWords(key, full[key]));
    else {
      let text = { open_offbeats: 'open on the offbeats', in_fills: 'not in fills', bell: 'the bell on the beats' }[key];
      if (key === 'bell') text += pp.missingWords(RIDE_BELL, kitNotes, kitProgram);
      words.push(text);
    }
  }
  if (piece.kind === 'part') {
    if (!full.chords) words.push("the key's own chord, not the chord track");
    if (full.octave) words.push(`${Math.abs(full.octave)} octave${Math.abs(full.octave) === 1 ? '' : 's'} ${full.octave > 0 ? 'up' : 'down'}`);
    if (full.length !== 'normal') words.push(pp.choiceWords('length', full.length));
    if (full.root_only) words.push('the root only');
    if (full.passing) words.push('passing notes');
  }
  const busy = full.busy ?? pp.BUSY_DEFAULT;
  if (busy !== pp.BUSY_DEFAULT) words.push(`complexity ${busy} (${busy > pp.BUSY_DEFAULT ? 'busier' : 'simpler'})`);
  const ghostLevel = full.ghost_level ?? pp.LEVEL_DEFAULT;
  if (ghostLevel !== pp.LEVEL_DEFAULT && full.ghosts !== 'none') words.push(`ghost notes at ${ghostLevel} percent`);
  if (full.level !== pp.LEVEL_DEFAULT) words.push(`loudness ${full.level} percent`);
  if (full.steps) { const count = full.steps.bars.length; words.push(`hand-made, ${count} bar${count === 1 ? '' : 's'}`); }
  return `${piece.kind !== 'part' ? piece.name : 'The part'}: ${words.join(', ') || 'as the style plays it'}`;
}
