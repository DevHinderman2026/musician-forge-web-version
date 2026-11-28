// The styles' variations (player_variations.py). Drums: each variation lists
// the voices it changes, as 16 sixteenth-note steps of one 4/4 bar, a
// loudness and what scales it; null removes a voice of the style's own table.
// Tables keep their order as rows [voice, row, loudness, scaled], because
// Python keeps the order the voices were written in and the performance's
// random draws follow that order. The melodic players' figures come in a
// later stage of the port.

export const KICK = 36, KICK2 = 35, SNARE = 38, SNARE2 = 40, CLAP = 39, RIM = 37;
export const HAT = 42, PEDAL = 44, OPEN_HAT = 46;
export const TOM_HIGH = 50, TOM_MID = 48, TOM_LOW = 45, TOM_FLOOR = 41;
export const CRASH = 49, CRASH2 = 57, RIDE = 51, RIDE_BELL = 53, CHINA = 52, SPLASH = 55;
export const TAMBOURINE = 54, COWBELL = 56, SHAKER = 82, MARACAS = 70;
export const CONGA_MUTE = 62, CONGA_OPEN = 63, CONGA_LOW = 64, BONGO_HIGH = 60, BONGO_LOW = 61, CLAVES = 75;
export const FORGE_SHAKER = 54, FORGE_IMPACT = 52, FORGE_RISER = 55;

// steps(on..., {also}) : 16 steps with 1 on the given steps and the chances in `also`.
export function steps(on = [], also = null, value = 1.0) {
  const row = new Array(16).fill(0.0);
  for (const s of on) row[s] = value;
  if (also) for (const [s, c] of Object.entries(also)) row[Number(s)] = c;
  return row;
}
const fill16 = (v) => new Array(16).fill(v);
export const EIGHTHS = steps([0, 2, 4, 6, 8, 10, 12, 14]);
export const QUARTERS = steps([0, 4, 8, 12]);
export const OFFBEATS = steps([2, 6, 10, 14]);
export const SIXTEENTHS = fill16(1.0);

