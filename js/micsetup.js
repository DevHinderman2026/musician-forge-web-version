// Built-in microphones and Musician Forge's own microphone level: the Windows 0.9.15 micsetup.py, with the words of
// winmic.py that tell a built-in microphone by its name.
//
// Russell, 16 Nov 2026: "On Windows computers, sometimes people do not have external microphones. So there needs to
// be a way where the program can recognize that it's using the built-in microphone, and the microphone needs to be
// adjusted so where the user can actually record their vocals." As on Windows:
// 1. Musician Forge's own level, up to 30 dB louder, with a button that sets it while you sing. The computer's own
//    settings are not touched.
// 2. A built-in microphone starts with the browser's processing on (raw sound off); every other microphone stays
//    raw. Audio settings' Raw microphone sound check box changes it for the kind of microphone chosen (settings
//    raw_built_in for built-in ones, raw_microphone for the rest).
// 3. The first time someone records with a built-in microphone whose level was never set, Musician Forge says so
//    once, and where the level is set; then it records as normal.
//
// A browser cannot read the computer's own description of a microphone (Windows reads whether it is a microphone
// array, and how it is connected), so here a built-in microphone is guessed from its name alone, with Windows' own
// words (winmic.built_in with neither known). The level is remembered for each microphone by its name
// (microphone_levels: [[name, decibels]]); the computer's default is remembered under the name of the microphone it
// is, when the browser says it, so it keeps the level of whichever microphone it is. The sound engine puts a safety
// limiter right after the level (js/engine/core.js), so a boosted microphone never passes full scale.

export const MICROPHONE_LEVEL_RANGE = [0, 30]; // decibels Musician Forge's microphone level adds
export const TARGET_DB = -10.0; // Set the microphone level aims the loudest singing here (room above it for a big note)
export const LEVEL_TEST_SECONDS = 5; // how long Set the microphone level listens
export const HEARD_NOTHING = 1e-4; // quieter than this (-80 dB) is no sound at all: no level is suggested from it
export const DEFAULT_NAME = "Computer's default"; // the default's name when the browser does not say which it is

// Built-in microphones (winmic.py, 0.9.15): on Windows these words are a fallback for when its own description of
// the microphone cannot be read; in a browser they are all there is.
export const BUILT_IN_WORDS = ['microphone array', 'mic array', 'internal mic', 'built-in', 'builtin', 'built in mic',
  'integrated', 'digital microphone', 'smart sound', 'laptop mic', 'onboard mic'];
export const EXTERNAL_WORDS = ['usb', 'bluetooth', 'hands-free', 'handsfree', 'headset', 'headphone', 'airpods', ' buds',
  'external', 'line in', 'line-in', 'stereo mix', 'wave link', 'virtual', 'cable output',
  'voicemeeter', 'iphone', 'android', 'webcam', 'camera', 'yeti', 'scarlett', 'focusrite',
  'interface', 'xlr'];
// The web edition's own words (Russell, 17 Nov 2026): a Mac's built-in microphone, which Firefox names "MacBook Pro
// Microphone" or "iMac Microphone" without the "(Built-in)" Chrome adds. Windows never sees these names.
export const WEB_BUILT_IN_WORDS = ['macbook', 'imac'];

// Whether a microphone is the computer's own (built into the laptop, tablet or monitor): winmic.built_in. array:
// whether it is a microphone array (null: not known); bus: 'usb' or 'bluetooth' when it is connected that way. A
// name that says integrated, internal or built-in decides first; then a USB or Bluetooth connection means a
// microphone of its own; then a microphone array; then the words of the name. (A browser knows neither array nor
// bus, so the name decides.)
export function builtIn(name, array = null, bus = null) {
  const text = ` ${String(name || '').toLowerCase()} `;
  if (['integrated', 'internal mic', 'built-in', 'builtin', 'built in mic'].some((word) => text.includes(word))) return true;
  if (bus === 'usb' || bus === 'bluetooth') return false;
  if (array !== null && array !== undefined) return !!array && !EXTERNAL_WORDS.some((word) => text.includes(word));
  if (EXTERNAL_WORDS.some((word) => text.includes(word))) return false;
  return BUILT_IN_WORDS.some((word) => text.includes(word)) || WEB_BUILT_IN_WORDS.some((word) => text.includes(word));
}

// A device's own name as the browser gives it, without the words Chrome puts before the default and the
// communications device ("Default - Microphone Array (Realtek(R) Audio)").
export function plainName(label) { return String(label || '').replace(/^(Default|Communications) - /, '').trim(); }

// The name a microphone's level is remembered under: its own name, or DEFAULT_NAME when it is not known.
export function key(name) { return plainName(name) || DEFAULT_NAME; }

