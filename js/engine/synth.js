// Licence: this file follows the methods of FluidSynth (https://www.fluidsynth.org, by the FluidSynth
// team), which is under the GNU Lesser General Public License, version 2.1, so this file is under that
// licence too. It is a separate file that can be replaced, as that licence asks. The rest of Musician
// Forge Web Edition is under the MIT License.
// Musician Forge's own SoundFont synthesizer. The Windows version plays
// through FluidSynth; this plays the same SoundFonts in plain JavaScript and
// follows FluidSynth's way of doing each step (envelopes, filter, modulators,
// loudness and pan tables, 64-sample blocks), so a song sounds the same in
// both. tools/synth-check compares its output with real FluidSynth.
//
// Like sf2.js it uses no import or export, so one file serves the audio
// thread, the export worker and the checks.

(function (MFE) {
  'use strict';
  const { GEN, GEN_COUNT, GEN_DEFAULTS, MOD, sameModulator } = MFE;

  const BLOCK = 64; // samples made at a time; envelopes and LFOs move once a block
  const NOISE_FLOOR = 2e-7;
  const SAMPLE_SCALE = 256 / 8388607; // 16-bit samples as FluidSynth reads them (24-bit, then normalized)
  // Envelope sections.
  const DELAY = 0, ATTACK = 1, HOLD = 2, DECAY = 3, SUSTAIN = 4, RELEASE = 5, FINISHED = 6;
  const FOREVER = 0xffffffff;
  const F001 = Math.fround(0.001);
  // Voice states.
  const ON = 0, SUSTAINED = 1, RELEASED = 2;

  // ---- Tables, built the way FluidSynth builds its own ----------------------
  const CB_AMP = new Float64Array(1441);
  for (let i = 0; i < 1441; i++) CB_AMP[i] = Math.pow(10, i / -200);
  // Which FluidSynth this follows. Musician Forge for Windows plays through FluidSynth 2.5.7, so that is what a
  // song is played with. FluidSynth 2.3.4 is kept as well (MFE.legacyFluid(true)), because that is the version this
  // synthesizer can be checked against sample by sample (tools/synth-check); the two differ in the places marked
  // LEGACY below: 2.4 and 2.5 changed how modulators are scaled, let the sample run on silently through a volume
  // envelope's delay, smoothed the filter in another way, and retuned the reverb and chorus.
  let LEGACY = false;
  function cbToAmp(cb) { return cb < 0 ? (LEGACY ? 1 : Math.pow(10, cb / -200)) : cb >= 1441 ? 0 : CB_AMP[cb | 0]; }

  const CONCAVE = new Float64Array(128), CONVEX = new Float64Array(128);
  CONCAVE[127] = 1; CONVEX[127] = 1;
  for (let i = 1; i < 127; i++) {
    const x = (-200 / 960) * Math.log10((i * i) / (127 * 127));
    CONVEX[i] = 1 - x; CONCAVE[127 - i] = x;
  }
  // FluidSynth reads between two entries of these tables in a straight line.
  function concave(v) { if (v < 0) return 0; const i = v | 0; return i + 1 >= 128 ? 1 : CONCAVE[i] + (CONCAVE[i + 1] - CONCAVE[i]) * (v - i); }
  function convex(v) { if (v < 0) return 0; const i = v | 0; return i + 1 >= 128 ? 1 : CONVEX[i] + (CONVEX[i + 1] - CONVEX[i]) * (v - i); }

  const PAN = new Float64Array(1002);
  for (let i = 0; i < 1002; i++) PAN[i] = Math.sin(i * (Math.PI / 2 / 1001));
  function panGain(c, left) { if (left) c = -c; return c <= -500 ? 0 : c >= 500 ? 1 : PAN[(c | 0) + 500]; }

  const CT2HZ = new Float64Array(1200);
  for (let i = 0; i < 1200; i++) CT2HZ[i] = 6.875 * Math.pow(2, i / 1200);
  // Cents to hertz, whole cents only, as FluidSynth's table gives them.
  function centsToHz(cents) {
    if (LEGACY) {
      if (cents < 0) return 8.176 * Math.pow(2, cents / 1200);
      const c = (cents | 0) + 300;
      return Math.pow(2, Math.floor(c / 1200)) * CT2HZ[c % 1200];
    }
    const c = (cents | 0) + 300;
    let fac = Math.trunc(c / 1200), rem = c % 1200;
    if (rem < 0) { rem += 1200; fac -= 1; }
    return fac >= 0 ? Math.pow(2, fac & 31) * CT2HZ[rem] : CT2HZ[rem] / Math.pow(2, (-fac) & 31);
  }
  function filterHz(cents) { return centsToHz(cents >= 13500 ? 13500 : cents < 1500 ? 1500 : cents); }
  function lfoHz(cents) { return LEGACY ? 8.176 * Math.pow(2, cents / 1200) : centsToHz(cents); }
  const hzToCents = (hz) => 6900 + (1200 / Math.LN2) * Math.log(hz / 440);
  const Q_MIN = 0.001;
  function tcDelay(tc) { return tc <= -32768 ? 0 : Math.pow(2, Math.max(-12000, Math.min(5000, tc)) / 1200); }
  function tcAttack(tc) { return tc <= -32768 ? 0 : Math.pow(2, Math.max(-12000, Math.min(8000, tc)) / 1200); }

  // Four-point interpolation, 256 steps between two samples.
  const INTERP = new Float64Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const x = i / 256;
    INTERP[i * 4] = x * (-0.5 + x * (1 - 0.5 * x));
    INTERP[i * 4 + 1] = 1 + x * x * (1.5 * x - 2.5);
    INTERP[i * 4 + 2] = x * (0.5 + x * (2 - 1.5 * x));
    INTERP[i * 4 + 3] = 0.5 * x * x * (x - 1);
  }

  // ---- The default modulators (SoundFont 2.04 section 8.4, as FluidSynth sets them) ----
  const mod = (src1, flags1, src2, flags2, dest, amount) => ({ src1, flags1, src2, flags2, dest, amount });
  const VEL_TO_FILTER = mod(2, MOD.NEGATIVE, 2, MOD.SWITCH, GEN.initialFilterFc, -2400);
  const DEFAULT_MODS = [
    mod(2, MOD.CONCAVE | MOD.NEGATIVE, 0, 0, GEN.initialAttenuation, 960), // velocity to loudness
    VEL_TO_FILTER, // velocity to filter: FluidSynth keeps it but lets it do nothing
    mod(13, 0, 0, 0, GEN.vibLfoToPitch, 50), // channel pressure to vibrato
    mod(1, MOD.CC, 0, 0, GEN.vibLfoToPitch, 50), // modulation wheel to vibrato
    mod(7, MOD.CC | MOD.CONCAVE | MOD.NEGATIVE, 0, 0, GEN.initialAttenuation, 960), // volume
    mod(10, MOD.CC | MOD.BIPOLAR, 0, 0, GEN.pan, 500), // pan
    mod(11, MOD.CC | MOD.CONCAVE | MOD.NEGATIVE, 0, 0, GEN.initialAttenuation, 960), // expression
    mod(91, MOD.CC, 0, 0, GEN.reverbEffectsSend, 200), // reverb send
    mod(93, MOD.CC, 0, 0, GEN.chorusEffectsSend, 200), // chorus send
    mod(14, MOD.BIPOLAR, 16, 0, GEN.pitch, 12700), // pitch wheel, by its range
    mod(8, MOD.CC | MOD.CONCAVE | MOD.BIPOLAR, 0, 0, GEN.balance, 960), // balance
  ];

  let srcRange = 128;
  function sourceValue(index, flags, ch, v) {
    srcRange = 128;
    if (flags & MOD.CC) {
      let val = ch.cc[index];
      if (LEGACY && (index === 10 || index === 8)) { srcRange = 126; val -= 1; if (val < 0) val = 0; }
      return val;
    }
    switch (index) {
      case 0: return srcRange;
      case 2: return v.actualVel;
      case 3: return v.actualKey;
      case 10: return ch.keyPressure ? ch.keyPressure[v.key] : 0;
      case 13: return ch.pressure;
      case 14: srcRange = 16384; return ch.bend;
      case 16: return ch.bendRange;
      default: return 0;
    }
  }
  // How a controller's value becomes a number from 0 to 1 (or -1 to 1), as FluidSynth 2.5 works it out.
  function shapeNow(val, flags, range) {
    const n = val / range, inv = 1 - 1 / range - n, top = (range - 1) / range;
    const map = flags & 12;
    let v;
    if (!(flags & 2)) {
      v = (flags & 1) ? inv : n;
      if (map === 12) v = v >= 0.5 ? 1 : 0;
      else if (map === 4) v = Math.min(concave(128 * v), top);
      else if (map === 8) v = Math.min(convex(128 * v), top);
      return v;
    }
    if (flags & 1) v = inv === top ? inv : -1 + 2 * inv; else v = n === top ? n : -1 + 2 * n;
    if (map === 12) v = v >= 0 ? 1 : -1;
    else if (map === 4) v = v >= 0 ? Math.min(concave(128 * v), top) : -concave(128 * -v);
    else if (map === 8) v = v >= 0 ? Math.min(convex(128 * v), top) : -convex(128 * -v);
    return v;
  }
  function shape(val, flags, range) {
    const n = val / range;
    switch (flags & 15) {
      case 0: return n;
      case 1: return 1 - n;
      case 2: return -1 + 2 * n;
      case 3: return 1 - 2 * n;
      case 4: return concave(127 * n);
      case 5: return concave(127 * (1 - n));
      case 6: return n > 0.5 ? concave(127 * 2 * (n - 0.5)) : -concave(127 * 2 * (0.5 - n));
      case 7: return n > 0.5 ? -concave(127 * 2 * (n - 0.5)) : concave(127 * 2 * (0.5 - n));
      case 8: return convex(127 * n);
      case 9: return convex(127 * (1 - n));
      case 10: return n > 0.5 ? convex(127 * 2 * (n - 0.5)) : -convex(127 * 2 * (0.5 - n));
      case 11: return n > 0.5 ? -convex(127 * 2 * (n - 0.5)) : convex(127 * 2 * (0.5 - n));
      case 12: return n >= 0.5 ? 1 : 0;
      case 13: return n >= 0.5 ? 0 : 1;
      case 14: return n >= 0.5 ? 1 : -1;
      default: return n >= 0.5 ? -1 : 1;
    }
  }
  function modValue(m, ch, v) {
    if (m.dest === GEN.initialFilterFc && sameModulator(m, VEL_TO_FILTER)) return 0;
    if (!LEGACY) {
      let a = 1, b = 1;
      if (m.src1 !== 0) { a = sourceValue(m.src1, m.flags1, ch, v); a = shapeNow(a, m.flags1, srcRange); }
      if (m.src2 !== 0) { b = sourceValue(m.src2, m.flags2, ch, v); b = shapeNow(b, m.flags2, srcRange); }
      const out = m.amount * a * b;
      return m.trans === 2 ? Math.abs(out) : out;
    }
    if (m.trans === 2) return 0; // (FluidSynth 2.3 leaves an absolute-value modulator out)
    let v1 = sourceValue(m.src1, m.flags1, ch, v);
    v1 = shape(v1, m.flags1, srcRange);
    if (v1 === 0) return 0;
    let v2 = 1;
    if (m.src2 > 0) { v2 = sourceValue(m.src2, m.flags2, ch, v); v2 = shape(v2, m.flags2, srcRange); }
    return m.amount * v1 * v2;
  }

  // The generators and modulators a note starts with, worked out once for
  // each sound of a preset: instrument values replace the defaults, preset
  // values are added on top (section 9.4).
  function prepareZone(vz) {
    const g = new Float32Array(GEN_DEFAULTS);
    const set = (zone, skip) => { if (!zone) return; for (let i = 0; i < zone.ids.length; i++) if (!skip || !skip.ids.includes(zone.ids[i])) g[zone.ids[i]] = zone.vals[i]; };
    const add = (zone, skip) => { if (!zone) return; for (let i = 0; i < zone.ids.length; i++) if (!skip || !skip.ids.includes(zone.ids[i])) g[zone.ids[i]] += zone.vals[i]; };
    set(vz.ig, vz.iz); set(vz.iz, null);
    add(vz.pg, vz.pz); add(vz.pz, null);
    vz.gens = g;
    const mods = DEFAULT_MODS.map((m) => ({ ...m }));
    const level = (local, global, overwrite) => {
      const list = local ? local.mods.slice() : [];
      if (global) for (const gm of global.mods) if (!(local && local.mods.some((x) => sameModulator(x, gm)))) list.push(gm);
      const limit = mods.length;
      for (const m of list) {
        if (!overwrite && m.amount === 0) continue;
        let found = -1;
        for (let i = 0; i < limit; i++) if (sameModulator(mods[i], m)) { found = i; break; }
        if (found >= 0) { if (overwrite) mods[found].amount = m.amount; else mods[found].amount += m.amount; } else if (mods.length < 64) mods.push({ ...m });
      }
    };
    level(vz.iz, vz.ig, true);
    level(vz.pz, vz.pg, false);
    vz.mods = mods;
  }

  // ---- One voice: one sample being played for one note -----------------------
  class Voice {
    constructor(synth) {
      this.synth = synth;
      this.gens = new Float64Array(GEN_COUNT); // (FluidSynth keeps these as doubles; a pitch a hair under a whole cent must stay there)
      this.genMod = new Float64Array(GEN_COUNT);
      this.veCount = new Float64Array(7); this.veCoeff = new Float64Array(7); this.veIncr = new Float64Array(7); this.veMin = new Float64Array(7); this.veMax = new Float64Array(7);
      this.meCount = new Float64Array(7); this.meCoeff = new Float64Array(7); this.meIncr = new Float64Array(7); this.meMin = new Float64Array(7); this.meMax = new Float64Array(7);
      this.active = false;
      this.curL = 0; this.curR = 0; this.curRev = 0; this.curCho = 0;
    }

    start(ch, chan, key, vel, vz, id) {
      const synth = this.synth, rate = synth.sampleRate, sample = vz.sample;
      if (!vz.gens) prepareZone(vz);
      this.ch = ch; this.chan = chan; this.key = key; this.vel = vel; this.id = id; this.vz = vz; this.mods = vz.mods;
      this.sample = sample; this.data = vz.font.data;
      this.state = ON; this.ticks = 0; this.noteoffTicks = 0; this.age = synth.clock;
      const g = this.gens; g.set(vz.gens);
      this.offsets = ch.genOffsets;
      // The key and velocity the sound is worked out from: a zone can fix either.
      this.actualKey = g[GEN.keynum] >= 0 ? g[GEN.keynum] | 0 : key;
      this.actualVel = g[GEN.velocity] > 0 ? g[GEN.velocity] | 0 : vel;
      // Tuning: where the sample was recorded, and the pitch of this key.
      const root = (g[GEN.overridingRootKey] > -1 ? g[GEN.overridingRootKey] : sample.origPitch) * 100 - sample.pitchAdj;
      this.rootHz = centsToHz(root) * (rate / sample.rate);
      g[GEN.pitch] = g[GEN.scaleTuning] * (this.actualKey - root / 100) + root;
      this._modulate();
      const val = (id2) => g[id2] + this.genMod[id2] + this.offsets[id2];
      // Where in the sample to play, and whether it loops.
      let start = sample.start + (val(GEN.startAddrsOffset) | 0) + 32768 * (val(GEN.startAddrsCoarseOffset) | 0);
      let end = sample.end + (val(GEN.endAddrsOffset) | 0) + 32768 * (val(GEN.endAddrsCoarseOffset) | 0);
      let loopStart = sample.loopStart + (val(GEN.startloopAddrsOffset) | 0) + 32768 * (val(GEN.startloopAddrsCoarseOffset) | 0);
      let loopEnd = sample.loopEnd + (val(GEN.endloopAddrsOffset) | 0) + 32768 * (val(GEN.endloopAddrsCoarseOffset) | 0);
      const lo = sample.start, hi = sample.end;
      start = Math.max(lo, Math.min(hi, start)); end = Math.max(lo, Math.min(hi, end));
      if (start > end) { const t = start; start = end; end = t; }
      if (start === end) return false;
      const m = g[GEN.sampleModes] | 0;
      let mode = m === 1 ? 1 : m === 3 ? 3 : (m === 2 && !LEGACY) ? 2 : 0; // 1 loops for good, 3 loops until the key is let go, 2 starts when the key is let go
      if (mode === 2) { this.waiting = true; mode = 0; } else this.waiting = false;
      if (mode) {
        loopStart = Math.max(lo, Math.min(hi + 1, loopStart)); loopEnd = Math.max(lo, Math.min(hi + 1, loopEnd));
        if (loopStart > loopEnd) { const t = loopStart; loopStart = loopEnd; loopEnd = t; }
        if (loopEnd < loopStart + 2 || hi + 1 - lo < 2) mode = 0;
      }
      this.start_ = start; this.end = end; this.loopStart = loopStart; this.loopEnd = loopEnd; this.mode = mode;
      this.idx = start; this.frac = 0; this.hasLooped = false;
      this.amp = 0; this.ampIncr = 0;
      // Envelopes.
      const bufs = (seconds) => Math.floor(rate * seconds / BLOCK);
      const holdDecay = (base, keyTo, decay) => {
        let tc = val(base) + val(keyTo) * (60 - this.actualKey);
        if (decay) { if (tc > 8000) tc = 8000; } else { if (tc > 5000) tc = 5000; if (tc <= -32768) return 0; }
        if (tc < -12000) tc = -12000;
        return Math.floor(rate * Math.pow(2, tc / 1200) / BLOCK + 0.5);
      };
      const env = (C, K, I, MN, MX, base, releaseMax) => {
        C[DELAY] = bufs(tcDelay(Math.max(-12000, Math.min(5000, val(base))))); K[DELAY] = 0; I[DELAY] = 0; MN[DELAY] = -1; MX[DELAY] = 1;
        const a = 1 + bufs(tcAttack(Math.max(-12000, Math.min(8000, val(base + 1)))));
        C[ATTACK] = a; K[ATTACK] = 1; I[ATTACK] = Math.fround(1 / a); MN[ATTACK] = -1; MX[ATTACK] = 1;
        C[HOLD] = holdDecay(base + 2, base + 6, false); K[HOLD] = 1; I[HOLD] = 0; MN[HOLD] = -1; MX[HOLD] = 2;
        const d = holdDecay(base + 3, base + 7, true);
        // (FluidSynth works these steps out in single precision; doing the same keeps the two in step.)
        C[DECAY] = d; K[DECAY] = 1; I[DECAY] = d ? Math.fround(-1 / d) : 0; MN[DECAY] = Math.max(0, Math.min(1, 1 - F001 * val(base + 4))); MX[DECAY] = 2;
        C[SUSTAIN] = FOREVER; K[SUSTAIN] = 1; I[SUSTAIN] = 0; MN[SUSTAIN] = -1; MX[SUSTAIN] = 2;
        C[FINISHED] = FOREVER; K[FINISHED] = 0; I[FINISHED] = 0; MN[FINISHED] = -1; MX[FINISHED] = 1;
        this._release(C, K, I, MN, MX, val(base + 5), releaseMax);
      };
      env(this.veCount, this.veCoeff, this.veIncr, this.veMin, this.veMax, GEN.delayVolEnv, 1);
      env(this.meCount, this.meCoeff, this.meIncr, this.meMin, this.meMax, GEN.delayModEnv, 2);
      this.veSection = DELAY; this.veN = 0; this.veVal = 0;
      this.meSection = DELAY; this.meN = 0; this.meVal = 0;
      // LFOs.
      this.mlVal = 0; this.mlDelay = rate * tcDelay(Math.max(-12000, Math.min(5000, val(GEN.delayModLFO))));
      this.mlIncr = 4 * BLOCK * lfoHz(Math.max(-16000, Math.min(4500, val(GEN.freqModLFO)))) / rate;
      this.vlVal = 0; this.vlDelay = rate * tcDelay(Math.max(-12000, Math.min(5000, val(GEN.delayVibLFO))));
      this.vlIncr = 4 * BLOCK * lfoHz(Math.max(-16000, Math.min(4500, val(GEN.freqVibLFO)))) / rate;
      // Filter.
      this.hist1 = 0; this.hist2 = 0; this.lastFres = -1; this.filterStartup = true; this.coefCount = 0;
      this.fres = NaN; this.fastOff = 0;
      this.lastQ = 0; this.qLin = NaN; this.qIncr = 0; this.qIncrCount = 0; this.fresIncr = 0; this.fresIncrCount = 0; this.fresBase = 13500;
      this.a1 = 0; this.a2 = 0; this.b02 = 0; this.b1 = 0; this.compensate = false;
      this.exclusive = g[GEN.exclusiveClass] | 0;
      this._params();
      // (The four output levels are not reset: FluidSynth moves each from where the voice slot's last
      // note left it to the new note's level over the first block, and so does this.)
      this.active = true;
      return true;
    }

    _release(C, K, I, MN, MX, tc, max) {
      const n = 1 + Math.floor(this.synth.sampleRate * tcAttack(Math.max(max === 1 ? -7200 : -12000, Math.min(8000, tc))) / BLOCK);
      C[RELEASE] = n; K[RELEASE] = 1; I[RELEASE] = Math.fround(-1 / n); MN[RELEASE] = 0; MX[RELEASE] = max;
    }

    // Add up what every modulator gives each generator.
    _modulate() {
      const gm = this.genMod; gm.fill(0);
      const mods = this.mods, ch = this.ch;
      for (let i = 0; i < mods.length; i++) { const m = mods[i]; if (m.amount !== 0) gm[m.dest] += modValue(m, ch, this); }
    }

    // The values the sound is made from, out of the generators.
    _params() {
      const g = this.gens, gm = this.genMod, o = this.offsets, synth = this.synth;
      const val = (id) => g[id] + gm[id] + o[id];
      const clip = (x, a, b) => (x < a ? a : x > b ? b : x);
      this.attenuation = clip(g[GEN.initialAttenuation] * 0.4 + gm[GEN.initialAttenuation] + o[GEN.initialAttenuation], 0, 1440);
      this.pitch = val(GEN.pitch) + 100 * val(GEN.coarseTune) + val(GEN.fineTune);
      this.mlToPitch = clip(val(GEN.modLfoToPitch), -12000, 12000);
      this.vlToPitch = clip(val(GEN.vibLfoToPitch), -12000, 12000);
      this.meToPitch = clip(val(GEN.modEnvToPitch), -12000, 12000);
      this.mlToFc = clip(val(GEN.modLfoToFilterFc), -12000, 12000);
      this.meToFc = clip(val(GEN.modEnvToFilterFc), -12000, 12000);
      this.mlToVol = clip(val(GEN.modLfoToVolume), -960, 960);
      const fres = val(GEN.initialFilterFc);
      let q = clip(val(GEN.initialFilterQ) / 10, 0, 96) - 3.01;
      q = Math.pow(10, q / 20);
      if (LEGACY) { if (fres !== this.fres || q !== this.qLin) { this.fres = fres; this.qLin = q; this.filterGain = 1 / Math.sqrt(q); this.lastFres = -1; } } else {
        this.fresBase = clip(fres, 1500, 13500);
        if (q !== this.qLin) {
          this.qLin = q;
          if (this.filterStartup) { this.lastQ = q; this.qIncrCount = 0; } else {
            if (q >= Q_MIN && this.lastQ < Q_MIN) this.lastQ = Q_MIN;
            this.qIncr = (q - this.lastQ) / BLOCK; this.qIncrCount = BLOCK;
          }
        }
      }
      const pan = val(GEN.pan), bal = val(GEN.balance);
      const balL = bal <= 0 ? 1 : cbToAmp(bal), balR = bal >= 0 ? 1 : cbToAmp(-bal);
      const scale = synth.gain * (LEGACY ? SAMPLE_SCALE : 1 / 32768);
      this.ampL = scale * panGain(pan, true) * balL;
      this.ampR = scale * panGain(pan, false) * balR;
      this.ampRev = scale * clip(val(GEN.reverbEffectsSend) / 1000, 0, 1);
      this.ampCho = scale * clip(val(GEN.chorusEffectsSend) / 1000, 0, 1);
    }

    // A controller moved: work the modulators out again.
    controllerChanged() { this._modulate(); this._params(); }

    noteOff() {
      const min = this.synth.minNoteTicks;
      if (min > this.ticks) { this.noteoffTicks = min; this.state = RELEASED; return; }
      this._noteoffNow();
    }
    _noteoffNow() {
      this.noteoffTicks = 0; this.state = RELEASED;
      if (this.veSection === ATTACK && this.veVal > 0) {
        // Let go while still fading in: carry the loudness over to the release curve.
        const lfo = this.mlVal * -this.mlToVol;
        const amp = this.veVal * cbToAmp(lfo);
        let v = -(((-200 / Math.LN10) * Math.log(amp) - lfo) / 960 - 1);
        this.veVal = v < 0 ? 0 : v > 1 ? 1 : v;
      }
      if (this.meSection === ATTACK && this.meVal > 0) { const v = convex(127 * this.meVal); this.meVal = v < 0 ? 0 : v > 1 ? 1 : v; }
      if (this.veSection < RELEASE) { this.veSection = RELEASE; this.veN = 0; }
      if (this.meSection < RELEASE) { this.meSection = RELEASE; this.meN = 0; }
    }
    // Cut short by another note of its exclusive class (a closed hi-hat ending an open one).
    killExclusive() {
      this.exclusive = 0;
      this._release(this.veCount, this.veCoeff, this.veIncr, this.veMin, this.veMax, -200, 1);
      this._release(this.meCount, this.meCoeff, this.meIncr, this.meMin, this.meMax, -200, 2);
      this.noteOff();
    }
    // Stop at once, over one block so nothing clicks.
    off() { this.state = RELEASED; if (!this.fastOff) this.fastOff = 1; }

    // Make one block of the voice's sound. Returns the number of samples
    // made, 0 when the voice has ended, or -1 when it is silent for now.
    render(buf) {
      if (this.fastOff === 2 || (this.fastOff === 1 && this.amp === 0)) return 0;
      if (this.noteoffTicks !== 0 && this.ticks >= this.noteoffTicks) this._noteoffNow();
      const ticks = this.ticks; this.ticks += BLOCK;
      // Volume envelope.
      let sec = this.veSection;
      while (this.veN >= this.veCount[sec]) { if (sec === DECAY) this.veVal = this.veMin[sec] * this.veCoeff[sec]; sec++; this.veN = 0; }
      let x = this.veCoeff[sec] * this.veVal + this.veIncr[sec];
      if (x < this.veMin[sec]) { x = this.veMin[sec]; sec++; this.veN = 0; } else if (x > this.veMax[sec]) { x = this.veMax[sec]; sec++; this.veN = 0; } else this.veN++;
      this.veVal = x; this.veSection = sec;
      if (sec === FINISHED) return 0;
      const volSection = sec, volVal = x;
      // Modulation envelope.
      sec = this.meSection;
      while (this.meN >= this.meCount[sec]) { sec++; this.meN = 0; }
      x = this.meCoeff[sec] * this.meVal + this.meIncr[sec];
      if (x < this.meMin[sec]) { x = this.meMin[sec]; sec++; this.meN = 0; } else if (x > this.meMax[sec]) { x = this.meMax[sec]; sec++; this.meN = 0; } else this.meN++;
      this.meVal = x; this.meSection = sec;
      // LFOs: triangles.
      if (ticks >= this.mlDelay) {
        this.mlVal += this.mlIncr;
        if (this.mlVal > 1) { this.mlIncr = -this.mlIncr; this.mlVal = 2 - this.mlVal; } else if (this.mlVal < -1) { this.mlIncr = -this.mlIncr; this.mlVal = -2 - this.mlVal; }
      }
      if (ticks >= this.vlDelay) {
        this.vlVal += this.vlIncr;
        if (this.vlVal > 1) { this.vlIncr = -this.vlIncr; this.vlVal = 2 - this.vlVal; } else if (this.vlVal < -1) { this.vlIncr = -this.vlIncr; this.vlVal = -2 - this.vlVal; }
      }
      // Loudness for this block.
      if (!LEGACY) return this._renderNow(buf, volSection, volVal);
      if (volSection === DELAY) return -1;
      let target;
      if (volSection === ATTACK) target = cbToAmp(this.attenuation) * cbToAmp(this.mlVal * -this.mlToVol) * volVal;
      else {
        target = cbToAmp(this.attenuation) * cbToAmp(960 * (1 - volVal) + this.mlVal * -this.mlToVol);
        if (cbToAmp(this.attenuation) * volVal < this.synth.noiseFloor) return 0;
      }
      if (this.fastOff === 1) { target = 0; this.fastOff = 2; }
      this.ampIncr = (target - this.amp) / BLOCK;
      if (this.amp === 0 && this.ampIncr === 0) return -1;
      // Speed through the sample for this block.
      const meVal = this.meSection === ATTACK ? convex(127 * this.meVal) : this.meVal;
      let incr = centsToHz(this.pitch + this.mlVal * this.mlToPitch + this.vlVal * this.vlToPitch + meVal * this.meToPitch) / this.rootHz;
      if (incr === 0) incr = 1e-9;
      const looping = this.mode === 1 || (this.mode === 3 && volSection < RELEASE);
      const count = this._interpolate(buf, looping, incr);
      // The low-pass filter every SoundFont voice has.
      let fres = filterHz(this.fres + this.mlVal * this.mlToFc + meVal * this.meToFc);
      const rate = this.synth.sampleRate;
      if (fres > 0.45 * rate) fres = 0.45 * rate; else if (fres < 5) fres = 5;
      if (Math.abs(fres - this.lastFres) > 0.01) {
        this.lastFres = fres;
        const omega = 2 * Math.PI * (fres / rate), sn = Math.sin(omega), cs = Math.cos(omega);
        const alpha = sn / (2 * this.qLin), a0 = 1 / (1 + alpha);
        const a1 = -2 * cs * a0, a2 = (1 - alpha) * a0, b1 = (1 - cs) * a0 * this.filterGain, b02 = b1 * 0.5;
        this.compensate = false;
        if (this.filterStartup) { this.a1 = a1; this.a2 = a2; this.b02 = b02; this.b1 = b1; this.coefCount = 0; this.filterStartup = false; } else {
          this.a1Incr = (a1 - this.a1) / BLOCK; this.a2Incr = (a2 - this.a2) / BLOCK; this.b02Incr = (b02 - this.b02) / BLOCK; this.b1Incr = (b1 - this.b1) / BLOCK;
          if (Math.abs(this.b02) > 0.0001) { const quota = b02 / this.b02; this.compensate = quota < 0.5 || quota > 2; }
          this.coefCount = BLOCK;
        }
      }
      let h1 = this.hist1, h2 = this.hist2, a1 = this.a1, a2 = this.a2, b02 = this.b02, b1 = this.b1;
      if (Math.abs(h1) < 1e-20) h1 = 0;
      if (this.coefCount > 0) {
        let n = this.coefCount;
        const a1i = this.a1Incr, a2i = this.a2Incr, b02i = this.b02Incr, b1i = this.b1Incr, comp = this.compensate;
        for (let i = 0; i < count; i++) {
          const c = buf[i] - a1 * h1 - a2 * h2;
          buf[i] = b02 * (c + h2) + b1 * h1;
          h2 = h1; h1 = c;
          if (n-- > 0) {
            const old = b02;
            a1 += a1i; a2 += a2i; b02 += b02i; b1 += b1i;
            if (comp && Math.abs(b02) > 0.001) { const k = old / b02; h1 *= k; h2 *= k; }
          }
        }
        this.coefCount = n > 0 ? n : 0;
        this.a1 = a1; this.a2 = a2; this.b02 = b02; this.b1 = b1;
      } else {
        for (let i = 0; i < count; i++) {
          const c = buf[i] - a1 * h1 - a2 * h2;
          buf[i] = b02 * (c + h2) + b1 * h1;
          h2 = h1; h1 = c;
        }
      }
      this.hist1 = h1; this.hist2 = h2;
      return count;
    }

    // The rest of a block as FluidSynth 2.5 makes it: through a volume envelope's delay, and while the voice is
    // silent, the sample runs on unheard; the filter is smoothed sample by sample, in cents; and the loudness
    // ramp comes after the filter.
    _renderNow(buf, volSection, volVal) {
      let silent = false;
      if (volSection === DELAY) silent = true;
      else {
        let target;
        if (volSection === ATTACK) target = cbToAmp(this.attenuation) * cbToAmp(this.mlVal * -this.mlToVol) * volVal;
        else {
          target = cbToAmp(this.attenuation) * cbToAmp(960 * (1 - volVal) + this.mlVal * -this.mlToVol);
          if (cbToAmp(this.attenuation) * volVal < this.synth.noiseFloor) return 0;
        }
        if (this.fastOff === 1) { target = 0; this.fastOff = 2; }
        this.ampIncr = (target - this.amp) / BLOCK;
        if (this.amp === 0 && this.ampIncr === 0) silent = true;
      }
      const meVal = this.meSection === ATTACK ? convex(127 * this.meVal) : this.meVal;
      let incr = centsToHz(this.pitch + this.mlVal * this.mlToPitch + this.vlVal * this.vlToPitch + meVal * this.meToPitch) / this.rootHz;
      if (incr === 0) incr = 1;
      if (this.waiting) { if (volSection < RELEASE) return -1; this.waiting = false; } // a sample that starts when the key is let go
      const looping = this.mode === 1 || (this.mode === 3 && volSection < RELEASE);
      // The low-pass filter every SoundFont voice has: where it should be now.
      const rate = this.synth.sampleRate;
      let hz = filterHz(this.fresBase + this.mlVal * this.mlToFc + meVal * this.meToFc);
      if (hz > 0.45 * rate) hz = 0.45 * rate; else if (hz < 5) hz = 5;
      const fres = hzToCents(hz), diff = fres - this.lastFres;
      let calc = false;
      if (this.filterStartup) { calc = true; this.fresIncrCount = 0; this.lastFres = fres; this.filterStartup = this.lastQ < Q_MIN; }
      else if (Math.abs(diff) > 1) { const len = BLOCK * (this.lastQ < 1 ? 1 : this.lastQ > 5 ? 5 : this.lastQ); this.fresIncr = diff / len; this.fresIncrCount = (len + 0.5) | 0; calc = true; }
      else { const old = this.lastFres; this.lastFres = fres; this.fresIncrCount = 0; calc = old !== fres; }
      if (calc && !this.filterStartup) this._coefficients(this.lastFres, this.lastQ);
      if (silent) return this._silence(looping, incr) ? -1 : 0;
      const amp = this.amp, ampIncr = this.ampIncr;
      this.amp = 1; this.ampIncr = 0;
      const count = this._interpolate(buf, looping, incr);
      this.amp = amp; this.ampIncr = ampIncr;
      if (count === 0) return 0;
      this._filter(buf, count);
      return count;
    }
    _coefficients(fres, q) {
      let i = (fres | 0) - 1500;
      i = i < 0 ? 0 : i > 12000 ? 12000 : i;
      const t = this.synth.sincos, sn = t[2 * i], cs = t[2 * i + 1];
      const alpha = sn / (2 * q), a0 = 1 / (1 + alpha);
      const b1 = (1 - cs) * a0 / Math.sqrt(q);
      this.a1 = Math.fround(-2 * cs * a0); this.a2 = Math.fround((1 - alpha) * a0);
      this.b1 = Math.fround(b1); this.b02 = Math.fround(b1 * 0.5);
    }
    _filter(buf, count) {
      if (this.lastQ < Q_MIN) { let amp = this.amp; for (let i = 0; i < count; i++) { buf[i] *= amp; amp += this.ampIncr; } this.amp = amp; return; }
      let h1 = this.hist1, h2 = this.hist2, amp = this.amp, fres = this.lastFres, q = this.lastQ, fc = this.fresIncrCount, qc = this.qIncrCount;
      const ampIncr = this.ampIncr;
      if (fc > 0 || qc > 0) {
        const fi = this.fresIncr, qi = this.qIncr;
        for (let i = 0; i < count; i++) {
          const c = buf[i] - this.a1 * h1 - this.a2 * h2;
          buf[i] = amp * (this.b02 * (c + h2) + this.b1 * h1);
          h2 = h1; h1 = c; amp += ampIncr;
          if (fc > 0 || qc > 0) {
            if (fc > 0) { fc--; fres += fi; }
            if (qc > 0) { qc--; q += qi; if (q < Q_MIN) { qc = 0; q = Q_MIN; } }
            this._coefficients(fres, q);
          }
        }
      } else {
        const a1 = this.a1, a2 = this.a2, b02 = this.b02, b1 = this.b1;
        for (let i = 0; i < count; i++) {
          const c = buf[i] - a1 * h1 - a2 * h2;
          buf[i] = amp * (b02 * (c + h2) + b1 * h1);
          h2 = h1; h1 = c; amp += ampIncr;
        }
      }
      if (Math.abs(h1) < 1e-20) h1 = 0;
      if (Math.abs(h2) < 1e-20) h2 = 0;
      this.hist1 = h1; this.hist2 = h2; this.amp = amp; this.lastFres = fres; this.lastQ = q; this.fresIncrCount = fc; this.qIncrCount = qc;
    }
    // A block in which nothing is heard: the sample still runs on. Returns 0 when it has run out.
    _silence(looping, incr) {
      let idx = this.idx, frac = this.frac, i = 0;
      const end = looping ? this.loopEnd - 1 : this.end;
      for (;;) {
        if ((frac >= 0.5 ? idx + 1 : idx) <= end) {
          const pos = frac + (BLOCK - i) * incr, whole = Math.floor(pos);
          idx += whole; frac = pos - whole; i = BLOCK;
        }
        if (!looping) break;
        if ((frac >= 0.5 ? idx + 1 : idx) > end) { idx -= this.loopEnd - this.loopStart; this.hasLooped = true; }
        if (i >= BLOCK) break;
      }
      this.idx = idx; this.frac = frac;
      return i;
    }

    _interpolate(buf, looping, incr) {
      const d = this.data, T = INTERP;
      const incI = Math.floor(incr), incF = incr - incI;
      let idx = this.idx, frac = this.frac, amp = this.amp, i = 0;
      const ampIncr = this.ampIncr, loopStart = this.loopStart, loopEnd = this.loopEnd;
      let endIndex = (looping ? loopEnd - 1 : this.end) - 2;
      let startIndex, startPoint, end1, end2;
      if (this.hasLooped) { startIndex = loopStart; startPoint = d[loopEnd - 1]; } else { startIndex = this.start_; startPoint = d[startIndex]; }
      if (looping) { end1 = d[loopStart]; end2 = d[loopStart + 1]; } else { end1 = d[this.end]; end2 = end1; }
      for (;;) {
        for (; idx === startIndex && i < BLOCK; i++) {
          const r = ((frac * 256) | 0) << 2;
          buf[i] = amp * (T[r] * startPoint + T[r + 1] * d[idx] + T[r + 2] * d[idx + 1] + T[r + 3] * d[idx + 2]);
          frac += incF; idx += incI; if (frac >= 1) { frac -= 1; idx++; }
          amp += ampIncr;
        }
        for (; i < BLOCK && idx <= endIndex; i++) {
          const r = ((frac * 256) | 0) << 2;
          buf[i] = amp * (T[r] * d[idx - 1] + T[r + 1] * d[idx] + T[r + 2] * d[idx + 1] + T[r + 3] * d[idx + 2]);
          frac += incF; idx += incI; if (frac >= 1) { frac -= 1; idx++; }
          amp += ampIncr;
        }
        if (i >= BLOCK) break;
        endIndex++;
        for (; idx <= endIndex && i < BLOCK; i++) {
          const r = ((frac * 256) | 0) << 2;
          buf[i] = amp * (T[r] * d[idx - 1] + T[r + 1] * d[idx] + T[r + 2] * d[idx + 1] + T[r + 3] * end1);
          frac += incF; idx += incI; if (frac >= 1) { frac -= 1; idx++; }
          amp += ampIncr;
        }
        endIndex++;
        for (; idx <= endIndex && i < BLOCK; i++) {
          const r = ((frac * 256) | 0) << 2;
          buf[i] = amp * (T[r] * d[idx - 1] + T[r + 1] * d[idx] + T[r + 2] * end1 + T[r + 3] * end2);
          frac += incF; idx += incI; if (frac >= 1) { frac -= 1; idx++; }
          amp += ampIncr;
        }
        if (!looping) break;
        if (idx > endIndex) {
          idx -= loopEnd - loopStart;
          if (!this.hasLooped) { this.hasLooped = true; startIndex = loopStart; startPoint = d[loopEnd - 1]; }
        }
        if (i >= BLOCK) break;
        endIndex -= 2;
      }
      this.idx = idx; this.frac = frac; this.amp = amp;
      return i;
    }
  }

  // ---- A channel: one instrument and its controllers --------------------------
  class Channel {
    constructor(index) {
      this.index = index;
      this.cc = new Uint8Array(128);
      this.genOffsets = new Float32Array(GEN_COUNT);
      this.L = new Float32Array(BLOCK); this.R = new Float32Array(BLOCK);
      this.rev = new Float32Array(BLOCK); this.cho = new Float32Array(BLOCK);
      this.preset = null; this.font = null; this.bank = 0; this.program = 0; this.drum = false;
      this.keyMap = null; this.played = new Map();
      this.reverb = null; this.chorus = null; this.fxOn = false; this.fxQuiet = 0; this.fxAsleep = true;
      this.sounding = false; this.used = false;
      this.resetControllers();
    }
    resetControllers() {
      this.cc.fill(0);
      this.cc[7] = 100; this.cc[10] = 64; this.cc[8] = 64; this.cc[11] = 127; this.cc[43] = 127;
      for (let i = 70; i <= 79; i++) this.cc[i] = 64; // the sound controllers rest in the middle
      for (let i = 98; i <= 101; i++) this.cc[i] = 127;
      this.bend = 8192; this.bendRange = 2; this.pressure = 0;
    }
  }

  // Drum sounds a kit lacks play on the nearest one it has (Windows' drummap.py).
  const DRUM_FALLBACKS = {
    55: [49, 57, 52], 52: [49, 57, 55], 57: [49, 55, 52], 49: [57, 55, 52], 59: [51, 53], 51: [59, 53], 53: [51, 59],
    44: [42], 46: [42], 42: [44], 35: [36], 36: [35], 40: [38], 38: [40], 37: [40, 38],
    50: [48, 47], 48: [50, 47], 47: [48, 45], 45: [47, 43], 43: [45, 41], 41: [43, 45],
  };
  function drumSubstitutes(available) {
    const found = new Map();
    for (const note of Object.keys(DRUM_FALLBACKS)) {
      if (available.has(Number(note))) continue;
      for (const choice of DRUM_FALLBACKS[note]) if (available.has(choice)) { found.set(Number(note), choice); break; }
    }
    return found;
  }

  // ---- The synthesizer --------------------------------------------------------
  class Synth {
    constructor(sampleRate, options = {}) {
      this.sampleRate = sampleRate;
      this.gain = options.gain ?? 0.6;
      this.polyphony = options.polyphony ?? 256;
      this.reverbOn = options.reverb ?? true; // each channel's own reverb
      this.chorusOn = options.chorus ?? true; // and chorus
      this.effects = this.reverbOn || this.chorusOn;
      this.fxAlwaysOn = !!options.fxAlwaysOn; // (the checks keep every unit running, as their FluidSynth reference does)
      // FluidSynth's own settings for its reverb and chorus (they were retuned in FluidSynth 2.4).
      this.reverbSettings = options.reverbSettings || (LEGACY ? { roomsize: 0.2, damp: 0, width: 0.5, level: 0.9 } : { roomsize: 0.5, damp: 0.3, width: 0.8, level: 0.7 });
      this.chorusSettings = options.chorusSettings || (LEGACY ? { nr: 3, level: 2, speed: 0.3, depth: 8 } : { nr: 3, level: 0.6, speed: 0.2, depth: 4.25 });
      // The filter's sines and cosines, one pair for each cent from 1500 to 13500, in single precision.
      const period = Math.fround(2 * Math.PI / sampleRate);
      this.sincos = new Float32Array(12001 * 2);
      for (let c = 0; c <= 12000; c++) { const omega = Math.fround(period * Math.fround(filterHz(c + 1500))); this.sincos[2 * c] = Math.sin(omega); this.sincos[2 * c + 1] = Math.cos(omega); }
      this.minNoteTicks = Math.floor(10 * sampleRate / 1000); // a note sounds for at least 10 milliseconds
      this.noiseFloor = NOISE_FLOOR / this.gain;
      this.fonts = []; // { font, bankOffset }
      this.presetMap = new Map(); // bank * 128 + program -> { font, preset }
      this.channels = [];
      for (let i = 0; i < (options.channels ?? 32); i++) this.channels.push(new Channel(i));
      this.voices = []; // the voices sounding now
      this.slots = []; // every voice ever made; a new note takes the first one that is free, as FluidSynth does
      this.mono = new Float64Array(BLOCK);
      this.noteId = 0; this.clock = 0;
    }

    addSoundFont(font, bankOffset = 0) {
      this.fonts.push({ font, bankOffset });
      for (const p of font.presets) {
        const key = (p.bank + bankOffset) * 128 + p.program;
        for (const v of p.voices) v.font = font;
        if (!this.presetMap.has(key)) this.presetMap.set(key, { font, preset: p, bank: p.bank + bankOffset, program: p.program });
      }
    }
    // Take a SoundFont out again (a guitar pack whose other pack could not be loaded): its instruments are gone,
    // what is sounding from it stops, and its memory is free once no voice holds it.
    removeSoundFont(name) {
      const gone = this.fonts.find((f) => f.font.name === name);
      if (!gone) return false;
      const kept = this.fonts.filter((f) => f !== gone);
      for (const v of this.voices) if (v.data === gone.font.data) v.off();
      for (const v of this.slots) if (!v.active && v.data === gone.font.data) { v.data = null; v.sample = null; }
      this.fonts = []; this.presetMap = new Map();
      for (const f of kept) this.addSoundFont(f.font, f.bankOffset);
      for (const ch of this.channels) if (ch.font === gone.font) { ch.preset = null; ch.font = null; ch.keyMap = null; }
      return true;
    }
    // Every instrument, by bank then program; where two SoundFonts have the same one, the first loaded wins.
    presetList() {
      return [...this.presetMap.values()].map((e) => ({ bank: e.bank, program: e.program, name: e.preset.name })).sort((a, b) => a.bank - b.bank || a.program - b.program);
    }
    hasPreset(bank, program) { return this.presetMap.has(bank * 128 + program); }

    programSelect(chan, bank, program) {
      const ch = this.channels[chan]; if (!ch) return false;
      const e = this.presetMap.get(bank * 128 + program);
      ch.bank = bank; ch.program = program; ch.drum = bank === 128;
      ch.preset = e ? e.preset : null; ch.font = e ? e.font : null;
      ch.keyMap = null;
      if (e && ch.drum) { const m = drumSubstitutes(e.font.keysOf(e.preset)); if (m.size) ch.keyMap = m; }
      ch.used = true;
      return !!e;
    }
    setGen(chan, gen, value) { const ch = this.channels[chan]; if (ch) ch.genOffsets[gen] = value; }

    noteOn(chan, key, vel) {
      if (vel <= 0) return this.noteOff(chan, key);
      const ch = this.channels[chan];
      if (!ch || !ch.preset) return;
      const note = key;
      if (ch.keyMap && ch.keyMap.has(key)) { key = ch.keyMap.get(key); ch.played.set(note, key); } else ch.played.delete(note);
      if (vel > 127) vel = 127;
      // Another note already sounding on this key goes into its release.
      const id = ++this.noteId;
      for (const v of this.voices) if (v.chan === chan && v.key === key && v.state !== RELEASED) this._release(v);
      const voices = ch.preset.voices;
      for (let i = 0; i < voices.length; i++) {
        const vz = voices[i];
        if (key < vz.keyLo || key > vz.keyHi || vel < vz.velLo || vel > vz.velHi) continue;
        if (this.voices.length >= this.polyphony) this._steal();
        let v = null;
        for (let k = 0; k < this.slots.length; k++) if (!this.slots[k].active) { v = this.slots[k]; break; }
        if (!v) { v = new Voice(this); this.slots.push(v); }
        if (!v.start(ch, chan, key, vel, vz, id)) continue;
        if (v.exclusive) for (const o of this.voices) if (o.chan === chan && o.exclusive === v.exclusive && o.id !== id) o.killExclusive();
        this.voices.push(v);
      }
      if (ch.fxAsleep) { ch.fxAsleep = false; ch.fxQuiet = 0; }
    }
    _release(v) {
      if (v.ch.cc[64] >= 64) v.state = SUSTAINED; else v.noteOff();
    }
    noteOff(chan, key) {
      const ch = this.channels[chan]; if (!ch) return;
      if (ch.played.has(key)) { const k = ch.played.get(key); ch.played.delete(key); key = k; }
      for (const v of this.voices) if (v.chan === chan && v.key === key && v.state === ON) this._release(v);
    }
    cc(chan, num, value) {
      const ch = this.channels[chan]; if (!ch) return;
      value = Math.max(0, Math.min(127, value | 0));
      ch.cc[num] = value;
      if (num === 64 && value < 64) { for (const v of this.voices) if (v.chan === chan && v.state === SUSTAINED) v.noteOff(); return; }
      if (num === 120) return this.allSoundsOff(chan);
      if (num === 123) return this.allNotesOff(chan);
      if (num === 121) { ch.resetControllers(); }
      for (const v of this.voices) if (v.chan === chan) v.controllerChanged();
    }
    pitchBend(chan, value) {
      const ch = this.channels[chan]; if (!ch) return;
      ch.bend = Math.max(0, Math.min(16383, value | 0));
      for (const v of this.voices) if (v.chan === chan) v.controllerChanged();
    }
    allNotesOff(chan = -1) { for (const v of this.voices) if ((chan < 0 || v.chan === chan) && v.state !== RELEASED) v.noteOff(); }
    allSoundsOff(chan = -1) { for (const v of this.voices) if (chan < 0 || v.chan === chan) v.off(); }

    // Too many voices: end the one least missed (released and oldest first).
    _steal() {
      let best = -1, score = -Infinity;
      for (let i = 0; i < this.voices.length; i++) {
        const v = this.voices[i];
        let s = (this.clock - v.age);
        if (v.state === RELEASED) s += 1e9; else if (v.state === SUSTAINED) s += 5e8;
        if (v.ch.drum) s -= 4e8;
        if (s > score) { score = s; best = i; }
      }
      if (best >= 0) { const v = this.voices[best]; v.active = false; this.voices.splice(best, 1); }
    }

    // Make the next 64 samples of every channel. Afterwards each channel's
    // L and R hold its sound (its own reverb and chorus included), and
    // channel.sounding says whether there is anything in them.
    renderBlock() {
      const chans = this.channels, mono = this.mono, voices = this.voices;
      for (let c = 0; c < chans.length; c++) {
        const ch = chans[c];
        if (ch.sounding || ch.dirty) { ch.L.fill(0); ch.R.fill(0); ch.rev.fill(0); ch.cho.fill(0); }
        ch.sounding = false; ch.dirty = false; ch.sent = false;
      }
      let w = 0;
      for (let k = 0; k < voices.length; k++) {
        const v = voices[k];
        const n = v.render(mono);
        if (n > 0) {
          const ch = v.ch, L = ch.L, R = ch.R;
          ch.sounding = true;
          const tl = v.ampL, tr = v.ampR;
          if (n === BLOCK && (v.curL !== tl || v.curR !== tr)) {
            const dl = (tl - v.curL) / BLOCK, dr = (tr - v.curR) / BLOCK; let al = v.curL, ar = v.curR;
            for (let i = 0; i < BLOCK; i++) { const s = mono[i]; L[i] += al * s; R[i] += ar * s; al += dl; ar += dr; }
          } else { const al = v.curL, ar = v.curR; for (let i = 0; i < n; i++) { const s = mono[i]; L[i] += al * s; R[i] += ar * s; } }
          v.curL = tl; v.curR = tr;
          if (this.effects) {
            if (v.ampRev > 0 || v.curRev > 0) {
              const rev = ch.rev; let a = v.curRev; const da = n === BLOCK ? (v.ampRev - a) / BLOCK : 0;
              for (let i = 0; i < n; i++) { rev[i] += a * mono[i]; a += da; }
            }
            if (v.ampCho > 0 || v.curCho > 0) {
              const cho = ch.cho; let a = v.curCho; const da = n === BLOCK ? (v.ampCho - a) / BLOCK : 0;
              for (let i = 0; i < n; i++) { cho[i] += a * mono[i]; a += da; }
            }
            v.curRev = v.ampRev; v.curCho = v.ampCho;
          }
        }
        if (n === 0 || (n > 0 && n < BLOCK)) { v.active = false; continue; }
        voices[w++] = v;
      }
      voices.length = w;
      if (this.effects) this._effects();
      this.clock += BLOCK;
    }

    // Each channel's own reverb and chorus. A unit that has been silent for
    // a second rests until the channel's next note (they cost as much silent
    // as busy).
    _effects() {
      const chans = this.channels, restAfter = this.sampleRate;
      for (let c = 0; c < chans.length; c++) {
        const ch = chans[c];
        if (!ch.used || (ch.fxAsleep && !this.fxAlwaysOn)) continue;
        if (this.reverbOn && !ch.reverb && MFE.Reverb) ch.reverb = new MFE.Reverb(this.sampleRate, this.reverbSettings);
        if (this.chorusOn && !ch.chorus && MFE.Chorus) ch.chorus = new MFE.Chorus(this.sampleRate, this.chorusSettings);
        if (!ch.reverb && !ch.chorus) continue;
        if (ch.reverb) ch.reverb.process(ch.rev, ch.L, ch.R);
        if (ch.chorus) ch.chorus.process(ch.cho, ch.L, ch.R);
        let peak = 0; const L = ch.L, R = ch.R;
        for (let i = 0; i < BLOCK; i++) { const a = L[i] < 0 ? -L[i] : L[i], b = R[i] < 0 ? -R[i] : R[i]; if (a > peak) peak = a; if (b > peak) peak = b; }
        if (peak < 1e-6) { ch.fxQuiet += BLOCK; if (ch.fxQuiet >= restAfter) ch.fxAsleep = true; } else ch.fxQuiet = 0;
        if (peak > 0) { ch.sounding = true; } else ch.dirty = true;
      }
    }

    get voiceCount() { return this.voices.length; }
  }

  MFE.BLOCK = BLOCK; MFE.Synth = Synth; MFE.drumSubstitutes = drumSubstitutes;
  // Play as FluidSynth 2.3.4 does (for the checks against it). Call before making a Synth.
  MFE.legacyFluid = (on) => { LEGACY = !!on; };
  MFE.synthTables = { cbToAmp, centsToHz, concave, convex, panGain };
})(globalThis.MFE = globalThis.MFE || {});