// [description, [[voice, row | null, loudness, scaled], ...]]; variation 1 changes nothing.
export const DRUMS = {
  dubstep: [
    ['Kick on one, a huge snare on three, busy hi-hats', []],
    ['Kick on one and the and of two, hi-hats in eighths', [
      [KICK, steps([0, 6], { 14: 0.25 }), 118, 'c'], [HAT, EIGHTHS, 82, ''], [FORGE_SHAKER, null]]],
    ['A kick on the and of four leads into the next bar; hi-hats in a three-three-two pattern', [
      [KICK, steps([0, 14], { 10: 0.2 }), 118, 'c'], [HAT, steps([0, 3, 6, 8, 11, 14]), 84, '']]],
    ['Sparse and heavy: kick and snare alone, hi-hats only on the beats', [
      [KICK, steps([0]), 120, ''], [CLAP, null], [HAT, QUARTERS, 78, ''], [OPEN_HAT, null], [FORGE_SHAKER, null]]],
    ['Busy: a second kick on the and of three, ghost snares around the big snare', [
      [KICK, steps([0, 10], { 11: 0.4 }), 118, 'c'],
      [SNARE2, steps([], { 6: 0.45, 7: 0.35, 10: 0.3, 15: 0.4 }), 58, 'cg']]],
    ['Half-time shuffle: kick on one and the e of three, hi-hats skipping', [
      [KICK, steps([0, 9]), 118, 'c'], [HAT, steps([0, 2, 3, 5, 6, 8, 10, 11, 13, 14]), 80, 'i']]],
  ],
  house: [
    ['Four on the floor, claps on two and four, open hi-hats on the offbeats, a shaker', []],
    ['Deep: no closed hi-hat, a shaker in every sixteenth, a rim click on the and of four', [
      [HAT, null], [FORGE_SHAKER, fill16(0.9), 58, ''], [RIM, steps([14], { 3: 0.3 }), 72, 'c']]],
    ['Two-step garage: kick on one and the and of three, claps on two and four', [
      [KICK, steps([0, 10], { 7: 0.3 }), 115, 'c'], [OPEN_HAT, steps([], { 6: 0.5, 14: 0.5 }), 85, 'i'],
      [HAT, steps([0, 2, 3, 4, 6, 8, 10, 11, 12, 14]), 66, '']]],
    ['Driving: open hi-hats on every offbeat, closed hi-hats in sixteenths, a pushed clap', [
      [HAT, fill16(0.8), 62, 'i'], [CLAP, steps([4, 12], { 15: 0.4 }), 105, '']]],
    ['Disco house: snare and clap together on two and four, closed hi-hats in eighths', [
      [SNARE, steps([4, 12]), 100, ''], [HAT, EIGHTHS, 70, ''], [OPEN_HAT, steps([], { 14: 0.6 }), 85, '']]],
  ],
  trap: [
    ['Kick on one with syncopated pickups, the clap on three, hi-hats in eighths and sixteenths', []],
    ['Bounce: kicks on one, the a of two and the and of three', [
      [KICK, steps([0, 7, 10], { 13: 0.3 }), 118, 'c'], [HAT, EIGHTHS, 84, '']]],
    ['Hi-hats in a three-three-two pattern over a kick on one and the a of three', [
      [KICK, steps([0, 11], { 5: 0.3 }), 118, 'c'], [HAT, steps([0, 3, 6, 8, 11, 14]), 82, '']]],
    ['Sparse: one kick, the clap, hi-hats on the beats with rolls', [
      [KICK, steps([0], { 13: 0.4 }), 120, 'c'], [SNARE, null], [HAT, QUARTERS, 84, '']]],
    ['Drill: kicks pushed off the beat, the clap on three and a late snare on the and of four', [
      [KICK, steps([0, 6, 13], { 3: 0.3 }), 118, 'c'], [SNARE, steps([14], { 11: 0.3 }), 104, 'c'],
      [HAT, steps([0, 2, 3, 5, 6, 8, 10, 11, 13, 14]), 82, '']]],
  ],
  rock: [
    ['Kick on one and three, snare on two and four, eighth-note hi-hats', []],
    ['Kick on one, the and of two, and three', [[KICK, steps([0, 6, 8], { 10: 0.2 }), 112, 'c']]],
    ['The ride cymbal in eighths instead of the hi-hat', [
      [HAT, null], [OPEN_HAT, null], [RIDE, EIGHTHS, 84, '']]],
    ['Four on the floor, with an open hi-hat on the and of four', [
      [KICK, QUARTERS, 110, ''], [OPEN_HAT, steps([14]), 88, '']]],
    ['Half time: the snare on three, kick on one and the and of three', [
      [KICK, steps([0, 10], { 6: 0.25 }), 112, 'c'], [SNARE, steps([8]), 114, '']]],
    ['Driving sixteenths on the hi-hat, kick on one, three and the and of three', [
      [KICK, steps([0, 8, 10]), 112, ''], [HAT, SIXTEENTHS, 78, '']]],
  ],
  hard_rock: [
    ['Big and driving: pushed kicks, open hi-hats in eighths', []],
    ['Ride cymbal in eighths, kick on one and three', [
      [OPEN_HAT, null], [HAT, null], [RIDE, EIGHTHS, 92, ''], [KICK, steps([0, 8], { 6: 0.4 }), 118, 'c']]],
    ['Pushed: the and of four ties into the next bar', [
      [KICK, steps([0, 8, 14]), 118, ''], [OPEN_HAT, steps([14]), 95, ''], [HAT, EIGHTHS, 80, '']]],
    ['Half-time stomp: snare on three, open hi-hats on the beats', [
      [KICK, steps([0, 10], { 3: 0.5 }), 120, 'c'], [SNARE, steps([8]), 122, ''], [OPEN_HAT, QUARTERS, 92, ''],
      [HAT, null]]],
    ['Gallop kicks: an eighth and two sixteenths on one and three', [
      [KICK, steps([0, 2, 3, 8, 10, 11]), 116, '']]],
  ],
  metal: [
    ['Double kick in eighths and sixteenths, a solid backbeat', []],
    ['Gallop: the kick in an eighth and two sixteenths on every beat', [
      [KICK, steps([0, 2, 3, 4, 6, 7, 8, 10, 11, 12, 14, 15]), 115, '']]],
    ['Thrash: kick on the beats, snare on every offbeat', [
      [KICK, QUARTERS, 118, ''], [SNARE, OFFBEATS, 118, ''], [HAT, null], [CHINA, null],
      [CRASH, QUARTERS, 96, '']]],
    ['Half-time breakdown: kicks with the riff, snare on three, china on the beats', [
      [KICK, steps([0, 3, 6, 10, 13]), 120, ''], [SNARE, steps([8]), 124, ''], [HAT, null],
      [CHINA, QUARTERS, 100, '']]],
    ['Blast beat: kick and snare together in eighths, ride on top', [
      [KICK, EIGHTHS, 112, ''], [SNARE, EIGHTHS, 104, ''], [HAT, null], [RIDE, EIGHTHS, 90, '']]],
  ],
  jazz: [
    ['Swinging ride, hi-hat on two and four, feathered kick', []],
    ['Two feel: the kick on one and three, the ride a little simpler', [
      [KICK, steps([0, 8]), 50, ''], [RIDE, steps([0, 4, 8, 12], { 6: 0.5, 14: 0.5 }), 82, '']]],
    ['Busier comping on the snare', [
      [SNARE, steps([], { 2: 0.4, 5: 0.3, 6: 0.5, 10: 0.45, 13: 0.3, 14: 0.5 }), 56, 'c']]],
    ['Latin jazz: the ride bell in a clave rhythm, a cross-stick on two and four, the kick in a tumbao', [
      [RIDE, null], [RIDE_BELL, steps([0, 3, 6, 10, 12]), 80, ''], [RIM, steps([4, 12]), 64, ''],
      [KICK, steps([0, 6, 8, 14]), 52, ''], [SNARE, null]]],
  ],
  funk: [
    ['Syncopated sixteenth kicks, ghost notes, tight sixteenth hi-hats', []],
    ['Linear: kick, snare and hi-hat never play at the same moment', [
      [KICK, steps([0, 7, 10]), 112, ''], [SNARE, steps([4, 12], { 9: 0.5, 15: 0.4 }), 112, 'c'],
      [HAT, steps([1, 2, 3, 5, 6, 8, 11, 13, 14]), 78, ''], [OPEN_HAT, null]]],
    ['Disco: four on the floor, open hi-hats on the offbeats', [
      [KICK, QUARTERS, 110, ''], [OPEN_HAT, OFFBEATS, 88, ''], [HAT, fill16(0.6), 70, 'i']]],
    ['Half-time funk: the snare on three, kicks around it', [
      [KICK, steps([0, 3, 6, 11], { 14: 0.4 }), 112, 'c'], [SNARE, steps([8]), 116, '']]],
  ],
  pop: [
    ['A clean, steady beat with eighth hi-hats and a tambourine when it builds', []],
    ['Four on the floor pop', [[KICK, QUARTERS, 108, '']]],
    ['Half-time ballad: snare on three, kick on one and the and of three, no tambourine', [
      [KICK, steps([0, 10]), 106, ''], [SNARE, steps([8]), 108, ''], [TAMBOURINE, null]]],
    ['Claps with the snare on two and four', [[CLAP, steps([4, 12]), 96, '']]],
    ['Toms instead of hi-hats: the floor tom in eighths', [
      [HAT, null], [TOM_FLOOR, EIGHTHS, 74, ''], [TAMBOURINE, null]]],
  ],
  hand_percussion: [
    ['Congas, bongos and claves (three-two son clave)', []],
    ['Rumba clave and bongos in eighths', [
      [CLAVES, steps([0, 3, 7, 10, 12]), 85, ''], [BONGO_HIGH, EIGHTHS, 72, '']]],
    ['Tumbao: open conga slaps on four and its and', [
      [CONGA_OPEN, steps([12, 14], { 6: 0.4 }), 96, ''], [CONGA_MUTE, QUARTERS, 80, '']]],
    ['A cowbell on every beat drives it', [[COWBELL, QUARTERS, 80, ''], [CLAVES, null]]],
  ],
  shakers: [
    ['A shaker in sixteenths and a tambourine on the backbeat', []],
    ['A shaker in eighths', [[SHAKER, EIGHTHS, 72, ''], [MARACAS, null]]],
    ['A tambourine in sixteenths instead of the shaker', [
      [TAMBOURINE, [1.0, 0.6, 1.0, 0.6, 1.0, 0.6, 1.0, 0.6, 1.0, 0.6, 1.0, 0.6, 1.0, 0.6, 1.0, 0.6], 80, ''], [SHAKER, null]]],
    ['Cowbell on the beats over the shaker', [[COWBELL, QUARTERS, 78, ''], [SHAKER, fill16(0.8), 64, '']]],
  ],
};

