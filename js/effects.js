// Effects: EQ, compressor, distortion, delay, reverb, and pitch correction
// for audio tracks. This is the page's side of the Windows version's
// effects.py: what each effect is called, its settings with their spoken
// names and units, its presets, and how an effect is put into words. The
// sound itself is made in the engine (engine/effects.js).
//
// Each track has a list of effects that its sound passes through, top to
// bottom, before its volume and pan. In a project an effect is a small
// object, as on Windows:
//   { type: 'reverb', on: true, preset: 'Hall', params: { size: 70, decay: 2.6, ... }, id: 1 }

export const INSTRUMENT = 'instrument', AUDIO = 'audio';

// Rounding as Python does it, so a typed value lands on the same number in both editions.
function roundEven(x) {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}
export function pyRound(x, decimals = 0) {
  if (!decimals) return roundEven(x);
  const size = Math.abs(x), text = size.toFixed(decimals + 25), cut = text.length - 25;
  let value = Number(size.toFixed(decimals));
  if (text[cut] === '5' && /^0*$/.test(text.slice(cut + 1))) { // exactly halfway: the even neighbour
    const scale = 10 ** decimals, below = Math.floor(size * scale + 1e-9);
    value = (below % 2 === 0 ? below : below + 1) / scale;
  }
  return x < 0 ? -value : value;
}

// 2, 2.5, -3 (no trailing zeros).
export function formatValue(value) {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  const text = Number(value).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return text === '-0' || text === '' ? '0' : text;
}
// The unit as it is said after a number: "1 second" and "1 millisecond", but "2 seconds" and "0 seconds";
// dB, hertz and "to 1" are the same for one and many.
export function unitWords(text, unit) {
  return (text === '1' || text === '-1') && /^[A-Za-z]+s$/.test(unit) ? unit.slice(0, -1) : unit;
}

// One setting of an effect. kind: 'number' (a number box), 'percent' (a slider from 0 to 100),
// 'choice' (a list) or 'switch' (a check box). choices: [[value, spoken name]].
class Param {
  constructor(key, label, o = {}) {
    this.key = key; this.label = label; this.kind = o.kind || 'number';
    this.low = o.low ?? 0; this.high = o.high ?? 100; this.step = o.step ?? 1;
    this.default = o.default ?? 0; this.unit = o.unit || ''; this.choices = o.choices || [];
    this.automatable = !!o.automatable; this.decimals = o.decimals || 0;
  }
  // The value made valid: kept in range and rounded. Nonsense becomes `fallback` (or this setting's default).
  clamp(value, fallback) {
    if (fallback === undefined) fallback = this.default;
    if (this.kind === 'switch') return !!value;
    if (this.kind === 'choice') return this.choices.some(([v]) => v === value) ? value : fallback;
    let number;
    if (typeof value === 'number') number = value;
    else if (typeof value === 'boolean') number = value ? 1 : 0;
    else if (typeof value === 'string' && value.trim() !== '') number = Number(value.trim().replace(',', '.'));
    else return fallback;
    if (Number.isNaN(number)) return fallback;
    number = Math.min(this.high, Math.max(this.low, number));
    return pyRound(number, this.decimals);
  }
  // The value as it is said: "-3 dB", "4 to 1", "1 second", "Quarter note", "on".
  spoken(value) {
    if (this.kind === 'switch') return value ? 'on' : 'off';
    if (this.kind === 'choice') { const c = this.choices.find(([v]) => v === value); return c ? c[1] : String(value); }
    if (this.kind === 'percent') return `${formatValue(value)} percent`;
    const text = formatValue(value);
    return this.unit ? `${text} ${unitWords(text, this.unit)}` : text;
  }
}
const P = (key, label, o) => new Param(key, label, o);

