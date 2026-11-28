// The drummer's cymbals taking turns (Windows' session_music.py, 0.9.13): what keeps time in a groove, and what a
// change of style or variation does to the Hi-hat, the Ride, the Crash cymbals and the Toms. One hand keeps time on
// one thing: on a drummer a real drummer plays, the cymbal the groove keeps time on plays, and another that would
// play there too waits for it (its "off_for" names the piece keeping time in its place).
//
// Every function here works on a region's clean settings and changes nothing else.

import * as C from './core.js';
import * as pp from './pieces.js';

// Whether the region's variation plays this piece in its groove (always for the part).
export function inTheGroove(settings, pieceKey) {
  if (settings.player !== 'anvil' || pieceKey === 'part') return true;
  const table = pp.styleTable(settings.style, settings.variation, C.DRUM_STYLES);
  return pp.pieceRows(table, pp.PIECE_BY_KEY[pieceKey]).length > 0;
}

// { piece key: 'on' or 'off' } for the ride, the hi-hat, the crash and the toms.
export function turnStates(settings) {
  const states = {};
  for (const key of [...Object.keys(pp.TAKES_TURNS), 'crash', 'toms']) states[key] = pp.turnState(settings, key, inTheGroove(settings, key));
  return states;
}

// Whether a drum piece is on and what it plays (its groove, pattern or steps) has its sounds in it.
export function playsSomething(settings, pieceKey) {
  if (!pp.pieceOn(settings, pieceKey, inTheGroove(settings, pieceKey))) return false;
  const sounds = pp.PIECE_BY_KEY[pieceKey].voices;
  const full = pp.pieceSettings(settings, pieceKey);
  if (full.steps) return full.steps.bars.some((bar) => bar.some((hit) => sounds.includes(hit[2])));
  let rows = pp.drumPatternRows(settings.style, settings.variation, pieceKey, full.pattern, C.DRUM_STYLES);
  if (rows === null) rows = pp.pieceRows(pp.styleTable(settings.style, settings.variation, C.DRUM_STYLES), pp.PIECE_BY_KEY[pieceKey]);
  return sounds.some((sound) => rows.some((row) => row[0] === sound));
}

// Whether a hand plays this piece (the ride and the hi-hat taking turns): it is on and what it plays has its sounds
// in it. The Hi-hat pedal is the foot, never a hand.
export function hand(settings, pieceKey) { return pieceKey in pp.TAKES_TURNS ? playsSomething(settings, pieceKey) : false; }

// Put a piece's on or off into its stored settings, kept only when it differs from what the piece does by itself (so
// a piece turned back on follows its groove again when the variation changes).
export function storeOn(settings, pieceKey, stored, on) {
  stored.on = !!on;
  const rest = { ...stored };
  delete rest.on;
  const byItself = { ...settings, pieces: { ...settings.pieces, [pieceKey]: rest } };
  if (stored.on === pp.pieceOn(byItself, pieceKey, inTheGroove(settings, pieceKey))) delete stored.on;
}

// Turn a cymbal off for the one that keeps time (its "off_for"), keeping its pattern.
export function offFor(settings, pieceKey, keeper) {
  const own = { ...(settings.pieces[pieceKey] || {}) };
  storeOn(settings, pieceKey, own, false);
  own.off_for = keeper;
  settings.pieces[pieceKey] = own;
}

// Whether the Crash cymbals keep time by a Pattern of your own: on, and one of its cymbals has a hit on every beat
// (a crash on every beat, a wash in eighth notes, another variation's crash or china on the beats).
export function crashWash(settings) {
  const full = pp.pieceSettings(settings, 'crash');
  if (full.pattern === 'style' || full.pattern === 'none' || full.steps || !pp.pieceOn(settings, 'crash', inTheGroove(settings, 'crash'))) return false;
  const rows = pp.drumPatternRows(settings.style, settings.variation, 'crash', full.pattern, C.DRUM_STYLES) || [];
  return rows.some((row) => [0, 4, 8, 12].every((place) => row[1][place] >= 1.0));
}