// The melodic players' variations: style -> [[description, figure or null for the style's own rules]].
// A figure is one bar of sixteenths: a letter starts a note (ROLES), a dot holds it, a dash is a rest;
// a second row after | is the keys' left hand.
// What a groove adds as Complexity rises (Windows 0.9.13, rules 9). A variation whose kick and snare rows are all
// fixed steps had nothing for Complexity to change: metal's breakdown played 5 kicks and 1 snare a bar from 0 to 100.
// Each entry: [the voice, its loudness, {step of the 4/4 bar: the Complexity, 0 to 1, where the note starts to come
// in, or [that, how loud against the row's loudness, in the place of the step's own accent]}, 'g' for ghost notes].
// A note always plays from a fifth of the slider above where it starts (core.js, BUSIER_RAMP), and none starts below
// 45, so a groove at the Complexity a new region has (40) plays what it always played.
export const BUSIER = {
  // the breakdown: kicks a sixteenth before the riff's own hits, then runs of them; snare notes around the big one
  'metal/4': [[KICK, 120, { 2: 0.45, 5: 0.5, 12: 0.5, 9: 0.55, 15: 0.6, 1: 0.7, 11: 0.8 }, ''], [SNARE, 124, { 14: [0.6, 0.64], 7: [0.7, 0.42], 15: [0.8, 0.58] }, '']],
  // thrash: the kick under every snare (double kick in eighth notes), then in sixteenths
  'metal/3': [[KICK, 118, { 2: 0.45, 10: 0.45, 6: 0.5, 14: 0.5, 3: 0.7, 11: 0.7, 7: 0.75, 15: 0.75, 1: 0.8, 9: 0.8, 5: 0.8, 13: 0.8 }, '']],
  // the blast beat: the double kick in sixteenths under it
  'metal/5': [[KICK, 112, { 3: 0.5, 11: 0.5, 7: 0.6, 15: 0.6, 1: 0.7, 9: 0.7, 5: 0.8, 13: 0.8 }, '']],
  // pushed: kicks on the and of two and of three, then the sixteenths around them
  'hard_rock/3': [[KICK, 118, { 6: 0.45, 10: 0.55, 3: 0.7, 9: 0.8 }, '']],
  // the gallop on two and four as well
  'hard_rock/5': [[KICK, 116, { 6: 0.5, 7: 0.5, 14: 0.6, 15: 0.6 }, '']],
  // driving sixteenths: kicks on the and of two and of four, then the sixteenths before two and four
  'rock/6': [[KICK, 112, { 6: 0.45, 14: 0.6, 3: 0.75, 11: 0.8 }, '']],
  // linear funk: two more kicks and two ghost notes, each in the hi-hat's place
  'funk/2': [[KICK, 112, { 3: 0.5, 13: 0.65 }, ''], [SNARE, 112, { 6: [0.6, 0.32], 14: [0.8, 0.32] }, 'g']],
  // Latin jazz: more of the bell's rhythm around the clave, and cross-stick notes on the a of two and of four
  'jazz/4': [[RIDE_BELL, 80, { 8: [0.5, 0.68], 14: [0.6, 0.68], 2: [0.75, 0.68] }, ''], [RIM, 64, { 7: 0.65, 15: 0.8 }, '']],
};
// What a drum variation adds as Complexity rises (BUSIER), or none.
export function busier(styleKey, variation) { return BUSIER[`${styleKey}/${Math.trunc(variation)}`] || []; }

