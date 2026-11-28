// The transport (areas 1 and 3): what the page asks of the engine while a
// song is open. It turns the song into playback data whenever the song
// changes, starts and stops playing and recording, follows the playhead, and
// puts each take into the song when it ends. The sequencer itself runs in the
// engine, on the audio thread.

import { buildPlan, audioFiles } from './plan.js';
import { Timing, positionAt, sectionAt, barStartTick, songEndTick, LIMITS, noteCount } from '../song.js';
import { planRegion, newTake } from '../takes.js';
import { limiterWords, LIMITER_WORKED_DB } from '../export/check.js';

const TRACK_CHANNELS = 38; // channels 0 to 37 belong to tracks; the last ones are spare (instrument previews)

export class Transport {
  constructor(engine, settings) {
    this.engine = engine;
    this.settings = settings;
    this.song = null;
    this.state = 'stopped'; // 'stopped' | 'playing' | 'recording' | 'count-in'
    this.playhead = 0; // tick
    this.listeners = {};
    this.channels = new Map(); // track id -> channel
    this.take = null;
    this.dirty = false;
    this.waiting = new Map(); // stop id -> resolve
    this.stopId = 0;
    this.performanceFor = () => []; // a rhythm player region's notes (set by the players)
    this.effectsOverride = null;
    this.ensureAudio = null; // async (file names): make sure the engine has these recordings
    this.hitsWaiting = null; // (song): true while the hits in a recording a player follows are still being found
    this.hitsAhead = null; // (): true when the page will have to find hits itself before the next playback data
    this.takeSound = null; // (song, timing, track, region, k): the pitch-corrected sound a play of a recording plays, or null
    this.planSentTo = null; // (plan): new playback data has gone to the engine
    this.packs = null; // (): the banks of the guitar packs that are loaded
    this.noteTake = null; // (take, notes, partial, stop tick): a take's notes, or one pass of a looping take, go into the song
    this.audioTake = null; // async (take, chunks): a finished take of sound goes into the song
    this.finishing = null; // a promise while a take that just ended is still going into the song
    this.tape = [];
    // the safety limiter's words after Stop: how much it turned the mix down when they were last said, or null (said
    // again once the song changes: Windows 0.9.15, Session._sync_engine)
    this.limiterSaidDb = null;
    engine.on('pos', (m) => this._position(m));
    engine.on('recorded', (m) => this._recorded(m));
    engine.on('stopped', (m) => this._stopped(m));
    engine.on('audioChunk', (m) => { this.tape.push(m); });
    engine.on('audioRecorded', (m) => this._audioRecorded(m));
    engine.on('looped', () => this.emit('loop'));
  }

  on(event, fn) { (this.listeners[event] ??= []).push(fn); }
  emit(event, ...args) { for (const fn of this.listeners[event] || []) fn(...args); }

  setSong(song) {
    this.stopAll();
    this.song = song; this.playhead = 0; this.take = null; this.limiterSaidDb = null;
    this.channels.clear();
    this.refresh(); this._flush();
    this.engine.post({ type: 'locate', tick: 0 });
    this._sendSettings();
  }

  // ---- Channels -----------------------------------------------------------
  channelOf(track) {
    let c = this.channels.get(track.id);
    if (c === undefined) {
      const used = new Set(this.channels.values());
      c = 0; while (used.has(c) && c < TRACK_CHANNELS) c++;
      this.channels.set(track.id, c);
    }
    return c;
  }
  channelFor(index) { const t = this.song && this.song.tracks[index]; return t ? this.channelOf(t) : 0; }

  // ---- Playback data ---------------------------------------------------------
  // Called after every change to the song. The data is built once, just
  // before the page next talks to the engine.
  refresh() {
    if (!this.song) return;
    this.limiterSaidDb = null; // the song changed: the limiter's words may be said again (limiterWords)
    this._rebuild();
  }
  _rebuild() { if (this.song && !this.dirty) { this.dirty = true; queueMicrotask(() => this._flush(false)); } }
  refreshNotes() { this.refresh(); }
  // (the Tracks list was drawn again: the song itself changed only when refresh() says so)
  applyTracks() { this._rebuild(); }
  applyTrack() { this._rebuild(); }