class EffectType {
  constructor(key, name, description, params, presets, kinds = [INSTRUMENT, AUDIO]) {
    this.key = key; this.name = name; this.description = description; this.params = params; this.presets = presets; this.kinds = kinds;
  }
  param(key) { return this.params.find((p) => p.key === key) || null; }
  defaults() { return { ...Object.fromEntries(this.params.map((p) => [p.key, p.default])), ...this.presets[0][1] }; }
  presetValues(name) {
    const preset = this.presets.find(([n]) => n === name);
    if (!preset) return null;
    return { ...Object.fromEntries(this.params.map((p) => [p.key, p.default])), ...preset[1] };
  }
  presetNames() { return this.presets.map(([n]) => n); }
}

export const DELAY_NOTES = [
  ['whole', 'Whole note', 4.0], ['half', 'Half note', 2.0], ['dotted_quarter', 'Dotted quarter note', 1.5], ['quarter', 'Quarter note', 1.0],
  ['dotted_eighth', 'Dotted eighth note', 0.75], ['eighth', 'Eighth note', 0.5], ['eighth_triplet', 'Eighth note triplet', 1.0 / 3.0],
  ['sixteenth', 'Sixteenth note', 0.25], ['ms', 'Milliseconds (the next box)', null],
];

const EQ = new EffectType('eq', 'EQ',
  'Shapes the tone: cuts the lowest rumble, and turns the bass, middle and treble up or down.',
  [
    P('low_cut', 'Low cut in hertz (0 turns it off)', { low: 0, high: 500, step: 10, default: 0, unit: 'hertz', automatable: true }),
    P('low_gain', 'Bass in dB', { low: -15, high: 15, step: 0.5, default: 0.0, unit: 'dB', automatable: true, decimals: 1 }),
    P('low_freq', 'Bass frequency in hertz', { low: 40, high: 500, step: 10, default: 120, unit: 'hertz' }),
    P('mid_gain', 'Middle in dB', { low: -15, high: 15, step: 0.5, default: 0.0, unit: 'dB', automatable: true, decimals: 1 }),
    P('mid_freq', 'Middle frequency in hertz', { low: 200, high: 8000, step: 50, default: 1000, unit: 'hertz', automatable: true }),
    P('mid_width', 'Middle width', { kind: 'choice', default: 'medium', choices: [['narrow', 'Narrow'], ['medium', 'Medium'], ['wide', 'Wide']] }),
    P('high_gain', 'Treble in dB', { low: -15, high: 15, step: 0.5, default: 0.0, unit: 'dB', automatable: true, decimals: 1 }),
    P('high_freq', 'Treble frequency in hertz', { low: 1500, high: 16000, step: 250, default: 8000, unit: 'hertz' }),
    P('high_cut', 'High cut in hertz (20000 turns it off)', { low: 1000, high: 20000, step: 250, default: 20000, unit: 'hertz', automatable: true }),
    P('output', 'Output level in dB', { low: -12, high: 12, step: 0.5, default: 0.0, unit: 'dB', automatable: true, decimals: 1 }),
  ],
  [
    ['Flat', {}],
    ['Warm', { low_gain: 3.0, low_freq: 150, high_gain: -2.0, high_freq: 7000 }],
    ['Bright', { low_cut: 40, high_gain: 4.0, high_freq: 8000 }],
    ['Cut the mud', { low_cut: 60, mid_gain: -4.0, mid_freq: 300, mid_width: 'wide' }],
    ['Vocal presence', { low_cut: 90, mid_gain: 3.0, mid_freq: 3000, high_gain: 2.0, high_freq: 10000 }],
    ['Bass boost', { low_gain: 6.0, low_freq: 80 }],
    ['Telephone', { low_cut: 400, high_cut: 3500, mid_gain: 4.0, mid_freq: 1500, output: 2.0 }],
  ]);

