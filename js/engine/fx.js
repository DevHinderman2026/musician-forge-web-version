// Licence: this file follows the methods of FluidSynth (https://www.fluidsynth.org, by the FluidSynth
// team), which is under the GNU Lesser General Public License, version 2.1, so this file is under that
// licence too. It is a separate file that can be replaced, as that licence asks. The rest of Musician
// Forge Web Edition is under the MIT License.
// The reverb and chorus every SoundFont instrument can send some of its
// sound to. Both follow FluidSynth's own (its 2.x reverb, a feedback delay
// network of eight modulated delay lines, and its stereo chorus with three
// modulated taps), with FluidSynth's default settings, because that is what
// the instruments were voiced for and what the Windows version plays.
//
// Each works on 64 samples at a time: process(input, left, right) adds its
// sound to left and right.

(function (MFE) {
  'use strict';
  const BLOCK = 64;
  const DC = Math.fround(1e-8); // a tiny offset that keeps the numbers from going denormal
  const FIXED_GAIN = Math.fround(0.1);

  // A sine made by a two-term recurrence, stepped once per modulation update.
  class Sine {
    constructor(freq, rate, phaseDegrees) {
      const w = 2 * Math.PI * freq / rate, a = (2 * Math.PI / 360) * phaseDegrees;
      this.a1 = 2 * Math.cos(w);
      this.b2 = Math.sin(a - w); this.b1 = Math.sin(a);
      this.reset = Math.sin(Math.PI / 2 - w);
    }
    next() {
      let out = this.a1 * this.b1 - this.b2;
      this.b2 = this.b1;
      if (out >= 1) { out = 1; this.b2 = this.reset; }
      if (out <= -1) { out = -1; this.b2 = -this.reset; }
      this.b1 = out;
      return out;
    }
  }

  const NOMINAL = [601, 691, 773, 839, 919, 997, 1061, 1129]; // delay lengths at 44.1 kHz, before doubling
  const N = 8, MOD_RATE = 50;

  class Reverb {
    constructor(rate, settings = {}) {
      this.rate = rate;
      let depth = 4, factor = 2;
      if (rate > 44100) { const f = rate / 44100; factor *= f; depth *= f; }
      // FluidSynth sizes its delay lines once, for the highest sample rate it allows (96 kHz), and
      // keeps those sizes at every rate; the reverb's character at 48 kHz comes from that, so the
      // same sizes are used here.
      const fMax = Math.max(rate, 96000) / 44100, factorMax = 2 * fMax; let depthMax = 4 * fMax;
      this.buf = []; this.size = new Int32Array(N); this.len = new Int32Array(N);
      this.lineIn = new Int32Array(N); this.lineOut = new Int32Array(N);
      this.center = new Float64Array(N); this.depth = new Int32Array(N); this.index = new Int32Array(N);
      this.frac = new Float64Array(N); this.ap = new Float64Array(N);
      this.damp = new Float64Array(N); this.b0 = new Float64Array(N); this.a1 = new Float64Array(N);
      this.gl = new Float64Array(N); this.gr = new Float64Array(N);
      this.out = new Float64Array(N);
      this.sines = [];
      for (let i = 0; i < N; i++) {
        const lengthMax = Math.floor(NOMINAL[i] * factorMax);
        if (depthMax >= lengthMax) depthMax = lengthMax - 1;
        this.size[i] = Math.floor(lengthMax + depthMax + 1);
        const length = Math.floor(NOMINAL[i] * factor);
        if (depth >= length) depth = length - 1;
        this.len[i] = this.size[i] - Math.floor(depth) - 1;
        this.buf.push(new Float64Array(this.size[i]).fill(DC));
        this.lineIn[i] = 0; this.lineOut[i] = 1;
        this.center[i] = 1 + depth; this.depth[i] = Math.floor(depth); this.index[i] = MOD_RATE;
        this.sines.push(new Sine(MOD_RATE, rate, (360 / N) * i));
      }
      this.tone = 0;
      this.set(settings.roomsize ?? 0.2, settings.damp ?? 0, settings.width ?? 0.5, settings.level ?? 0.9);
    }

    set(roomsize, damp, width, level) {
      const clip = (x) => Math.max(0, Math.min(1, x));
      roomsize = clip(roomsize); damp = clip(damp); level = clip(level);
      const wet = (level * 5) / (1 + width * Math.fround(0.2));
      const wet1 = wet * (width / 2 + 0.5);
      let wet2 = wet * ((1 - width) / 2);
      for (let i = 0; i < N; i++) { this.gl[i] = (i & 1) ? -wet1 : wet1; this.gr[i] = (i & 2) ? -wet1 : wet1; }
      if (wet1 > 0) wet2 /= wet1;
      this.wet2 = wet2;
      // How long the reverb rings, and how much faster the high end dies.
      const T = 1 / this.rate, L = this.len[N - 1];
      const gMax = Math.pow(10, ((-3 * L) / 12.5) * T), gMin = Math.pow(10, ((-3 * L) / Math.fround(0.7)) * T);
      const gTmp = gMin + roomsize * (gMax - gMin);
      const time = -3 * Math.LN10 * L * T / Math.log(gTmp);
      const alpha2 = 1 / (1 - damp / (0.25 * Math.log(gTmp))), alpha = Math.sqrt(alpha2);
      const beta = (1 - alpha) / (1 + alpha);
      this.tb1 = 1 / (1 - beta); this.tb2 = beta * this.tb1; this.tone = 0;
      for (let i = 0; i < N; i++) {
        const gi = Math.pow(10, -3 * this.len[i] * T / time);
        const ai = 0.25 * Math.log(gi) * (1 - 1 / alpha2);
        this.b0[i] = gi * (1 - ai); this.a1[i] = -ai;
      }
    }

    reset() { for (let i = 0; i < N; i++) { this.buf[i].fill(DC); this.damp[i] = 0; this.ap[i] = 0; } this.tone = 0; }

    process(input, left, right) {
      const { buf, size, lineIn, lineOut, center, depth, index, frac, ap, damp, b0, a1, gl, gr, out, sines } = this;
      const tb1 = this.tb1, tb2 = this.tb2, wet2 = this.wet2;
      let tone = this.tone;
      for (let k = 0; k < BLOCK; k++) {
        let xn = input[k] * FIXED_GAIN + DC;
        const t = xn * tb1 - tb2 * tone; tone = xn; xn = t;
        let sum = 0, oL = 0, oR = 0;
        for (let i = 0; i < N; i++) {
          const line = buf[i], sz = size[i];
          if (++index[i] >= MOD_RATE) {
            index[i] = 0;
            const at = center[i] + sines[i].next() * depth[i];
            let whole;
            if (at >= 0) { whole = Math.trunc(at); lineOut[i] = whole >= sz ? whole - sz : whole; } else { whole = Math.trunc(at - 1); lineOut[i] = whole + sz; }
            frac[i] = at - whole;
            center[i] += MOD_RATE; if (center[i] >= sz) center[i] -= sz;
          }
          let p = lineOut[i];
          let d = line[p];
          if (++p >= sz) p -= sz;
          lineOut[i] = p;
          d += frac[i] * (line[p] - ap[i]); ap[i] = d;
          d = b0[i] * d - damp[i] * a1[i]; damp[i] = d;
          out[i] = d; sum += d; oL += gl[i] * d; oR += gr[i] * d;
        }
        sum = sum * (-2 / N) + xn;
        for (let i = 0; i < N; i++) {
          const line = buf[i]; let p = lineIn[i];
          line[p] = out[i + 1 < N ? i + 1 : 0] + sum;
          if (++p >= size[i]) p -= size[i];
          lineIn[i] = p;
        }
        oL -= DC; oR -= DC;
        left[k] += oL + oR * wet2; right[k] += oR + oL * wet2;
      }
      this.tone = tone;
    }
  }

  // ---- Chorus: three taps on one delay line, each swept by its own sine ----
  const MAX_SAMPLES = 2048;

  class Chorus {
    constructor(rate, settings = {}) {
      this.rate = rate;
      this.size = MAX_SAMPLES + 1;
      this.line = new Float64Array(this.size);
      this.lineIn = 0;
      this.set(settings.nr ?? 3, settings.level ?? 2, settings.speed ?? 0.3, settings.depth ?? 8);
    }
    set(nr, level, speed, depthMs) {
      nr = Math.max(0, Math.min(99, nr | 0));
      speed = Math.max(0.1, Math.min(5, speed));
      if (depthMs < 0) depthMs = 0;
      if (level < 0) level = 0; else if (level > 10) level = 0.1;
      this.nr = nr;
      let d = Math.floor(depthMs / 1000 * this.rate);
      if (d > MAX_SAMPLES) d = MAX_SAMPLES;
      this.depth = d >> 1;
      this.modRate = 5;
      if (this.depth > 176) this.modRate += Math.trunc((this.depth - 176) * -1 / 848);
      let c = this.lineIn - (1 + this.depth); if (c < 0) c += this.size;
      this.center = c; this.index = this.modRate;
      this.sines = []; this.lineOut = new Int32Array(nr); this.frac = new Float64Array(nr); this.ap = new Float64Array(nr);
      for (let i = 0; i < nr; i++) this.sines.push(new Sine(speed * this.modRate, this.rate, (360 / nr) * i));
      const width = 10;
      let wet = level;
      if (nr > 1) { wet /= 1 + width * Math.fround(0.2); this.wet1 = wet * (width / 2 + 0.5); this.wet2 = wet * ((1 - width) / 2); } else { this.wet1 = wet; this.wet2 = -wet; }
    }
    reset() { this.line.fill(0); this.ap.fill(0); this.frac.fill(0); }

    process(input, left, right) {
      const { line, size, sines, lineOut, frac, ap, nr, modRate, depth, wet1, wet2 } = this;
      let lineIn = this.lineIn, index = this.index, center = this.center;
      for (let k = 0; k < BLOCK; k++) {
        let d0 = 0, d1 = 0, y = 0;
        index++;
        const update = index >= modRate;
        for (let i = 0; i < nr; i++) {
          if (update) {
            const at = center + sines[i].next() * depth;
            let whole;
            if (at >= 0) { whole = Math.trunc(at); lineOut[i] = whole >= size ? whole - size : whole; } else { whole = Math.trunc(at - 1); lineOut[i] = whole + size; }
            frac[i] = at - whole;
          }
          let p = lineOut[i];
          y = line[p];
          if (++p >= size) p -= size;
          lineOut[i] = p;
          y += frac[i] * (line[p] - ap[i]); ap[i] = y;
          if (i & 1) d1 += y; else d0 += y;
        }
        if (update) { index = 0; center += modRate; if (center >= size) center -= size; }
        if ((nr & 1) && nr > 2) d1 += y; // with an odd number of taps the last one goes to both sides
        line[lineIn] = input[k];
        if (++lineIn >= size) lineIn -= size;
        left[k] += d0 * wet1 + d1 * wet2; right[k] += d1 * wet1 + d0 * wet2;
      }
      this.lineIn = lineIn; this.index = index; this.center = center;
    }
  }

  MFE.Reverb = Reverb; MFE.Chorus = Chorus;
})(globalThis.MFE = globalThis.MFE || {});