  // now: false after a change to the song (refresh), true when something is about to talk to the engine (Play).
  _flush(now = true) {
    if (!this.dirty || !this.song) return;
    // A rhythm player that follows a recorded track needs the hits found in its recordings (js/hitfinder.js). While
    // they are being found the engine keeps the data it has, and hitsFound() makes the new data when they are.
    if (this.hitsWaiting && this.hitsWaiting(this.song)) return;
    // Hits the page itself has to find first (a followed recording was just trimmed or split) take a moment. After a
    // change that is left for the page's next turn, so the words of the change reach the screen reader first, and a
    // key held down is worked out once, not once for every repeat.
    if (!now && this.hitsAhead && this.hitsAhead()) {
      if (!this.soon) this.soon = setTimeout(() => { this.soon = null; this._flush(true); }, 0);
      return;
    }
    this.dirty = false;
    const song = this.song;
    const ids = new Set(song.tracks.map((t) => t.id));
    for (const id of [...this.channels.keys()]) if (!ids.has(id)) this.channels.delete(id);
    let plan;
    try {
      plan = buildPlan(song, { rate: 48000, channelOf: (t) => this.channelOf(t), performanceFor: this.performanceFor, effectsOverride: this.effectsOverride, takeSound: this.takeSound, packs: this.packs ? this.packs() : null });
    } catch (e) { console.error('Could not build the playback data', e); return; }
    this.plan = plan;
    const files = audioFiles(song);
    // (a plan that waited for its recordings is not sent after a newer one)
    const number = this.planNumber = (this.planNumber || 0) + 1;
    const send = () => { if (number < (this.planSent || 0)) return; this.planSent = number; this.engine.post({ type: 'data', data: plan }); this._sendRegion(); if (this.planSentTo) this.planSentTo(plan); };
    if (files.size && this.ensureAudio) this.sending = this.ensureAudio(files).then(send, send); else { send(); this.sending = null; }
  }

  // The hits in the followed recordings are known now: what the players play may be different.
  hitsFound() { if (!this.song) return; this.dirty = true; this._flush(); }

  // The sound engine was made again (a new Sound delay, Audio settings): the new audio thread is told everything the
  // old one knew: the settings, the song with its recordings, where it loops or stops, and where the playhead is.
  async engineRestarted() {
    this.state = 'stopped'; this.take = null; this.span = null; this.finishing = null; this.tape = [];
    this._sendSettings();
    if (this.song) {
      this.dirty = true; this._flush();
      if (this.sending) await this.sending;
      this.engine.post({ type: 'locate', tick: this.playhead });
    }
    this.emit('state');
  }
  _post(m) { this._flush(); this.engine.post(m); }

  _sendSettings() {
    const s = this.settings;
    this.engine.settings({
      metronome: !!s.metronome, metronomeVolume: (s.metronome_volume ?? 70) / 100, masterGain: (s.master_volume ?? 100) / 100,
      recordOffset: (s.keyboard_timing_ms || 0) / 1000, audioOffset: this._audioOffset(), stopAtEnd: true,
      limiter: s.safety_limiter !== false, // the safety limiter (Audio settings, Windows 0.9.15)
    });
  }
  // How long before it reaches the engine the microphone's sound was sung to what was heard.
  _audioOffset() {
    const e = this.engine, s = this.settings;
    const out = e.ctx ? (e.ctx.outputLatency || 0) + (e.ctx.baseLatency || 0) : 0;
    return out + (e.micLatency || 0) + (s.microphone_timing_ms || 0) / 1000;
  }
  settingsChanged() { this._sendSettings(); this._sendRegion(); }

  // ---- Where playing loops or stops ---------------------------------------------
  loopBounds() {
    const song = this.song;
    if (this.settings.all_sections) return { start: 0, end: songEndTick(song), whole: true };
    const pos = positionAt(song, this.playhead);
    const s = sectionAt(song, pos.bar);
    return { start: barStartTick(song, s.start), end: barStartTick(song, s.end + 1), whole: false };
  }
  // Where the engine loops, stops or goes quiet (session.py, _plan_region). While a take is being recorded its
  // plan stays as it was made when recording began: a take in an Automatic section plays on past the section's
  // end, so the plan cannot be worked out again from where the playhead is.
  _sendRegion() {
    if (!this.song) return;
    if (this.span && this.state === 'playing') { this.engine.post({ type: 'region', loop: null, end: this.span.end, muteFrom: null }); return; }
    const recording = this.state === 'recording' || this.state === 'count-in';
    const [loop, end, muteFrom] = recording && this.take ? this.take.plan : planRegion(this.song, !!this.settings.all_sections, this.playhead, false);
    this.engine.post({ type: 'region', loop, end, muteFrom });
    // the song got shorter under the playhead (the looping section shortened, or an undo took away the section
    // playing): the engine goes round a loop only when it reaches its end, so it would play on in silence
    if (this.state === 'playing' && loop && this.playhead >= loop[1]) { this.playhead = loop[0]; this.engine.post({ type: 'locate', tick: loop[0] }); }
  }