const COMPRESSOR = new EffectType('compressor', 'Compressor',
  'Evens out the volume: loud moments are turned down, so the part sounds steadier and fuller.',
  [
    P('threshold', 'Threshold in dB (sounds louder than this are turned down)', { low: -60, high: 0, step: 1, default: -18, unit: 'dB', automatable: true }),
    P('ratio', 'Ratio (how strongly, 4 means 4 to 1)', { low: 1, high: 20, step: 0.5, default: 4.0, unit: 'to 1', decimals: 1 }),
    P('attack', 'Attack in milliseconds', { low: 0.5, high: 100, step: 0.5, default: 10.0, unit: 'milliseconds', decimals: 1 }),
    P('release', 'Release in milliseconds', { low: 20, high: 1000, step: 10, default: 150, unit: 'milliseconds' }),
    P('makeup', 'Make-up gain in dB', { low: 0, high: 24, step: 0.5, default: 4.0, unit: 'dB', automatable: true, decimals: 1 }),
    P('mix', 'Mix (100 is fully compressed)', { kind: 'percent', default: 100, automatable: true }),
  ],
  [
    ['Gentle', { threshold: -18, ratio: 2.0, attack: 20.0, release: 200, makeup: 2.0 }],
    ['Vocal', { threshold: -20, ratio: 4.0, attack: 5.0, release: 120, makeup: 5.0 }],
    ['Drum punch', { threshold: -15, ratio: 4.0, attack: 25.0, release: 100, makeup: 4.0 }],
    ['Even bass', { threshold: -22, ratio: 5.0, attack: 10.0, release: 150, makeup: 6.0 }],
    ['Heavy squash', { threshold: -30, ratio: 12.0, attack: 1.0, release: 80, makeup: 10.0 }],
    ['Parallel', { threshold: -30, ratio: 8.0, attack: 2.0, release: 100, makeup: 8.0, mix: 40 }],
  ]);

const DISTORTION = new EffectType('distortion', 'Distortion',
  'Drives the sound until it breaks up: warm overdrive, crunch, fuzz, or gritty digital bit crushing. Good for guitars, bass and dubstep growls.',
  [
    P('character', 'Character', { kind: 'choice', default: 'soft', choices: [['soft', 'Soft (warm overdrive)'], ['hard', 'Hard (crunchy)'], ['fuzz', 'Fuzz (lopsided)'], ['crush', 'Bit crusher (gritty digital)']] }),
    P('drive', 'Drive in dB', { low: 0, high: 48, step: 1, default: 18, unit: 'dB', automatable: true }),
    P('tone', 'Tone in hertz (lower is darker)', { low: 500, high: 16000, step: 250, default: 6000, unit: 'hertz', automatable: true }),
    P('output', 'Output level in dB', { low: -24, high: 6, step: 0.5, default: -6.0, unit: 'dB', automatable: true, decimals: 1 }),
    P('mix', 'Mix (100 is fully distorted)', { kind: 'percent', default: 100, automatable: true }),
  ],
  [
    ['Warm overdrive', { character: 'soft', drive: 12, tone: 7000, output: -4.0 }],
    ['Crunch', { character: 'hard', drive: 20, tone: 5000, output: -8.0 }],
    ['Heavy', { character: 'hard', drive: 36, tone: 4500, output: -12.0 }],
    ['Fuzz', { character: 'fuzz', drive: 30, tone: 3500, output: -10.0 }],
    ['Dubstep growl', { character: 'fuzz', drive: 40, tone: 9000, output: -12.0 }],
    ['Lo-fi', { character: 'crush', drive: 16, tone: 8000, output: -2.0 }],
  ]);

const DELAY = new EffectType('delay', 'Delay',
  'Echoes: repeats the sound in time with the song (or every so many milliseconds).',
  [
    P('time', 'Echo time', { kind: 'choice', default: 'quarter', choices: DELAY_NOTES.map(([key, name]) => [key, name]) }),
    P('time_ms', 'Echo time in milliseconds (when Echo time is Milliseconds)', { low: 10, high: 2000, step: 10, default: 300, unit: 'milliseconds' }),
    P('feedback', 'Feedback (how many echoes)', { kind: 'percent', default: 35, automatable: true }),
    P('tone', 'Echo tone in hertz (lower makes darker echoes)', { low: 500, high: 16000, step: 250, default: 5000, unit: 'hertz', automatable: true }),
    P('ping_pong', 'Ping-pong: echoes bounce between left and right', { kind: 'switch', default: false }),
    P('mix', 'Mix (how loud the echoes are)', { kind: 'percent', default: 25, automatable: true }),
  ],
  [
    ['Quarter note echo', { time: 'quarter', feedback: 35, mix: 25 }],
    ['Slapback', { time: 'ms', time_ms: 110, feedback: 10, tone: 6000, mix: 25 }],
    ['Dotted eighth', { time: 'dotted_eighth', feedback: 35, mix: 22 }],
    ['Ping-pong eighths', { time: 'eighth', feedback: 40, ping_pong: true, mix: 25 }],
    ['Long ambient', { time: 'half', feedback: 60, tone: 2500, mix: 30 }],
    ['Dub echo', { time: 'dotted_quarter', feedback: 70, tone: 1800, mix: 35 }],
  ]);

