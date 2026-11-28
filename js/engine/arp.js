// The arpeggiator's timing, on the audio thread (the arpeggiator part of the Windows engine.py).
// It plays the notes held on the musical keyboard one at a time: exactly on the beat grid of each bar
// while the song plays (and those notes are recorded while recording), and on a clock of its own, at
// the tempo where the playhead is, while the song is stopped.
//
// Like the other engine files this one uses no imports: it adds MFE.Arpeggiator, which core.js makes
// one of when it is there. The order of an arpeggio's notes (sequence) is the same function as in
// js/arpeggiator.js, which the page uses for the names of the patterns and speeds.
(function () {
  'use strict';
  const MFE = globalThis.MFE || (globalThis.MFE = {});
  const PPQ = 960;

  // One full cycle of the arpeggio, from the notes held (in the order they were pressed).
  function sequence(held, pattern, octaves) {
    if (!held.length) return [];
    const base = pattern === 'As played' ? [...new Set(held)] : [...new Set(held)].sort((a, b) => a - b);
    const notes = [];
    for (let octave = 0; octave < Math.max(1, Math.trunc(octaves)); octave++) for (const n of base) if (n + 12 * octave >= 0 && n + 12 * octave <= 127) notes.push(n + 12 * octave);
    if (pattern === 'Down') return notes.reverse();
    if (pattern === 'Up and down') return [...notes, ...notes.slice(1, -1).reverse()];
    if (pattern === 'Down and up') { const down = [...notes].reverse(); return [...down, ...down.slice(1, -1).reverse()]; }
    return notes;
  }

  class Arpeggiator {
    constructor(engine) {
      this.engine = engine;
      this.settings = null; // { pattern, stepTicks, octaves, gate } while the arpeggiator is on
      this.channel = 0;
      this.held = []; // notes held down, in the order they were pressed
      this.velocity = 100;
      this.steps = 0; // notes played since the keys went down
      this.note = null; // [channel, pitch] of the arpeggio note sounding now
      this.offAt = null; // when that note ends
      this.next = null; // when the next note starts
      this.onGrid = false; // true: the two times above are song ticks; false: samples of the engine's own clock
      this.last = null; // the last random note (Random does not repeat it)
      this.random = Math.random;
    }

    // { what: 'settings', settings } turns it on, changes it, or (settings null) turns it off;
    // { what: 'hold', channel, notes, velocity } says every note held now.
    command(cmd) {
      if (cmd.what === 'settings') {
        this.settings = cmd.settings || null;
        if (this.settings === null) { this.endNote(this.currentTick()); this.held = []; }
        this.next = null;
      } else if (cmd.what === 'hold') {
        if (cmd.channel !== this.channel) this.endNote(this.currentTick());
        const wasHeld = this.held.length > 0;
        this.channel = cmd.channel; this.held = Array.from(cmd.notes || []); this.velocity = cmd.velocity;
        if (!this.held.length) { this.endNote(this.currentTick()); this.next = null; } // letting go stops the arpeggio at once
        else if (!wasHeld) { this.steps = 0; this.next = null; } // a fresh chord starts from its first note
      }
    }
    panic() { this.note = null; this.held = []; this.next = null; }

    // The song position now while playing (to end arpeggio notes cleanly), else null.
    currentTick() { return this.engine.playing ? this.engine.positionTick() : null; }
    active() { return this.settings !== null && (this.held.length > 0 || this.note !== null); }

    // Playing started or stopped, or the playhead jumped: end the sounding note and plan again.
    resync(tick) { this.endNote(tick); this.next = null; this.onGrid = false; }

    // Stop the arpeggio note sounding now (recorded as ending at `tick` while recording).
    endNote(tick = null) {
      if (this.note === null) return;
      const [channel, pitch] = this.note, e = this.engine;
      this.note = null; this.offAt = null;
      e._noteOff(channel, pitch);
      if (tick !== null && e.recorder && channel === e.recorder.channel) e.recorder.noteOff(pitch, tick);
    }

    // The next note of the arpeggio.
    pick() {
      const notes = sequence(this.held, this.settings.pattern, this.settings.octaves);
      if (!notes.length) return null;
      let pitch;
      if (this.settings.pattern === 'Random') {
        const others = notes.filter((n) => n !== this.last), from = others.length ? others : notes;
        pitch = from[Math.min(from.length - 1, Math.floor(this.random() * from.length))];
      } else pitch = notes[this.steps % notes.length];
      this.steps += 1;
      this.last = pitch;
      return pitch;
    }

    // ---- bars (the arpeggio starts again from each bar's downbeat) -----------------
    _sigs() { return this.engine.data.sigs || DEFAULT_SIGS; }
    _barIndex(tick) { const s = this._sigs(); let k = s.ticks.length - 1; while (k > 0 && s.ticks[k] > tick) k--; return k; }
    _barOf(tick) { const s = this._sigs(), k = this._barIndex(tick); return s.bars[k] + Math.floor((Math.floor(tick) - s.ticks[k]) / s.per[k]); }
    _barTick(bar) { const s = this._sigs(); let k = s.bars.length - 1; while (k > 0 && s.bars[k] > bar) k--; return s.ticks[k] + (bar - s.bars[k]) * s.per[k]; }
    // Where the bar holding `tick` ends.
    barEnd(tick) { return this._barTick(this._barOf(Math.floor(tick)) + 1); }
    // The first arpeggio step at or after `tick`, counted from the start of its bar (counted from the song's
    // start, in 7/8 or 5/8 the notes would drift off the downbeats bar after bar).
    gridFrom(tick, step) {
      const bar = this._barOf(Math.floor(tick)), first = this._barTick(bar);
      const found = first + Math.ceil((tick - first) / step - 1e-6) * step;
      return Math.min(found, this._barTick(bar + 1));
    }

    // ---- while the song plays: notes exactly on the beat grid ------------------------
    // Arpeggio notes between song samples start and end; `done` samples of this block came before.
    segment(start, end, done = 0) {
      if (!this.active()) return;
      const e = this.engine, map = e.data.map;
      if (!this.onGrid) { // coming from the engine's own clock: start planning on the grid
        this.endNote(null); this.next = null; this.onGrid = true;
      }
      const step = this.settings.stepTicks;
      if (this.held.length && this.next === null) this.next = this.gridFrom(map.sampleToTick(start), step);
      for (;;) {
        const offAt = this.note !== null ? map.tickToSample(this.offAt) : null;
        const onAt = this.held.length && this.next !== null ? map.tickToSample(this.next) : null;
        if (offAt !== null && offAt < end && (onAt === null || offAt <= onAt)) {
          this._off(done + Math.max(0, offAt - start), this.offAt);
          continue;
        }
        if (onAt === null || onAt >= end) break;
        const tick = this.next;
        if (this.note !== null) this._off(done + Math.max(0, onAt - start), tick); // the note before is still on: it ends right here
        const pitch = this.pick();
        this.next = Math.min(tick + step, this.barEnd(tick));
        if (pitch === null) continue;
        this._on(done + Math.max(0, onAt - start), pitch, tick);
        this.offAt = tick + this.settings.gate * step;
      }
    }

    // ---- while the song is stopped: the arpeggiator's own clock -------------------------
    // Called once for every block of 64 samples.
    block() {
      const e = this.engine;
      if (e.playing || !this.active()) return;
      if (this.onGrid) { this.endNote(null); this.next = null; this.onGrid = false; }
      const t0 = e.clock, t1 = e.clock + 64;
      const step = this.stepSamples();
      if (this.held.length && this.next === null) this.next = t0; // the first note sounds straight away
      for (;;) {
        const offAt = this.note !== null ? this.offAt : null;
        const onAt = this.held.length && this.next !== null ? this.next : null;
        if (offAt !== null && offAt < t1 && (onAt === null || offAt <= onAt)) {
          this._off(Math.max(0, Math.trunc(offAt) - t0), null);
          continue;
        }
        if (onAt === null || onAt >= t1) break;
        const at = Math.trunc(onAt);
        if (this.note !== null) this._off(Math.max(0, at - t0), null);
        const pitch = this.pick();
        this.next = onAt + step;
        if (pitch === null) continue;
        this._on(Math.max(0, at - t0), pitch, null);
        this.offAt = onAt + this.settings.gate * step;
      }
    }
    // Samples between arpeggio notes, at the tempo where the playhead is.
    stepSamples() {
      const e = this.engine;
      return this.settings.stepTicks / PPQ * 60.0 / e.data.map.bpmAtSample(Math.max(0, e.position)) * e.rate;
    }

    // Sound (and, while recording, record) one arpeggio note on or off, `offset` samples into this block. A note that
    // starts or stops part-way through a block is heard from the next block on, as every note is.
    _on(offset, pitch, tick) {
      const e = this.engine;
      if (offset > 0) e.late = true;
      e._noteOn(this.channel, pitch, this.velocity);
      if (tick !== null && e.recorder && this.channel === e.recorder.channel) e.recorder.noteOn(pitch, this.velocity, tick);
      this.note = [this.channel, pitch];
    }
    _off(offset, tick) {
      const e = this.engine, [channel, pitch] = this.note;
      this.note = null; this.offAt = null;
      if (offset > 0) e.late = true;
      e._noteOff(channel, pitch);
      if (tick !== null && e.recorder && channel === e.recorder.channel) e.recorder.noteOff(pitch, tick);
    }
  }
  const DEFAULT_SIGS = { bars: [1], ticks: [0], per: [4 * PPQ] };

  MFE.Arpeggiator = Arpeggiator;
  MFE.arpSequence = sequence;
})();