export const MELODIC = {
  bellows: {
    eighths: [["Steady eighth notes on the root", null], ["Root and octave in turn", "R.O.R.O.R.O.R.O."], ["Dotted eighths", "R..R..R.R..R..R."], ["Three eighths and a held note, twice a bar", "R.R.R...R.R.R..."]],
    roots: [["Long notes on the root", null], ["Root and fifth", "R.......F......."], ["A long root with a pickup into the next chord", "R...........A..."], ["A whole note on the root", "R..............."]],
    funk: [["Syncopated sixteenths, octave pops and ghost notes", null], ["Octave pops on the and of two and the and of four", "R.....O.R.....O."], ["Tight sixteenth syncopation", "R-RR--R-R-RR--R-"], ["Big notes with space between them", "R.--O---R.--O-A-"]],
    walking: [["A walking line in quarter notes", null], ["Two feel: half notes", "R.......W......."], ["Walking with eighth-note pickups", "R...W...W..AW..A"], ["A chromatic approach into every beat", "R..AW..AW..AW..A"]],
    dubstep: [["Deep sub in half time, with drops to the low octave", null], ["One long sub note held all bar", "L..............."], ["Wobble eighths on the sub", "L.L.L.L.L.L.L.L."], ["Syncopated sub: one, the a of two, the and of three", "L......L..L....."]],
    house: [["Short offbeat notes against the four-on-the-floor kick", null], ["Offbeat octaves", "--O---O---O---O-"], ["Rolling sixteenths", "RRORRRORRROR-RRA"], ["A sustained root with a pickup", "R.............A."]],
    trap: [["Long 808 notes on syncopated hits", null], ["One long 808 per bar", "R..............."], ["Bouncing 808: one, the a of two, the and of three", "R......R..R....."], ["808 locked with the kick: one, the and of two, four", "R.....R.....R..."]],
    metal: [["Low gallops and sixteenth chugs", null], ["Straight sixteenths on the low root", "LLLLLLLLLLLLLLLL"], ["Eighth chugs", "L.L.L.L.L.L.L.L."], ["Reverse gallop: two sixteenths and an eighth", "LLL.LLL.LLL.LLL."]],
  },
  ember: {
    block: [["Full chords on the downbeats, the root in the left hand", null], ["Chords on every beat", "C...C...C...C...|H.......H......."], ["Charleston: one and the and of two", "C.....C.........|H..............."], ["Anticipated: the next chord arrives on the and of four", "C.............N.|H..............."]],
    pulse: [["Chords pulsing in eighth notes", null], ["Quarter-note pulse", "C...C...C...C..."], ["Sixteenth pulse, accented on the beats", "CCCCCCCCCCCCCCCC"], ["Syncopated pulse: three-three-two", "C..C..C.C..C..C."]],
    arpeggio: [["Broken chords flowing up, up and down, or in waves", null], ["Slow arpeggio in quarter notes", "Y...Y...Y...Y...|H..............."], ["Sixteenth-note arpeggio", "YYYYYYYYYYYYYYYY|H..............."], ["Alberti bass: low, high, middle, high", "B.B.B.B.B.B.B.B."]],
    comping: [["Short, syncopated chords with sevenths and ninths", null], ["Charleston comping", "S.....S........."], ["Comping on two and four", "----S.------S.--"], ["Anticipations: the and of every beat", "--S---S---S---S-"]],
    stabs: [["Short offbeat chord stabs", null], ["Stabs on two and four", "----C-------C---"], ["Sixteenth stabs before the beat", "---C---C---C---C"], ["House piano: one, the a of two, the and of three", "C......C..C....."]],
  },
  spark: {
    pad: [["Sustained chords that change smoothly", null], ["Two pad chords a bar", "C.......C......."], ["A swelling pad on every beat", "C...C...C...C..."], ["A held pad with the next chord pushed in early", "C.............N."]],
    arp_up: [["Chord notes climbing in eighths, or sixteenths from Complexity 40", null], ["Climbing in eighths", "Y.Y.Y.Y.Y.Y.Y.Y."], ["Climbing in a three-three-two rhythm", "Y..Y..Y.Y..Y..Y."], ["Sixteenths with a rest on each beat", "-YYY-YYY-YYY-YYY"]],
    arp_updown: [["Chord notes climbing and falling", null], ["Up and down in eighths", "Y.Y.Y.Y.Y.Y.Y.Y."], ["Up and down in a three-three-two rhythm", "Y..Y..Y.Y..Y..Y."], ["Sixteenths with a rest at the end of each beat", "YYY-YYY-YYY-YYY-"]],
    pluck: [["A rhythmic pluck pattern on the chord notes", null], ["Plucks in a three-three-two rhythm", "Y..Y..Y.Y..Y..Y."], ["Offbeat plucks", "--Y---Y---Y---Y-"], ["Busy plucks", "Y-YY-YY-Y-YY-YY-"]],
    gate: [["The chord chopped into a sixteenth-note rhythm", null], ["Chopped in eighths", "C-C-C-C-C-C-C-C-"], ["The classic trance gate: on, off, on, on", "C-CC-CC-C-CC-CC-"], ["Stutter gate", "CCC-CC-CCCC-CC-C"]],
    stabs: [["Hard, syncopated chord stabs", null], ["Stabs on one and the a of two", "C......C........"], ["Stabs in a three-three-two rhythm", "C..C..C.C..C..C."], ["Answering stabs on four", "C-----------C-C-"]],
  },
  hammer: {
    chugs: [["Tight, muted power chords in sixteenths", null], ["Muted eighths", "P.P.P.P.P.P.P.P."], ["Chugs with a rest on every beat's e", "P-PPP-PPP-PPP-PP"], ["Sixteenths with an accent push on the and of four", "PPPPPPPPPPPPPPU."]],
    gallop: [["An eighth and two sixteenths on every beat", null], ["Reverse gallop: two sixteenths and an eighth", "PPP.PPP.PPP.PPP."], ["Gallop on one and three, eighths between", "P.PPP.P.P.PPP.P."], ["A syncopated gallop", "P..PP.P..PP.P.PP"]],
    hard_rock: [["Power chords in eighths, ringing on the big beats", null], ["Big chords on one and three", "P.......P......."], ["Pushed riff: chords on one, the and of two and four", "P.....P.....P..."], ["Eighths with a step-up chord at the end", "P.P.P.P.P.P.U.U."]],
    palm_eighths: [["Steady muted eighth notes on the root power chord", null], ["Muted quarter notes", "P...P...P...P..."], ["Muted eighths, skipping the and of two", "P.P.P...P.P.P.P."], ["Muted sixteenths on the beats", "PP..PP..PP..PP.."]],
    strum: [["Full chords strummed down and up", null], ["Down strums on every beat", "D...D...D...D..."], ["Island strum: down, down-up, up-down-up", "D...D.V...V.D.V."], ["Eighth-note strums down and up", "D.V.D.V.D.V.D.V."]],
    arpeggio: [["Chord notes picked one at a time", null], ["Picked in quarter notes", "K...K...K...K..."], ["Picked in sixteenths", "KKKKKKKKKKKKKKKK"], ["Picked with a ringing bass on one", "K...K.K.K.K.K.K."]],
  },
};
export const ROLES = { R: 'root', O: 'octave', F: 'fifth', L: 'low', A: 'lead', W: 'walk', G: 'ghost', C: 'chord', N: 'next', H: 'left', S: 'shell', P: 'power', U: 'power_up', D: 'strum_down', V: 'strum_up', Y: 'arp', B: 'alberti', K: 'pick' };

