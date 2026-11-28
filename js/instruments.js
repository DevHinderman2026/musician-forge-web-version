// Grouping the SoundFont's instruments into the General MIDI families, as
// Windows does (instruments.py): first pick a family (Piano, Guitar, Bass,
// Drum Kits), then an instrument in it.

export const FAMILIES = [
  'Piano', 'Chromatic Percussion', 'Organ', 'Guitar', 'Bass', 'Strings', 'Ensemble', 'Brass',
  'Reed', 'Pipe', 'Synth Lead', 'Synth Pad', 'Synth Effects', 'Ethnic', 'Percussive', 'Sound Effects',
];
export const DRUM_FAMILY = 'Drum Kits';
export const GUITAR_PACK_BANKS = [40, 41];
// GeneralUser GS keeps a second copy of its drum kits on bank 120. They
// belong with the drum kits, and a copy whose real kit (bank 128, the same
// program) is there is not listed at all.
export const DRUM_COPY_BANKS = [120];
export const FORGE_BANK = 100; // Musician Forge's own instruments

export function familyOf(preset) {
  if (preset.bank === 128 || DRUM_COPY_BANKS.includes(preset.bank)) return DRUM_FAMILY;
  if (GUITAR_PACK_BANKS.includes(preset.bank)) return 'Guitar';
  return FAMILIES[Math.max(0, Math.min(127, preset.program)) >> 3];
}

// [[family, [presets]]] in General MIDI order, drum kits last; empty families left out.
export function groupPresets(presets) {
  const groups = new Map();
  const kits = new Set(presets.filter((p) => p.bank === 128).map((p) => p.program));
  for (const p of presets) {
    if (DRUM_COPY_BANKS.includes(p.bank) && kits.has(p.program)) continue;
    const f = familyOf(p);
    if (!groups.has(f)) groups.set(f, []);
    groups.get(f).push(p);
  }
  const out = [];
  for (const f of [...FAMILIES, DRUM_FAMILY]) if (groups.has(f)) out.push([f, groups.get(f).sort((a, b) => a.program - b.program || a.bank - b.bank)]);
  return out;
}

export function findPreset(presets, bank, program) { return presets.find((p) => p.bank === bank && p.program === program) || null; }

// Name for lists; variations in other banks get their bank number.
export function describePreset(preset) {
  if ([0, 128, FORGE_BANK, ...GUITAR_PACK_BANKS].includes(preset.bank)) return preset.name;
  return `${preset.name} (variation ${preset.bank})`;
}

export function isKit(instrument) { return !!instrument && instrument.bank === 128; }