const REVERB = new EffectType('reverb', 'Reverb',
  'The sound of a space: from a small room to a cathedral.',
  [
    P('size', 'Room size', { kind: 'percent', default: 50 }),
    P('decay', 'Decay time in seconds', { low: 0.2, high: 12, step: 0.1, default: 2.0, unit: 'seconds', automatable: true, decimals: 1 }),
    P('brightness', 'Brightness (lower sounds darker and warmer)', { kind: 'percent', default: 60, automatable: true }),
    P('predelay', 'Pre-delay in milliseconds', { low: 0, high: 250, step: 5, default: 15, unit: 'milliseconds' }),
    P('width', 'Stereo width', { kind: 'percent', default: 100 }),
    P('mix', 'Mix (how much reverb)', { kind: 'percent', default: 25, automatable: true }),
  ],
  [
    ['Medium room', { size: 45, decay: 1.2, brightness: 55, predelay: 10, mix: 22 }],
    ['Small room', { size: 25, decay: 0.6, brightness: 55, predelay: 5, mix: 20 }],
    ['Vocal booth', { size: 12, decay: 0.4, brightness: 60, predelay: 0, mix: 15 }],
    ['Hall', { size: 70, decay: 2.6, brightness: 50, predelay: 25, mix: 25 }],
    ['Cathedral', { size: 100, decay: 6.5, brightness: 40, predelay: 40, mix: 30 }],
    ['Plate', { size: 40, decay: 1.8, brightness: 80, predelay: 0, mix: 25 }],
    ['Big space', { size: 85, decay: 4.0, brightness: 45, predelay: 30, mix: 20 }],
  ]);

const PITCH = new EffectType('pitch', 'Pitch correction',
  "Pulls a recorded voice or instrument onto the notes of the song's key. Audio tracks only. It is worked out for each recording, so it is not heard while you record.",
  [
    P('speed', 'Speed in milliseconds (0 snaps at once, larger sounds more natural)', { low: 0, high: 400, step: 10, default: 60, unit: 'milliseconds' }),
    P('strength', 'Strength (100 is fully on the note)', { kind: 'percent', default: 100 }),
    P('scale', 'Notes to use', { kind: 'choice', default: 'key', choices: [['key', "The song's key (follows key changes)"], ['chromatic', 'Every note (chromatic)']] }),
  ],
  [
    ['Natural', { speed: 120, strength: 80 }],
    ['Tight', { speed: 40, strength: 100 }],
    ['Robotic', { speed: 0, strength: 100 }],
    ['Gentle', { speed: 220, strength: 60 }],
  ], [AUDIO]);

export const TYPES = [EQ, COMPRESSOR, DISTORTION, DELAY, REVERB, PITCH];
export const TYPE_BY_KEY = Object.fromEntries(TYPES.map((t) => [t.key, t]));
// The effects worked out while the song plays (pitch correction is worked out ahead for each recording).
export const RUNNING = new Set(['eq', 'compressor', 'distortion', 'delay', 'reverb']);
export const MAX_EFFECTS = 6; // in the web edition (Windows allows 8); decided 28 October 2026
export const SUMMARIES = {
  eq: 'shapes the tone: bass, middle and treble', compressor: 'evens out the volume', distortion: 'overdrive, crunch, fuzz or bit crushing',
  delay: 'echoes in time with the song', reverb: 'the sound of a room or hall', pitch: "pulls a recording onto the song's key",
};