// Whether the Crash cymbals keep time: they are on, and either the groove keeps time on them (a crash or a china in
// it with no hi-hat and no ride: metal's thrash and breakdown) or a Pattern of your own does (crashWash).
export function crashKeeps(settings) {
  if (!pp.pieceOn(settings, 'crash', inTheGroove(settings, 'crash'))) return false;
  const rides = inTheGroove(settings, 'crash') && !inTheGroove(settings, 'hat') && !inTheGroove(settings, 'ride');
  return rides || crashWash(settings);
}

// Whether the Toms keep time: they are on and play a pattern (the groove's own, the one given when they were turned
// on, or one you chose). Tom hits set by hand in the Step pattern view do not: a tom struck here and there leaves the
// other hand on its cymbal.
export function tomsKeepTime(settings) {
  if (pp.pieceSettings(settings, 'toms').steps) return false;
  return playsSomething(settings, 'toms');
}

// The Toms no longer wait for a cymbal (their "off_for" and the off that came with it go).
export function tomsBack(settings) {
  const own = { ...(settings.pieces.toms || {}) };
  delete own.off_for;
  delete own.on;
  if (Object.keys(own).length) settings.pieces.toms = own; else delete settings.pieces.toms;
}

// After a change of style or variation, the Hi-hat, the Ride and the Crash cymbals go back to what the new groove
// plays (Windows 0.9.12). Each one's on or off set by hand, a turn it gave to another ("off_for") and a pattern it
// was given for having nothing to play ("auto") go, so a cymbal turned off by hand plays again where the new groove
// has it; a Pattern you chose stays. Another piece's given pattern goes where the new groove has that piece.
// On a drummer a real drummer plays, one cymbal keeps time: the one the new groove keeps time on (its hi-hat, its
// ride, or its crash or china where it has neither). A hi-hat or ride that would play there only by a Pattern of
// your own is turned off for it and keeps the pattern, so it plays again after a change to a groove of its own; so
// is a crash whose own Pattern keeps time where the hi-hat or the ride keeps it. Where the groove keeps time on no
// cymbal (pop's toms), one that plays a Pattern of your own does: the one that kept time before, the Hi-hat when
// neither did. The Toms (0.9.13): Toms that had given the hand to a cymbal wait for the one keeping time now, and
// play again where none does; Toms that keep time keep the hand through the change, so the new groove's cymbal waits
// for them.
// before: the settings before the change. Changes settings; returns what to say ("Hi-hat off, crash on") or null.
export function turnsAfterAChange(before, settings) {
  if (settings.player !== 'anvil') return null;
  const cymbals = pp.CYMBALS;
  const states = turnStates(before);
  const pieces = settings.pieces;
  const crashWas = pieces.crash || {};
  const crashSet = 'on' in crashWas || !!crashWas.off_for; // (by hand, or by a turn)
  for (const [key, own] of Object.entries(pieces)) {
    const given = !!own.auto && (cymbals.includes(key) || inTheGroove(settings, key));
    const kept = {};
    for (const [k, v] of Object.entries(own)) {
      if (given && (k === 'auto' || k === 'pattern')) continue;
      if (cymbals.includes(key) && (k === 'on' || k === 'off_for')) continue;
      kept[k] = v;
    }
    if (Object.keys(kept).length) pieces[key] = kept; else delete pieces[key];
  }
  if (pp.LIVE_DRUMMER_STYLES.includes(settings.style)) {
    let keeper = cymbals.find((key) => inTheGroove(settings, key)) ?? null;
    const playing = ['hat', 'ride'].filter((key) => hand(settings, key));
    if (keeper === null) {
      const first = hand(before, 'ride') && !hand(before, 'hat') ? 'ride' : 'hat';
      keeper = playing.includes(first) ? first : (playing.length ? playing[0] : null);
    }
    for (const key of playing) if (keeper !== null && key !== keeper) offFor(settings, key, keeper);
    if (keeper !== null && keeper in pp.TAKES_TURNS && crashWash(settings)) offFor(settings, 'crash', keeper);
    const toms = { ...(pieces.toms || {}) };
    if (toms.off_for) {
      const waits = keeper !== null && (keeper === 'crash' ? crashKeeps(settings) : hand(settings, keeper));
      if (waits) { toms.off_for = keeper; pieces.toms = toms; } else tomsBack(settings);
    }
    if (tomsKeepTime(settings)) {
      for (const key of Object.keys(pp.TAKES_TURNS)) if (hand(settings, key)) offFor(settings, key, 'toms');
      if (crashKeeps(settings)) offFor(settings, 'crash', 'toms');
    }
  } else if ((pieces.toms || {}).off_for) tomsBack(settings); // (a drum machine: nothing takes turns there)
  const now = turnStates(settings);
  const names = pp.TURN_NAMES;
  // (the crash is said only where its on or off was set, by hand or by a turn, before or now: by itself it is on
  // wherever the groove has a crash or a china in it, which is not news)
  const said = cymbals.filter((key) => key !== 'crash' || crashSet || !!(pieces.crash || {}).off_for);
  if (((before.pieces || {}).toms || {}).off_for || (pieces.toms || {}).off_for) said.push('toms'); // (said like the crash)
  const words = [
    ...said.filter((key) => states[key] === 'on' && now[key] === 'off').map((key) => `${names[key]} off`),
    ...said.filter((key) => states[key] === 'off' && now[key] === 'on').map((key) => `${names[key]} on`),
  ].join(', ');
  return words ? words[0].toUpperCase() + words.slice(1) : null;
}