// A microphone as Musician Forge sees it: { id, name: its own name ('' when the browser does not say it), key: the
// name its level is remembered under, builtIn: whether it is probably the computer's built-in microphone }. id: the
// browser's id for it ('' for the computer's default); engine: the page's sound engine (js/engine/engine.js), which
// asks the browser for the name; settings: for the name Audio settings saved with the chosen microphone.
export async function microphoneKind(engine, settings, id = '') {
  let name = await engine.microphoneName(id);
  if (!name && id && id === (settings.microphone_id || '')) name = plainName(settings.microphone_name);
  return { id, name, key: key(name), builtIn: builtIn(name) };
}

// The microphone level remembered for a microphone, in decibels, or null when it was never set.
export function savedLevel(settings, micKey) {
  for (const [name, db] of settings.microphone_levels || []) if (name === micKey) return Math.trunc(db);
  return null;
}

// Remember a microphone's level (kept within MICROPHONE_LEVEL_RANGE; the newest first, at most 20).
export function rememberLevel(settings, micKey, db) {
  const [low, high] = MICROPHONE_LEVEL_RANGE;
  const level = Math.max(low, Math.min(high, pyRound(db)));
  const others = (settings.microphone_levels || []).filter(([name]) => name !== micKey).map(([name, value]) => [name, value]);
  settings.microphone_levels = [[micKey, level], ...others.slice(0, 19)];
  return level;
}

// [[name, decibels], ...], each level within MICROPHONE_LEVEL_RANGE, leaving out anything else (and a later copy of
// the same microphone): settings.py, _level_pairs.
export function levelPairs(items) {
  const [low, high] = MICROPHONE_LEVEL_RANGE;
  const pairs = [], seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== 'string' || seen.has(item[0])) continue;
    const db = item[1];
    if (typeof db !== 'number' || !Number.isFinite(db)) continue;
    pairs.push([item[0], Math.max(low, Math.min(high, pyRound(db)))]);
    seen.add(item[0]);
  }
  return pairs;
}

// Whether to ask the browser for raw sound (its processing off) from this kind of microphone.
export function rawFor(settings, isBuiltIn) {
  if (isBuiltIn) return !!(settings.raw_built_in ?? false);
  return !!(settings.raw_microphone ?? true);
}
export function setRawFor(settings, isBuiltIn, raw) { settings[isBuiltIn ? 'raw_built_in' : 'raw_microphone'] = !!raw; }

// The level (decibels, within MICROPHONE_LEVEL_RANGE) that puts singing whose loudest moment was `loudest` (0 to 1,
// heard with the level at 0) at TARGET_DB; null when nothing was heard.
export function suggestedLevel(loudest) {
  if (loudest === null || loudest === undefined || loudest < HEARD_NOTHING) return null;
  const [low, high] = MICROPHONE_LEVEL_RANGE;
  const wanted = TARGET_DB - 20 * Math.log10(loudest);
  return Math.trunc(Math.max(low, Math.min(high, Math.floor(wanted + 0.5))));
}

// What Set the microphone level says when it has listened (the Windows words; where they name Windows' own settings,
// these name the browser and the computer).
export function levelWords(loudest, db) {
  const [low, high] = MICROPHONE_LEVEL_RANGE;
  if (db === null || db === undefined) {
    return 'Nothing was heard from the microphone. Check that it is chosen above, that this site may use the microphone in '
      + "the browser's site settings, and that the computer's privacy settings let the browser use the microphone, then try again.";
  }
  const heard = 20 * Math.log10(Math.max(loudest, 1e-9));
  const after = heard + db;
  let words = `Microphone level set to ${db} dB: the loudest sound was ${whole(heard)} dB, and now reaches about ${whole(Math.min(after, 0))} dB.`;
  if (db >= high && after < TARGET_DB - 6) words += " That is the most Musician Forge can add, and it is still quiet: sing closer to the computer, or turn the microphone up in the computer's sound settings as well.";
  else if (db <= low && heard > -3) words += ' It is already loud: move back a little if it sounds distorted.';
  return `${words} Press OK to keep it.`;
}

// What Audio settings says of the chosen microphone ("This microphone"). A browser cannot be sure which is the
// computer's own, so a built-in one is "probably" built in.
export function kindWords(isBuiltIn) {
  if (isBuiltIn) return "Probably the computer's built-in microphone. The browser's processing is on for it unless Raw microphone sound is checked: that makes a built-in microphone louder and clearer for singing.";
  return "A microphone of its own (not built into the computer). Raw microphone sound keeps held notes and instruments from being cut by the browser's noise suppression.";
}

// Python's round() and "{:.0f}": halves go to the even number, and a negative number that rounds to nothing is "-0".
function pyRound(x) { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r; }
function whole(x) { const r = pyRound(x); return r === 0 && (x < 0 || Object.is(x, -0)) ? '-0' : String(r === 0 ? 0 : r); }