  // ---- Playing and recording -------------------------------------------------------
  play() {
    if (this.state !== 'stopped' || this.finishing) return false;
    this.span = null;
    const b = this.loopBounds();
    if (this.playhead >= b.end) this.playhead = b.start;
    this.state = 'playing';
    this._flush(); this._sendRegion();
    this.engine.post({ type: 'play', tick: this.playhead });
    this.emit('state');
    return true;
  }

  // Play one stretch through once from its start (a region after a Reforge, so it can be judged at once).
  // Played through, the playhead comes back to its start.
  playSpan(start, end) {
    if (this.state === 'recording' || this.state === 'count-in' || this.finishing) return false;
    if (this.state === 'playing') this.engine.post({ type: 'stop', id: 0 });
    this.span = { start, end };
    this.playhead = start; this.state = 'playing';
    this._flush();
    this.engine.post({ type: 'locate', tick: start });
    this._sendRegion();
    this.engine.post({ type: 'play', tick: start });
    this.emit('state');
    return true;
  }

  // Record on a track, after the count-in. Pressed while playing, recording starts at once.
  record(trackIndex) {
    const track = this.song.tracks[trackIndex];
    if (!track || this.finishing) return false;
    const kind = track.kind === 'audio' ? 'audio' : 'notes';
    const timing = new Timing(this.song);
    this.tape = [];
    // (a song holds so many notes: the engine stops a take that fills it)
    const room = Math.max(0, LIMITS.notes - noteCount(this.song));
    if (this.state === 'playing') {
      this.span = null; // a region played on its own: recording goes on as from the song
      this.take = this._newTake(track, this.playhead, kind);
      this.state = 'recording';
      this._sendRegion();
      this.engine.post({ type: 'punch', trackId: track.id, kind, room });
      this.emit('state');
      return true;
    }
    if (this.state !== 'stopped') return false;
    const b = this.loopBounds();
    if (this.playhead >= b.end) this.playhead = b.start;
    const bars = this.settings.count_in || 0;
    const bar = timing.barAt(this.playhead);
    const countInTicks = bars > 0 ? timing.barTick(bar) - timing.barTick(bar - bars) : 0;
    this.playStart = this.playhead; // (stopped during the count-in, the playhead comes back here)
    this.take = this._newTake(track, this.playhead, kind);
    this.state = bars > 0 ? 'count-in' : 'recording';
    this._flush(); this._sendRegion(); this._sendSettings();
    this.engine.post({ type: 'record', tick: this.playhead, trackId: track.id, kind, countInTicks, room });
    this.emit('state');
    return true;
  }
  // A take, and where the engine loops or stops while it is recorded (session.py, _new_take and toggle_record).
  _newTake(track, tick, kind) {
    const take = newTake(this.song, track.id, tick);
    take.kind = kind;
    take.plan = planRegion(this.song, !!this.settings.all_sections, tick, true);
    take.loop = take.plan[0];
    return take;
  }

