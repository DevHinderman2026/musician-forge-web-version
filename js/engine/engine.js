// The page's side of the sound engine (area 1). The engine itself is
// Musician Forge's own: a SoundFont synthesizer, sequencer and mixer written
// in JavaScript (the js/engine files), running on the browser's audio thread
// in an AudioWorklet. The page never touches it directly except through this
// class: it sends messages, and listens for the engine's.

import { FONTS, ENGINE_FILES } from './sources.js';
import { dirAt } from '../storage.js';
import { PACKS, packByBank, PACK_RELEASE, PACK_ATTENUATION } from '../packs.js';

const here = new URL('.', import.meta.url);
// The browser's own microphone processing, by its name in a track's settings and in words (openMic turns all of it
// off, and says which of it the browser left on all the same).
const MIC_PROCESSING = [['echoCancellation', 'echo cancelling'], ['noiseSuppression', 'noise suppression'], ['autoGainControl', 'automatic gain']];

export class Engine {
  constructor() {
    this.ctx = null; this.node = null;
    this.kind = 'none'; // 'engine' once the instruments are loaded
    this.onPaused = null;
    this.listeners = {};
    this.loaded = []; this.kits = {};
    this.packs = new Set(); // the banks of the guitar packs that are loaded (js/packs.js)
    this.packsFailed = []; // packs that were added but could not be loaded this time: [pack]
    this.problem = '';
    this.load = 0; // share of the time the audio thread spends making sound
    // what the audio thread has done since the page opened: seconds of sound made, milliseconds spent making
    // them, and the engine's own errors (the struggle warning of area 1 and the activity log read these)
    this.health = { seconds: 0, busyMs: 0, errors: 0 };
    this.fontsLoaded = [];
  }