export const trackKind = (track) => (track.kind === 'audio' ? AUDIO : INSTRUMENT);
// The effects that can go on a track: every one on an audio track; pitch correction is for
// recordings, so instrument tracks don't offer it.
export function typesFor(kind) { return TYPES.filter((t) => t.kinds.includes(kind)); }

// A new effect, starting from its first preset (or the one named).
export function newEffect(typeKey, preset) {
  const kind = TYPE_BY_KEY[typeKey], name = preset || kind.presets[0][0];
  return { type: typeKey, on: true, preset: name, params: kind.presetValues(name) };
}

// A valid effect from a project file (unknown or damaged values become defaults), or null.
export function cleanEffect(raw) {
  if (!raw || typeof raw !== 'object' || !TYPE_BY_KEY[raw.type]) return null;
  const kind = TYPE_BY_KEY[raw.type], params = kind.defaults();
  const stored = raw.params && typeof raw.params === 'object' ? raw.params : {};
  for (const p of kind.params) if (p.key in stored) params[p.key] = p.clamp(stored[p.key], params[p.key]);
  const effect = { type: kind.key, on: raw.on === undefined ? true : !!raw.on, preset: String(raw.preset || '') || kind.presets[0][0], params };
  if (Number.isInteger(raw.id)) effect.id = raw.id;
  return effect;
}

// Give every effect on a track an id of its own that never changes (automation lanes name their
// effect by it); duplicates get new ones.
export function ensureIds(effects) {
  const used = new Set();
  for (const effect of effects) {
    if (Number.isInteger(effect.id) && !used.has(effect.id)) used.add(effect.id); else delete effect.id;
  }
  let following = Math.max(0, ...used) + 1;
  for (const effect of effects) if (!('id' in effect)) { effect.id = following; used.add(following); following += 1; }
  return effects;
}

export function cleanEffects(rawList, kind) {
  const effects = [];
  for (const raw of rawList || []) {
    const effect = cleanEffect(raw);
    if (effect && TYPE_BY_KEY[effect.type].kinds.includes(kind)) effects.push(effect);
  }
  return ensureIds(effects.slice(0, MAX_EFFECTS));
}

// The preset whose settings are exactly the effect's, or null (changed settings).
export function matchingPreset(effect) {
  const kind = TYPE_BY_KEY[effect.type];
  for (const name of [effect.preset, ...kind.presetNames()]) {
    const values = kind.presetValues(name);
    if (values && kind.params.every((p) => values[p.key] === effect.params[p.key])) return name;
  }
  return null;
}

// "1. Reverb, Hall, on" or "2. EQ, your own settings (from Warm), off".
export function describeEffect(effect, number = null) {
  const kind = TYPE_BY_KEY[effect.type], preset = matchingPreset(effect);
  const setting = preset || `your own settings (from ${effect.preset || 'scratch'})`;
  const text = `${kind.name}, ${setting}, ${effect.on !== false ? 'on' : 'off'}`;
  return number !== null ? `${number}. ${text}` : text;
}

// Every setting in words: "Room size 70 percent, Decay time 2.6 seconds, ...".
export function describeSettings(effect) {
  const kind = TYPE_BY_KEY[effect.type];
  return kind.params.map((p) => {
    let label = p.label.split(' (')[0];
    for (const words of [' in dB', ' in hertz', ' in milliseconds', ' in seconds']) label = label.replace(words, '');
    return `${label} ${p.spoken(effect.params[p.key])}`;
  }).join(', ');
}

export function automatableParams(effect) { return TYPE_BY_KEY[effect.type].params.filter((p) => p.automatable); }

// "Mix (how much reverb)" becomes "Mix in percent (how much reverb)".
export function percentLabel(label) {
  const at = label.indexOf(' (');
  return at >= 0 ? `${label.slice(0, at)} in percent (${label.slice(at + 2)}` : `${label} in percent`;
}

export const copyEffects = (effects) => structuredClone(effects);