// ---- A change to one piece (Windows' session_music.py: _apply_piece_change and what it calls) -----------------------
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// True for hand-made steps with at least one hit (steps that sound; all of them taken away turn nothing on).
export function stepsHaveHits(steps) { return !!steps && typeof steps === 'object' && !Array.isArray(steps) && (steps.bars || []).some((bar) => bar && bar.length > 0); }

// A ride turned on with nothing of its own to play (not in the groove, no other pattern, no steps) takes over the
// hand's hi-hat rhythm, as a drummer moves the riding hand: the hi-hat's hand-made steps when it has some, else its
// pattern ("The hi-hat's rhythm" in the ride's Pattern list), eighth notes when the hi-hat has no hand rhythm either.
// Returns what it was given, or null.
export function giveTheRideARhythm(settings) {
  const ride = pp.pieceSettings(settings, 'ride');
  if (ride.steps || !['style', 'none'].includes(ride.pattern) || (ride.pattern === 'style' && inTheGroove(settings, 'ride'))) return null;
  let hat = pp.pieceSettings(settings, 'hat');
  if (hat.old_off) {
    // (a region from before Windows 0.9.8 with one of its two hi-hat pieces off; no web project has one)
    const resolved = C.toTodaysRules(structuredClone(settings));
    hat = pp.pieceSettings(resolved, 'hat');
    if (!pp.pieceOn(resolved, 'hat', inTheGroove(resolved, 'hat'))) hat.pattern = 'style';
  }
  const own = { ...(settings.pieces.ride || {}) };
  const steps = hat.steps && { bars: hat.steps.bars.map((bar) => bar.filter((hit) => hit[2] === C.HAT).map((hit) => [hit[0], hit[1], C.RIDE])) };
  let given;
  if (steps && steps.bars.some((bar) => bar.length)) { own.steps = steps; given = "the hi-hat's steps"; } else {
    own.auto = true; // (given: the new groove's ride takes over after a change)
    const pattern = hat.pattern !== 'none' ? hat.pattern : 'style';
    own.pattern = pp.HAT_RHYTHM + pattern;
    if (pp.handHatRow(settings.style, settings.variation, pattern, C.DRUM_STYLES) !== null) given = "the hi-hat's rhythm";
    else { own.pattern = 'g:eighths'; given = 'eighth notes'; }
  }
  storeOn(settings, 'ride', own, true); // (on by itself now, so "on" is not kept)
  settings.pieces.ride = own;
  return given;
}

// A Hi-hat turned on with nothing of its own to play (not in the groove, no other pattern, no steps): eighth notes,
// the first of its patterns. Returns what it was given, or null.
export function giveTheHatARhythm(settings) {
  const hat = pp.pieceSettings(settings, 'hat');
  if (hat.steps || !['style', 'none'].includes(hat.pattern)) return null;
  const own = { ...(settings.pieces.hat || {}) };
  own.pattern = 'g:eighths';
  own.auto = true;
  storeOn(settings, 'hat', own, true);
  settings.pieces.hat = own;
  return 'eighth notes';
}