  // Stop. Resolves with what happened, for the words (area 3): { was: 'stopped' | 'playing' | 'recording' |
  // 'count-in', recording: what the take did (from noteTake or audioTake), or null, limited: the safety limiter's
  // words, said after the take's ('' when there are none) }. speak: false for a stop that says nothing (the limiter's
  // words are then kept for a Stop that speaks, as on Windows).
  async stop({ speak = true } = {}) {
    if (this.state === 'stopped') {
      // already stopped: back to the start of the current section (session.py, stop_button)
      if (this.finishing) await this.finishing;
      const song = this.song;
      const s = sectionAt(song, positionAt(song, this.playhead).bar);
      this.playhead = barStartTick(song, s.start);
      this.engine.post({ type: 'locate', tick: this.playhead });
      this.emit('position', this.playhead);
      return { was: 'stopped' };
    }
    const was = this.state;
    const taking = was === 'recording' || was === 'count-in';
    if (was === 'count-in' && this.take) this.take.countIn = true; // (nothing is kept from a count-in)
    this.span = null;
    const id = ++this.stopId;
    this.lastStopTick = undefined;
    const answer = new Promise((resolve) => { this.waiting.set(id, resolve); setTimeout(() => { if (this.waiting.delete(id)) resolve(null); }, 1500); });
    let finished = null;
    if (taking) this.finishing = new Promise((resolve) => { finished = resolve; });
    this.engine.post({ type: 'stop', id });
    this.state = 'stopped';
    this.emit('state');
    const stopped = await answer;
    let result = null;
    if (taking) {
      if (this.pendingAudio) { await this.pendingAudio; this.pendingAudio = null; }
      result = this.lastTake || null; this.lastTake = null; this.take = null;
    }
    // Where it stopped, inside the song as it is once the take is in it: an Automatic section grows to hold a take
    // recorded past its end. Past the end, the start of the last bar. Stopped during the count-in: back where
    // recording was to start.
    const song = this.song;
    let tick = this.lastStopTick !== undefined ? Math.trunc(this.lastStopTick) : this.playhead;
    if (was === 'count-in' && this.playStart !== undefined) tick = this.playStart;
    if (tick > songEndTick(song)) tick = barStartTick(song, Math.max(1, new Timing(song).bars));
    this.playhead = Math.max(0, tick);
    this.engine.post({ type: 'locate', tick: this.playhead });
    this.finishing = null;
    if (finished) finished();
    this._sendRegion();
    this.emit('state'); this.emit('position', this.playhead);
    const limited = speak && stopped ? this.limiterWords(stopped.limiter) : '';
    return { was, recording: taking ? result : null, limited };
  }

  // What to say when the safety limiter turned the mix down by more than 3 dB while it played (Windows 0.9.15,
  // Session.limiter_words): how much, and the loudest tracks there, or ''. Said once: again only when the song has
  // changed since, or the limiter turned it down 2 dB more than last time. report: the engine's limiterReport().
  limiterWords(report) {
    if (!report || !report.on || !this.song) return '';
    const most = Number(report.most) || 0;
    if (most <= LIMITER_WORKED_DB) return '';
    if (this.limiterSaidDb !== null && most < this.limiterSaidDb + 2.0) return '';
    this.limiterSaidDb = most;
    const loud = (report.loud || []).map(([id, level]) => [this.song.tracks.find((t) => t.id === id), level]).filter(([t]) => t).sort((a, b) => b[1] - a[1]);
    return limiterWords(most, loud, this.song);
  }

  // Everything goes silent at once. A take being recorded is not kept: the page stops first when it should be
  // (Stop all sound, closing a project).
  stopAll() {
    if (this.state !== 'stopped') { this.engine.post({ type: 'stop', id: 0 }); this.state = 'stopped'; }
    this.take = null; this.span = null;
    this.engine.post({ type: 'panic' });
    this.emit('state');
  }

  // ---- What the engine says ----------------------------------------------------------
  _position(m) {
    this.enginePos = m;
    if (this.state !== 'stopped') {
      if (m.state !== 'stopped') { this.playhead = Math.max(0, m.tick); if ((m.state === 'count-in') !== (this.state === 'count-in')) { this.state = m.state === 'count-in' ? 'count-in' : (this.take ? 'recording' : 'playing'); this.emit('state'); } }
      this.emit('position', this.playhead);
    }
  }

  _stopped(m) {
    const tick = this.enginePos ? this.enginePos.tick : this.playhead;
    if (m.reason === 'end' && this.span) {
      const span = this.span; this.span = null;
      this.state = 'stopped'; this.playhead = span.start;
      this.engine.post({ type: 'locate', tick: span.start });
      this._sendRegion();
      this.emit('state'); this.emit('position', this.playhead);
      // (a region played through on its own: the safety limiter's words, as Windows says them there too)
      const limited = this.limiterWords(m.limiter);
      if (limited) this.emit('limited', limited);
      return;
    }
    if (m.reason === 'end' || m.reason === 'notes') {
      // The engine stopped by itself. At the end of the song (All sections), or where a take in an Automatic
      // section had to stop: the playhead stays at the end of the song, as it is once the take is in it. A take
      // that filled the song with notes: the playhead stays where it stopped. What the take did is said with it.
      const recorded = this.state === 'recording' || this.state === 'count-in';
      this.state = 'stopped';
      this.emit('state');
      const done = () => {
        const result = recorded ? (this.lastTake || null) : null;
        this.lastTake = null; this.take = null; this.pendingAudio = null; this.finishing = null;
        const end = songEndTick(this.song);
        this.playhead = m.reason === 'end' ? end : Math.max(0, Math.min(m.tick ?? tick, end));
        this.engine.post({ type: 'locate', tick: this.playhead });
        this._sendRegion();
        this.emit('state'); this.emit('position', this.playhead);
        // limited: the safety limiter's words, said after the rest (Windows 0.9.15, Session._stopped_at_the_end)
        this.emit('end', { reason: m.reason, recording: recorded ? result : null, recorded, limited: this.limiterWords(m.limiter) });
      };
      if (this.pendingAudio) this.finishing = this.pendingAudio.then(done, done); else done();
      return;
    }
    this.lastStopTick = m.tick !== undefined ? m.tick : tick;
    const resolve = this.waiting.get(m.id);
    if (resolve) { this.waiting.delete(m.id); resolve(m); }
  }