export function count(playerKey, styleKey) {
  if (playerKey === 'anvil') return (DRUMS[styleKey] || [null]).length;
  return ((MELODIC[playerKey] || {})[styleKey] || [null]).length;
}
export function description(playerKey, styleKey, variation) {
  const table = playerKey === 'anvil' ? DRUMS[styleKey] : (MELODIC[playerKey] || {})[styleKey];
  if (!table) return "the style's own rhythm";
  return table[Math.max(0, Math.min(table.length, Math.trunc(variation)) - 1)][0];
}
// The rows a variation changes, in order: [voice, row | null, loudness, scaled].
export function drumOverrides(styleKey, variation) {
  const table = DRUMS[styleKey];
  if (!table || variation <= 1) return [];
  return table[Math.min(table.length, Math.trunc(variation)) - 1][1];
}

// The figure for a melodic variation, or null (variation 1: the style's own rules).
export function figure(playerKey, styleKey, variation) {
  const table = (MELODIC[playerKey] || {})[styleKey];
  if (!table || variation <= 1) return null;
  return table[Math.min(table.length, Math.trunc(variation)) - 1][1];
}

// Rules 3: where each sixteenth of a dotted beat (6/8, 9/8, 12/8, the long beat of 7/8) reads a 4/4
// beat's figure: its three eighths read the beat, the and, and the and again.
export const DOTTED_PLACES = [0, 1, 2, 1, 2, 3];

