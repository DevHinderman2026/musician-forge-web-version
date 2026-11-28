// Track effects: EQ, compressor, distortion, delay and reverb, and the
// automation that moves a track's volume, pan and effect settings while the
// song plays. This is the Windows version's effects.py, dsp.py and the
// engine's side of automation.py, kept rule for rule so a track sounds the
// same in both editions and an export matches what was heard.
//
// Windows solves its filters a whole block at a time (Python is too slow to
// go sample by sample); here every effect simply works one sample at a time,
// which gives the same numbers.
//
// A chain is one track's effects in order. The engine hands it the track's
// sound 64 samples at a time, before the track's volume and pan.

(function (MFE) {
  'use strict';

  const SILENCE = 1e-7; // quieter than this (about -140 dB) counts as silence
  // EQ and distortion have no tail of their own, yet their filters still hold the end of a sound for a
  // moment after it stops: while playing, a chain keeps working each of them this much longer.
  const FILTER_RING_SECONDS = 0.25;

  const TINY = 1e-30; // far below anything heard (-600 dB): see Section.run
  const dbToGain = (db) => Math.pow(10, db / 20);
  // Mix 0 to 100 as (dry gain, wet gain): the dry sound stays full until halfway.
  function wetDry(mixPercent) {
    const mix = Math.min(1, Math.max(0, mixPercent / 100));
    return [Math.min(1, 2 * (1 - mix)), Math.min(1, 2 * mix)];
  }
  // Rounding as Python does it: a number exactly halfway goes to the even neighbour.
  function roundEven(x) {
    const r = Math.round(x); // (halfway goes up here: r - x is then exactly a half)
    return r - x === 0.5 && r % 2 !== 0 ? r - 1 : r;
  }
  function pyRound(x, decimals = 0) {
    if (!decimals) return roundEven(x);
    const text = Math.abs(x).toFixed(decimals + 25), cut = text.length - 25;
    let value = Number(Math.abs(x).toFixed(decimals));
    if (text[cut] === '5' && /^0*$/.test(text.slice(cut + 1))) { // exactly halfway: the even neighbour
      const scale = Math.pow(10, decimals), below = Math.floor(Math.abs(x) * scale + 1e-9);
      value = (below % 2 === 0 ? below : below + 1) / scale;
    }
    return x < 0 ? -value : value;
  }
  function sameParams(a, b) {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) if (a[k] !== b[k]) return false;
    return true;
  }

  // ---- Filters ---------------------------------------------------------------------
  // One state-variable filter (low pass, high pass, bell, low shelf or high shelf) for two channels.
  // Its state is its two integrators, so a setting can change while sound plays without a click.
  class Section {
    constructor(rate, shape, freq, q = 0.7071, gainDb = 0) {
      this.shape = shape; this.freq = freq; this.q = q; this.gainDb = gainDb;
      freq = Math.min(Math.max(freq, 5), rate * 0.475);
      q = Math.max(0.1, q);
      let g = Math.tan(Math.PI * freq / rate), k = 1 / q;
      const a = Math.pow(10, gainDb / 40);
      let m0, m1, m2;
      if (shape === 'lowpass') { m0 = 0; m1 = 0; m2 = 1; }
      else if (shape === 'highpass') { m0 = 1; m1 = -k; m2 = -1; }
      else if (shape === 'bell') { k = 1 / (q * a); m0 = 1; m1 = k * (a * a - 1); m2 = 0; }
      else if (shape === 'lowshelf') { g = g / Math.sqrt(a); m0 = 1; m1 = k * (a - 1); m2 = a * a - 1; }
      else if (shape === 'highshelf') { g = g * Math.sqrt(a); m0 = a * a; m1 = k * (1 - a) * a; m2 = 1 - a * a; }
      else throw new Error('unknown filter shape ' + shape);
      if (Math.abs(k - 2) < 1e-3) k = 2.002; // as Windows nudges an exactly critically damped filter
      this.a1 = 1 / (1 + g * (g + k)); this.a2 = g * this.a1; this.a3 = g * this.a2;
      this.m0 = m0; this.m1 = m1; this.m2 = m2;
      this.s = new Float64Array(4); // the integrators: left, left, right, right
    }
    same(o) { return this.shape === o.shape && this.freq === o.freq && this.q === o.q && this.gainDb === o.gainDb; }
    run(L, R, n) {
      const a1 = this.a1, a2 = this.a2, a3 = this.a3, m0 = this.m0, m1 = this.m1, m2 = this.m2, s = this.s;
      let i1 = s[0], i2 = s[1];
      for (let i = 0; i < n; i++) {
        const x = L[i], v3 = x - i2, v1 = a1 * i1 + a2 * v3, v2 = i2 + a2 * i1 + a3 * v3;
        L[i] = m0 * x + m1 * v1 + m2 * v2; i1 = 2 * v1 - i1; i2 = 2 * v2 - i2;
      }
      // (a state that has died away to almost nothing becomes nothing: left alone it sticks at the smallest
      // number a computer can hold, and sums with such numbers are many times slower)
      s[0] = i1 < TINY && i1 > -TINY ? 0 : i1; s[1] = i2 < TINY && i2 > -TINY ? 0 : i2; i1 = s[2]; i2 = s[3];
      for (let i = 0; i < n; i++) {
        const x = R[i], v3 = x - i2, v1 = a1 * i1 + a2 * v3, v2 = i2 + a2 * i1 + a3 * v3;
        R[i] = m0 * x + m1 * v1 + m2 * v2; i1 = 2 * v1 - i1; i2 = 2 * v2 - i2;
      }
      s[2] = i1 < TINY && i1 > -TINY ? 0 : i1; s[3] = i2 < TINY && i2 > -TINY ? 0 : i2;
    }
  }

  const sameShapes = (a, b) => a.length === b.length && a.every((s, i) => s.shape === b[i].shape);

  // Any number of filters in a row (an EQ is several). A change of settings keeps the filters' state; a
  // change of shape (a band turned on or off) crossfades from the old row to the new one in a twentieth
  // of a second, and a further change of shape waits for that to finish.
  class FilterCascade {
    constructor(rate, sections = []) {
      this.rate = rate; this.sections = []; this.fade = null; this.pending = null; this.ran = false;
      this.fadeSeconds = 0.05; this.ol = null; this.or = null;
      this.setSections(sections);
    }
    // list: [[shape, frequency, Q, gain in dB], ...]
    setSections(list) {
      const next = list.map((s) => new Section(this.rate, s[0], s[1], s[2], s[3]));
      if (this.fade) {
        if (!sameShapes(next, this.sections)) { this.pending = list; return; }
        this.pending = null; // back to the shapes now fading in: a setting moves as always
      }
      const old = this.sections;
      if (next.length === old.length && next.every((s, i) => s.same(old[i]))) return;
      if (sameShapes(next, old)) {
        for (let i = 0; i < next.length; i++) next[i].s = old[i].s;
      } else {
        if (!this.fade && this.fadeSeconds > 0 && this.ran) this.fade = { sections: old, done: 0, length: Math.max(1, Math.round(this.fadeSeconds * this.rate)) };
        const used = new Set(); // a filter of a shape that was already there carries on from its state
        for (const section of next) {
          for (let i = 0; i < old.length; i++) {
            if (!used.has(i) && old[i].shape === section.shape) { used.add(i); section.s.set(old[i].s); break; }
          }
        }
      }
      this.sections = next;
    }
    set(shape, freq, q = 0.7071, gainDb = 0) { this.setSections([[shape, freq, q, gainDb]]); }
    reset() {
      for (const s of this.sections) s.s.fill(0);
      this.fade = null; this.ran = false;
      if (this.pending) { const p = this.pending; this.pending = null; this.setSections(p); }
    }
    process(L, R, n) {
      if (n > 0) this.ran = true;
      const fade = this.fade;
      if (fade && n) {
        if (!this.ol || this.ol.length < n) { this.ol = new Float64Array(n); this.or = new Float64Array(n); }
        const ol = this.ol, or = this.or;
        for (let i = 0; i < n; i++) { ol[i] = L[i]; or[i] = R[i]; }
        for (const s of fade.sections) s.run(ol, or, n);
        for (const s of this.sections) s.run(L, R, n);
        for (let i = 0; i < n; i++) {
          const w = Math.min(1, (fade.done + i + 1) / fade.length);
          L[i] = ol[i] + (L[i] - ol[i]) * w; R[i] = or[i] + (R[i] - or[i]) * w;
        }
        fade.done += n;
        if (fade.done >= fade.length) {
          this.fade = null;
          if (this.pending) { const p = this.pending; this.pending = null; this.setSections(p); } // the change that waited fades in from here
        }
        return;
      }
      for (const s of this.sections) s.run(L, R, n);
    }
  }

  // ---- The effects -----------------------------------------------------------------
  // Every effect: update(params) sets its settings at once (automation, and a new effect); change(params)
  // is a change by hand while the song may be playing, which some effects make smoother; process(L, R, n,
  // context) works on n samples in place. tailSeconds: how long it rings on after its input stops.
  class Processor {
    constructor(rate, params) { this.rate = rate; this.params = { ...params }; }
    get tailSeconds() { return 0; }
    get liveTailSeconds() { return 0; }
    update(params) { this.params = { ...params }; }
    change(params) { this.update(params); }
    process() {}
  }

  const WIDTH_Q = { narrow: 2.5, medium: 1.0, wide: 0.5 };
  class EqProcessor extends Processor {
    constructor(rate, params) {
      super(rate, params);
      this.filters = new FilterCascade(rate);
      this.gain = dbToGain(params.output);
      this.update(params);
    }
    get liveTailSeconds() { return FILTER_RING_SECONDS; }
    sections(p) {
      const list = [];
      if (p.low_cut > 0) list.push(['highpass', Math.max(10, p.low_cut), 0.7071, 0]);
      if (p.low_gain !== 0) list.push(['lowshelf', p.low_freq, 0.7071, p.low_gain]);
      if (p.mid_gain !== 0) list.push(['bell', p.mid_freq, WIDTH_Q[p.mid_width] ?? 1.0, p.mid_gain]);
      if (p.high_gain !== 0) list.push(['highshelf', p.high_freq, 0.7071, p.high_gain]);
      if (p.high_cut < 20000) list.push(['lowpass', p.high_cut, 0.7071, 0]);
      return list;
    }
    update(params) { this.params = { ...params }; this.filters.setSections(this.sections(this.params)); }
    process(L, R, n) {
      this.filters.process(L, R, n);
      const target = dbToGain(this.params.output), from = this.gain;
      if (from === target) { if (target !== 1) for (let i = 0; i < n; i++) { L[i] *= target; R[i] *= target; } }
      else { const step = (target - from) / n; for (let i = 0; i < n; i++) { const g = from + step * (i + 1); L[i] *= g; R[i] *= g; } }
      this.gain = target;
    }
  }

  const COMP_STEP = 32; // the gain is worked out every 32 samples (two thirds of a millisecond)
  const KNEE_DB = 6.0;
  class CompressorProcessor extends Processor {
    constructor(rate, params) {
      super(rate, params);
      this.envelope = -120; // detected level in dB
      this.gainDb = 0; // gain applied at the end of the last block
      this.reduction = 0;
      [this.dry, this.wet] = wetDry(params.mix);
      this.points = new Float64Array(8);
    }
    get tailSeconds() { return 1.0; }
    _reduction(level) {
      const p = this.params, over = level - p.threshold, slope = 1 / Math.max(1, p.ratio) - 1, half = KNEE_DB / 2;
      if (over <= -half) return 0;
      if (over < half) return slope * (over + half) * (over + half) / (2 * KNEE_DB);
      return slope * over;
    }
    process(L, R, n) {
      if (!n) return;
      const p = this.params, rate = this.rate, step = COMP_STEP;
      const attack = Math.exp(-step / (Math.max(0.05, p.attack) / 1000 * rate));
      const release = Math.exp(-step / (Math.max(1, p.release) / 1000 * rate));
      const count = Math.ceil(n / step);
      if (this.points.length < count + 1) this.points = new Float64Array(count + 1);
      const gains = this.points, makeup = p.makeup;
      gains[0] = this.gainDb;
      let env = this.envelope;
      for (let k = 0; k < count; k++) {
        let peak = 0;
        for (let i = k * step, end = Math.min(n, i + step); i < end; i++) {
          const a = Math.abs(L[i]), b = Math.abs(R[i]);
          if (a > peak) peak = a;
          if (b > peak) peak = b;
        }
        const target = 20 * Math.log10(Math.max(peak, 1e-6));
        const coef = target > env ? attack : release;
        env = coef * env + (1 - coef) * target;
        gains[k + 1] = this._reduction(env) + makeup;
      }
      this.envelope = env; this.reduction = -(gains[count] - makeup); this.gainDb = gains[count];
      const [dryGain, wetGain] = wetDry(p.mix);
      const plain = dryGain === 0 && this.dry === 0;
      const d0 = this.dry, w0 = this.wet, dd = (dryGain - d0) / n, dw = (wetGain - w0) / n;
      // A smooth line through the gains (in dB), one point every 32 samples. A straight line in dB is the
      // same factor from each sample to the next, so each 32 samples need one power of ten, not 32.
      for (let k = 0; k < count; k++) {
        const from = gains[k], to = gains[k + 1];
        let g = Math.pow(10, from / 20);
        const ratio = to === from ? 1 : Math.pow(10, (to - from) / (20 * step));
        for (let i = k * step, end = Math.min(n, i + step); i < end; i++) {
          g *= ratio;
          if (plain) { L[i] = L[i] * g * wetGain; R[i] = R[i] * g * wetGain; }
          else {
            const d = dryGain === d0 ? dryGain : d0 + dd * (i + 1), w = wetGain === w0 ? wetGain : w0 + dw * (i + 1);
            L[i] = L[i] * d + L[i] * g * w; R[i] = R[i] * d + R[i] * g * w;
          }
        }
      }
      this.dry = dryGain; this.wet = wetGain;
    }
  }

  const FUZZ_BIAS = 0.35;
  class DistortionProcessor extends Processor {
    constructor(rate, params) {
      super(rate, params);
      this.tone = new FilterCascade(rate, [['lowpass', params.tone, 0.7071, 0]]);
      this.dcA = Math.exp(-2 * Math.PI * 15 / rate); // removes any steady offset after the lopsided fuzz
      this.dcIn = [0, 0]; this.dcState = [0, 0];
      this.drive = dbToGain(params.drive);
      this.out = dbToGain(params.output);
      [this.dry, this.wet] = wetDry(params.mix);
      this.held = [0, 0]; // bit crusher: the value being held
      this.holdLeft = 0; // bit crusher: samples until the next new value
      this.sl = null; this.sr = null;
    }
    get liveTailSeconds() { return FILTER_RING_SECONDS; }
    update(params) { this.params = { ...params }; this.tone.set('lowpass', params.tone); }
    _crush(L, R, sl, sr, n) {
      const depth = this.params.drive / 48.0; // 0 to 1
      const bits = 12.0 - 9.0 * depth; // 12 bits down to 3
      const factor = Math.max(1, roundEven(1 + 15 * depth)); // keep every sample, down to every 16th
      const levels = Math.pow(2, bits - 1);
      let hl = this.held[0], hr = this.held[1], left = this.holdLeft;
      for (let i = 0; i < n; i++) {
        if (left <= 0) { hl = L[i]; hr = R[i]; left = factor; }
        left--;
        sl[i] = roundEven(hl * levels) / levels; sr[i] = roundEven(hr * levels) / levels;
      }
      this.held[0] = hl; this.held[1] = hr; this.holdLeft = left;
    }
    process(L, R, n) {
      if (!n) return;
      const p = this.params;
      if (!this.sl || this.sl.length < n) { this.sl = new Float64Array(n); this.sr = new Float64Array(n); }
      const sl = this.sl, sr = this.sr, character = p.character;
      if (character === 'crush') this._crush(L, R, sl, sr, n);
      else {
        const target = dbToGain(p.drive), from = this.drive, step = (target - from) / n;
        this.drive = target;
        if (character === 'hard') {
          for (let i = 0; i < n; i++) {
            const g = from === target ? target : from + step * (i + 1);
            let a = L[i] * g, b = R[i] * g;
            a = a > 1 ? 1 : a < -1 ? -1 : a; b = b > 1 ? 1 : b < -1 ? -1 : b;
            sl[i] = 1.5 * a - 0.5 * a * a * a; sr[i] = 1.5 * b - 0.5 * b * b * b; // rounds the corners a little
          }
        } else if (character === 'fuzz') {
          const bias = Math.tanh(FUZZ_BIAS), a = this.dcA;
          let inL = this.dcIn[0], inR = this.dcIn[1], stL = this.dcState[0], stR = this.dcState[1];
          for (let i = 0; i < n; i++) {
            const g = from === target ? target : from + step * (i + 1);
            const x = Math.tanh(L[i] * g + FUZZ_BIAS) - bias, y = Math.tanh(R[i] * g + FUZZ_BIAS) - bias;
            stL = a * stL + (x - inL); inL = x; stR = a * stR + (y - inR); inR = y;
            sl[i] = stL; sr[i] = stR;
          }
          this.dcIn[0] = inL; this.dcIn[1] = inR;
          this.dcState[0] = stL < TINY && stL > -TINY ? 0 : stL; this.dcState[1] = stR < TINY && stR > -TINY ? 0 : stR;
        } else {
          for (let i = 0; i < n; i++) {
            const g = from === target ? target : from + step * (i + 1);
            sl[i] = Math.tanh(L[i] * g); sr[i] = Math.tanh(R[i] * g);
          }
        }
      }
      this.tone.process(sl, sr, n);
      const outGain = dbToGain(p.output), o0 = this.out, od = (outGain - o0) / n;
      const [dryGain, wetGain] = wetDry(p.mix);
      const d0 = this.dry, w0 = this.wet, dd = (dryGain - d0) / n, dw = (wetGain - w0) / n;
      for (let i = 0; i < n; i++) {
        const o = outGain === o0 ? outGain : o0 + od * (i + 1);
        const d = dryGain === d0 ? dryGain : d0 + dd * (i + 1), w = wetGain === w0 ? wetGain : w0 + dw * (i + 1);
        L[i] = L[i] * d + sl[i] * o * w; R[i] = R[i] * d + sr[i] * o * w;
      }
      this.out = outGain; this.dry = dryGain; this.wet = wetGain;
    }
  }

  const DELAY_BEATS = { whole: 4.0, half: 2.0, dotted_quarter: 1.5, quarter: 1.0, dotted_eighth: 0.75, eighth: 0.5, eighth_triplet: 1.0 / 3.0, sixteenth: 0.25, ms: null };
  const DELAY_MAX_SECONDS = 4.0;
  const MAX_FEEDBACK = 0.95; // the most of each echo fed back into the next
  // (DelayProcessor.FADE: a new echo time fades in over this many samples at the most)
  class DelayProcessor extends Processor {
    constructor(rate, params) {
      super(rate, params);
      this.length = Math.floor(DELAY_MAX_SECONDS * rate) + 4096;
      this.bl = new Float64Array(this.length); this.br = new Float64Array(this.length); this.pos = 0;
      this.toneState = [0, 0];
      this._setTone(params.tone);
      this.delay = null; this.from = null; this.fadeLen = 0; this.fadeDone = 0;
      [this.dry, this.wet] = wetDry(params.mix);
      this.feedback = params.feedback / 100;
      this.saved = { ...params }; // the settings as last given by hand, not automation's
      this.held = null; // frames worked out since a change by hand, while its echoes may ring
    }
    _setTone(freq) { this.toneA = Math.exp(-2 * Math.PI * Math.min(Math.max(freq, 5), this.rate * 0.49) / this.rate); }
    get tailSeconds() { return this.held !== null ? Infinity : this._ringSeconds(); }
    // The echoes go on until they are below -90 dB, worked out with the feedback the delay really uses.
    _ringSeconds() {
      const feedback = Math.min(MAX_FEEDBACK, this.params.feedback / 100);
      const repeats = feedback <= 0.001 ? 1 : Math.log(dbToGain(-90)) / Math.log(feedback);
      return (this.delay || this.rate) / this.rate * (repeats + 1);
    }
    // A change by hand: the chain keeps working the delay out until the echoes ringing then have died away
    // with the new settings (only the feedback or the echo time can shorten them, so only those wait).
    change(params) {
      const shorter = params.time !== this.saved.time || params.time_ms !== this.saved.time_ms || params.feedback !== this.saved.feedback;
      this.saved = { ...params };
      this.update(params);
      if (shorter) this.held = 0;
    }
    delayFrames(context) {
      const p = this.params, beats = DELAY_BEATS[p.time];
      const seconds = beats === null || beats === undefined ? p.time_ms / 1000 : beats * 60 / Math.max(1, context.bpm);
      return Math.floor(Math.min(DELAY_MAX_SECONDS, Math.max(0.001, seconds)) * this.rate);
    }
    update(params) { this.params = { ...params }; this._setTone(params.tone); }
    process(L, R, n, context) {
      if (!n) return;
      const p = this.params, target = this.delayFrames(context), len = this.length, bl = this.bl, br = this.br;
      if (this.delay !== null && this.delay !== target) { // the echo time changed: fade from the old echo to the new one
        this.from = this.delay; this.fadeLen = Math.min(DelayProcessor.FADE, target, this.from); this.fadeDone = 0;
      }
      this.delay = target;
      const feedback = Math.min(MAX_FEEDBACK, p.feedback / 100), f0 = this.feedback, fd = (feedback - f0) / n;
      this.feedback = feedback;
      const [dryGain, wetGain] = wetDry(p.mix);
      const d0 = this.dry, w0 = this.wet, dd = (dryGain - d0) / n, dw = (wetGain - w0) / n;
      const a = this.toneA, b = 1 - a, ping = !!p.ping_pong;
      let pos = this.pos, tl = this.toneState[0], tr = this.toneState[1];
      for (let i = 0; i < n; i++) {
        let at = pos - target; if (at < 0) at += len;
        let el = bl[at], er = br[at];
        if (this.from !== null) {
          const fade = this.fadeDone / this.fadeLen;
          let old = pos - this.from; if (old < 0) old += len;
          el = el * fade + bl[old] * (1 - fade); er = er * fade + br[old] * (1 - fade);
          if (++this.fadeDone >= this.fadeLen) this.from = null;
        }
        tl = a * tl + b * el; tr = a * tr + b * er; // darker echoes
        const fb = feedback === f0 ? feedback : f0 + fd * (i + 1);
        const x = L[i], y = R[i];
        if (ping) { bl[pos] = (x + y) / 2 + tr * fb; br[pos] = tl * fb; } else { bl[pos] = x + tl * fb; br[pos] = y + tr * fb; }
        if (++pos === len) pos = 0;
        const d = dryGain === d0 ? dryGain : d0 + dd * (i + 1), w = wetGain === w0 ? wetGain : w0 + dw * (i + 1);
        L[i] = x * d + tl * w; R[i] = y * d + tr * w;
      }
      this.pos = pos;
      this.toneState[0] = tl < TINY && tl > -TINY ? 0 : tl; this.toneState[1] = tr < TINY && tr > -TINY ? 0 : tr;
      this.dry = dryGain; this.wet = wetGain;
      if (this.held !== null) {
        this.held += n;
        if (this.held >= this._ringSeconds() * this.rate) this.held = null; // what rang at the change by hand has died away
      }
    }
  }

  DelayProcessor.FADE = 256;

  // The reverb: a feedback delay network. Eight delay lines feed back into each other through a mixing
  // matrix, each slightly darkened every time round, after two diffusers that smear the input.
  const LINES_MS = [29.7, 37.1, 41.1, 43.7, 53.3, 61.9, 71.3, 79.7];
  const DIFFUSERS_MS = [7.1, 9.3];
  const DIFFUSER_GAIN = 0.6;
  const TAIL_FLOOR = 1e-5; // a room left ringing is let go once quieter than this (-100 dB)
  const TAIL_DROP_SECONDS = 0.02;
  const GLIDE_SECONDS = 0.02; // Decay, Brightness and Stereo width changed by hand glide this long
  const LINES = 8, ROOT8 = 1 / Math.sqrt(8);
  // The signs Windows draws once from a fixed random seed (numpy's default_rng(7)), so both editions' rooms are the same.
  const IN_GAINS = [1, 1, 1, 1, 1, 1, 1, -1].map((s) => s * 0.35);
  const OUT_LEFT = [-1, -1, -1, 1, 1, -1, -1, 1].map((s) => s * ROOT8);
  const OUT_RIGHT = [-1, 1, -1, -1, 1, -1, -1, -1].map((s) => s * ROOT8);

  class Room {
    constructor(rate, size) {
      const factor = 0.35 + 1.3 * size / 100.0, lengths = [];
      for (const ms of LINES_MS) {
        let n = Math.max(64, Math.floor(ms * factor / 1000.0 * rate));
        while (lengths.includes(n)) n += 1;
        lengths.push(n);
      }
      this.rate = rate; this.lengths = lengths;
      this.capacity = Math.max(...lengths) + 1;
      this.ring = new Float64Array(this.capacity * LINES); this.pos = 0;
      this.state = new Float64Array(LINES); this.gains = new Float64Array(LINES); this.a = 0;
      this.taps = new Float64Array(LINES); this.v = new Float64Array(LINES);
    }
    setSound(decay, brightness) {
      decay = Math.max(0.1, decay);
      for (let j = 0; j < LINES; j++) this.gains[j] = Math.pow(10, -3.0 * this.lengths[j] / (decay * this.rate));
      const b = brightness / 100.0;
      this.a = Math.exp(-2.0 * Math.PI * (1200.0 + b * b * 16000.0) / this.rate);
    }
    peak() { let m = 0; const r = this.ring; for (let i = 0; i < r.length; i++) { const v = Math.abs(r[i]); if (v > m) m = v; } return m; }
    // n samples at once, with the room's own settings: x goes in, the wet sound is written into wl and wr.
    // The same sums as step(), written out line by line because this is where a reverb spends its time.
    run(x, n, wl, wr) {
      const ring = this.ring, cap = this.capacity, st = this.state, g = this.gains, len = this.lengths, a = this.a, b = 1 - a;
      const g0 = g[0], g1 = g[1], g2 = g[2], g3 = g[3], g4 = g[4], g5 = g[5], g6 = g[6], g7 = g[7];
      let s0 = st[0], s1 = st[1], s2 = st[2], s3 = st[3], s4 = st[4], s5 = st[5], s6 = st[6], s7 = st[7];
      let pos = this.pos;
      let r0 = pos - len[0], r1 = pos - len[1], r2 = pos - len[2], r3 = pos - len[3], r4 = pos - len[4], r5 = pos - len[5], r6 = pos - len[6], r7 = pos - len[7];
      if (r0 < 0) r0 += cap; if (r1 < 0) r1 += cap; if (r2 < 0) r2 += cap; if (r3 < 0) r3 += cap;
      if (r4 < 0) r4 += cap; if (r5 < 0) r5 += cap; if (r6 < 0) r6 += cap; if (r7 < 0) r7 += cap;
      const IN = 0.35; // IN_GAINS: every line hears the sound the same way round but the last
      for (let i = 0; i < n; i++) {
        const t0 = ring[r0 * 8], t1 = ring[r1 * 8 + 1], t2 = ring[r2 * 8 + 2], t3 = ring[r3 * 8 + 3], t4 = ring[r4 * 8 + 4], t5 = ring[r5 * 8 + 5], t6 = ring[r6 * 8 + 6], t7 = ring[r7 * 8 + 7];
        s0 = a * s0 + b * t0; s1 = a * s1 + b * t1; s2 = a * s2 + b * t2; s3 = a * s3 + b * t3;
        s4 = a * s4 + b * t4; s5 = a * s5 + b * t5; s6 = a * s6 + b * t6; s7 = a * s7 + b * t7;
        const v0 = s0 * g0, v1 = s1 * g1, v2 = s2 * g2, v3 = s3 * g3, v4 = s4 * g4, v5 = s5 * g5, v6 = s6 * g6, v7 = s7 * g7;
        const a0 = v0 + v1, a1 = v0 - v1, a2 = v2 + v3, a3 = v2 - v3, a4 = v4 + v5, a5 = v4 - v5, a6 = v6 + v7, a7 = v6 - v7;
        const b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3, b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;
        const base = pos * 8, xi = x[i] * IN;
        ring[base] = xi + (b0 + b4) * ROOT8; ring[base + 1] = xi + (b1 + b5) * ROOT8;
        ring[base + 2] = xi + (b2 + b6) * ROOT8; ring[base + 3] = xi + (b3 + b7) * ROOT8;
        ring[base + 4] = xi + (b0 - b4) * ROOT8; ring[base + 5] = xi + (b1 - b5) * ROOT8;
        ring[base + 6] = xi + (b2 - b6) * ROOT8; ring[base + 7] = (b3 - b7) * ROOT8 - xi;
        // OUT_LEFT and OUT_RIGHT, as their signs
        wl[i] = (t3 + t4 + t7 - t0 - t1 - t2 - t5 - t6) * ROOT8;
        wr[i] = (t1 + t4 - t0 - t2 - t3 - t5 - t6 - t7) * ROOT8;
        if (++pos === cap) pos = 0;
        if (++r0 === cap) r0 = 0; if (++r1 === cap) r1 = 0; if (++r2 === cap) r2 = 0; if (++r3 === cap) r3 = 0;
        if (++r4 === cap) r4 = 0; if (++r5 === cap) r5 = 0; if (++r6 === cap) r6 = 0; if (++r7 === cap) r7 = 0;
      }
      this.pos = pos;
      st[0] = s0 < TINY && s0 > -TINY ? 0 : s0; st[1] = s1 < TINY && s1 > -TINY ? 0 : s1; st[2] = s2 < TINY && s2 > -TINY ? 0 : s2; st[3] = s3 < TINY && s3 > -TINY ? 0 : s3;
      st[4] = s4 < TINY && s4 > -TINY ? 0 : s4; st[5] = s5 < TINY && s5 > -TINY ? 0 : s5; st[6] = s6 < TINY && s6 > -TINY ? 0 : s6; st[7] = s7 < TINY && s7 > -TINY ? 0 : s7;
    }
    // One sample: `x` goes in, the lines' taps are left in this.taps. gains and a: this sample's (they glide).
    step(x, gains, a) {
      const ring = this.ring, cap = this.capacity, pos = this.pos, lengths = this.lengths, taps = this.taps, v = this.v, state = this.state, b = 1 - a;
      for (let j = 0; j < LINES; j++) {
        let at = pos - lengths[j]; if (at < 0) at += cap;
        const tap = ring[at * LINES + j];
        taps[j] = tap;
        const d = a * state[j] + b * tap; // each time round, a little darker
        state[j] = d; v[j] = d * gains[j];
      }
      // the mixing matrix (an 8 by 8 Hadamard matrix over the square root of 8)
      const a0 = v[0] + v[1], a1 = v[0] - v[1], a2 = v[2] + v[3], a3 = v[2] - v[3], a4 = v[4] + v[5], a5 = v[4] - v[5], a6 = v[6] + v[7], a7 = v[6] - v[7];
      const b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3, b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;
      const base = pos * LINES;
      ring[base] = x * IN_GAINS[0] + (b0 + b4) * ROOT8; ring[base + 1] = x * IN_GAINS[1] + (b1 + b5) * ROOT8;
      ring[base + 2] = x * IN_GAINS[2] + (b2 + b6) * ROOT8; ring[base + 3] = x * IN_GAINS[3] + (b3 + b7) * ROOT8;
      ring[base + 4] = x * IN_GAINS[4] + (b0 - b4) * ROOT8; ring[base + 5] = x * IN_GAINS[5] + (b1 - b5) * ROOT8;
      ring[base + 6] = x * IN_GAINS[6] + (b2 - b6) * ROOT8; ring[base + 7] = x * IN_GAINS[7] + (b3 - b7) * ROOT8;
      this.pos = pos + 1 === cap ? 0 : pos + 1;
    }
  }

  class ReverbProcessor extends Processor {
    constructor(rate, params) {
      super(rate, params);
      this.pre = new Float64Array(Math.floor(0.3 * rate) + 4096); this.prePos = 0;
      this.diffusers = DIFFUSERS_MS.map((ms) => { const delay = Math.floor(ms / 1000.0 * rate); return { delay, buf: new Float64Array(delay + 1), pos: 0 }; });
      this.size = null; this.room = null;
      this.tails = []; // the rooms still ringing after a change of room size: two at most
      this.feed = 1.0; // how much of the sound coming in the room hears (below 1 just after a change)
      [this.dry, this.wet] = wetDry(params.mix);
      this.glides = {}; // Decay, Brightness or Stereo width gliding after a change by hand: key -> [from, to, frames gone, frames in all]
      this.saved = { ...params }; // the settings as last given by hand, not automation's
      this.hold = 0; // frames the chain must still work the reverb out after a change by hand
      this.preFade = null; // the Pre-delay crossfading after a change by hand
      this.heard = null; this.wl = null; this.wr = null; this.glideGains = new Float64Array(LINES);
      this.update(params);
    }
    get tailSeconds() {
      // the chain's silence shortcut waits until the old rooms are let go, and after a change by hand
      // until what was ringing then has died away
      if (this.tails.length || this.hold > 0) return Infinity;
      return this.params.decay * 1.5 + this.params.predelay / 1000.0 + 0.2;
    }
    // A change by hand (a slider arrowed, a value typed, a preset chosen) while the song may be playing:
    // Decay, Brightness and Stereo width glide from the value heard now to the new one, the Pre-delay
    // crossfades, and a new room size lets the old room ring out beside the new one.
    change(params) {
      const saved = this.saved;
      this.saved = { ...params };
      const newRoom = params.size !== this.size, heard = {};
      for (const key of ['decay', 'brightness', 'width']) {
        if (params[key] !== saved[key] && !(newRoom && key !== 'width')) heard[key] = this._now(key);
      }
      const late = params.predelay !== saved.predelay ? this._lateNow() : null;
      this.update(params);
      const frames = Math.max(1, Math.round(GLIDE_SECONDS * this.rate));
      for (const key of Object.keys(heard)) if (heard[key] !== params[key]) this.glides[key] = [heard[key], params[key], 0, frames];
      if (late !== null && this._preBusy()) {
        const to = Math.floor(params.predelay / 1000.0 * this.rate);
        if (!(late.length === 1 && late[0][0] === to && late[0][1] === 1.0)) this.preFade = { taps: late, to, gone: 0, frames };
      }
      if (this.glides.decay) this.hold = Math.floor((this.params.decay * 1.5 + this.params.predelay / 1000.0 + 0.2 + GLIDE_SECONDS) * this.rate);
    }
    _preBusy() { const b = this.pre; for (let i = 0; i < b.length; i++) if (Math.abs(b[i]) > SILENCE) return true; return false; }
    // The value of a setting heard at this moment: part way along its glide while one goes on.
    _now(key) {
      const g = this.glides[key];
      return g ? g[0] + (g[1] - g[0]) * g[2] / g[3] : this.params[key];
    }
    // The Pre-delay heard at this moment, as [[frames late, share]]: one, or the mixture part way along a crossfade.
    _lateNow() {
      const fade = this.preFade;
      if (!fade) return [[Math.floor(this.params.predelay / 1000.0 * this.rate), 1.0]];
      const t = fade.gone / fade.frames, mixture = new Map();
      for (const [late, share] of fade.taps) mixture.set(late, (mixture.get(late) || 0) + share * (1 - t));
      mixture.set(fade.to, (mixture.get(fade.to) || 0) + t);
      return [...mixture].filter(([, share]) => share > 0);
    }
    update(params) {
      let before = this.params;
      if (this.preFade && params.predelay !== before.predelay) this.preFade = null; // set again, not by hand: at once from here
      if (this.glides.decay || this.glides.brightness || this.glides.width) {
        if (params.size !== this.size && (this.glides.decay || this.glides.brightness)) {
          // a new room while Decay or Brightness glides: the room left ringing keeps the values reached
          before = { ...before, decay: this._now('decay'), brightness: this._now('brightness') };
          this.room.setSound(before.decay, before.brightness);
          delete this.glides.decay; delete this.glides.brightness;
        }
        for (const key of Object.keys(this.glides)) if (params[key] !== before[key]) delete this.glides[key]; // set again: at once from here
      }
      this.params = { ...params };
      if (params.size !== this.size) {
        if (this.size !== null) this._keepRinging(before);
        this.size = params.size;
        this.room = new Room(this.rate, params.size);
      }
      this.room.setSound(params.decay, params.brightness);
    }
    // The room size is about to change: the lines that were ringing are kept, with their own decay and
    // darkening, and ring out by themselves beside the new room. At most two are kept: a room still
    // ringing from an earlier change fades out quickly.
    _keepRinging(before) {
      if (this.room.peak() <= TAIL_FLOOR) return;
      const drop = Math.max(1, Math.round(TAIL_DROP_SECONDS * this.rate));
      for (const tail of this.tails) if (!tail.fade) tail.fade = [0, drop];
      const decay = Math.max(0.1, before.decay);
      this.tails = this.tails.slice(-1).concat([{ room: this.room, left: Math.floor(1.5 * decay * this.rate), fade: null, feed: this.feed }]);
      this.feed = 0.0; // the sound coming in moves over to the new room smoothly
    }
    _glideNext(key) {
      const g = this.glides[key];
      if (!g) return this.params[key];
      g[2] += 1;
      const t = g[2] / g[3], value = t >= 1 ? g[1] : g[0] + (g[1] - g[0]) * t;
      if (g[2] >= g[3]) delete this.glides[key];
      return value;
    }
    process(L, R, n) {
      if (!n) return;
      const p = this.params, rate = this.rate;
      if (this.hold) this.hold = Math.max(0, this.hold - n);
      if (!this.heard || this.heard.length < n) { this.heard = new Float64Array(n); this.wl = new Float64Array(n); this.wr = new Float64Array(n); }
      const heard = this.heard, wl = this.wl, wr = this.wr;
      // the sound coming in: both sides together, late by the pre-delay, then smeared by the diffusers
      const pre = this.pre, preLen = pre.length, delay = Math.floor(p.predelay / 1000.0 * rate), fade = this.preFade;
      let prePos = this.prePos;
      for (let i = 0; i < n; i++) {
        const mono = (L[i] + R[i]) / 2;
        pre[prePos] = mono;
        let x = mono;
        if (fade) { // the Pre-delay crossfades after a change by hand: no click, and no bend of the pitch
          const t = Math.min(1, (fade.gone + i + 1) / fade.frames);
          let old = 0;
          for (const [late, share] of fade.taps) old += share * (late > 0 ? pre[(prePos - late + preLen) % preLen] : mono);
          const to = fade.to > 0 ? pre[(prePos - fade.to + preLen) % preLen] : mono;
          x = old * (1 - t) + to * t;
        } else if (delay > 0) x = pre[(prePos - delay + preLen) % preLen];
        if (++prePos === preLen) prePos = 0;
        for (const d of this.diffusers) {
          let at = d.pos - d.delay; if (at < 0) at += d.buf.length;
          const past = d.buf[at], v = x + DIFFUSER_GAIN * past;
          d.buf[d.pos] = v; if (++d.pos === d.buf.length) d.pos = 0;
          x = past - DIFFUSER_GAIN * v;
        }
        heard[i] = x;
      }
      this.prePos = prePos;
      if (fade) { fade.gone += n; if (fade.gone >= fade.frames) this.preFade = null; }
      // the room
      const room = this.room, taps = room.taps;
      const feedStep = 1.0 / Math.max(1, Math.round(TAIL_DROP_SECONDS * rate));
      const gliding = !!(this.glides.decay || this.glides.brightness);
      let feed = this.feed;
      if (!gliding && feed >= 1.0) room.run(heard, n, wl, wr); // the usual case: nothing is changing
      else for (let i = 0; i < n; i++) {
        let x = heard[i];
        if (feed < 1.0) { feed = Math.min(1.0, this.feed + feedStep * (i + 1)); x *= feed; } // just after a change of room size
        if (gliding) { // Decay or Brightness glides: both are worked out for every sample, so the change has no steps
          const decay = Math.max(0.1, this._glideNext('decay')), b = this._glideNext('brightness') / 100.0, gg = this.glideGains;
          for (let j = 0; j < LINES; j++) gg[j] = Math.pow(10, -3.0 * room.lengths[j] / (decay * rate));
          room.step(x, gg, Math.exp(-2.0 * Math.PI * (1200.0 + b * b * 16000.0) / rate));
        } else room.step(x, room.gains, room.a);
        let l = 0, r = 0;
        for (let j = 0; j < LINES; j++) { l += taps[j] * OUT_LEFT[j]; r += taps[j] * OUT_RIGHT[j]; }
        wl[i] = l; wr[i] = r;
      }
      this.feed = feed;
      if (this.tails.length) this._ringOut(n, heard, wl, wr, feedStep);
      if (this.glides.width) {
        for (let i = 0; i < n; i++) { const w = this._glideNext('width') / 100.0, mid = (wl[i] + wr[i]) / 2; wl[i] = mid + (wl[i] - mid) * w; wr[i] = mid + (wr[i] - mid) * w; }
      } else {
        const width = p.width / 100.0;
        if (width < 1.0) for (let i = 0; i < n; i++) { const mid = (wl[i] + wr[i]) / 2; wl[i] = mid + (wl[i] - mid) * width; wr[i] = mid + (wr[i] - mid) * width; }
      }
      const [dryGain, wetGain] = wetDry(p.mix);
      const d0 = this.dry, w0 = this.wet, dd = (dryGain - d0) / n, dw = (wetGain - w0) / n;
      for (let i = 0; i < n; i++) {
        const d = dryGain === d0 ? dryGain : d0 + dd * (i + 1), w = wetGain === w0 ? wetGain : w0 + dw * (i + 1);
        L[i] = L[i] * d + wl[i] * w; R[i] = R[i] * d + wr[i] * w;
      }
      this.dry = dryGain; this.wet = wetGain;
    }
    // This block of the rooms left ringing by a change of room size, added to the wet sound: fed silence
    // once the sound coming in has moved over to the new room. Each is let go once quieter than -100 dB,
    // past one and a half times its decay time, or faded out.
    _ringOut(n, heard, wl, wr, feedStep) {
      const kept = [];
      for (const tail of this.tails) {
        const room = tail.room, taps = room.taps, feeding = tail.feed > 0.0, feed0 = tail.feed;
        let peak = 0;
        for (let i = 0; i < n; i++) {
          let x = 0;
          if (feeding) { const f = Math.max(0.0, feed0 - feedStep * (i + 1)); x = heard[i] * f; tail.feed = f; }
          room.step(x, room.gains, room.a);
          let l = 0, r = 0;
          for (let j = 0; j < LINES; j++) { l += taps[j] * OUT_LEFT[j]; r += taps[j] * OUT_RIGHT[j]; }
          if (tail.fade) { const w = Math.min(1, Math.max(0, 1.0 - (tail.fade[0] + i + 1) / tail.fade[1])); l *= w; r *= w; }
          const m = Math.max(Math.abs(l), Math.abs(r)); if (m > peak) peak = m;
          wl[i] += l; wr[i] += r;
        }
        let done = false;
        if (tail.fade) { tail.fade[0] += n; done = tail.fade[0] >= tail.fade[1]; }
        tail.left -= n;
        if (!(done || tail.left <= 0 || peak < TAIL_FLOOR)) kept.push(tail);
      }
      this.tails = kept;
    }
  }

  const PROCESSORS = { eq: EqProcessor, compressor: CompressorProcessor, distortion: DistortionProcessor, delay: DelayProcessor, reverb: ReverbProcessor };

  // ---- A track's effects, in order -------------------------------------------------
  // configure() takes the track's effect list; processors whose type is unchanged keep their sound (a
  // reverb tail carries on while you change its mix). live: the engine's own chains while playing, where
  // EQ and distortion are worked out a moment longer; exports keep the plain shortcut.
  class Chain {
    constructor(rate, live = false) {
      this.rate = rate; this.live = live;
      this.processors = []; // [type key, processor]
      this.quietFrames = 0;
      this.wl = new Float64Array(64); this.wr = new Float64Array(64);
      this.context = { bpm: 120 };
    }
    configure(effects) {
      const wanted = effects.filter((e) => e.on !== false && PROCESSORS[e.type]), next = [];
      wanted.forEach((effect, i) => {
        const kind = effect.type;
        let processor;
        if (i < this.processors.length && this.processors[i][0] === kind) {
          processor = this.processors[i][1];
          if (!sameParams(processor.params, effect.params)) processor.change(effect.params); // by hand; automation: setParam
        } else processor = new PROCESSORS[kind](this.rate, effect.params);
        next.push([kind, processor]);
      });
      this.processors = next;
    }
    get active() { return this.processors.length > 0; }
    tailSeconds() {
      let total = 0;
      for (const [, p] of this.processors) total += p.tailSeconds + (this.live ? p.liveTailSeconds : 0);
      return total;
    }
    // Has the chain still something to say with no sound coming in? (its tails have not died away)
    get ringing() { return this.processors.length > 0 && this.quietFrames <= this.tailSeconds() * this.rate; }
    // Automation: change one setting of the effect at `index` (in the chain's own order).
    setParam(index, key, value) {
      if (index < 0 || index >= this.processors.length) return;
      const processor = this.processors[index][1];
      if (processor.params[key] === value) return;
      const before = this.tailSeconds();
      processor.update({ ...processor.params, [key]: value });
      // A tail shortened after the sound stopped, while what rang was still worked out: the silence is
      // counted afresh, so that dies away with the new setting instead of being cut off at once.
      if (this.quietFrames <= before * this.rate && this.tailSeconds() < before) this.quietFrames = 0;
    }
    hasParam(index, key, value) { return index >= 0 && index < this.processors.length && this.processors[index][1].params[key] === value; }
    // L, R: the track's sound for this block, changed in place. hasInput: false when the engine knows
    // there is nothing in them (they are zeros). engine: for the tempo, which sets the delay's echo time.
    process(L, R, hasInput, engine) {
      const n = L.length;
      if (!this.processors.length) return;
      let silent = true;
      if (hasInput) for (let i = 0; i < n; i++) if (Math.abs(L[i]) > SILENCE || Math.abs(R[i]) > SILENCE) { silent = false; break; }
      if (silent) {
        this.quietFrames += n;
        if (this.quietFrames > this.tailSeconds() * this.rate + n) { L.fill(0); R.fill(0); return; } // the tails have died away: nothing to work out
      } else this.quietFrames = 0;
      if (this.wl.length !== n) { this.wl = new Float64Array(n); this.wr = new Float64Array(n); }
      const wl = this.wl, wr = this.wr, context = this.context;
      if (engine && engine.bpm) context.bpm = engine.bpm;
      for (let i = 0; i < n; i++) { wl[i] = L[i]; wr[i] = R[i]; }
      for (let k = 0; k < this.processors.length; k++) this.processors[k][1].process(wl, wr, n, context);
      for (let i = 0; i < n; i++) { L[i] = wl[i]; R[i] = wr[i]; }
    }
  }

  // ---- Automation, the engine's side -----------------------------------------------
  // An effect whose setting glides is updated at most this often (every 40 ticks is about 20 ms at 120
  // beats a minute).
  const MIN_UPDATE_TICKS = 40;
  class Lane {
    constructor(points, decimals = 0, key = null) {
      this.ticks = points.map((p) => p[0]); this.values = points.map((p) => Number(p[1])); this.glides = points.map((p) => p.length > 2 ? !!p[2] : true);
      this.decimals = decimals; this.key = key;
      this.appliedTick = null; this.appliedValue = null; // the audio thread's own bookkeeping
    }
    at(tick) {
      const ticks = this.ticks;
      let lo = 0, hi = ticks.length; // the last point at or before tick
      while (lo < hi) { const mid = (lo + hi) >> 1; if (ticks[mid] <= tick) lo = mid + 1; else hi = mid; }
      const i = lo - 1;
      if (i < 0) return this.values[0];
      if (i + 1 >= ticks.length || !this.glides[i]) return this.values[i];
      const t0 = ticks[i], t1 = ticks[i + 1];
      if (t1 <= t0) return this.values[i + 1];
      return this.values[i] + (this.values[i + 1] - this.values[i]) * (tick - t0) / (t1 - t0);
    }
  }
  // lanes (from the page, see plan.js): [{trackId, target: 'volume' | 'pan' | 'effect', points, index, key, decimals}]
  // where index is the effect's place among the track's running effects.
  class AutomationPlayer {
    constructor(lanes) {
      this.mix = new Map(); // track id -> [volume lane or null, pan lane or null]
      this.effectLanes = new Map(); // track id -> [[chain index, lane]]
      this.pair = [0, 0];
      for (const lane of lanes || []) {
        if (!lane.points || !lane.points.length) continue;
        if (lane.target === 'volume' || lane.target === 'pan') {
          if (!this.mix.has(lane.trackId)) this.mix.set(lane.trackId, [null, null]);
          this.mix.get(lane.trackId)[lane.target === 'volume' ? 0 : 1] = new Lane(lane.points);
        } else if (lane.target === 'effect' && lane.index !== null && lane.index !== undefined) {
          if (!this.effectLanes.has(lane.trackId)) this.effectLanes.set(lane.trackId, []);
          this.effectLanes.get(lane.trackId).push([lane.index, new Lane(lane.points, lane.decimals || 0, lane.key)]);
        }
      }
    }
    get empty() { return !this.mix.size && !this.effectLanes.size; }
    // The track's volume and pan at `tick` (its own settings where it has no lane).
    mixAt(trackId, tick, volume, pan) {
      const lanes = this.mix.get(trackId), pair = this.pair;
      pair[0] = lanes && lanes[0] ? lanes[0].at(tick) : volume;
      pair[1] = lanes && lanes[1] ? lanes[1].at(tick) : pan;
      return pair;
    }
    // The effect chains were built afresh: every automated setting is put in again at the next block.
    forgetApplied() { for (const lanes of this.effectLanes.values()) for (const [, lane] of lanes) lane.appliedTick = lane.appliedValue = null; }
    // Put the automated settings at `tick` into the track's effect chain (rounded to each setting's own
    // precision, so a glide changes an effect only as often as it can be heard).
    applyEffects(trackId, chain, tick) {
      const lanes = this.effectLanes.get(trackId);
      if (!lanes) return;
      for (const [index, lane] of lanes) {
        const value = pyRound(lane.at(tick), lane.decimals);
        if (value === lane.appliedValue) continue;
        const last = lane.appliedTick;
        const gliding = last !== null && tick - last >= 0 && tick - last < MIN_UPDATE_TICKS && !lane.values.includes(value);
        if (gliding && chain.hasParam(index, lane.key, lane.appliedValue)) continue; // along a glide: the next small step comes a moment later
        chain.setParam(index, lane.key, value);
        lane.appliedTick = tick; lane.appliedValue = value;
      }
    }
  }

  MFE.PROCESSORS = PROCESSORS;
  MFE.Chain = Chain;
  MFE.AutomationPlayer = AutomationPlayer;
  MFE.pyRound = pyRound;
  MFE.effectParts = { FilterCascade, Section, Room, wetDry, dbToGain, roundEven, SILENCE };
})(globalThis.MFE = globalThis.MFE || {});