  // Notes from a take (or from one pass of a looping take) go into the song: the page does that (noteTake), as one
  // edit with its undo step, and says what the take did.
  _recorded(m) {
    const take = this.take && this.take.trackId === m.trackId ? this.take : null;
    if (!this.song || !take || !this.noteTake) return;
    if (!m.looped) take.reached = m.reason || null; // 'end' or 'notes' when the engine stopped the take itself
    let result = null;
    try { result = this.noteTake(take, m.notes, !!m.looped, m.stopTick ?? this.playhead); }
    catch (e) { console.error(e); result = { failed: e }; }
    if (m.looped) return;
    this.lastTake = result;
    this.take = null;
  }

  _audioRecorded(m) {
    const chunks = this.tape; this.tape = [];
    const take = this.take && this.take.trackId === m.trackId ? this.take : null;
    if (!this.audioTake || !take) return;
    take.reached = m.reason || null;
    this.pendingAudio = this.audioTake({ ...m, take }, chunks).then((result) => { this.lastTake = result; }, (e) => { console.error(e); this.lastTake = { failed: e }; });
  }

  // ---- Live playing: the musical keyboard calls these --------------------------------
  keyDown(pitch, velocity, trackIndex) {
    const t = this.song.tracks[trackIndex];
    if (!t || t.kind === 'audio') return;
    this._flush();
    this.engine.noteOn(this.channelOf(t), pitch, velocity);
  }
  keyUp(pitch, trackIndex) {
    const t = this.song.tracks[trackIndex];
    if (!t || t.kind === 'audio') return;
    this.engine.noteOff(this.channelOf(t), pitch);
  }
  releaseAll() { /* each held key is let go by the keyboard itself */ }
  // The musical keyboard keeps the channel each key started on, so a key let go after another track was
  // selected still stops its own note.
  liveOn(channel, pitch, velocity) { this._flush(); this.engine.noteOn(channel, pitch, velocity); }
  liveOff(channel, pitch) { this.engine.noteOff(channel, pitch); }
  // The arpeggiator: its settings (null: off), and every note held now on a channel.
  arpSettings(settings) { this.engine.arpSettings(settings); }
  arpHold(channel, notes, velocity) { this._flush(); this.engine.arpHold(channel, notes, velocity); }
  // Several short notes at once on any instrument (a chord strip being tried).
  previewNotes(bank, program, pitches, velocity = 96, seconds = 0.9) { this._flush(); this.engine.previewNotes(bank, program, pitches, velocity, seconds); }
  // One short note on a track's own sound (the event list plays the note it reads).
  audition(trackIndex, pitch, velocity, seconds) {
    const t = this.song.tracks[trackIndex];
    if (!t || t.kind === 'audio') return;
    this._flush();
    this.engine.audition(this.channelOf(t), pitch, velocity, seconds);
  }

  // ---- Moving the playhead ---------------------------------------------------------------
  setPlayhead(tick) {
    this.playhead = Math.max(0, Math.min(tick, songEndTick(this.song)));
    this._flush();
    this.engine.post({ type: 'locate', tick: this.playhead });
    // moved on while playing: an ordinary play-through from here, looping the section the playhead is in now (a
    // region that was playing on its own no longer stops at its end), as on Windows (session.py, locate)
    if (this.state === 'playing') this.span = null;
    if (this.state === 'stopped' || this.state === 'playing') this._sendRegion();
    this.emit('position', this.playhead);
  }
}