  on(type, fn) { (this.listeners[type] ??= []).push(fn); }
  off(type, fn) { const list = this.listeners[type]; if (list) { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); } }
  // The next message of one kind from the audio thread (null when none comes within the time given).
  once(type, timeoutMs = 0) {
    return new Promise((resolve) => {
      let timer = null;
      const got = (m) => { this.off(type, got); if (timer) clearTimeout(timer); resolve(m); };
      this.on(type, got);
      if (timeoutMs) timer = setTimeout(() => { this.off(type, got); resolve(null); }, timeoutMs);
    });
  }
  emit(type, m) { for (const fn of [...(this.listeners[type] || [])]) fn(m); }

  // Every instrument there is to choose, by bank then program. The guitar packs' instruments are among them only
  // when both packs are loaded (decided 24 October 2026), each under its pack's own name (the name inside the file
  // is cut to twenty letters).
  get presets() {
    const both = this.guitarPacks;
    return this.loaded.filter((p) => !packByBank(p.bank) || both).map((p) => (packByBank(p.bank) ? { ...p, name: packByBank(p.bank).name } : p));
  }
  // Both guitar packs are loaded: Hammer, the guitar player, can play.
  get guitarPacks() { return PACKS.every((pack) => this.packs.has(pack.bank)); }
  post(m, transfer) { if (this.node) this.node.port.postMessage(m, transfer || []); }

  // ---- The instrument files ------------------------------------------------
  async _dir(create = false) { return dirAt(['instruments'], create); }
  async _stored(font) {
    try {
      const fh = await (await this._dir()).getFileHandle(font.file);
      const f = await fh.getFile();
      if (font.size ? f.size === font.size : f.size > 1000) return f;
    } catch (e) { /* not there */ }
    return null;
  }
  async _store(font, buffer) {
    try {
      const fh = await (await this._dir(true)).getFileHandle(font.file, { create: true });
      const w = await fh.createWritable();
      await w.write(buffer); await w.close();
    } catch (e) { console.warn('Could not keep', font.file, e); }
  }
  static async onSite(font) {
    try { const r = await fetch(new URL(`../../instruments/${font.file}`, here), { method: 'HEAD' }); return r.ok; } catch (e) { return false; }
  }

  // Does the main SoundFont still need downloading from its own home?
  async whatIsMissing() {
    const main = FONTS.find((f) => f.main);
    if (await this._stored(main)) return { soundfont: false };
    return { soundfont: !(await Engine.onSite(main)), sizeText: main.sizeText };
  }

  // Download the main SoundFont from the first address that answers and keep it.
  async downloadSoundFont(onProgress) {
    const main = FONTS.find((f) => f.main);
    for (const url of main.remote) {
      try {
        const buffer = await fetchWithProgress(url, onProgress);
        if (buffer && (!main.size || buffer.byteLength === main.size)) { await this._store(main, buffer); return true; }
      } catch (e) { console.warn('SoundFont download failed:', url, e); }
    }
    throw new Error('download');
  }

  async _fontBuffer(font, onProgress) {
    const stored = await this._stored(font);
    if (stored) return stored.arrayBuffer();
    try {
      const buffer = await fetchWithProgress(new URL(`../../instruments/${font.file}`, here), onProgress);
      if (buffer && buffer.byteLength > 1000) { await this._store(font, buffer.slice(0)); return buffer; }
    } catch (e) { /* not on the site */ }
    return null;
  }

  // ---- Starting --------------------------------------------------------------
  async start(onProgress, settings) {
    const hints = { shortest: 'interactive', balanced: 'balanced', steadiest: 'playback' };
    this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: hints[settings?.sound_delay] || 'interactive' });
    // The browser paused the sound (after the computer slept, say): the page says so. Not for the moment a change
    // of output takes: the browser stops the sound and starts it again by itself, so the state is looked at once
    // it has had time to settle.
    const ctx = this.ctx;
    ctx.onstatechange = () => {
      if (ctx.state === 'running' || this.switching) return;
      setTimeout(() => { if (this.ctx === ctx && ctx.state !== 'running' && !this.switching && this.onPaused) this.onPaused(); }, 300);
    };
    if (this.ctx.state !== 'running') { try { await this.ctx.resume(); } catch (e) { /* needs a key press */ } }
    for (const file of ENGINE_FILES) await this.ctx.audioWorklet.addModule(new URL(file, here));
    this.node = new AudioWorkletNode(this.ctx, 'mf-engine', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    this.node.port.onmessage = (e) => this._message(e.data);
    // (the audio thread's own code failed and the browser stopped it: said once and kept for a problem report)
    this.node.onprocessorerror = () => { this.health.errors++; this.emit('audioThreadFailed', { type: 'audioThreadFailed' }); };
    this.node.connect(this.ctx.destination);
    this.setMasterVolume(settings?.master_volume ?? 100);
    onProgress(5);
    // The guitar packs the user has added (js/packs.js): only ever from this browser's storage, and only whole.
    // Nothing can play one pack without the other (Hammer and the packs' instruments need both: decided 24 October
    // 2026), so a pack that is here alone is left where it is and not loaded: it would take 400 megabytes of memory
    // for nothing.
    this.packs = new Set(); this.packsFailed = [];
    let added = [];
    for (const pack of PACKS) { const stored = await this._stored({ file: pack.file, size: pack.sf2Size }); if (stored) added.push([pack, stored]); }
    if (added.length < PACKS.length) added = [];
    // The instruments: each SoundFont is read, then handed to the audio thread.
    const weights = FONTS.map((f) => f.size || 5000000), total = weights.reduce((a, b) => a + b, 0) + added.reduce((sum, [pack]) => sum + pack.sf2Size, 0);
    let before = 0;
    for (let i = 0; i < FONTS.length; i++) {
      const font = FONTS[i], share = weights[i] / total;
      const buffer = await this._fontBuffer(font, (pct) => onProgress(Math.min(95, Math.round(5 + 90 * (before + share * pct / 100)))));
      before += share;
      if (!buffer) { if (font.main) this.problem = 'The instrument sounds could not be loaded'; continue; }
      await this._loadFont(font, buffer);
      if (font.main) this.kind = 'engine';
      onProgress(Math.min(95, Math.round(5 + 90 * before)));
    }
    // A pack is loaded whole, on its own bank. One that cannot be loaded here (the computer has no room for it, or
    // the file is spoilt) is removed from the storage, and the page says so once. The other pack then plays nothing
    // by itself: it is not loaded, or is taken out of the sound engine again, and stays in the storage.
    for (const [pack, stored] of added) {
      if (!this.packsFailed.length) {
        let ok = false;
        try { ok = await this._loadFont({ file: pack.file, bankOffset: pack.bank }, await stored.arrayBuffer()); } catch (e) { console.warn(`${pack.title} could not be loaded`, e); }
        if (ok) this.packs.add(pack.bank);
        else { this.packsFailed.push(pack); try { await (await this._dir()).removeEntry(pack.file); } catch (e) { /* gone already */ } }
      }
      before += pack.sf2Size / total;
      onProgress(Math.min(95, Math.round(5 + 90 * before)));
    }
    if (this.packsFailed.length) {
      for (const pack of PACKS) if (this.packs.has(pack.bank)) await this._dropFont(pack.file);
      this.packs.clear();
    }
    onProgress(100);
  }

  _loadFont(font, buffer) {
    return new Promise((resolve) => {
      const done = (m) => {
        if (m.name !== font.file) return;
        this.off('soundfontLoaded', done); this.off('soundfontFailed', done);
        if (m.type === 'soundfontLoaded') this.fontsLoaded.push(font.file);
        resolve(m.type === 'soundfontLoaded');
      };
      this.on('soundfontLoaded', done); this.on('soundfontFailed', done);
      this.post({ type: 'soundfont', name: font.file, buffer, bankOffset: font.bankOffset || 0 }, [buffer]);
    });
  }

  // Take a SoundFont out of the sound engine again.
  async _dropFont(file) {
    const dropped = this.once('soundfontDropped', 5000);
    this.post({ type: 'dropSoundfont', name: file });
    await dropped;
    this.fontsLoaded = this.fontsLoaded.filter((name) => name !== file);
  }

  _message(m) {
    if (m.type === 'pos') {
      if (m.span > 0) { this.load = (m.busy / 1000) / m.span; this.health.seconds += m.span; this.health.busyMs += m.busy; }
      this.lastPos = m;
    } else if (m.type === 'soundfontLoaded') { this.loaded = m.presets; Object.assign(this.kits, m.kits); }
    else if (m.type === 'soundfontDropped') this.loaded = m.presets;
    else if (m.type === 'error') { this.health.errors++; console.warn('Engine:', m.text); }
    this.emit(m.type, m);
  }

  get running() { return !!this.ctx && this.ctx.state === 'running'; }
  async resume() { if (this.ctx) await this.ctx.resume(); }
  get now() { return this.ctx ? this.ctx.currentTime : 0; }

  // The audio clock time being heard right now (what a key press should be timed against).
  heardNow() {
    const ctx = this.ctx;
    try {
      const ts = ctx.getOutputTimestamp();
      if (ts && ts.performanceTime > 0) return ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
    } catch (e) { /* older browser */ }
    return ctx.currentTime - (ctx.outputLatency || 0) - (ctx.baseLatency || 0);
  }

  setMasterVolume(pct) { this.post({ type: 'settings', settings: { masterGain: Math.max(0, Math.min(100, pct)) / 100 } }); }
  settings(s) { this.post({ type: 'settings', settings: s }); }

  // Sound delay in milliseconds (baseLatency plus outputLatency).
  delayMs() { return this.ctx ? Math.round(((this.ctx.baseLatency || 0) + (this.ctx.outputLatency || 0)) * 1000) : 0; }
  // The same once the browser has measured its output: it reports no output delay until sound has run for a moment.
  async settledDelayMs(waitMs = 1500) {
    const until = Date.now() + waitMs;
    while (this.ctx && !(this.ctx.outputLatency > 0) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 60));
    return this.delayMs();
  }

  // Live notes on a channel.
  noteOn(channel, pitch, velocity) { this.post({ type: 'on', channel, pitch, velocity, heard: this.heardNow() }); }
  noteOff(channel, pitch) { this.post({ type: 'off', channel, pitch, heard: this.heardNow() }); }
  // The arpeggiator: its settings ({ pattern, stepTicks, octaves, gate }, or null for off), and every note held now.
  arpSettings(settings) { this.post({ type: 'arp', what: 'settings', settings }); }
  arpHold(channel, notes, velocity) { this.post({ type: 'arp', what: 'hold', channel, notes: [...notes], velocity }); }
  // (a guitar pack's instrument is previewed as a track plays it: ringing shorter and 6 dB quieter)
  _previewInstrument(bank, program) {
    const pack = this.packs.has(bank);
    return { type: 'instrument', channel: PREVIEW_CHANNEL, bank, program, release: pack ? PACK_RELEASE : 0, attenuation: pack ? PACK_ATTENUATION : 0 };
  }
  // An instrument preview: one short note on a spare channel.
  preview(bank, program, pitch, velocity = 100, seconds = 0.4) {
    this.post(this._previewInstrument(bank, program));
    this.post({ type: 'audition', channel: PREVIEW_CHANNEL, pitch, velocity, seconds });
  }
  audition(channel, pitch, velocity, seconds = 0.4) { this.post({ type: 'audition', channel, pitch, velocity, seconds }); }
  // Several notes at once on the preview channel (a chord).
  previewNotes(bank, program, pitches, velocity = 96, seconds = 0.9) {
    this.post(this._previewInstrument(bank, program));
    for (const pitch of pitches) this.post({ type: 'audition', channel: PREVIEW_CHANNEL, pitch, velocity, seconds });
  }
  hasPreset(bank, program) { return this.presets.some((p) => p.bank === bank && p.program === program); }

  // ---- The microphone ----------------------------------------------------------
  // Every microphone is always asked for raw sound: the browser's echo cancelling, noise suppression and automatic
  // gain off (Windows 0.9.16; Russell, 2 Dec 2026: "For vocals or any instruments, it cannot use Windows processing
  // at all... the microphone always uses raw sound"). Until then a built-in microphone was opened with the browser's
  // processing on, which cut held notes and made pitch correction sound choppy. Nothing turns it back on. A browser
  // that leaves some of its processing on all the same says so in the track's settings: micProcessing names what is
  // still on ([] when none is, or when the browser does not say), and the take is recorded anyway ("Record and say
  // so").
  async openMic(deviceId) {
    await this.closeMic();
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } };
    if (deviceId) audio.deviceId = { exact: deviceId };
    this.micStream = await navigator.mediaDevices.getUserMedia({ audio });
    try {
      this.micSource = this.ctx.createMediaStreamSource(this.micStream);
      this.micSource.connect(this.node);
    } catch (e) {
      // The browser gave the microphone, but cannot bring its sound into the sound engine. Firefox refuses when the
      // computer's sound runs at another rate than the engine's 48,000 hertz (its bugs 1674892 and 1725336, still
      // open in December 2026). The microphone is let go again, so the browser does not go on showing it in use,
      // and whoever asked says why in words (js/messages.js, micRate).
      for (const t of this.micStream.getTracks()) t.stop();
      this.micStream = null; this.micSource = null;
      throw e;
    }
    this.post({ type: 'mic', open: true });
    const track = this.micStream.getAudioTracks()[0];
    this.micId = deviceId || ''; this.micRaw = true;
    let said = {};
    try { said = (track && track.getSettings && track.getSettings()) || {}; } catch (e) { said = {}; }
    this.micProcessing = MIC_PROCESSING.filter(([key]) => said[key] === true).map(([, name]) => name);
    this.micLabel = track ? track.label : '';
    this.micLatency = track && track.getSettings ? (track.getSettings().latency || 0) : 0;
    return this.micLabel;
  }
  async closeMic() {
    if (this.micSource) { try { this.micSource.disconnect(); } catch (e) { /* gone */ } this.micSource = null; }
    if (this.micStream) { for (const t of this.micStream.getTracks()) t.stop(); this.micStream = null; }
    this.post({ type: 'mic', open: false });
  }
  get micOpen() { return !!this.micStream; }
  // Musician Forge's own microphone level in decibels (0 to 30; js/micsetup.js): the audio thread adds it to the
  // microphone's sound, with a safety limiter after it, before the sound is recorded, heard or measured.
  setMicLevel(db) { this.micLevelDb = Math.max(0, Number(db) || 0); this.post({ type: 'micLevel', db: this.micLevelDb }); }
  // A microphone's own name (id: the browser's id for it, '' for the computer's default), or '' when the browser does
  // not say it (before this site may use the microphone). The default is named by the microphone it is: Chrome lists
  // it as "Default - " and its name; elsewhere the name of the default microphone last opened is used, or else the
  // first microphone the browser lists, which browsers put first when it is the default (Firefox has no "default"
  // entry, so without this its default would be remembered under "Computer's default" instead of its name).
  async microphoneName(id = '') {
    let list = [];
    try { list = navigator.mediaDevices && navigator.mediaDevices.enumerateDevices ? await navigator.mediaDevices.enumerateDevices() : []; } catch (e) { list = []; }
    const inputs = list.filter((d) => d.kind === 'audioinput' && d.label);
    const plain = (label) => String(label || '').replace(/^(Default|Communications) - /, '').trim();
    if (id) { const found = inputs.find((d) => d.deviceId === id); return found ? plain(found.label) : ''; }
    const named = inputs.find((d) => d.deviceId === 'default');
    if (named) return plain(named.label);
    if (this.micId === '' && this.micLabel) return plain(this.micLabel);
    return inputs.length ? plain(inputs[0].label) : '';
  }
  // Whether the open microphone still sends sound (unplugged, or stopped by the browser, it does not).
  get micLive() { const t = this.micStream && this.micStream.getAudioTracks()[0]; return !!t && t.readyState === 'live' && !t.muted; }

  // The microphone test: listens for some seconds, then resolves with { peak (the loudest level, 0 to 1, with the
  // microphone level), rawPeak (the loudest before the microphone level), frames (how much sound arrived), levels
  // (the level of each short piece) }. The microphone must be open.
  async testMic(seconds = 3) {
    const result = this.once('micTested', seconds * 1000 + 3000);
    this.post({ type: 'micTest', frames: Math.round(seconds * 48000) });
    return (await result) || { peak: 0, rawPeak: 0, frames: 0, levels: [] };
  }
  cancelMicTest() { this.post({ type: 'micTestCancel' }); }

  // Measuring the recording delay: the clicks are played and what the microphone hears is kept. times: where
  // each click starts, in samples from the start; sound: the click; frames: how long to listen. Resolves with
  // { first, audio, times }: the recording (one channel), where its first frame belongs on the clicks' clock when it
  // is placed as a real recording is (by the delays the browser reports, with no adjustment), and the clicks. The
  // microphone must be open.
  async measureDelay(times, sound, frames) {
    const result = this.once('delayMeasured', frames / 48 + 5000);
    this.post({ type: 'probe', times, sound, end: frames });
    const m = await result;
    if (!m) { this.post({ type: 'probeCancel' }); return null; }
    let total = 0; for (const c of m.chunks) total += c.length;
    const audio = new Float32Array(total);
    let at = 0; for (const c of m.chunks) { audio.set(c, at); at += c.length; }
    const reported = (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0) + (this.micLatency || 0);
    return { first: (m.first ?? 0) - Math.round(reported * 48000), audio, times: m.times };
  }

  // The outputs and microphones the browser lists: { outputs: [{ id, name }], microphones: [{ id, name }], named }.
  // Browsers give the names only once this site may use the microphone; until then `named` is false and the lists
  // are empty (the computer's default is always there to choose).
  async devices() {
    const found = { outputs: [], microphones: [], named: false };
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return found;
    let list = [];
    try { list = await navigator.mediaDevices.enumerateDevices(); } catch (e) { return found; }
    for (const d of list) {
      if (!d.label || d.deviceId === 'default' || d.deviceId === 'communications' || !d.deviceId) continue;
      if (d.kind === 'audiooutput') found.outputs.push({ id: d.deviceId, name: d.label });
      if (d.kind === 'audioinput') found.microphones.push({ id: d.deviceId, name: d.label });
    }
    found.named = list.some((d) => (d.kind === 'audioinput' || d.kind === 'audiooutput') && d.label);
    if (this.onDevices) this.onDevices(found); // (the activity log keeps device names out of its lines)
    return found;
  }

  // The sound engine is made again: a new Sound delay takes effect only when the browser makes a new one. The
  // instruments are loaded again; everything else the audio thread knew, the page tells it again afterwards.
  async restart(onProgress, settings) {
    await this.closeMic();
    const old = this.ctx;
    if (old) { old.onstatechange = null; try { await old.close(); } catch (e) { /* closed already */ } }
    this.ctx = null; this.node = null; this.fontsLoaded = []; this.loaded = []; this.kind = 'none'; this.problem = '';
    await this.start(onProgress, settings);
  }

  // Send the sound to another output ('' or nothing: the computer's default). The browser stops the sound for a
  // moment while it changes; left stopped, the page is told as for any pause.
  async setOutput(deviceId) {
    const ctx = this.ctx;
    if (!ctx || !ctx.setSinkId) return false;
    this.switching = true;
    try { await ctx.setSinkId(deviceId || ''); } finally {
      if (ctx.state !== 'running') { try { await ctx.resume(); } catch (e) { /* needs a key press */ } }
      this.switching = false;
      if (this.ctx === ctx && ctx.state !== 'running' && this.onPaused) this.onPaused();
    }
    return true;
  }
  get canChooseOutput() { return !!(this.ctx && this.ctx.setSinkId); }
  // How many times the sound has dropped out, as the browser counts it (AudioContext.playbackStats: Chrome and
  // Edge 146 and later), or null where the browser does not count. The count starts again with a new sound
  // context, and stands still while the tab is hidden unless the site may use the microphone.
  dropouts() {
    const stats = this.ctx && this.ctx.playbackStats;
    return stats && typeof stats.underrunEvents === 'number' ? stats.underrunEvents : null;
  }
}

export const PREVIEW_CHANNEL = 39;

async function fetchWithProgress(url, onProgress) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`could not fetch ${url}`);
  const total = Number(r.headers.get('Content-Length')) || 0;
  if (!r.body || !total) return r.arrayBuffer();
  const reader = r.body.getReader();
  const out = new Uint8Array(total); let got = 0, lastPct = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.length > out.length) return new Blob([out.subarray(0, got), value, await new Response(new ReadableStream({ start(c) { (async () => { for (;;) { const x = await reader.read(); if (x.done) break; c.enqueue(x.value); } c.close(); })(); } })).arrayBuffer()]).arrayBuffer();
    out.set(value, got); got += value.length;
    const pct = Math.floor(got * 10 / total) * 10;
    if (pct !== lastPct) { lastPct = pct; if (onProgress) onProgress(pct); }
  }
  return got === total ? out.buffer : out.buffer.slice(0, got);
}
