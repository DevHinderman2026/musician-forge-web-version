// The engine: everything that turns a song into sound. It plays the notes
// and recordings of the song's playback data, the metronome and the notes
// played live, takes down what is recorded, and mixes every track through
// its effects, volume and pan. It is the Windows version's engine.py, kept
// to the same rules, in the same order.
//
// One engine, two homes: the very same file runs on the audio thread while
// you play, and in the export worker, faster than real time, so an export is
// exactly what was heard. Like the other engine files it uses no import or
// export.
//
// The page never touches the engine directly: it sends commands (command())
// and reads the messages the engine leaves in `messages`. Commands are
// applied at the start of the next 64-sample block.

(function (MFE) {
  'use strict';
  const BLOCK = 64;
  const PPQ = 960;
  const FADE = 64; // recordings fade over 64 samples where they start, stop or are cut, so nothing clicks
  const END_OF_SONG_SECONDS = 2.0; // keep playing this long after the last note ends
  const LATE_START_SECONDS = 0.1; // a note a change starts late needs this much of it left
  const MIN_RECORDED_LENGTH = 60; // ticks: very short taps still make a sound
  const RECORD_GRACE_TICKS = PPQ / 4; // a note up to a sixteenth early is pulled onto the start
  const GAIN_RAMP_BLOCKS = 8; // a fader move reaches its new level over 512 samples

  // ---- Song time: ticks and samples -------------------------------------------
  // The sums are done exactly as the Windows version's timeline.py does them (in seconds), so a tick
  // lands on the same sample and a sample on the same tick in both editions, to the last digit.
  const roundEven = (x) => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r; };
  class TempoMap {
    constructor(ticks, bpms, rate) {
      const n = Math.max(1, ticks ? ticks.length : 0);
      this.rate = rate;
      this.t = new Float64Array(n); this.secs = new Float64Array(n); this.spt = new Float64Array(n); // spt: seconds for one tick
      this.bpms = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        this.t[i] = ticks && ticks.length ? ticks[i] : 0;
        this.bpms[i] = bpms && bpms.length ? bpms[i] : 120;
        this.spt[i] = 60.0 / (this.bpms[i] * PPQ);
        this.secs[i] = i === 0 ? 0 : this.secs[i - 1] + (this.t[i] - this.t[i - 1]) * this.spt[i - 1];
      }
    }
    tickToSeconds(tick) {
      let i = this.t.length - 1;
      while (i > 0 && this.t[i] > tick) i--;
      return this.secs[i] + (tick - this.t[i]) * this.spt[i];
    }
    // The sample a tick falls on (a whole number).
    tickToSample(tick) { return roundEven(this.tickToSeconds(tick) * this.rate); }
    sampleToTick(sample) {
      const seconds = sample / this.rate;
      let i = this.secs.length - 1;
      while (i > 0 && this.secs[i] > seconds) i--;
      return this.t[i] + (seconds - this.secs[i]) / this.spt[i];
    }
    // The tempo at a place in the song (the delay effect keeps its echoes in time with it).
    bpmAtSample(sample) {
      const tick = Math.max(0, this.sampleToTick(sample));
      let i = this.t.length - 1;
      while (i > 0 && this.t[i] > tick) i--;
      return this.bpms[i];
    }
    same(other) {
      if (this.t.length !== other.t.length) return false;
      for (let i = 0; i < this.t.length; i++) if (this.t[i] !== other.t[i] || this.spt[i] !== other.spt[i]) return false;
      return true;
    }
  }

  // A short wooden-sounding click. Accented clicks are higher and louder.
  function makeClick(rate, accent) {
    const length = Math.floor(0.035 * rate), out = new Float32Array(length);
    const freq = accent ? 1760 : 1320, level = accent ? 0.55 : 0.38;
    for (let i = 0; i < length; i++) {
      const t = i / rate;
      out[i] = (Math.sin(2 * Math.PI * freq * t) + 0.3 * Math.sin(2 * Math.PI * freq * 2.01 * t)) * Math.exp(-t * 90) * level / 1.3;
    }
    return out;
  }

  // (left, right) gains for a track's volume and pan: volume is (volume / 100)
  // squared; instrument tracks pan with constant power and full level in the
  // middle; audio tracks use a balance control (the far side fades out).
  function trackGains(kind, volume, pan, out) {
    const v = Math.max(0, Math.min(100, volume)) / 100, level = v * v;
    const p = Math.max(-100, Math.min(100, pan)) / 100;
    if (p === 0) { out[0] = level; out[1] = level; return out; }
    if (kind === 'audio') { out[0] = level * Math.min(1, 1 - p); out[1] = level * Math.min(1, 1 + p); return out; }
    const angle = (p + 1) * Math.PI / 4;
    out[0] = level * Math.SQRT2 * Math.cos(angle); out[1] = level * Math.SQRT2 * Math.sin(angle);
    return out;
  }

  // Collects the notes played while recording.
  class Recorder {
    constructor(trackId, channel, startTick) { this.trackId = trackId; this.channel = channel; this.startTick = Math.round(startTick); this.pending = new Map(); this.notes = []; }
    noteOn(pitch, velocity, tick) {
      tick = Math.round(tick);
      if (tick < this.startTick - RECORD_GRACE_TICKS) return false;
      tick = Math.max(tick, this.startTick);
      if (this.pending.has(pitch)) this.noteOff(pitch, tick); // the same key struck again before release
      this.pending.set(pitch, [tick, velocity]);
      return true;
    }
    noteOff(pitch, tick) {
      const started = this.pending.get(pitch);
      if (!started) return;
      this.pending.delete(pitch);
      this.notes.push([started[0], Math.max(MIN_RECORDED_LENGTH, Math.round(tick) - started[0]), pitch, started[1]]);
    }
    finish(tick) {
      for (const pitch of [...this.pending.keys()]) this.noteOff(pitch, tick);
      this.notes.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
      return this.notes;
    }
  }

  function lowerBound(arr, value) {
    let lo = 0, hi = arr.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < value) lo = mid + 1; else hi = mid; }
    return lo;
  }

  const EMPTY_I32 = new Int32Array(0), EMPTY_U8 = new Uint8Array(0);
  function emptyData(rate) {
    return {
      rate, map: new TempoMap(null, null, rate), beatSamples: EMPTY_I32, beatDown: EMPTY_U8,
      ev: { samples: EMPTY_I32, kinds: EMPTY_U8, chans: EMPTY_U8, pitches: EMPTY_U8, vels: EMPTY_U8 },
      notes: { on: EMPTY_I32, off: EMPTY_I32, chan: EMPTY_U8, pitch: EMPTY_U8, vel: EMPTY_U8 },
      endSample: 0, setups: [], mix: [], audio: [], channelOf: new Map(), usedChannels: new Set(), automation: null,
    };
  }

  class Engine {
    constructor(rate, options = {}) {
      this.rate = rate;
      this.synth = new MFE.Synth(rate, { channels: options.channels || 40, reverb: options.reverb, chorus: options.chorus });
      this.channelCount = this.synth.channels.length;
      this.live = options.live !== false; // false while exporting
      this.gainRampBlocks = options.gainRampBlocks || GAIN_RAMP_BLOCKS;
      this.commands = [];
      this.messages = [];
      this.data = emptyData(rate);
      this.buffers = new Map(); // recordings by id: { channels: [Int16Array or Float32Array], frames, scale }

      this.position = 0; // song position in samples at the start of the next block
      this.playing = false; this.recording = false;
      this.countInEnd = null; // sample where the count-in finishes
      this.heardFrom = null; // where playback last started starting notes
      this.recorder = null; this.tape = null;
      this.noteRoom = null; // how many more notes the take being recorded may hold (null: any number)

      this.metronomeOn = false; this.metronomeVolume = 0.7; this.masterGain = 1;
      this.recordOffset = 0; // seconds: notes from the musical keyboard
      this.audioOffset = 0; // seconds: recordings from the microphone
      this.stopAtEnd = true;
      this.keepLevels = false; this.levels = new Float32Array(BLOCK); // (exports) each frame's level before the limiter
      // The safety limiter (Windows 0.9.15, limiter.js): keeps the mix under full scale instead of cutting it off flat.
      // Audio settings can turn it off (settings "safety_limiter"); then the mix is cut off at full scale as before.
      // (A page or tool that did not load limiter.js cuts it off at full scale too.)
      this.limiter = MFE.SafetyLimiter ? new MFE.SafetyLimiter(rate) : null;
      this.limiterOn = true;
      // while the limiter turns the mix down by more than 3 dB: how loud each track was there (track id -> level, the
      // loudest moment), so the words after Stop can name the loudest tracks; emptied when playing starts
      this.loudTracks = new Map();
      // Musician Forge's own microphone level (Windows 0.9.15, micsetup.py): decibels added to the microphone's
      // sound, with a safety limiter after it, before it is recorded, heard or measured (0: as the browser sends it)
      this.micGainDb = 0; this.micGain = 1;
      this.micLimiter = MFE.SafetyLimiter ? new MFE.SafetyLimiter(rate) : null;
      this.micL = new Float32Array(BLOCK); this.micR = new Float32Array(BLOCK);

      this.loopTicks = null; this.endTick = null; this.muteFromTick = null;
      this.loop = null; this.endSample = null; this.muteFrom = null;

      this.sounding = new Set(); // channel * 128 + pitch of the notes playback has sounding
      this.applied = new Map(); // channel -> its instrument, as last given to the synthesizer
      this.clicks = []; this.scheduledOffs = []; this.tails = []; this.fadeIn = null;
      this.clickAccent = makeClick(rate, true); this.clickNormal = makeClick(rate, false);
      this.gains = new Float64Array(2 * this.channelCount).fill(1);
      this.gainStep = new Float64Array(2 * this.channelCount); this.gainLeft = new Int32Array(this.channelCount);
      this.gainTarget = new Float64Array(2 * this.channelCount).fill(1);
      this.gainOwner = new Map();
      this.chains = new Map(); // track id -> effects chain
      this.clock = 0; // free-running sample counter
      this.blocks = 0; this.errors = 0; this.badBlocks = 0;
      this.monitoring = false; this.monitorGain = 1; this.monitorChannel = -1;
      this.inL = null; this.inR = null; // this block's microphone sound, when there is any
      this.probe = null;
      this.micTest = null;
      this._segs = []; this._pair = [0, 0];
      // A note that starts or stops part-way through a 64-sample block is heard from the next block
      // on (the synthesizer works a block at a time, as FluidSynth does): `late` says the block has
      // been entered, and `queue` holds what waits for the next one, in order.
      this.late = false; this.queue = [];
      this.arp = MFE.Arpeggiator ? new MFE.Arpeggiator(this) : null;
    }

    command(cmd) { this.commands.push(cmd); }

    // ---- SoundFonts and recordings (given directly, before playing) -------------
    addSoundFont(buffer, name, bankOffset = 0) {
      const font = new MFE.SoundFont(buffer, name);
      this.synth.addSoundFont(font, bankOffset);
      for (const [channel, s] of this.applied) this.synth.programSelect(channel, s.bank, s.program);
      return font;
    }
    removeSoundFont(name) {
      const gone = this.synth.removeSoundFont(name);
      if (gone) for (const [channel, s] of this.applied) this.synth.programSelect(channel, s.bank, s.program);
      return gone;
    }
    setBuffer(id, buffer) { if (buffer) this.buffers.set(id, buffer); else this.buffers.delete(id); }

    // New playback data from the page: made ready, then swapped in between two blocks.
    prepare(plan) {
      plan.map = new TempoMap(plan.tempos.ticks, plan.tempos.bpms, this.rate);
      const n = plan.beats.ticks.length, bs = new Int32Array(n);
      for (let i = 0; i < n; i++) bs[i] = Math.round(plan.map.tickToSample(plan.beats.ticks[i]));
      plan.beatSamples = bs; plan.beatDown = plan.beats.down;
      plan.channelOf = new Map(plan.mix.map((m) => [m.trackId, m.channel]));
      plan.automation = plan.automationData && plan.automationData.length && MFE.AutomationPlayer ? new MFE.AutomationPlayer(plan.automationData) : null;
      return plan;
    }

    positionTick() { return this.data.map.sampleToTick(this.position); }
    inCountIn() { return this.countInEnd !== null && this.position < this.countInEnd; }

    // ---- The audio block ------------------------------------------------------------
    // Fill outL and outR (frames long, a multiple of 64) from index `at`.
    process(outL, outR, frames, at = 0) {
      for (let done = 0; done < frames; done += BLOCK) {
        try { this._block(outL, outR, at + done); } catch (e) {
          this.errors++;
          if (this.errors <= 5) this.messages.push({ type: 'error', text: String(e && e.stack || e) });
          outL.fill(0, at + done, at + done + BLOCK); outR.fill(0, at + done, at + done + BLOCK);
        }
      }
    }

    _block(outL, outR, at) {
      this._takeInput();
      this.late = false;
      if (this.queue.length) {
        const q = this.queue; this.queue = [];
        for (let i = 0; i < q.length; i += 4) { if (q[i]) this.synth.noteOn(q[i + 1], q[i + 2], q[i + 3]); else this.synth.noteOff(q[i + 1], q[i + 2]); }
      }
      this._applyCommands();
      // a song holds so many notes: a take that fills it stops
      if (this.recorder && this.noteRoom !== null && this.playing && this.recorder.notes.length + this.recorder.pending.size >= this.noteRoom) this._stop('notes', 0);
      const synth = this.synth, segs = this._segs;
      segs.length = 0;
      outL.fill(0, at, at + BLOCK); outR.fill(0, at, at + BLOCK);
      let newClicks = null;
      if (this.playing) {
        let done = 0;
        while (done < BLOCK && this.playing) {
          const start = this.position;
          let count = BLOCK - done, wrap = false;
          if (this.loop !== null) {
            const a = this.loop[0], b = this.loop[1];
            if (a <= start && start < b && start + count >= b && b > a) { count = b - start; wrap = true; }
          }
          if (this.endSample !== null && start < this.endSample && this.endSample < start + count) {
            count = this.endSample - start; wrap = false; // the end of the range falls inside this block: stop on its exact sample
          }
          if (count > 0) {
            const clicks = this._playSegment(done, count);
            if (clicks) newClicks = newClicks ? newClicks.concat(clicks) : clicks;
            done += count;
          }
          if (wrap) this._wrapLoop(done); else if (this._reachedEnd()) this._stop('end', done);
        }
      }
      if (this.arp) this.arp.block();
      this.late = true;
      synth.renderBlock();
      for (let i = 0; i < segs.length; i += 3) this._mixAudio(segs[i], segs[i + 1], segs[i + 2]);
      if (this.tails.length) this._playTails(outL, outR, at);
      if (this.monitoring && this.inL) this._playMonitor();
      this._mixChannels(outL, outR, at);
      if (this.clicks.length) this._continueClicks(outL, outR, at, 0, this.clicks.length);
      if (newClicks) for (const [offset, click] of newClicks) { this.clicks.push({ click, pos: 0, volume: this.metronomeVolume }); this._continueClicks(outL, outR, at, offset, 1); }
      if (this.scheduledOffs.length) this._runScheduledOffs();
      if (this.probe) this._probeClicks(outL, outR, at);
      const g = this.masterGain, levels = this.keepLevels ? this.levels : null;
      let bad = false, loudest = 0;
      for (let i = at; i < at + BLOCK; i++) {
        let l = Math.fround(outL[i] * g), r = Math.fround(outR[i] * g);
        if (!(l === l && r === r) || l === Infinity || l === -Infinity || r === Infinity || r === -Infinity) { bad = true; l = 0; r = 0; }
        const a = l < 0 ? -l : l, b = r < 0 ? -r : r, level = a > b ? a : b;
        if (levels) levels[i - at] = level; // (exports) how loud each frame was before the limiter or full scale
        if (level > loudest) loudest = level;
        outL[i] = l; outR[i] = r;
      }
      if (bad) this._silenceBadNumbers();
      // the safety limiter, then full scale (as Windows 0.9.15 does: after the export's levels, before the final cut)
      const limiter = this.limiterOn ? this.limiter : null;
      if (limiter && (loudest > MFE.limiter.CEILING || limiter.active)) {
        if (loudest > MFE.limiter.WORKED_LEVEL && this.data.mix.length) this._noteLoudTracks();
        limiter.process(outL, outR, at, BLOCK);
      }
      if (loudest > 1) {
        for (let i = at; i < at + BLOCK; i++) {
          const l = outL[i], r = outR[i];
          outL[i] = l > 1 ? 1 : l < -1 ? -1 : l; outR[i] = r > 1 ? 1 : r < -1 ? -1 : r;
        }
      }
      this.clock += BLOCK; this.blocks++;
      if (this.micTest && this.clock >= this.micTest.until) { const t = this.micTest; this.micTest = null; this.messages.push({ type: 'micTested', peak: t.peak, rawPeak: t.rawPeak, frames: t.frames, levels: t.levels }); }
      this.inL = null; this.inR = null;
    }

    // A block held a number that is not a number (only a broken input could
    // bring one): the effects start afresh, since a reverb or delay would
    // otherwise keep it going round for good.
    _silenceBadNumbers() {
      this.chains.clear(); this._syncChains(this.data);
      if (this.data.automation) this.data.automation.forgetApplied(); // a fresh chain holds the saved settings, not the automated ones
      for (const ch of this.synth.channels) { if (ch.reverb) ch.reverb.reset(); if (ch.chorus) ch.chorus.reset(); }
      this.badBlocks++;
      if (this.badBlocks <= 3) this.messages.push({ type: 'error', text: 'A block of sound held a bad number: it was silenced and the effects were reset' });
    }

    // The limiter is about to turn this block down by more than 3 dB: keep how loud each track is in it (its channel's
    // sound at its volume and pan, the loudest moment of each), as Windows 0.9.15 does (Engine._note_loud_tracks), so
    // the words after Stop can name the loudest tracks. (Windows measures the sound before the track's effects; here
    // the channel holds it after them: near enough to name the loudest.)
    _noteLoudTracks() {
      const chans = this.synth.channels, gains = this.gains, mix = this.data.mix;
      for (let k = 0; k < mix.length; k++) {
        const m = mix[k], ch = chans[m.channel];
        if (!ch) continue;
        const L = ch.L, R = ch.R, gl = gains[2 * m.channel], gr = gains[2 * m.channel + 1];
        let a = 0, b = 0;
        for (let i = 0; i < BLOCK; i++) { const x = L[i] < 0 ? -L[i] : L[i], y = R[i] < 0 ? -R[i] : R[i]; if (x > a) a = x; if (y > b) b = y; }
        const level = Math.max(a * gl, b * gr);
        if (level > (this.loudTracks.get(m.trackId) || 0)) this.loudTracks.set(m.trackId, level);
      }
    }
    // What the limiter did since playing started, for the words after Stop (Windows Session.limiter_words).
    limiterReport() {
      return { on: !!(this.limiterOn && this.limiter), most: this.limiter ? this.limiter.mostDb : 0, loud: [...this.loudTracks] };
    }

    // Play `count` samples from the playhead, `done` samples into this block.
    _playSegment(done, count) {
      const start = this.position, end = start + count, d = this.data, ev = d.ev;
      const countingIn = this.countInEnd !== null && start < this.countInEnd;
      const samples = ev.samples, n = samples.length, muteFrom = this.muteFrom, cie = this.countInEnd;
      for (let i = lowerBound(samples, start); i < n && samples[i] < end; i++) {
        const kind = ev.kinds[i];
        if (kind === 1 && ((cie !== null && samples[i] < cie) || (muteFrom !== null && samples[i] >= muteFrom))) continue;
        if (done + samples[i] - start > 0) this.late = true;
        this._fire(kind, ev.chans[i], ev.pitches[i], ev.vels[i]);
      }
      if (this.arp) this.arp.segment(start, end, done);
      if (d.audio.length) this._segs.push(done, start, end);
      this.position = end;
      this.late = true;
      if (countingIn && this.position >= this.countInEnd) this.countInEnd = null; // count-in over: later loop passes play normally
      return this._beatClicks(start, end, done);
    }

    _reachedEnd() {
      if (this.endSample !== null) return this.position >= this.endSample;
      // A looping section goes round until it is stopped. (The Windows engine, 0.9.11, stops it two seconds after
      // the song's last note when the loop has not come round by then, and says "End of song, stopped": a section
      // with a few silent bars at its end then never loops. That is a fault there, so it is not copied.)
      if (this.loop !== null) return false;
      const d = this.data;
      return this.stopAtEnd && !this.recording && d.ev.samples.length > 0 && this.position > d.endSample + END_OF_SONG_SECONDS * this.rate;
    }

    // The playhead reached the end of the looped section: go back to its start.
    _wrapLoop(offset) {
      this._cutAudio(offset);
      this.fadeIn = null;
      this._releasePlaybackNotes();
      const startTick = this.loopTicks[0], endTick = this.loopTicks[1];
      if (this.arp) this.arp.resync(endTick);
      if (this.recorder) {
        const notes = this.recorder.finish(endTick);
        this.messages.push({ type: 'recorded', trackId: this.recorder.trackId, notes, looped: true });
        if (this.noteRoom !== null) this.noteRoom = Math.max(0, this.noteRoom - notes.length);
        this.recorder = new Recorder(this.recorder.trackId, this.recorder.channel, startTick);
      }
      this.position = this.loop[0];
      this.heardFrom = this.position;
      this.messages.push({ type: 'looped' });
    }

    // ---- Mixing: each track through its effects, then its volume and pan -----------
    _mixChannels(outL, outR, at) {
      const d = this.data, synth = this.synth, chans = synth.channels, pair = this._pair;
      const gains = this.gains, step = this.gainStep, left = this.gainLeft, target = this.gainTarget;
      const automation = d.automation;
      let tickTo = 0;
      if (automation) tickTo = Math.max(0, d.map.sampleToTick(this.position));
      if (this.chains.size) this.bpm = d.map.bpmAtSample(Math.max(0, this.position));
      const mix = d.mix;
      for (let k = 0; k < mix.length; k++) {
        const m = mix[k], c = m.channel, ch = chans[c];
        let volume = m.volume, pan = m.pan;
        if (automation) { const v = automation.mixAt(m.trackId, tickTo, volume, pan); volume = v[0]; pan = v[1]; }
        trackGains(m.kind, volume, pan, pair);
        const li = 2 * c, ri = li + 1;
        if (this.gainOwner.get(c) !== m.trackId) { // a channel's first block for a track starts at that track's gains
          this.gainOwner.set(c, m.trackId); gains[li] = target[li] = pair[0]; gains[ri] = target[ri] = pair[1]; left[c] = 0;
        } else if (target[li] !== pair[0] || target[ri] !== pair[1]) {
          target[li] = pair[0]; target[ri] = pair[1];
          step[li] = (pair[0] - gains[li]) / this.gainRampBlocks; step[ri] = (pair[1] - gains[ri]) / this.gainRampBlocks; left[c] = this.gainRampBlocks;
        }
        const chain = this.chains.get(m.trackId);
        let has = ch.sounding || ch.dirty;
        if (chain && chain.active) {
          if (automation) automation.applyEffects(m.trackId, chain, tickTo);
          if (has || chain.ringing) { chain.process(ch.L, ch.R, has, this); ch.dirty = true; has = true; }
        }
        if (!has) { if (left[c]) { gains[li] = target[li]; gains[ri] = target[ri]; left[c] = 0; } continue; }
        const L = ch.L, R = ch.R;
        if (left[c] > 0) {
          const gl0 = gains[li], gr0 = gains[ri], gl1 = --left[c] === 0 ? target[li] : gl0 + step[li], gr1 = left[c] === 0 ? target[ri] : gr0 + step[ri];
          const dl = (gl1 - gl0) / BLOCK, dr = (gr1 - gr0) / BLOCK;
          let gl = gl0 + dl, gr = gr0 + dr;
          for (let i = 0; i < BLOCK; i++) { outL[at + i] += L[i] * gl; outR[at + i] += R[i] * gr; gl += dl; gr += dr; }
          gains[li] = gl1; gains[ri] = gr1;
        } else {
          const gl = gains[li], gr = gains[ri];
          for (let i = 0; i < BLOCK; i++) { outL[at + i] += L[i] * gl; outR[at + i] += R[i] * gr; }
        }
      }
      // Channels that belong to no track (the instrument preview) play as they are.
      for (let c = 0; c < chans.length; c++) {
        const ch = chans[c];
        if (!ch.sounding || d.usedChannels.has(c)) continue;
        const L = ch.L, R = ch.R;
        for (let i = 0; i < BLOCK; i++) { outL[at + i] += L[i]; outR[at + i] += R[i]; }
      }
    }
    // After new playback data: every track gets the effects it has now; a track
    // whose effects are unchanged keeps its sound (a reverb tail carries on).
    _syncChains(d) {
      if (!MFE.Chain) return;
      const wanted = new Map();
      for (const m of d.mix) if (m.effects && m.effects.some((e) => e.on !== false && MFE.PROCESSORS[e.type])) wanted.set(m.trackId, m.effects);
      for (const id of [...this.chains.keys()]) if (!wanted.has(id)) this.chains.delete(id);
      for (const [id, list] of wanted) {
        let chain = this.chains.get(id);
        if (!chain) { chain = new MFE.Chain(this.rate, this.live); this.chains.set(id, chain); }
        chain.configure(list);
      }
    }

    _fire(kind, channel, pitch, velocity) {
      if (kind === 1) { this._noteOn(channel, pitch, velocity); this.sounding.add(channel * 128 + pitch); } else { this._noteOff(channel, pitch); this.sounding.delete(channel * 128 + pitch); }
    }
    _noteOn(channel, pitch, velocity) { if (this.late) this.queue.push(1, channel, pitch, velocity); else this.synth.noteOn(channel, pitch, velocity); }
    _noteOff(channel, pitch) { if (this.late) this.queue.push(0, channel, pitch, 0); else this.synth.noteOff(channel, pitch); }

    // ---- Commands -------------------------------------------------------------------
    _applyCommands() {
      const q = this.commands;
      if (!q.length) return;
      this.commands = [];
      for (const cmd of q) {
        switch (cmd.type) {
          case 'on': {
            this.synth.noteOn(cmd.channel, cmd.pitch, cmd.velocity);
            if (this.recorder && cmd.channel === this.recorder.channel) this.recorder.noteOn(cmd.pitch, cmd.velocity, this._heardTick(cmd.ago));
            break;
          }
          case 'off': {
            this.synth.noteOff(cmd.channel, cmd.pitch);
            if (this.recorder && cmd.channel === this.recorder.channel) this.recorder.noteOff(cmd.pitch, this._heardTick(cmd.ago));
            break;
          }
          case 'data': this._swapData(this.prepare(cmd.data)); break;
          case 'play': this._start(cmd.tick, null, 'notes', 0); break;
          case 'record': this._start(cmd.tick, cmd.trackId, cmd.kind || 'notes', cmd.countInTicks || 0, cmd.room ?? null); break;
          case 'stop': {
            const tick = this.positionTick();
            this._stop(null, 0);
            this.messages.push({ type: 'stopped', reason: 'stop', id: cmd.id, tick, limiter: this.limiterReport() });
            break;
          }
          case 'locate': {
            this._releasePlaybackNotes();
            if (this.playing) { this._cutAudio(0); if (this.arp) this.arp.resync(this.positionTick()); }
            this.fadeIn = null;
            this.position = Math.round(this.data.map.tickToSample(cmd.tick));
            this.heardFrom = this.position;
            break;
          }
          case 'audition': {
            this.synth.noteOn(cmd.channel, cmd.pitch, cmd.velocity);
            this.scheduledOffs.push([Math.floor((cmd.seconds || 0.4) * this.rate), cmd.channel, cmd.pitch]);
            break;
          }
          case 'panic': {
            this.synth.allSoundsOff(-1); this.sounding.clear(); this.scheduledOffs.length = 0; this.queue.length = 0;
            if (this.arp) this.arp.panic();
            break;
          }
          case 'punch': this._punchIn(cmd.trackId, cmd.kind || 'notes', cmd.room ?? null); break;
          case 'instrument': { // an instrument preview on a spare channel
            this.synth.programSelect(cmd.channel, cmd.bank, cmd.program);
            this.synth.cc(cmd.channel, 7, 127); this.synth.cc(cmd.channel, 10, 64);
            this.synth.setGen(cmd.channel, MFE.GEN.releaseVolEnv, cmd.release || 0);
            this.synth.setGen(cmd.channel, MFE.GEN.initialAttenuation, cmd.attenuation || 0);
            this.applied.delete(cmd.channel);
            break;
          }
          case 'region': this.loopTicks = cmd.loop || null; this.endTick = cmd.end ?? null; this.muteFromTick = cmd.muteFrom ?? null; this._regionToSamples(); break;
          case 'settings': {
            const s = cmd.settings;
            if ('metronome' in s) this.metronomeOn = !!s.metronome;
            if ('metronomeVolume' in s) this.metronomeVolume = s.metronomeVolume;
            if ('masterGain' in s) this.masterGain = s.masterGain;
            if ('recordOffset' in s) this.recordOffset = s.recordOffset;
            if ('audioOffset' in s) this.audioOffset = s.audioOffset;
            if ('stopAtEnd' in s) this.stopAtEnd = !!s.stopAtEnd;
            if ('limiter' in s) this.limiterOn = !!s.limiter;
            break;
          }
          case 'micLevel': this._setMicLevel(cmd.db); break;
          case 'monitor': this.monitoring = !!cmd.on; this.monitorChannel = cmd.channel ?? -1; this.monitorGain = cmd.gain ?? 1; break;
          case 'arp': if (this.arp) this.arp.command(cmd); break;
          case 'buffer': this.setBuffer(cmd.id, cmd.buffer); break;
          case 'probe': this._startProbe(cmd); break;
          case 'probeCancel': this.probe = null; break;
          case 'micTest': this.micTest = { until: this.clock + Math.max(BLOCK, cmd.frames | 0), peak: 0, rawPeak: 0, frames: 0, levels: [], sum: 0, count: 0, piece: 0 }; break;
          case 'micTestCancel': this.micTest = null; break;
          case 'gen': this.synth.setGen(cmd.channel, cmd.gen, cmd.value); break;
          default: break;
        }
      }
    }

    _regionToSamples() {
      const map = this.data.map;
      this.loop = this.loopTicks ? [Math.round(map.tickToSample(this.loopTicks[0])), Math.round(map.tickToSample(this.loopTicks[1]))] : null;
      this.endSample = this.endTick !== null ? Math.round(map.tickToSample(this.endTick)) : null;
      this.muteFrom = this.muteFromTick !== null ? Math.round(map.tickToSample(this.muteFromTick)) : null;
    }

    // Song position (in ticks) that was heard when a key was pressed, `ago` seconds before this block is heard.
    _heardTick(ago) { return this.data.map.sampleToTick(this.position - ((ago || 0) + this.recordOffset) * this.rate); }

    _swapData(next) {
      const old = this.data;
      let notesChanged = false;
      const oldAudio = this.playing && (old.audio.length || next.audio.length) ? this._audibleAudio(old, this.position) : null;
      const oldPosition = this.position, oldHeard = this.heardFrom;
      if (this.playing) {
        // keep the same musical position even if tempos changed
        this.position = Math.round(next.map.tickToSample(old.map.sampleToTick(this.position)));
        if (this.countInEnd !== null) this.countInEnd = Math.round(next.map.tickToSample(old.map.sampleToTick(this.countInEnd)));
        if (this.heardFrom !== null) this.heardFrom = Math.round(next.map.tickToSample(old.map.sampleToTick(this.heardFrom)));
        notesChanged = !sameNotes(old, next);
      } else this.position = Math.round(next.map.tickToSample(old.map.sampleToTick(this.position)));
      this.data = next;
      if (this.recorder) { const c = next.channelOf.get(this.recorder.trackId); if (c !== undefined) this.recorder.channel = c; }
      this._regionToSamples();
      if (oldAudio) this._audioChanged(oldAudio, oldPosition, oldHeard, old, next);
      const starting = notesChanged ? this._carryNotes(old, next) : null;
      this._syncChains(next);
      const used = new Set();
      for (const s of next.setups) {
        used.add(s.channel);
        const prev = this.applied.get(s.channel);
        if (!prev || prev.bank !== s.bank || prev.program !== s.program || prev.trackId !== s.trackId) {
          if (prev && prev.trackId !== s.trackId) this.synth.allNotesOff(s.channel);
          this.synth.programSelect(s.channel, s.bank, s.program);
          this.synth.cc(s.channel, 7, 127); this.synth.cc(s.channel, 10, 64); // volume and pan come after the track's effects
          this.synth.setGen(s.channel, MFE.GEN.releaseVolEnv, s.release || 0);
          this.synth.setGen(s.channel, MFE.GEN.initialAttenuation, s.attenuation || 0);
          this.applied.set(s.channel, s);
        }
      }
      for (const m of next.mix) used.add(m.channel);
      next.usedChannels = used;
      for (const c of [...this.applied.keys()]) if (!next.setups.some((s) => s.channel === c)) { this.synth.allNotesOff(c); this.applied.delete(c); }
      if (starting) for (const [channel, pitch, velocity] of starting) this._fire(1, channel, pitch, velocity);
    }

    // The notes changed while playing (a tempo change, an edit, a Reforge):
    // a sounding note the new data still has sounding at the playhead goes on
    // with no new attack; one that is gone stops here; a note the new data has
    // sounding here that is not sounding starts at once, if at least a tenth of
    // a second of it is left, and never on a drum kit or the track being recorded.
    _carryNotes(old, next) {
      const held = this._heldAt(next, this.position);
      const recordingOn = this.recorder ? this.recorder.channel : -1;
      const oldTracks = new Map(old.mix.map((m) => [m.channel, m.trackId])), newTracks = new Map(next.mix.map((m) => [m.channel, m.trackId]));
      const wasSounding = new Set();
      for (const key of [...this.sounding].sort((a, b) => a - b)) {
        const channel = key >> 7, pitch = key & 127, track = oldTracks.get(channel);
        if (track !== undefined) {
          wasSounding.add(`${track}:${pitch}`);
          if (newTracks.get(channel) === track && held.has(key)) continue; // it goes on
        }
        this.synth.noteOff(channel, pitch); this.sounding.delete(key);
      }
      const heardFrom = this.heardFrom !== null ? this.heardFrom : -1;
      const shortest = LATE_START_SECONDS * this.rate;
      let cut = this.endSample;
      if (this.loop && this.loop[0] <= this.position && this.position < this.loop[1]) cut = cut === null ? this.loop[1] : Math.min(cut, this.loop[1]);
      const starting = [];
      for (const key of [...held.keys()].sort((a, b) => a - b)) {
        if (this.sounding.has(key)) continue;
        const [on, off, velocity] = held.get(key), channel = key >> 7, pitch = key & 127;
        if ((cut === null ? off : Math.min(off, cut)) - this.position < shortest) continue; // too little left: a blip, not a note
        const setup = next.setups.find((s) => s.channel === channel);
        if ((setup && setup.drum) || channel === recordingOn) continue;
        if (on >= heardFrom || wasSounding.has(`${newTracks.get(channel)}:${pitch}`)) starting.push([channel, pitch, velocity]);
      }
      return starting;
    }

    // The notes playback of `d` has sounding at `position`: begun before it and ending after it, and heard.
    _heldAt(d, position) {
      const held = new Map(), nt = d.notes, on = nt.on, n = on.length;
      for (let i = 0; i < n; i++) {
        if (!(on[i] < position && nt.off[i] > position && nt.vel[i] > 0)) continue;
        if (this.countInEnd !== null && on[i] < this.countInEnd) continue;
        if (this.muteFrom !== null && on[i] >= this.muteFrom) continue;
        const key = nt.chan[i] * 128 + nt.pitch[i], have = held.get(key);
        if (!have || on[i] > have[0]) held.set(key, [on[i], nt.off[i], nt.vel[i]]);
      }
      return held;
    }

    _start(fromTick, recordTrack, kind, countInTicks, room = null) {
      // playing or recording starts: the limiter counts again from here (Windows 0.9.15, Session._limiter_start)
      if (this.limiter) this.limiter.resetMeter();
      this.loudTracks.clear();
      if (this.playing) this._cutAudio(0); // Play while playing starts again from there: the recordings fade out first
      this._releasePlaybackNotes();
      this.fadeIn = null;
      if (this.arp) this.arp.resync(null);
      this.clicks.length = 0;
      const d = this.data;
      let startSample = Math.round(d.map.tickToSample(fromTick));
      this.countInEnd = null; this.recorder = null; this.tape = null; this.recording = false;
      this.noteRoom = room;
      if (recordTrack !== null && recordTrack !== undefined) {
        const channel = d.channelOf.get(recordTrack);
        if (channel === undefined) { this.messages.push({ type: 'error', text: 'The track to record on no longer exists' }); return; }
        if (kind === 'audio') this.tape = { trackId: recordTrack, start: startSample, first: null, frames: 0 };
        else this.recorder = new Recorder(recordTrack, channel, fromTick);
        this.recording = true;
        if (countInTicks > 0) { this.countInEnd = startSample; startSample = Math.round(d.map.tickToSample(fromTick - countInTicks)); }
      }
      this.position = startSample;
      this.heardFrom = this.countInEnd !== null ? this.countInEnd : startSample;
      this.playing = true;
    }

    _punchIn(trackId, kind, room = null) {
      if (!this.playing || this.recording) return;
      this.noteRoom = room;
      const channel = this.data.channelOf.get(trackId);
      if (channel === undefined) { this.messages.push({ type: 'error', text: 'The track to record on no longer exists' }); return; }
      if (kind === 'audio') this.tape = { trackId, start: this.position, first: null, frames: 0 };
      else this.recorder = new Recorder(trackId, channel, Math.max(0, Math.round(this.positionTick())));
      this.recording = true; this.countInEnd = null;
    }

    _stop(announce, offset) {
      if (!this.playing) return;
      this._cutAudio(offset);
      const stopTick = this.positionTick();
      if (this.arp) this.arp.resync(stopTick);
      this._releasePlaybackNotes();
      // (reason: 'end' or 'notes' when the engine stopped by itself, null when it was told to)
      if (this.recorder) { this.messages.push({ type: 'recorded', trackId: this.recorder.trackId, notes: this.recorder.finish(stopTick), looped: false, stopTick, reason: announce || null }); this.recorder = null; }
      if (this.tape) { this.messages.push({ type: 'audioRecorded', trackId: this.tape.trackId, first: this.tape.first, frames: this.tape.frames, start: this.tape.start, loop: this.loop, stopTick, reason: announce || null }); this.tape = null; }
      this.recording = false; this.countInEnd = null; this.noteRoom = null;
      if (announce) this.messages.push({ type: 'stopped', reason: announce, tick: stopTick, limiter: this.limiterReport() });
      this.playing = false;
    }

    _releasePlaybackNotes() {
      for (const key of this.sounding) this._noteOff(key >> 7, key & 127);
      this.sounding.clear();
    }

    _runScheduledOffs() {
      const keep = [];
      for (const item of this.scheduledOffs) { item[0] -= BLOCK; if (item[0] <= 0) this._noteOff(item[1], item[2]); else keep.push(item); }
      this.scheduledOffs = keep;
    }

    // ---- Recordings on audio tracks ---------------------------------------------------
    // Add the recordings that sound between song samples start and end, `offset` samples into this block.
    _mixAudio(offset, start, end) {
      const muteFrom = this.muteFrom, quietUntil = this.countInEnd, recordingOn = this.tape ? this.tape.trackId : null;
      const heard = this.heardFrom;
      let changed = this.fadeIn;
      if (changed && start >= changed.at + FADE) { this.fadeIn = null; changed = null; }
      const chans = this.synth.channels;
      for (const p of this.data.audio) {
        if (p.begin >= end) break;
        if (muteFrom !== null && p.begin >= muteFrom) continue; // later sections stay quiet during a long take
        if (p.trackId === recordingOn) continue; // the track being recorded is quiet, so its old takes don't get into the microphone
        const buf = this.buffers.get(p.id);
        if (!buf) continue;
        let a = Math.max(start, p.begin);
        const b = Math.min(end, p.begin + p.length);
        if (quietUntil !== null) a = Math.max(a, quietUntil); // the count-in plays only clicks
        if (a >= b) continue;
        const lo = a - p.begin, count = p.length, ch = chans[p.channel];
        const fadeIn = heard !== null && p.begin < heard && a < heard + FADE;
        const again = changed && changed.keys.has(p.begin + ':' + p.trackId) && a < changed.at + FADE;
        const ramped = lo < FADE || (lo + (b - a)) > count - FADE || fadeIn || again;
        const src0 = buf.channels[0], src1 = buf.channels[buf.channels.length - 1], scale = buf.scale * p.gain;
        const L = ch.L, R = ch.R, col = offset + (a - start), from = p.skip + lo;
        for (let i = 0, n = b - a; i < n; i++) {
          let g = scale;
          if (ramped) {
            const where = lo + i;
            let r = Math.min(1, (where + 1) / FADE, (count - where) / FADE);
            if (fadeIn) r = Math.min(r, Math.max(0, (a + i - heard + 1) / FADE));
            if (again) r = Math.min(r, Math.max(0, (a + i - changed.at + 1) / FADE));
            g *= r;
          }
          L[col + i] += src0[from + i] * g; R[col + i] += src1[from + i] * g;
        }
        ch.dirty = true;
      }
    }

    // Playback leaves the recordings at the playhead (Stop, the end of the range,
    // a move of the playhead, the loop going round): each one sounding there goes
    // on for 64 more samples, fading out.
    _cutAudio(offset) { if (this.data.audio.length) this._fadeOut([...this._audibleAudio(this.data, this.position).values()], this.position, offset, null, this.heardFrom, null); }

    // The parts of recordings that playback of `d` has sounding at song sample `at`, by what is heard.
    _audibleAudio(d, at) {
      const found = new Map();
      if (!d.audio.length || (this.countInEnd !== null && at < this.countInEnd)) return found;
      const muteFrom = this.muteFrom, recordingOn = this.tape ? this.tape.trackId : null;
      for (const p of d.audio) {
        if (p.begin >= at) break;
        if (at - p.begin >= p.length || (muteFrom !== null && p.begin >= muteFrom) || p.trackId === recordingOn) continue;
        found.set(`${p.trackId}:${p.id}:${p.skip + at - p.begin}:${p.gain}`, p);
      }
      return found;
    }

    // New playback data while playing: a recording that was sounding and is not
    // sounding the same now fades out where it was, and one that sounds now and
    // did not fades in.
    _audioChanged(oldAudio, oldPosition, oldHeard, old, next) {
      const newAudio = this._audibleAudio(next, this.position);
      const gone = [];
      for (const [key, p] of oldAudio) if (!newAudio.has(key)) gone.push(p);
      if (gone.length) this._fadeOut(gone, oldPosition, 0, next.channelOf, oldHeard, old.mix);
      const came = new Set();
      for (const [key, p] of newAudio) if (!oldAudio.has(key)) came.add(p.begin + ':' + p.trackId);
      this.fadeIn = came.size ? { at: this.position, keys: came } : null;
    }

    _fadeOut(pieces, at, offset, channelOf, heard, oldMix) {
      for (const p of pieces) {
        const buf = this.buffers.get(p.id);
        if (!buf) continue;
        let channel = p.channel, gl = buf.scale * p.gain, gr = gl;
        if (channelOf) {
          if (channelOf.has(p.trackId)) channel = channelOf.get(p.trackId);
          else {
            const m = (oldMix || []).find((x) => x.channel === p.channel);
            if (!m) continue;
            const g = trackGains(m.kind, m.volume, m.pan, [0, 0]);
            gl *= g[0]; gr *= g[1]; channel = -1; // its track is gone: straight to the output, at the level it had
          }
        }
        const count = p.length, lo = at - p.begin, n = Math.max(0, Math.min(count, lo + FADE) - lo);
        if (!n) continue;
        const left = new Float32Array(n), right = new Float32Array(n);
        const src0 = buf.channels[0], src1 = buf.channels[buf.channels.length - 1];
        for (let i = 0; i < n; i++) {
          const where = lo + i;
          let r = Math.min(1, (where + 1) / FADE, (count - where) / FADE);
          if (heard !== null && p.begin < heard) r = Math.min(r, Math.max(0, (where + p.begin - heard + 1) / FADE));
          r *= 1 - i / FADE;
          left[i] = src0[p.skip + where] * r * gl; right[i] = src1[p.skip + where] * r * gr;
        }
        this.tails.push({ start: offset, channel, left, right, pos: 0 });
      }
    }

    _playTails(outL, outR, at) {
      const keep = [], chans = this.synth.channels;
      for (const t of this.tails) {
        const take = Math.max(0, Math.min(t.left.length - t.pos, BLOCK - t.start));
        if (take) {
          if (t.channel < 0) for (let i = 0; i < take; i++) { outL[at + t.start + i] += t.left[t.pos + i]; outR[at + t.start + i] += t.right[t.pos + i]; }
          else { const ch = chans[t.channel]; for (let i = 0; i < take; i++) { ch.L[t.start + i] += t.left[t.pos + i]; ch.R[t.start + i] += t.right[t.pos + i]; } ch.dirty = true; }
        }
        t.pos += take; t.start = 0;
        if (t.pos < t.left.length) keep.push(t);
      }
      this.tails = keep;
    }

    // ---- The microphone ------------------------------------------------------------------
    // The audio thread gives this block's microphone samples with input(); they
    // go into the take being recorded, placed where the performer heard the song.
    input(left, right) { this.inL = left; this.inR = right || left; }
    // Musician Forge's own microphone level in decibels (0 to 30; Windows 0.9.15, audio.AudioInput). A new level
    // starts its limiter afresh.
    _setMicLevel(db) {
      const level = Math.max(0, Number(db) || 0);
      this.micGainDb = level; this.micGain = level > 0 ? Math.pow(10, level / 20) : 1;
      if (this.micLimiter) this.micLimiter.reset();
    }
    // The level, then the safety limiter, as Windows 0.9.15 does; at 0 dB the sound is exactly as it came.
    _micLevel() {
      const t = this.micTest;
      if (t) {
        const L = this.inL, R = this.inR !== this.inL ? this.inR : null;
        for (let i = 0; i < L.length; i++) { const a = L[i] < 0 ? -L[i] : L[i]; if (a > t.rawPeak) t.rawPeak = a; if (R) { const b = R[i] < 0 ? -R[i] : R[i]; if (b > t.rawPeak) t.rawPeak = b; } }
      }
      if (!(this.micGainDb > 0)) return;
      const n = this.inL.length, stereo = this.inR !== this.inL;
      if (this.micL.length < n) { this.micL = new Float32Array(n); this.micR = new Float32Array(n); }
      const L = this.micL.subarray(0, n), R = stereo ? this.micR.subarray(0, n) : null, g = Math.fround(this.micGain);
      for (let i = 0; i < n; i++) L[i] = this.inL[i] * g;
      if (R) for (let i = 0; i < n; i++) R[i] = this.inR[i] * g;
      if (this.micLimiter) this.micLimiter.process(L, R, 0, n);
      this.inL = L; this.inR = R || L;
    }
    _takeInput() {
      if (!this.inL) return;
      this._micLevel();
      if (this.tape && this.playing) {
        const heard = this.position - this.audioOffset * this.rate;
        if (this.tape.first === null) this.tape.first = Math.round(heard);
        this.tape.frames += this.inL.length;
        this.messages.push({ type: 'audioChunk', trackId: this.tape.trackId, left: this.inL.slice(), right: this.inR !== this.inL ? this.inR.slice() : null });
      }
      // (measuring the recording delay: what the microphone hears, and where its first frame is on the clicks' clock)
      if (this.probe) { if (this.probe.first === null) this.probe.first = this.clock - this.probe.at; this.probe.chunks.push(this.inL.slice()); }
      // (the microphone test: the loudest level, how much arrived, and the level of each piece of 256 frames)
      if (this.micTest) {
        const t = this.micTest, L = this.inL, R = this.inR !== this.inL ? this.inR : null;
        for (let i = 0; i < L.length; i++) {
          const v = L[i], a = v < 0 ? -v : v;
          if (a > t.peak) t.peak = a;
          t.sum += v * v;
          if (R) { const w = R[i], b = w < 0 ? -w : w; if (b > t.peak) t.peak = b; t.sum += w * w; }
        }
        t.frames += L.length; t.count += L.length * (R ? 2 : 1); t.piece += L.length;
        if (t.piece >= 256) { t.levels.push(Math.sqrt(t.sum / t.count)); t.sum = 0; t.count = 0; t.piece = 0; }
      }
    }
    // Hearing yourself: the microphone goes to the recording track's channel, through its effects, volume and pan.
    _playMonitor() {
      const ch = this.synth.channels[this.monitorChannel];
      const g = this.monitorGain, inL = this.inL, inR = this.inR;
      if (ch) { for (let i = 0; i < BLOCK; i++) { ch.L[i] += inL[i] * g; ch.R[i] += inR[i] * g; } ch.dirty = true; }
    }

    // Measuring the recording delay: play unevenly spaced clicks and keep what the microphone hears.
    _startProbe(cmd) {
      this.probe = { times: cmd.times, sound: cmd.sound, end: cmd.end, first: null, chunks: [], at: this.clock, playing: [] };
    }
    _probeClicks(outL, outR, at) {
      const p = this.probe, t0 = this.clock - p.at;
      for (const t of p.times) if (t >= t0 && t < t0 + BLOCK) p.playing.push({ pos: 0, offset: t - t0 });
      const keep = [];
      for (const c of p.playing) {
        const take = Math.min(BLOCK - c.offset, p.sound.length - c.pos);
        for (let i = 0; i < take; i++) { outL[at + c.offset + i] += p.sound[c.pos + i]; outR[at + c.offset + i] += p.sound[c.pos + i]; }
        c.pos += take; c.offset = 0;
        if (c.pos < p.sound.length) keep.push(c);
      }
      p.playing = keep;
      // (first: where the first frame the microphone gave is, in samples from the start of the measurement)
      if (t0 + BLOCK >= p.end) { this.messages.push({ type: 'delayMeasured', chunks: p.chunks, times: p.times, first: p.first }); this.probe = null; }
    }

    // ---- The metronome ---------------------------------------------------------------------
    _beatClicks(start, end, done) {
      const inCountIn = this.countInEnd !== null && start < this.countInEnd;
      if (!(this.metronomeOn || inCountIn)) return null;
      const d = this.data, bs = d.beatSamples;
      let clicks = null;
      for (let i = lowerBound(bs, start); i < bs.length && bs[i] < end; i++) {
        const counting = this.countInEnd !== null && bs[i] < this.countInEnd;
        if (!(this.metronomeOn || counting)) continue;
        (clicks || (clicks = [])).push([done + bs[i] - start, d.beatDown[i] ? this.clickAccent : this.clickNormal]);
      }
      return clicks;
    }
    _continueClicks(outL, outR, at, offset, howMany) {
      const list = this.clicks, first = list.length - howMany;
      for (let k = first; k < list.length; k++) {
        const c = list[k], take = Math.min(BLOCK - offset, c.click.length - c.pos);
        for (let i = 0; i < take; i++) { const s = c.click[c.pos + i] * c.volume; outL[at + offset + i] += s; outR[at + offset + i] += s; }
        if (take > 0) c.pos += take;
      }
      if (howMany === list.length || list.some((c) => c.pos >= c.click.length)) this.clicks = list.filter((c) => c.pos < c.click.length);
    }
  }

  // True if two playback datas play exactly the same notes at the same moments.
  function sameNotes(a, b) {
    if (!a.map.same(b.map)) return false;
    for (const name of ['samples', 'kinds', 'chans', 'pitches', 'vels']) {
      const x = a.ev[name], y = b.ev[name];
      if (x.length !== y.length) return false;
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    }
    return true;
  }

  // ---- Rendering a whole song, for exports ----------------------------------------------
  // Calls onBlock(left, right, levels) with each piece of the song from bar 1
  // to the end of its last section (or its last note, whichever is later),
  // plus a tail so reverb and held notes can ring out. tailSeconds: the
  // longest tail. untilSilent: end the tail as soon as the sound has faded to
  // silence, and leave the silence out. fadeSeconds: a fade-out over the
  // song's last seconds, ending where the song ends (nothing rings out after
  // it). The metronome is off. Returns the number of samples made.
  const SILENCE_LEVEL = Math.pow(10, -80 / 20), SILENCE_SECONDS = 0.2;
  // Play a whole song as fast as the computer can, a block at a time. This is a
  // generator: each step gives { left, right, levels } (levels: how loud each
  // frame was before the safety limiter or full scale), so the caller can write the block
  // away, report progress, or stop between blocks. The generator's result
  // (render.frames after it ends) is the number of frames made.
  // limiter: the safety limiter keeps the export under full scale (Windows 0.9.15); false cuts it off at full scale.
  function* renderSteps(engine, plan, { tailSeconds = 3, untilSilent = false, fadeSeconds = 0, blockFrames = 4096, onProgress = null, stopAtSample = null, limiter = true } = {}) {
    if (fadeSeconds > 0) { tailSeconds = 0; untilSilent = false; }
    const rate = engine.rate;
    engine.live = false; engine.metronomeOn = false; engine.stopAtEnd = false; engine.keepLevels = true;
    engine.limiterOn = !!limiter;
    engine.command({ type: 'data', data: plan });
    engine.command({ type: 'play', tick: 0 });
    const dataEnd = Math.max(plan.endSample, plan.songEnd);
    let total = dataEnd + Math.floor(tailSeconds * rate);
    if (stopAtSample !== null) total = Math.min(total, stopAtSample);
    const fadeLength = fadeSeconds > 0 ? Math.min(dataEnd, Math.round(fadeSeconds * rate)) : 0;
    let done = 0, quiet = [], quietFrames = 0;
    while (done < total) {
      const left = new Float32Array(blockFrames), right = new Float32Array(blockFrames), levels = new Float32Array(blockFrames);
      for (let at = 0; at < blockFrames; at += BLOCK) { engine.process(left, right, BLOCK, at); levels.set(engine.levels, at); }
      const n = Math.max(0, Math.min(blockFrames, total - done)), start = done;
      done += n;
      const block = { left: left.subarray(0, n), right: right.subarray(0, n), levels: levels.subarray(0, n) };
      if (fadeLength) {
        // The curve is (1 - x) squared: halfway through it is 12 dB down, and it keeps getting softer evenly to the ear.
        const fadeStart = dataEnd - fadeLength;
        for (let i = 0; i < n; i++) {
          const x = Math.max(0, Math.min(1, (start + i - fadeStart + 0.5) / Math.max(1, fadeLength))), g = (1 - x) * (1 - x);
          block.left[i] *= g; block.right[i] *= g; block.levels[i] *= g;
        }
      }
      if (onProgress) onProgress(Math.min(1, done / Math.max(1, total)));
      if (untilSilent && start >= dataEnd) {
        let peak = 0;
        for (let i = 0; i < n; i++) { const a = Math.abs(block.left[i]), b = Math.abs(block.right[i]); if (a > peak) peak = a; if (b > peak) peak = b; }
        if (n && peak < SILENCE_LEVEL) {
          quiet.push(block); quietFrames += n;
          if (quietFrames >= SILENCE_SECONDS * rate) return; // faded out: the held-back silence is left out
        } else { for (const q of quiet) yield q; quiet = []; quietFrames = 0; if (n) yield block; }
      } else if (n) yield block;
    }
  }

  function renderOffline(engine, plan, options = {}) {
    let made = 0;
    for (const b of renderSteps(engine, plan, options)) {
      made += b.left.length; options.onBlock(b.left, b.right, b.levels);
      if (options.cancelled && options.cancelled()) return -1;
    }
    return made;
  }

  MFE.renderSteps = renderSteps;
  MFE.renderOffline = renderOffline;
  MFE.Engine = Engine; MFE.TempoMap = TempoMap; MFE.trackGains = trackGains; MFE.makeClick = makeClick; MFE.PPQ = PPQ;
})(globalThis.MFE = globalThis.MFE || {});
