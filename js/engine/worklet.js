// The audio thread's side of the engine: an AudioWorklet processor that owns
// one Engine (core.js) and passes messages between it and the page. The
// files before it (sf2.js, fx.js, synth.js, effects.js, arp.js, core.js) are added to
// the same audio scope first.

(function () {
  'use strict';
  const MFE = globalThis.MFE;

  class Processor extends AudioWorkletProcessor {
    constructor(options) {
      super();
      this.engine = new MFE.Engine(sampleRate, (options && options.processorOptions) || {});
      this.port.onmessage = (e) => this.message(e.data);
      this.sinceReport = 0; this.busy = 0; this.lastState = '';
      this.micOpen = false;
      this.tape = []; this.taped = 0;
    }

    sendTape() {
      const left = new Float32Array(this.taped), stereo = this.tape.some((m) => m.right);
      const right = stereo ? new Float32Array(this.taped) : null;
      let at = 0;
      for (const m of this.tape) { left.set(m.left, at); if (right) right.set(m.right || m.left, at); at += m.left.length; }
      this.port.postMessage({ type: 'audioChunk', trackId: this.tape[0].trackId, left, right }, right ? [left.buffer, right.buffer] : [left.buffer]);
      this.tape = []; this.taped = 0;
    }

    message(m) {
      const engine = this.engine;
      switch (m.type) {
        case 'soundfont': {
          try {
            const font = engine.addSoundFont(m.buffer, m.name, m.bankOffset || 0);
            const kits = {};
            for (const p of font.presets) if (p.bank + (m.bankOffset || 0) === 128) kits[p.program] = [...font.keysOf(p)];
            this.port.postMessage({ type: 'soundfontLoaded', name: m.name, presets: engine.synth.presetList(), kits });
          } catch (e) { this.port.postMessage({ type: 'soundfontFailed', name: m.name, text: String(e && e.message || e) }); }
          break;
        }
        case 'dropSoundfont': {
          engine.removeSoundFont(m.name);
          this.port.postMessage({ type: 'soundfontDropped', name: m.name, presets: engine.synth.presetList() });
          break;
        }
        case 'on': case 'off':
          // `heard` is the audio clock time that was being heard when the key moved.
          m.ago = m.heard === undefined ? 0 : Math.max(0, currentTime - m.heard);
          engine.command(m);
          break;
        case 'mic': this.micOpen = !!m.open; break;
        default: engine.command(m);
      }
    }

    process(inputs, outputs) {
      const out = outputs[0], L = out[0], R = out[1] || out[0];
      const input = this.micOpen ? inputs[0] : null;
      const engine = this.engine, n = L.length;
      const t0 = Date.now();
      for (let at = 0; at < n; at += 64) {
        if (input && input[0] && input[0].length === n) engine.input(input[0].subarray(at, at + 64), input[1] ? input[1].subarray(at, at + 64) : null);
        engine.process(L, R, 64, at);
      }
      this.busy += Date.now() - t0;
      const messages = engine.messages;
      if (messages.length) {
        engine.messages = [];
        for (const m of messages) {
          // the microphone's sound goes to the page in pieces of a tenth of a second, not one message a block
          if (m.type === 'audioChunk') { this.tape.push(m); this.taped += m.left.length; continue; }
          if (this.taped) this.sendTape();
          this.port.postMessage(m);
        }
        if (this.taped >= 4800) this.sendTape();
      }
      this.sinceReport += n;
      const state = engine.playing ? (engine.inCountIn() ? 'count-in' : engine.recording ? 'recording' : 'playing') : 'stopped';
      if (this.sinceReport >= 1536 || state !== this.lastState) {
        this.port.postMessage({ type: 'pos', tick: engine.positionTick(), sample: engine.position, state, time: currentTime, voices: engine.synth.voiceCount, busy: this.busy, span: this.sinceReport / sampleRate });
        this.sinceReport = 0; this.busy = 0; this.lastState = state;
      }
      return true;
    }
  }

  registerProcessor('mf-engine', Processor);
})();
