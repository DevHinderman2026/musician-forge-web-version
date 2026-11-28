// Licence: this file follows the methods of FluidSynth (https://www.fluidsynth.org, by the FluidSynth
// team), which is under the GNU Lesser General Public License, version 2.1, so this file is under that
// licence too. It is a separate file that can be replaced, as that licence asks. The rest of Musician
// Forge Web Edition is under the MIT License.
// Reading a SoundFont (.sf2) file. This file, synth.js and the other engine
// files are written without import or export, so the very same file runs on
// the audio thread (an AudioWorklet), in the export worker, on the page and
// in the automated checks. Each adds its parts to one shared object, MFE.
//
// The reader follows the SoundFont 2.04 specification and the choices
// FluidSynth makes where the specification leaves room, because the Windows
// version plays through FluidSynth and the two should sound alike.

(function (MFE) {
  'use strict';

  // Generator numbers (SoundFont 2.04, section 8.1.2), plus FluidSynth's
  // extra one for pitch, which the pitch wheel is wired to.
  const GEN = {
    startAddrsOffset: 0, endAddrsOffset: 1, startloopAddrsOffset: 2, endloopAddrsOffset: 3,
    startAddrsCoarseOffset: 4, modLfoToPitch: 5, vibLfoToPitch: 6, modEnvToPitch: 7,
    initialFilterFc: 8, initialFilterQ: 9, modLfoToFilterFc: 10, modEnvToFilterFc: 11,
    endAddrsCoarseOffset: 12, modLfoToVolume: 13, chorusEffectsSend: 15, reverbEffectsSend: 16,
    pan: 17, delayModLFO: 21, freqModLFO: 22, delayVibLFO: 23, freqVibLFO: 24,
    delayModEnv: 25, attackModEnv: 26, holdModEnv: 27, decayModEnv: 28, sustainModEnv: 29,
    releaseModEnv: 30, keynumToModEnvHold: 31, keynumToModEnvDecay: 32,
    delayVolEnv: 33, attackVolEnv: 34, holdVolEnv: 35, decayVolEnv: 36, sustainVolEnv: 37,
    releaseVolEnv: 38, keynumToVolEnvHold: 39, keynumToVolEnvDecay: 40,
    instrument: 41, keyRange: 43, velRange: 44, startloopAddrsCoarseOffset: 45,
    keynum: 46, velocity: 47, initialAttenuation: 48, endloopAddrsCoarseOffset: 50,
    coarseTune: 51, fineTune: 52, sampleID: 53, sampleModes: 54, scaleTuning: 56,
    exclusiveClass: 57, overridingRootKey: 58, pitch: 59, balance: 60,
  };
  const GEN_COUNT = 61;

  // Default generator values (section 8.1.3).
  const GEN_DEFAULTS = new Float32Array(GEN_COUNT);
  GEN_DEFAULTS[GEN.initialFilterFc] = 13500;
  for (const g of [GEN.delayModLFO, GEN.delayVibLFO, GEN.delayModEnv, GEN.attackModEnv, GEN.holdModEnv, GEN.decayModEnv,
    GEN.releaseModEnv, GEN.delayVolEnv, GEN.attackVolEnv, GEN.holdVolEnv, GEN.decayVolEnv, GEN.releaseVolEnv]) GEN_DEFAULTS[g] = -12000;
  GEN_DEFAULTS[GEN.keynum] = -1; GEN_DEFAULTS[GEN.velocity] = -1;
  GEN_DEFAULTS[GEN.scaleTuning] = 100; GEN_DEFAULTS[GEN.overridingRootKey] = -1;

  // Generators that mean nothing in a preset zone and are left out there (section 8.5).
  const NOT_IN_PRESET = new Set([0, 1, 2, 3, 4, 12, 45, 46, 47, 50, 54, 57, 58]);

  // Modulator flags, as FluidSynth numbers them.
  const MOD = { NEGATIVE: 1, BIPOLAR: 2, CONCAVE: 4, CONVEX: 8, SWITCH: 12, CC: 16 };

  function text(view, at, length) {
    let s = '';
    for (let i = 0; i < length; i++) { const c = view.getUint8(at + i); if (!c) break; s += String.fromCharCode(c); }
    return s.trim();
  }

  // One modulator source word (section 8.2) as a source number and flags.
  function sourceOf(word) {
    let flags = 0;
    if (word & 0x80) flags |= MOD.CC;
    if (word & 0x100) flags |= MOD.NEGATIVE;
    if (word & 0x200) flags |= MOD.BIPOLAR;
    const type = (word >> 10) & 63;
    if (type === 1) flags |= MOD.CONCAVE; else if (type === 2) flags |= MOD.CONVEX; else if (type === 3) flags |= MOD.SWITCH;
    return { index: word & 127, flags, known: type <= 3 };
  }

  // Sources a SoundFont may name: general controllers 0, 2, 3, 10, 13, 14,
  // 16, and every MIDI controller except the ones kept for other jobs.
  function sourceAllowed(index, flags) {
    if (flags & MOD.CC) return !(index === 0 || index === 6 || index === 32 || index === 38 || (index >= 98 && index <= 101) || index >= 120);
    return index === 0 || index === 2 || index === 3 || index === 10 || index === 13 || index === 14 || index === 16;
  }

  class SoundFont {
    constructor(buffer, name) {
      this.name = name || '';
      this.buffer = buffer;
      const view = new DataView(buffer);
      const tag = (at) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
      if (buffer.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'sfbk') throw new Error('not a SoundFont');
      const chunks = {};
      const walk = (start, end) => {
        let at = start;
        while (at + 8 <= end) {
          const id = tag(at), size = view.getUint32(at + 4, true);
          if (id === 'LIST') walk(at + 12, Math.min(end, at + 8 + size));
          else chunks[id] = { at: at + 8, size: Math.min(size, buffer.byteLength - at - 8) };
          at += 8 + size + (size & 1);
        }
      };
      walk(12, buffer.byteLength);
      for (const need of ['smpl', 'phdr', 'pbag', 'pgen', 'inst', 'ibag', 'igen', 'shdr']) if (!chunks[need]) throw new Error('SoundFont is missing ' + need);
      const smpl = chunks.smpl;
      // The samples stay where they are in the file: 16-bit numbers read in place.
      this.data = (smpl.at % 2 === 0) ? new Int16Array(buffer, smpl.at, smpl.size >> 1) : new Int16Array(buffer.slice(smpl.at, smpl.at + (smpl.size & ~1)));
      this.title = chunks.INAM ? text(view, chunks.INAM.at, chunks.INAM.size) : '';

      // Samples.
      this.samples = [];
      const sh = chunks.shdr, total = this.data.length;
      for (let at = sh.at; at + 46 <= sh.at + sh.size - 46; at += 46) {
        const s = {
          name: text(view, at, 20), start: view.getUint32(at + 20, true), end: view.getUint32(at + 24, true),
          loopStart: view.getUint32(at + 28, true), loopEnd: view.getUint32(at + 32, true), rate: view.getUint32(at + 36, true),
          origPitch: view.getUint8(at + 40), pitchAdj: view.getInt8(at + 41), type: view.getUint16(at + 44, true), ok: true,
        };
        // The same tidying FluidSynth does when it loads a sample.
        if (s.type & 0x8000 || s.end > total || s.start + 1 >= s.end || !s.rate) s.ok = false;
        else {
          // The last sample a voice may read. FluidSynth, loading each sample by itself as the Windows
          // version asks it to, takes in the 46 silent samples the format puts after every sample, so
          // a sound that is not looped runs that little bit longer. The same is done here.
          s.end = Math.min(s.end - 1 + 46, total - 1);
          const end = s.end + 1;
          if (s.loopStart === s.loopEnd) s.loopStart = s.loopEnd = s.start;
          else if (s.loopStart > s.loopEnd) { const t = s.loopStart; s.loopStart = s.loopEnd; s.loopEnd = t; }
          if (s.loopStart < s.start || s.loopStart > end) s.loopStart = s.start;
          if (s.loopEnd < s.start || s.loopEnd > end) s.loopEnd = end;
          if (s.origPitch > 127) s.origPitch = 60;
        }
        this.samples.push(s);
      }

      const readZones = (bagChunk, genChunk, modChunk, firstBag, lastBag, isPreset) => {
        const zones = []; let global = null;
        for (let b = firstBag; b < lastBag; b++) {
          const bagAt = bagChunk.at + b * 4;
          const g0 = view.getUint16(bagAt, true), g1 = view.getUint16(bagAt + 4, true);
          const m0 = view.getUint16(bagAt + 2, true), m1 = view.getUint16(bagAt + 6, true);
          const zone = { keyLo: 0, keyHi: 127, velLo: 0, velHi: 127, ids: [], vals: [], mods: [], link: -1 };
          for (let g = g0; g < g1; g++) {
            const at = genChunk.at + g * 4;
            if (at + 4 > genChunk.at + genChunk.size) break;
            const id = view.getUint16(at, true);
            if (id === GEN.keyRange) { zone.keyLo = view.getUint8(at + 2); zone.keyHi = view.getUint8(at + 3); continue; }
            if (id === GEN.velRange) { zone.velLo = view.getUint8(at + 2); zone.velHi = view.getUint8(at + 3); continue; }
            if (id === (isPreset ? GEN.instrument : GEN.sampleID)) { zone.link = view.getUint16(at + 2, true); break; }
            if (id >= GEN.pitch || id === GEN.instrument || id === GEN.sampleID) continue;
            if (isPreset && NOT_IN_PRESET.has(id)) continue;
            const k = zone.ids.indexOf(id), v = view.getInt16(at + 2, true);
            if (k >= 0) zone.vals[k] = v; else { zone.ids.push(id); zone.vals.push(v); }
          }
          if (modChunk) {
            for (let m = m0; m < m1; m++) {
              const at = modChunk.at + m * 10;
              if (at + 10 > modChunk.at + modChunk.size) break;
              const s1 = sourceOf(view.getUint16(at, true)), dest = view.getUint16(at + 2, true);
              const s2 = sourceOf(view.getUint16(at + 6, true));
              let amount = view.getInt16(at + 4, true);
              const trans = view.getUint16(at + 8, true); // 0: as it is; 2: its absolute value (SoundFont 2.04)
              if ((trans !== 0 && trans !== 2) || !s1.known || !s2.known) amount = 0;
              if (dest >= GEN.pitch || (dest & 0x8000)) continue;
              if (!sourceAllowed(s1.index, s1.flags) || !sourceAllowed(s2.index, s2.flags)) continue;
              if (s1.index === 0 && !(s1.flags & MOD.CC)) continue; // no first source: it would never do anything
              if (s2.index === 0 && !(s2.flags & MOD.CC)) s2.flags = 0;
              const mod = { src1: s1.index, flags1: s1.flags, src2: s2.index, flags2: s2.flags, dest, amount, trans };
              const same = zone.mods.findIndex((x) => sameModulator(x, mod));
              if (same >= 0) zone.mods[same] = mod; else zone.mods.push(mod);
            }
          }
          if (zone.link < 0) { if (b === firstBag) global = zone; continue; } // a zone with nothing to play is global only when first
          zones.push(zone);
        }
        return { zones, global };
      };

      // Instruments.
      this.instruments = [];
      const ih = chunks.inst;
      const instCount = Math.floor(ih.size / 22) - 1;
      for (let i = 0; i < instCount; i++) {
        const at = ih.at + i * 22;
        const z = readZones(chunks.ibag, chunks.igen, chunks.imod, view.getUint16(at + 20, true), view.getUint16(at + 42, true), false);
        z.zones = z.zones.filter((zone) => this.samples[zone.link] && this.samples[zone.link].ok);
        this.instruments.push({ name: text(view, at, 20), zones: z.zones, global: z.global });
      }

      // Presets, each with the list of sounds a note can start: every
      // instrument zone a preset zone reaches, with the keys and velocities
      // both of them allow.
      this.presets = [];
      const ph = chunks.phdr;
      const presetCount = Math.floor(ph.size / 38) - 1;
      for (let i = 0; i < presetCount; i++) {
        const at = ph.at + i * 38;
        const z = readZones(chunks.pbag, chunks.pgen, chunks.pmod, view.getUint16(at + 24, true), view.getUint16(at + 62, true), true);
        const preset = { name: text(view, at, 20), program: view.getUint16(at + 20, true), bank: view.getUint16(at + 22, true), global: z.global, voices: [] };
        // (Last zone first, in both lists: the order FluidSynth starts a note's voices in. It only
        // matters for which voice slot each one takes, but the two then agree to the sample.)
        for (let a = z.zones.length - 1; a >= 0; a--) {
          const pz = z.zones[a];
          const inst = this.instruments[pz.link];
          if (!inst) continue;
          for (let b = inst.zones.length - 1; b >= 0; b--) {
            const iz = inst.zones[b];
            const keyLo = Math.max(pz.keyLo, iz.keyLo), keyHi = Math.min(pz.keyHi, iz.keyHi);
            const velLo = Math.max(pz.velLo, iz.velLo), velHi = Math.min(pz.velHi, iz.velHi);
            if (keyLo > keyHi || velLo > velHi) continue;
            preset.voices.push({ keyLo, keyHi, velLo, velHi, pz, pg: z.global, iz, ig: inst.global, sample: this.samples[iz.link], gens: null, mods: null });
          }
        }
        this.presets.push(preset);
      }
    }

    // The notes a preset has a sound for (Windows' sf2keys.py), for the
    // table of stand-in drum sounds.
    keysOf(preset) {
      const keys = new Set();
      for (const v of preset.voices) for (let k = v.keyLo; k <= v.keyHi; k++) keys.add(k);
      return keys;
    }
  }

  function sameModulator(a, b) {
    return a.dest === b.dest && a.src1 === b.src1 && a.src2 === b.src2 && a.flags1 === b.flags1 && a.flags2 === b.flags2;
  }

  MFE.GEN = GEN; MFE.GEN_COUNT = GEN_COUNT; MFE.GEN_DEFAULTS = GEN_DEFAULTS; MFE.MOD = MOD;
  MFE.SoundFont = SoundFont; MFE.sameModulator = sameModulator;
})(globalThis.MFE = globalThis.MFE || {});