// A piece turned on with nothing to play: the first of its common patterns whose sounds the kit has.
export function giveAPattern(settings, pieceKey, kitNotes = null) {
  const found = (pp.GENERIC[pieceKey] || []).filter(([, , rows]) => kitNotes === null || rows.every((row) => kitNotes.has(row[0]))).map(([key]) => key);
  if (!found.length) return; // (the kit has none of this piece: "not in this kit")
  const own = { ...(settings.pieces[pieceKey] || {}) };
  own.pattern = `g:${found[0]}`;
  own.auto = true;
  storeOn(settings, pieceKey, own, true);
  settings.pieces[pieceKey] = own;
}

// The pieces that were off for `keeper` (their "off_for") play again now that it has stopped. Returns their keys.
// Where more than one of them would keep time, one does (oneKeepsTime).
export function backFrom(settings, keeper) {
  const pieces = settings.pieces, came = [];
  for (const key of ['hat', 'ride', 'crash', 'toms']) {
    const own = { ...(pieces[key] || {}) };
    if (own.off_for !== keeper || !('off_for' in own)) continue;
    delete own.off_for;
    delete own.on;
    storeOn(settings, key, own, true);
    if (Object.keys(own).length) pieces[key] = own; else delete pieces[key];
    came.push(key);
  }
  if (came.length) oneKeepsTime(settings);
  return came;
}

// One hand keeps time on one thing, on a drummer a real drummer plays: where more than one of the crash (where it
// keeps time), the hi-hat, the ride and the toms would, the first of them in that order does (of the hi-hat and the
// ride, the groove's own first), and the others are turned off for it.
export function oneKeepsTime(settings) {
  if (!pp.LIVE_DRUMMER_STYLES.includes(settings.style)) return;
  const hands = ['hat', 'ride'].filter((key) => hand(settings, key));
  let keeper;
  if (crashKeeps(settings)) keeper = 'crash';
  else if (hands.length) keeper = hands.find((key) => inTheGroove(settings, key)) ?? hands[0];
  else return;
  for (const key of hands) if (key !== keeper) offFor(settings, key, keeper);
  if (tomsKeepTime(settings)) offFor(settings, 'toms', keeper);
}

// The Toms take the hand that keeps time (Windows 0.9.13): after a change to the Toms (already in settings). When
// they start playing because they were turned on or given a Pattern, on a drummer a real drummer plays, the cymbal
// that keeps time is turned off, marked off for the toms; when they stop, what they had turned off plays again.
// Steps set by hand take no turn, and nothing happens unless the Toms start or stop.
export function tomsTurned(before, settings, changes) {
  const plays = playsSomething(settings, 'toms'), played = playsSomething(before, 'toms');
  if (plays && !played) {
    const own = settings.pieces.toms || {};
    if ('off_for' in own) { const rest = { ...own }; delete rest.off_for; settings.pieces.toms = rest; } // playing by hand: no longer waiting
    if (pp.LIVE_DRUMMER_STYLES.includes(settings.style) && tomsKeepTime(settings) && ('on' in changes || 'pattern' in changes)) {
      for (const key of Object.keys(pp.TAKES_TURNS)) if (hand(settings, key)) offFor(settings, key, 'toms');
      if (crashKeeps(settings)) offFor(settings, 'crash', 'toms');
    }
  } else if (played && !plays) backFrom(settings, 'toms');
}

// The Crash cymbals given, or losing, a Pattern of their own that keeps time (a hit on every beat), on a drummer a
// real drummer plays (Windows 0.9.13). The hand that kept time is on the crash now, so the hi-hat or the ride (or
// the Toms) is turned off for it, and plays again when the crash stops keeping time.
export function crashWashTurned(before, settings) {
  const was = crashWash(before), now = crashWash(settings);
  if (now && !was && pp.LIVE_DRUMMER_STYLES.includes(settings.style)) {
    for (const key of Object.keys(pp.TAKES_TURNS)) if (hand(settings, key)) offFor(settings, key, 'crash');
    if (tomsKeepTime(settings)) offFor(settings, 'toms', 'crash');
  } else if (was && !now) backFrom(settings, 'crash');
}

