// The safety limiter, as Windows 0.9.15 has it (limiter.py; Russell, 16 Nov 2026: "if you add maybe 3 instruments
// ... the distortion is already clipping"; he chose a safety limiter on playback and exports in every project, with
// quieter starting levels for new tracks in new projects).
//
// Until then the mix went straight to full scale, where everything louder was cut off flat, and that flat cut is what
// distortion sounds like. The limiter turns the whole mix down just enough, at once, when a moment would pass the
// ceiling (one decibel under full scale), holds that for a moment and lets the level come back slowly, so nothing is
// cut flat and nothing pumps. Below the ceiling it does nothing at all: a mix that never reaches it is exactly as it
// was, sample for sample.
//
// It works without looking ahead, so it adds no delay: what is played and recorded stays on time. Being instant, the
// very first wave of a sudden loud moment is turned down on its own peak; the hold keeps the level down for the waves
// that follow, so a held chord or a bass note is not bent out of shape wave after wave.
//
// It keeps count of how hard it worked: the most it turned the mix down (mostDb), for the words after Stop and in
// the export result (said only when it was more than 3 dB, WORKED_DB), and the blocks in which it did.
//
// Windows works out a whole block at once with numpy; here it goes sample by sample, with the sliding maximum kept
// in a short queue, and gives the same numbers (tools/limiter-check compares the two on the same sound). Like the
// other engine files it uses no import or export: the audio thread, the export worker and Node share it.

(function (MFE) {
  'use strict';
  const CEILING_DB = -1.0; // the loudest the limiter lets through: one decibel under full scale
  const CEILING = Math.pow(10, CEILING_DB / 20);
  const HOLD_SECONDS = 0.021; // how long it keeps the level down after a loud moment (1024 samples at 48 kHz)
  const RELEASE_SECONDS = 0.15; // then how quickly the level comes back (time constant)
  const WORKED_DB = 3.0; // turned down by more than this: Musician Forge says so (Russell, 16 Nov 2026)
  const WORKED_LEVEL = CEILING * Math.pow(10, WORKED_DB / 20); // a level before the limiter that it turns down by WORKED_DB
  const QUIET = 1e-7; // less turning down than this is none (the level is back)

  // Python's round(): halves go to the even number.
  const roundEven = (x) => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r; };

  // How many decibels the limiter turns a moment of this level (before it) down by: 0 at or below the ceiling.
  function reductionDb(level) {
    level = Number(level);
    if (level <= CEILING) return 0;
    return 20 * Math.log10(level / CEILING);
  }

  // The hold in samples, a power of two (as Windows has it: its sliding maximum doubles its window each step).
  function holdLength(rate) {
    const wanted = Math.max(1, roundEven(HOLD_SECONDS * rate));
    let length = 1;
    while (length < wanted) length *= 2;
    return length;
  }

  // out[i] = the largest of values[i - window + 1 .. i] (window a power of two), for the values that have a whole
  // window: Windows' sliding_max, kept for the check that compares the two.
  function slidingMax(values, window) {
    const m = Float64Array.from(values);
    for (let w = 1; w < window; w *= 2) for (let i = m.length - 1; i >= w; i--) if (m[i - w] > m[i]) m[i] = m[i - w];
    return m.slice(window - 1);
  }

  // Keeps a stereo (or mono) sound under CEILING. process() changes the samples it is given in place.
  class SafetyLimiter {
    constructor(rate = 48000) {
      this.rate = Math.trunc(rate);
      this.hold = holdLength(this.rate);
      this.release = Math.exp(-1 / (RELEASE_SECONDS * this.rate)); // per sample
      // the needs of the last `hold` samples that can still be the largest: sample numbers and needs, largest first
      this._at = new Float64Array(this.hold + 1); this._needs = new Float64Array(this.hold + 1);
      this.reset();
      this.resetMeter();
    }

    // Forget any turning down in progress (a fresh start: an export, or after silence).
    reset() {
      this.reduction = 0; // how much the level is turned down now (1 - gain)
      this._n = 0; // samples worked through since the reset
      this._first = 0; this._size = 0; // the queue (a ring)
      this._lastNeed = -Infinity; // the last sample that needed turning down
    }

    // Start counting again: since Play, say.
    resetMeter() {
      this.mostDb = 0; // the most it turned the sound down, in decibels
      this.workedBlocks = 0; // blocks in which it turned the sound down by more than WORKED_DB
    }

    // Turning down in progress, or a loud moment still within the hold.
    get active() { return this.reduction > QUIET || this._lastNeed >= this._n - (this.hold - 1); }

    // Turn `count` samples from `from` down where they would pass the ceiling. right: null (or the same array as
    // left) for a mono sound. The two channels are turned down together.
    process(left, right, from = 0, count = left.length - from) {
      if (count <= 0) return;
      const stereo = !!right && right !== left, end = from + count;
      let loudest = 0;
      for (let i = from; i < end; i++) {
        let level = left[i] < 0 ? -left[i] : left[i];
        if (stereo) { const b = right[i] < 0 ? -right[i] : right[i]; if (b > level) level = b; }
        if (level > loudest) loudest = level;
      }
      if (loudest <= CEILING && !this.active) return; // nothing to do: exactly as it was
      const hold = this.hold, release = this.release, at = this._at, needs = this._needs, ring = at.length;
      let reduction = this.reduction, least = 1;
      for (let i = from; i < end; i++) {
        const t = this._n++;
        let level = left[i] < 0 ? -left[i] : left[i];
        if (stereo) { const b = right[i] < 0 ? -right[i] : right[i]; if (b > level) level = b; }
        if (level > CEILING) {
          const need = 1 - CEILING / Math.max(level, 1e-30);
          // a need no larger than this one, before it, can never be the largest again
          while (this._size && needs[(this._first + this._size - 1) % ring] <= need) this._size--;
          const k = (this._first + this._size) % ring;
          at[k] = t; needs[k] = need; this._size++;
          this._lastNeed = t;
        }
        while (this._size && at[this._first] <= t - hold) { this._first = (this._first + 1) % ring; this._size--; }
        const held = this._size ? needs[this._first] : 0;
        // the hold, then the slow way back up
        reduction *= release;
        if (held > reduction) reduction = held;
        const gain = 1 - (reduction < 1 ? reduction : 1);
        if (gain < least) least = gain;
        if (gain !== 1) {
          const g = Math.fround(gain); // (as Windows multiplies its 32-bit sound by a 32-bit gain)
          left[i] *= g;
          if (stereo) right[i] *= g;
        }
      }
      this.reduction = reduction < 1 ? reduction : 1;
      if (this.reduction <= QUIET && !(this._lastNeed >= this._n - (hold - 1))) this.reduction = 0;
      if (least < 1) {
        const turned = -20 * Math.log10(Math.max(least, 1e-9));
        if (turned > this.mostDb) this.mostDb = turned;
        if (turned > WORKED_DB) this.workedBlocks++;
      }
    }
  }

  MFE.SafetyLimiter = SafetyLimiter;
  MFE.limiter = { CEILING_DB, CEILING, HOLD_SECONDS, RELEASE_SECONDS, WORKED_DB, WORKED_LEVEL, QUIET, reductionDb, holdLength, slidingMax };
})(globalThis.MFE = globalThis.MFE || {});
