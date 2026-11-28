// Drum sounds a kit does not have (Windows' drummap.py). General MIDI numbers each drum sound, but not every kit
// has every one: Musician Forge's Forge House and Forge Trap kits have no splash or china. A sound a kit lacks is
// played on the nearest one it has, cymbals first on the crash (or the ride, for ride sounds), so a fill never ends
// in silence. The sound engine has the same table for its own use (js/engine/synth.js, drumSubstitutes); this copy
// is for the page, which says in words which sound stands in ("not in this kit, so the crash cymbal plays it").

const KICK2 = 35, KICK = 36;
const SIDE_STICK = 37, SNARE = 38, SNARE2 = 40;
const CLOSED_HAT = 42, PEDAL_HAT = 44, OPEN_HAT = 46;
const TOM_LOW_FLOOR = 41, TOM_HIGH_FLOOR = 43, TOM_LOW = 45, TOM_LOW_MID = 47, TOM_HIGH_MID = 48, TOM_HIGH = 50;
const CRASH = 49, RIDE = 51, CHINA = 52, RIDE_BELL = 53, SPLASH = 55, CRASH2 = 57, RIDE2 = 59;

// for each sound: the stand-ins to try, nearest first
export const FALLBACKS = [
  [SPLASH, [CRASH, CRASH2, CHINA]],
  [CHINA, [CRASH, CRASH2, SPLASH]],
  [CRASH2, [CRASH, SPLASH, CHINA]],
  [CRASH, [CRASH2, SPLASH, CHINA]],
  [RIDE2, [RIDE, RIDE_BELL]],
  [RIDE, [RIDE2, RIDE_BELL]],
  [RIDE_BELL, [RIDE, RIDE2]],
  [PEDAL_HAT, [CLOSED_HAT]],
  [OPEN_HAT, [CLOSED_HAT]],
  [CLOSED_HAT, [PEDAL_HAT]],
  [KICK2, [KICK]],
  [KICK, [KICK2]],
  [SNARE2, [SNARE]],
  [SNARE, [SNARE2]],
  [SIDE_STICK, [SNARE2, SNARE]],
  [TOM_HIGH, [TOM_HIGH_MID, TOM_LOW_MID]],
  [TOM_HIGH_MID, [TOM_HIGH, TOM_LOW_MID]],
  [TOM_LOW_MID, [TOM_HIGH_MID, TOM_LOW]],
  [TOM_LOW, [TOM_LOW_MID, TOM_HIGH_FLOOR]],
  [TOM_HIGH_FLOOR, [TOM_LOW, TOM_LOW_FLOOR]],
  [TOM_LOW_FLOOR, [TOM_HIGH_FLOOR, TOM_LOW]],
];

// Map { note the kit lacks: the note to play instead } for a kit whose sounding notes are `available` (a Set).
export function substitutes(available) {
  const found = new Map();
  for (const [note, choices] of FALLBACKS) {
    if (available.has(note)) continue;
    for (const choice of choices) if (available.has(choice)) { found.set(note, choice); break; }
  }
  return found;
}