// The Crash cymbals turned on or off by hand where the groove keeps time on them (metal's thrash and breakdown: a
// crash or china in the groove, with no hi-hat and no ride; Windows 0.9.12). Turned off, a hi-hat or ride that was
// off for them plays again (the Hi-hat first; the Ride then stays off, for the hi-hat), so something keeps time.
// Turned on, the hi-hat or ride keeping time there gives way: one given its pattern for being turned on goes back to
// what the groove gives it, and one with a Pattern of your own is turned off for the crash and keeps the pattern.
export function crashTurned(before, settings) {
  if (!pp.LIVE_DRUMMER_STYLES.includes(settings.style) || !inTheGroove(settings, 'crash') || inTheGroove(settings, 'hat') || inTheGroove(settings, 'ride')) return;
  const was = pp.pieceOn(before, 'crash', true), now = pp.pieceOn(settings, 'crash', true);
  const pieces = settings.pieces;
  const keep = (key, own, gone) => {
    const rest = Object.fromEntries(Object.entries(own).filter(([k]) => !gone.includes(k)));
    if (Object.keys(rest).length) pieces[key] = rest; else delete pieces[key];
  };
  if (was && !now) {
    for (const key of ['hat', 'ride', 'toms']) { const own = pieces[key] || {}; if (own.off_for === 'crash') keep(key, own, ['off_for', 'on']); }
    if (hand(settings, 'hat') && hand(settings, 'ride')) offFor(settings, 'ride', 'hat');
    const keeper = ['hat', 'ride'].find((key) => hand(settings, key));
    if (keeper && tomsKeepTime(settings)) offFor(settings, 'toms', keeper); // (a cymbal came back with the Toms: it keeps time)
  } else if (now && !was) {
    for (const key of ['hat', 'ride']) {
      if (hand(settings, key) && (pieces[key] || {}).auto) keep(key, pieces[key], ['auto', 'pattern', 'on', 'off_for']);
      if (hand(settings, key)) offFor(settings, key, 'crash');
    }
    if (tomsKeepTime(settings)) offFor(settings, 'toms', 'crash'); // (the Toms give the hand back)
  }
}