// [[step, length in steps, accent, role]] for one bar from a figure (repeated or cut to the bar).
// stepMap and beats: the bar's meter, so a 16-step figure fits 3/4, 6/8 or 7/8 beat by beat. pulses:
// rules 3, the bar's beats ([first sixteenth, length] each): a dotted beat reads DOTTED_PLACES.
export function figureEvents(text, stepCount, beat, arpShape = 'up', stepMap = null, beats = null, pulses = null) {
  const events = [];
  const rows = text.split('|');
  const dotted = new Map();
  for (const [first, length] of pulses || []) {
    if (length === DOTTED_PLACES.length && stepMap !== null && first < stepMap.length) {
      DOTTED_PLACES.forEach((place, t) => { if (first + t < stepCount) dotted.set(first + t, stepMap[first] - (stepMap[first] % 4) + place); });
    }
  }
  rows.forEach((row, rowNumber) => {
    let cells = '';
    if (row && stepMap !== null && row.length === 16 && stepMap.length === stepCount) {
      for (let s = 0; s < stepCount; s++) {
        if (dotted.has(s)) cells += row[dotted.get(s)];
        // (a cell met again in a dotted beat holds on; Python's step_map[-1] is the bar's last cell)
        else cells += (s === 0 || stepMap[s] > stepMap[s - 1] || row[stepMap[s]] === '.') ? row[stepMap[s]] : '.';
      }
    } else if (row) cells = row.repeat(Math.floor(stepCount / row.length) + 1).slice(0, stepCount);
    let k = 0;
    for (let step = 0; step < cells.length; step++) {
      const cell = cells[step];
      if (!(cell in ROLES)) continue;
      let length = 1;
      while (step + length < stepCount && cells[step + length] === '.') length += 1;
      let role = ROLES[cell];
      if (role === 'arp' || role === 'alberti') { role = `${role === 'arp' ? arpShape : 'alberti'}:${k}`; k += 1; }
      else if (role === 'pick') { role = `pick:${k}:0`; k += 1; }
      const accent = (beats !== null ? beats.has(step) : step % beat === 0) ? 1.0 : 0.75;
      events.push([step, length, rowNumber === 0 ? accent : 0.85, role]);
    }
  });
  return events;
}
