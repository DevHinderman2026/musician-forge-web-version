// The musical typing keyboard (decided 25 October 2026, areas 2 and 11): one
// focusable element marked as an application, played by key position
// (KeyboardEvent.code) so the layouts keep their shape on every keyboard.
// What the keys play, and every word said about them, is the Windows
// version's (keyboard_map.py and the musical typing part of session.py):
// the Piano, Scale and Chord strips layouts and the Drum layout on kits,
// Z and X for the octave, C and V for the velocity, B for the next layout,
// your own chord strips, and the arpeggiator.

import * as km from '../keyboardmap.js';
import * as Arp from '../arpeggiator.js';
import * as T from '../players/theory.js';
import * as Ch from '../players/chords.js';
import { isDrumKit, keyAt, positionAt } from '../song.js';
import { pyRound } from '../effects.js';

export const PREVIEW_VELOCITY = 96;

export class MusicalKeyboard {
  constructor(el, drawing, app) {
    this.el = el; this.drawing = drawing; this.app = app;
    this.typing = new km.MusicalTyping();
    this.typing.customStrips = () => (app.song ? app.song.strips : null);
    this.arp = { on: false, pattern: Arp.DEFAULT_PATTERN, rate: Arp.DEFAULT_RATE, octaves: 1 };
    this.held = new Map(); // key letter -> { channel, notes, viaArp }, in the order the keys went down
    this.lastNoteSpoken = 0;
    this.labels = null;
    this.onChange = null; // the project window keeps its controls, menus and Status box in step
    el.setAttribute('role', 'application');
    el.setAttribute('aria-roledescription', 'musical keyboard');
    el.tabIndex = 0;
    el.addEventListener('keydown', (e) => this._keydown(e));
    el.addEventListener('keyup', (e) => this._keyup(e));
    el.addEventListener('blur', () => this.releaseAll());
    window.addEventListener('blur', () => this.releaseAll());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.releaseAll(); });
    drawing.addEventListener('click', () => el.focus());
    this._loadLabels();
  }

  // The layout, scale and arpeggiator are kept between visits, as on Windows.
  loadSettings(settings) {
    if (km.MODES.includes(settings.keyboard_layout)) this.typing.mode = settings.keyboard_layout;
    if (T.SCALE_NAMES.includes(settings.keyboard_scale)) this.typing.scale = settings.keyboard_scale;
    const a = settings.arpeggiator;
    if (a && typeof a === 'object') {
      if (typeof a.on === 'boolean') this.arp.on = a.on;
      if (Arp.PATTERNS.includes(a.pattern)) this.arp.pattern = a.pattern;
      if (Arp.RATE_NAMES.includes(a.rate)) this.arp.rate = a.rate;
      if (Number.isInteger(a.octaves) && a.octaves >= 1 && a.octaves <= Arp.MAX_OCTAVES) this.arp.octaves = a.octaves;
    }
  }
  _save(key, value) { this.app.settings[key] = value; this.app.library.saveSettings(); }
  // Tell the engine the arpeggiator's settings (when the sound starts, and after every change).
  sendArpeggiator() { this.app.transport.arpSettings(this.arp.on ? Arp.makeSettings(this.arp.pattern, this.arp.rate, this.arp.octaves) : null); }

  async _loadLabels() {
    try {
      if (navigator.keyboard && navigator.keyboard.getLayoutMap) { this.labels = await navigator.keyboard.getLayoutMap(); this.draw(); }
    } catch (e) { /* Firefox: US letters */ }
  }

  get track() { return this.app.song?.tracks[this.app.selected] || null; }
  get onKit() { const t = this.track; return !!(t && t.kind !== 'audio' && isDrumKit(t.instrument)); }
  // The song's key at the playhead: the Scale and Chord strips layouts follow key changes.
  currentKey() {
    const song = this.app.song;
    return keyAt(song, positionAt(song, Math.max(0, pyRound(this.app.transport.playhead))).bar);
  }
  flats() { const key = this.currentKey(); return T.keyPrefersFlats(key.tonic, key.scale); }
  _changed() { this.update(); if (this.onChange) this.onChange(); }
  _say(text, kind = 'reply') { this.app.announcer.say(text, kind); }

  // ---- What the keyboard says about itself (session.py) -----------------------------
  describeLayout() {
    if (this.onKit) return 'Drum layout';
    const key = this.currentKey(), scale = this.typing.scaleFor(key);
    if (this.typing.mode === km.MODE_SCALE) return `Scale layout, ${T.keyName(key.tonic, scale)}`;
    if (this.typing.mode === km.MODE_CHORDS) return `Chord strips, ${T.keyName(key.tonic, scale)}`;
    return 'Piano layout';
  }
  describeKeyboardScale() {
    const key = this.currentKey();
    if (!this.typing.scale) return `Scale follows the song's key, ${T.keyName(key.tonic, key.scale)}`;
    return `Scale ${T.keyName(key.tonic, this.typing.scale)}`;
  }
  describeArpeggiator() {
    if (!this.arp.on) return 'Arpeggiator off';
    return `Arpeggiator on, ${Arp.describe(this.arp.pattern, this.arp.rate, this.arp.octaves)}`;
  }
  // Which chord each key plays right now (the key's chords follow key changes; your own stay as you set them).
  describeChordStrips() {
    const key = this.currentKey(), lowest = this.typing.octave <= km.OCTAVES[0];
    const chords = this.typing.chordsFor(key);
    if (this.app.song.strips) return `Your own chord strips. ${km.describeChordStrips(chords, lowest)}`;
    return `Chord strips in ${T.keyName(key.tonic, this.typing.scaleFor(key))}. ${km.describeChordStrips(chords, lowest)}`;
  }
  // "Piano layout. Octave 3, the A key plays C 3. Velocity 100."
  describe() {
    if (!this.app.song) return '';
    let text = `${this.describeLayout()}. ${this.typing.describeOctave(this.onKit)}. Velocity ${this.typing.velocity}.`;
    if (this.arp.on) text += ` ${this.describeArpeggiator()}.`;
    return text;
  }
  // The Octave choice's items for the layout in use (the Drum layout on a drum kit).
  octaveChoices() { return km.octaveChoices(this.typing.mode, this.onKit); }

  update() {
    this.el.setAttribute('aria-description', this.describe());
    this.draw();
  }

  // ---- The keyboard controls (also the Keyboard menu) ---------------------------------------
  // B: piano, scale, chord strips, then piano again.
  toggleLayout(kind = 'reply') {
    if (this.onKit) { this._say('Drum layout. Drum kits always use the drum layout.', kind); return; }
    const modes = km.MODES;
    this.setLayout(modes.includes(this.typing.mode) ? modes[(modes.indexOf(this.typing.mode) + 1) % modes.length] : km.MODE_PIANO, true, kind);
  }
  // Piano, scale or chord strips. Drum kits always use the drum layout.
  setLayout(mode, speak = true, kind = 'reply') {
    if (!km.MODES.includes(mode)) throw new Error('Unknown keyboard layout');
    if (this.onKit) { if (speak) this._say('Drum layout. Drum kits always use the drum layout.', kind); return false; }
    this.releaseAll();
    this.typing.mode = mode;
    this._save('keyboard_layout', mode);
    if (speak) this._say(this.describeLayout(), kind);
    this._changed();
    return true;
  }
  // The scale for the Scale and Chord strips layouts. Empty: follow the song's key.
  setScale(scale, speak = false, kind = 'pressed') {
    scale = T.SCALE_NAMES.includes(scale) ? scale : '';
    this.releaseAll();
    this.typing.scale = scale;
    this._save('keyboard_scale', scale);
    if (speak) this._say(this.describeKeyboardScale(), kind);
    this._changed();
  }
  setOctave(octave, speak = false, kind = 'pressed') {
    if (!this.typing.setOctave(octave)) throw new Error(`The octave can go from ${km.OCTAVES[0]} to ${km.OCTAVES[km.OCTAVES.length - 1]}`);
    if (speak) { const words = `Octave ${this.typing.octave}`; this._say(this.onKit ? `${words}. ${km.DRUM_OCTAVE_WORDS}` : words, kind); }
    this._changed();
  }
  setVelocity(velocity, speak = false, kind = 'pressed') {
    this.typing.setVelocity(velocity);
    if (speak) this._say(`Velocity ${this.typing.velocity}`, kind);
    this._changed();
  }
  // Z and X, and the Keyboard menu's Octave down and up.
  octaveStep(up, kind = 'reply') {
    const moved = up ? this.typing.octaveUp() : this.typing.octaveDown();
    const words = moved ? `Octave ${this.typing.octave}` : (up ? 'Highest octave' : 'Lowest octave');
    this._say(this.onKit ? `${words}. ${km.DRUM_OCTAVE_WORDS}` : words, kind);
    this._changed();
  }
  // C and V, and the Keyboard menu's Velocity down and up.
  velocityStep(up, kind = 'reply') {
    if (up) this.typing.velocityUp(); else this.typing.velocityDown();
    this._say(`Velocity ${this.typing.velocity}`, kind);
    this._changed();
  }
  // Turn the arpeggiator on or off, or change its pattern, speed or octave range.
  setArpeggiator({ on = null, pattern = null, rate = null, octaves = null } = {}, speak = false, kind = 'pressed') {
    if (pattern !== null && !Arp.PATTERNS.includes(pattern)) throw new Error('Unknown arpeggiator pattern');
    if (rate !== null && !Arp.RATE_NAMES.includes(rate)) throw new Error('Unknown arpeggiator speed');
    if (octaves !== null && !(Math.trunc(octaves) >= 1 && Math.trunc(octaves) <= Arp.MAX_OCTAVES)) throw new Error(`The arpeggiator can span 1 to ${Arp.MAX_OCTAVES} octaves`);
    this.releaseAll(); // held keys were started the old way; let them go cleanly
    if (on !== null) this.arp.on = !!on;
    if (pattern !== null) this.arp.pattern = pattern;
    if (rate !== null) this.arp.rate = rate;
    if (octaves !== null) this.arp.octaves = Math.trunc(octaves);
    this._save('arpeggiator', { ...this.arp });
    this.sendArpeggiator();
    if (speak) this._say(this.describeArpeggiator(), kind);
    this._changed();
  }
  toggleArpeggiator(kind = 'pressed') { this.setArpeggiator({ on: !this.arp.on }, true, kind); }

  // ---- Your own chord strips ----------------------------------------------------------------
  // The 8 strips as [root, chord type, bass or null]: yours, or the key's at the playhead. One of the key's
  // triads that is no chord type of its own (Hungarian minor's second and fourth) is named as progressions name
  // it: the nearest chord type in the key, with the degree's note in the bass.
  chordStripEntries() {
    const song = this.app.song;
    if (song.strips) return song.strips.map((e) => [...e]);
    const key = this.currentKey();
    const scalePcs = T.scalePitchClasses(key.tonic, T.chordScale(this.typing.scaleFor(key)));
    return this.typing.chordsFor(key).map((chord) => Ch.inKeyChord(chord, scalePcs));
  }
  // "A: C major" for strip `index` (0 to 7).
  chordStripWords(index) { return `${km.CHORD_KEYS[index].toUpperCase()}: ${km.stripName(this.typing.chordsFor(this.currentKey())[index])}`; }
  // Play strip `index` on the selected track's instrument (a piano on an audio track or a drum kit).
  previewChordStrip(index) {
    const chord = this.typing.chordsFor(this.currentKey())[index], t = this.track;
    const melodic = t && t.kind !== 'audio' && !isDrumKit(t.instrument);
    this.app.transport.previewNotes(melodic ? t.instrument.bank : 0, melodic ? t.instrument.program : 0, this.typing.chordVoicing(chord), PREVIEW_VELOCITY, 0.9);
  }

  // ---- Keys --------------------------------------------------------------------------------
  // What a key is called when Speak note names is on.
  nameOfKey(char, notes, drums) {
    if (drums) return km.drumName(notes[0], this.track.instrument.program);
    const chord = this.typing.chordForKey(char, this.currentKey());
    if (chord !== null) {
      if (km.BASS_KEYS.includes(char)) return `${T.spokenNoteName(notes[0], chord.flats)} bass`;
      return km.stripName(chord); // as the Chord strips window names it: one of your own with its bass note
    }
    return T.spokenNoteName(notes[0], this.flats());
  }

  _keydown(e) {
    const char = km.CODE_CHARS[e.code];
    if (!char) return; // F6, Space and the rest go on to the page
    if (e.ctrlKey || e.metaKey || e.altKey) return; // shortcuts are handled by the page
    const drums = this.onKit;
    if (e.repeat) { if (this.held.has(char) || 'zxcvb'.includes(char) || km.isNoteKey(char, drums, this.typing.mode)) e.preventDefault(); return; }
    if (this.keyDown(char)) { e.preventDefault(); e.stopPropagation(); }
  }
  _keyup(e) {
    const char = km.CODE_CHARS[e.code];
    if (char && this.keyUp(char)) e.preventDefault();
  }

  // A key went down in the musical typing area. Returns true if it was used.
  keyDown(char) {
    const app = this.app, t = this.track, drums = this.onKit;
    if (this.held.has(char)) return true; // the keyboard's own repeat
    const noteKey = km.isNoteKey(char, false, this.typing.mode);
    if (t && t.kind === 'audio' && noteKey) {
      const message = app.M.audioTrackPressR(t.name);
      if (app.announcer.last !== message) this._say(message); // said once, not at every key
      return true;
    }
    if (!t && noteKey) {
      if (app.announcer.last !== app.M.noTrackYet) this._say(app.M.noTrackYet);
      return true;
    }
    const notes = t ? this.typing.notesForKey(char, this.currentKey(), drums) : [];
    if (notes.length) {
      if (!app.engine.running) { app.soundPaused(); return true; }
      const channel = app.transport.channelFor(app.selected), viaArp = this.arp.on;
      this.held.set(char, { channel, notes, viaArp });
      if (viaArp) this._sendArpHold(channel);
      else for (const note of notes) app.transport.liveOn(channel, note, this.typing.velocity);
      this.draw();
      if (app.settings.speak_note_names) {
        const now = Date.now();
        // (the notes played are never written to the activity log)
        if (now - this.lastNoteSpoken >= 150) { this.lastNoteSpoken = now; app.announcer.say(this.nameOfKey(char, notes, drums), 'reply', false); }
      }
      return true;
    }
    if (char === 'z' || char === 'x') { this.octaveStep(char === 'x'); return true; }
    if (char === 'c' || char === 'v') { this.velocityStep(char === 'v'); return true; }
    if (char === 'b') { this.toggleLayout(); return true; }
    return false;
  }
  keyUp(char) {
    const held = this.held.get(char);
    if (!held) return false;
    this.held.delete(char);
    const { channel, notes, viaArp } = held;
    if (viaArp) this._sendArpHold(channel);
    else {
      // a note another key still holds keeps sounding: chord strips share notes (C major and A minor both have
      // C and E), and letting go of the old chord after the new one went down would cut them
      const still = new Set();
      for (const h of this.held.values()) if (h.channel === channel && !h.viaArp) for (const n of h.notes) still.add(n);
      for (const note of notes) if (!still.has(note)) this.app.transport.liveOff(channel, note);
    }
    this.draw();
    return true;
  }
  // Tell the arpeggiator every note held now, in the order the keys went down.
  _sendArpHold(channel) {
    const notes = [];
    for (const h of this.held.values()) if (h.viaArp && h.channel === channel) for (const n of h.notes) if (!notes.includes(n)) notes.push(n);
    this.app.transport.arpHold(channel, notes, this.typing.velocity);
  }
  // Let go of every held key (the keyboard lost the focus, or a setting changed), so no note hangs.
  releaseAll() {
    if (!this.held.size) return;
    const arpChannels = new Set();
    for (const { channel, notes, viaArp } of this.held.values()) {
      if (viaArp) arpChannels.add(channel);
      else for (const note of notes) this.app.transport.liveOff(channel, note);
    }
    this.held.clear();
    for (const channel of arpChannels) this.app.transport.arpHold(channel, [], this.typing.velocity);
    this.draw();
  }

  label(char) {
    const code = km.CHAR_CODES[char];
    if (this.labels && this.labels.get(code)) return this.labels.get(code).toUpperCase();
    return char.toUpperCase();
  }

  // The drawing, hidden from screen readers (area 11).
  draw() {
    const d = this.drawing;
    d.replaceChildren();
    if (!this.app.song) return;
    const drums = this.onKit, mode = this.typing.mode;
    const line = document.createElement('div');
    line.className = 'kb-line';
    line.textContent = this.describe();
    d.appendChild(line);
    if (!drums && mode === km.MODE_PIANO) {
      const piano = document.createElement('div');
      piano.className = 'piano';
      const whites = ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', ';', "'"];
      whites.forEach((char, i) => {
        const k = document.createElement('div');
        k.className = 'white' + (this.held.has(char) ? ' pressed' : '');
        k.style.gridColumn = `${i * 2 + 1} / span 2`;
        const span = document.createElement('span'); span.textContent = this.label(char); k.appendChild(span);
        piano.appendChild(k);
      });
      // Black keys sit between whites: W between A and S, and so on.
      const blackAt = { w: 1, e: 3, t: 7, y: 9, u: 11, o: 15, p: 17 };
      for (const char of Object.keys(blackAt)) {
        const k = document.createElement('div');
        k.className = 'black' + (this.held.has(char) ? ' pressed' : '');
        k.style.gridColumn = `${blackAt[char] + 1} / span 2`;
        const span = document.createElement('span'); span.textContent = this.label(char); k.appendChild(span);
        piano.appendChild(k);
      }
      d.appendChild(piano);
      return;
    }
    const row = document.createElement('div');
    row.className = 'keycaps';
    const key = this.currentKey(), flats = this.flats();
    let keys;
    if (drums) {
      const program = this.track.instrument.program;
      keys = Object.keys(km.DRUM_KEYS).map((char) => [char, km.drumName(km.DRUM_KEYS[char][0], program)]);
    } else if (mode === km.MODE_SCALE) {
      keys = km.SCALE_KEYS.map((char) => { const n = this.typing.notesForKey(char, key, false); return [char, n.length ? T.spokenNoteName(n[0], flats) : '']; });
    } else {
      const chords = this.typing.chordsFor(key);
      keys = [...km.CHORD_KEYS.map((char, i) => [char, km.stripName(chords[i])]),
        ...km.BASS_KEYS.map((char, i) => { const n = this.typing.notesForKey(char, key, false); return [char, n.length ? `${T.spokenNoteName(n[0], chords[i].flats)} bass` : '']; })];
    }
    for (const [char, what] of keys) {
      const k = document.createElement('div');
      k.className = 'keycap' + (this.held.has(char) ? ' pressed' : '');
      const b = document.createElement('b'); b.textContent = this.label(char);
      const small = document.createElement('small'); small.textContent = what;
      k.appendChild(b); k.appendChild(small);
      row.appendChild(k);
    }
    d.appendChild(row);
  }
}