// The ride and the hi-hat taking turns, on a drummer a real drummer plays: after a change to this piece (already in
// settings; before is the region's settings before it), changes the others in settings. When this piece starts
// playing by hand (Space, Play this piece, a Pattern, hand-made steps) the other is turned off, marked off for this
// one; when this piece stops, the other comes back if this one had turned it off. The Crash cymbals where they keep
// time, and the Toms, take the same turns. Returns what a ride or a hi-hat with nothing of its own to play was given
// ("the hi-hat's rhythm", "eighth notes") or null. Nothing happens unless the piece starts or stops playing by hand.
export function takeTurns(before, settings, pieceKey, changes) {
  const others = pp.takesTurns(settings.style, pieceKey);
  // A piece the other turned off ("off_for") comes back whatever the style is now; turning on takes the other's
  // turn only on a drummer a real drummer plays (takesTurns).
  const taken = pp.TAKES_TURNS[pieceKey] || [];
  const drums = settings.player === 'anvil';
  if (drums && pieceKey === 'crash' && 'on' in changes) crashTurned(before, settings); // (where the groove keeps time on the crash)
  if (drums && pieceKey === 'crash') crashWashTurned(before, settings); // (a Pattern of its own that keeps time)
  if (drums && pieceKey === 'toms') tomsTurned(before, settings, changes); // (the Toms take the hand that keeps time)
  if (!drums || !taken.length) return null;
  const pieces = settings.pieces;
  // (values in the order given: "on" first, then "off_for"; an empty value takes the setting away)
  const change = (key, values) => {
    const own = { ...(pieces[key] || {}) };
    for (const [name, value] of Object.entries(values)) {
      if (name === 'on') storeOn(settings, key, own, value);
      else if (value) own[name] = value;
      else delete own[name];
    }
    if (Object.keys(own).length) pieces[key] = own; else delete pieces[key];
  };
  const on = (s, key) => pp.pieceOn(s, key, inTheGroove(s, key));
  let rhythm = null;
  if (others.length && pieceKey === 'ride' && changes.on && on(settings, 'ride') && !on(before, 'ride') && !hand(settings, 'ride')) rhythm = giveTheRideARhythm(settings); // turned on with nothing of its own to play
  // a Hi-hat turned on with nothing of its own to play (jazz's grooves have no hi-hat) plays eighth notes, and so
  // takes the ride's turn: in every drummer, a hi-hat that is on keeps time
  if (pieceKey === 'hat' && changes.on && on(settings, 'hat') && !on(before, 'hat') && !hand(settings, 'hat')) rhythm = giveTheHatARhythm(settings);
  const now = hand(settings, pieceKey), then = hand(before, pieceKey);
  if (now && !then) {
    change(pieceKey, { off_for: '' }); // on by hand: not the other's to give back
    for (const other of others) if (hand(settings, other)) change(other, { on: false, off_for: pieceKey });
    if (others.length && tomsKeepTime(settings)) change('toms', { on: false, off_for: pieceKey }); // (the Toms give the hand back)
  } else if (then && !now) {
    change(pieceKey, { off_for: '' }); // off by hand: it stays off
    for (const other of taken) {
      if ((pieces[other] || {}).off_for === pieceKey) {
        change(other, { on: true, off_for: '' }); // it took the other's turn: the other comes back
        if (other === 'ride') rhythm = giveTheRideARhythm(settings);
        else if (!hand(settings, 'hat')) rhythm = giveTheHatARhythm(settings); // (it keeps time when it comes back)
      }
    }
    if ((pieces.toms || {}).off_for === pieceKey) {
      change('toms', { on: true, off_for: '' }); // (it took the Toms' turn: the Toms come back)
      const keeper = [...taken, pieceKey].find((key) => hand(settings, key));
      if (keeper && tomsKeepTime(settings)) change('toms', { on: false, off_for: keeper }); // (a cymbal came back with them: it keeps time)
    }
  }
  if (pp.CRASH_GIVES_WAY_TO.includes(pieceKey)) {
    // where the crash keeps time (no hi-hat and no ride in the groove: metal 3 and 4), the Hi-hat or the Ride
    // turned on takes its turn, and turned off again gives it back; a crash keeping time by a Pattern of your own
    // gives way the same, on a drummer a real drummer plays
    const crashRides = inTheGroove(settings, 'crash') && !inTheGroove(settings, 'hat') && !inTheGroove(settings, 'ride');
    const wash = others.length > 0 && crashWash(settings);
    if (now && !then && (wash || (crashRides && pp.pieceOn(settings, 'crash', true)))) {
      change('crash', { on: false, off_for: pieceKey });
      for (const other of taken) if ((pieces[other] || {}).off_for === 'crash') change(other, { off_for: pieceKey }); // (one that was off for the crash is off for this one now)
    }
  }
  // the crash gave way to a cymbal that stopped (turned off, or giving way to the other one): it stays off for the
  // one keeping time now, and comes back once neither keeps time
  const crashFor = (pieces.crash || {}).off_for;
  if (pp.CRASH_GIVES_WAY_TO.includes(crashFor) && !hand(settings, crashFor)) {
    let keeper = pp.CRASH_GIVES_WAY_TO.find((key) => hand(settings, key)) ?? null;
    if (keeper === null && tomsKeepTime(settings)) keeper = 'toms'; // (the Toms came back and keep time)
    if (keeper) change('crash', { off_for: keeper }); else change('crash', { on: true, off_for: '' });
  }
  return rhythm;
}

// The region's settings with this change to one piece made, the cymbals and the toms taking turns included (a copy;
// settings are left as they were). Returns { settings, rhythm }: rhythm is what a ride or hi-hat with nothing to
// play was given (takeTurns), or null. Throws an Error with Windows' words for a value that is not allowed.
export function applyPieceChange(settingsIn, pieceKey, changes, kitNotes = null) {
  const settings = structuredClone(settingsIn);
  const before = structuredClone(settingsIn);
  const piece = pp.PIECE_BY_KEY[pieceKey];
  if (!piece || !pp.piecesFor(settings.player).includes(piece)) throw new Error(`${C.PLAYERS[settings.player].name} has no such piece`);
  const stored = { ...(settings.pieces[pieceKey] || {}) };
  const defaults = pp.defaultsFor(piece);
  // Hand-made steps for a piece turned off by hand turn it on
  const stepsTurnOn = stepsHaveHits(changes.steps) && !('on' in changes) && piece.kind !== 'part' && stored.on === false;
  for (const [key, raw] of Object.entries(changes)) {
    const value = pp.cleanValue(piece, key, raw, settings.player);
    if (sameValue(value, defaults[key] ?? null)) delete stored[key]; else stored[key] = value;
  }
  if ('pattern' in changes) delete stored.auto; // chosen by hand: yours
  if ('on' in changes) {
    delete stored.off_for; // on or off by hand: no longer another piece's to give back
    // hand-made steps with nothing in them, turned on: the silence goes, so it plays
    if (changes.on && piece.kind !== 'part' && stored.steps && !stored.steps.bars.some((bar) => bar.some((hit) => piece.voices.includes(hit[2])))) delete stored.steps;
    storeOn(settings, pieceKey, stored, pp.cleanValue(piece, 'on', changes.on, settings.player));
  } else if (stepsTurnOn) storeOn(settings, pieceKey, stored, true);
  if (Object.keys(stored).length) settings.pieces[pieceKey] = stored; else delete settings.pieces[pieceKey];
  const drums = settings.player === 'anvil';
  const on = (s) => pp.pieceOn(s, pieceKey, inTheGroove(s, pieceKey));
  if ('pattern' in changes && !('on' in changes) && drums && !['part', 'crash', 'pedal'].includes(piece.kind) && on(settings) && !playsSomething(settings, pieceKey)) {
    // a Pattern with nothing in it for this piece (the variation's own where it has none): off, since a piece that
    // is on always plays
    const own = { ...(settings.pieces[pieceKey] || {}) };
    storeOn(settings, pieceKey, own, false);
    settings.pieces[pieceKey] = own;
  }
  if (changes.on && drums && pieceKey !== 'hat' && !(pieceKey === 'ride' && pp.takesTurns(settings.style, 'ride').length) && !['part', 'crash', 'pedal'].includes(piece.kind)
    && on(settings) && !on(before) && !playsSomething(settings, pieceKey)) {
    // a piece turned on with nothing of its own to play (its variation's groove has none of it) plays the first of
    // its patterns (the hi-hat, and the ride where it takes turns, are given theirs by takeTurns; the pedal plays
    // the foot on two and four by itself; the crash plays where sections start and after fills)
    giveAPattern(settings, pieceKey, kitNotes);
  }
  const rhythm = takeTurns(before, settings, pieceKey, changes);
  return { settings, rhythm };
}

// What turning this piece on, or another change (a pattern, steps), would stop the hand playing in this region:
// [piece key]. Nothing is changed.
export function piecesTurnedOff(settings, pieceKey, changes = { on: true }, kitNotes = null) {
  const after = applyPieceChange(settings, pieceKey, changes, kitNotes).settings;
  let others = pp.takesTurns(settings.style, pieceKey);
  if (!others.length) others = ['crash', 'toms'].includes(pieceKey) ? pp.CRASH_GIVES_WAY_TO : [];
  const found = others.filter((key) => hand(settings, key) && !hand(after, key));
  if (pp.CRASH_GIVES_WAY_TO.includes(pieceKey) || pieceKey === 'toms') {
    const was = pp.pieceOn(settings, 'crash', inTheGroove(settings, 'crash')), now = pp.pieceOn(after, 'crash', inTheGroove(after, 'crash'));
    if (was && !now) found.push('crash'); // (where the crash keeps time)
  }
  if (pieceKey !== 'toms' && playsSomething(settings, 'toms') && !playsSomething(after, 'toms')) found.push('toms'); // (the Toms give the hand back)
  return found;
}
