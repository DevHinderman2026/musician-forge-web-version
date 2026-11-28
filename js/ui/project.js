// The project window (areas 2, 3, 5 and 6): five regions, the Tracks and
// Regions lists, the musical keyboard, six button groups, the Status box and
// the F6 ring. Every command is a real control; keys are a second way in.

import { M } from '../messages.js';
import { ListBox, MenuButton, askYesNo, showMessage, setUnavailable, blockWhenUnavailable } from './widgets.js';
import { MusicalKeyboard } from './keyboard.js';
import * as km from '../keyboardmap.js';
import * as Arp from '../arpeggiator.js';
import { SCALE_NAMES } from '../players/theory.js';
import * as D from './dialogs.js';
import { SHORTCUTS, matches, keyLabel, ariaKey, IS_MAC } from '../shortcuts.js';
import * as S from '../song.js';
import * as Rg from '../regions.js';
import * as T from './songtools.js';
import * as PW from './playerwindows.js';
import * as AT from './audiotracks.js';
import { PlayerError } from '../players/session.js';
import * as Au from '../automation.js';
import { pyRound } from '../effects.js';
import { chordAt as describeChordAt } from './chordwindows.js';
import { Refusal } from './refusal.js';
import { finishEdit, describeSection } from '../edits.js';
import * as RE from '../regionedits.js';
import * as NE from '../noteedits.js';
import * as Tk from '../takes.js';
import * as Mv from '../moves.js';

// Several sentences as one message: each ends with a full stop but the last, as Windows joins what Stop says.
function joinSentences(parts) { return parts.filter((x) => x).map((x) => x.replace(/\.+$/, '')).join('. '); }

const KEYBOARD_SCALE_CHOICES = ["Follow the song's key", ...SCALE_NAMES];

// Commands that never wait for the hits in a recording to be found: stopping, moving about, and what only speaks or
// sets a level. (Stop must always answer at once.)
const NEVER_WAITS = new Set(['stop', 'stopAllSound', 'playStop', 'goToStart', 'rewind', 'forward', 'previousBeat', 'nextBeat', 'previousSection',
  'nextSection', 'nextArea', 'previousArea', 'goTracks', 'goKeyboard', 'goStatus', 'goKeyboardControls', 'goRegions', 'speakPosition',
  'speakKeyboard', 'metronome', 'countIn', 'mute', 'solo', 'volumeDown', 'volumeUp', 'panLeft', 'panRight', 'trackUp', 'trackDown',
  'octaveDown', 'octaveUp', 'velocityDown', 'velocityUp', 'nextLayout', 'shortcutsHelp', 'layoutsHelp']);

export class ProjectWindow {
  constructor(app) {
    this.app = app;
    this.el = document.getElementById('screen-project');
    this.undoStack = []; this.redoStack = [];
    this.selectMode = false;
    this.marked = new Set();
    this.clipboard = null;
    this.lastList = 'tracks';

    const $ = (id) => document.getElementById(id);
    this.titleEl = $('project-title');
    this.statusBox = $('status-box');
    this.summary = $('status-summary');
    this.headerState = $('header-state');
    this.headerWords = $('header-words');

    this.tracks = new ListBox($('tracks-list'), {
      emptyText: M.noTracksItem,
      onKey: (e, i) => this._trackKey(e, i),
      onActivate: () => { this.cmd('goToStart'); return true; },
    });
    // Moving to another track: the Regions list shows that track's regions at once, keeping its place in the list
    // (Windows' on_session_change), and ", selected" is on the new track's line before the screen reader reads it
    // (on_track_key). In selection mode the word means "marked with Space", so it stays where it is.
    this.tracks.beforeMove = (to, from) => {
      if (this.selectMode) return;
      this.tracks.setItemText(from, this._trackText(from, false));
      this.tracks.setItemText(to, this._trackText(to, true));
    };
    this.tracks.onChange = (i) => { this.app.selected = i; this._refreshTrackChecks(); this.keyboard.update(); this.refreshRegions(); this._updateStatus(true); };
    this.regions = new ListBox($('regions-list'), {
      emptyText: 'No regions on this track yet. Record, import or paste to make one.',
      onKey: (e, i) => this._regionKey(e, i),
      onActivate: () => { this.lastList = 'regions'; this.cmd('openRegion', 'reply'); return true; },
    });
    this.regions.onChange = () => { this.lastList = 'regions'; };
    // (the region you are on ends with ", selected" too: the word moves with the arrows)
    this.regions.beforeMove = (to, from) => {
      const t = this.track;
      if (this.selectMode || !t) return;
      for (const i of [from, to]) if (RE.regionsOf(t)[i]) this.regions.setItemText(i, this._regionLine(t, i, to));
    };
    this.regions.el.addEventListener('focus', () => { this.lastList = 'regions'; }, true);
    this.tracks.el.addEventListener('focus', () => { this.lastList = 'tracks'; }, true);
    this.markedRegions = new Set();

    this.keyboard = new MusicalKeyboard($('musical-keyboard'), $('keyboard-drawing'), app);
    this.keyboard.loadSettings(app.settings);
    this.keyboard.sendArpeggiator();
    // Z, X, C, V and B change the same settings as the keyboard controls and the Keyboard menu: all three stay in step
    this.keyboard.onChange = () => { this._syncKeyboardControls(); this._updateStatus(true); };
    this.kcToggle = $('toggle-keyboard-controls');
    this.kc = $('keyboard-controls');
    this.kcToggle.addEventListener('click', () => this._toggleKeyboardControls());
    this._buildKeyboardControls();

    this.checks = {
      metronome: $('chk-metronome'), allSections: $('chk-all-sections'), writeAutomation: $('chk-write-automation'),
      mute: $('chk-mute'), solo: $('chk-solo'), select: $('chk-select'),
    };
    this.checks.metronome.addEventListener('change', () => this._setMetronome(this.checks.metronome.checked, false));
    this.checks.allSections.addEventListener('change', () => this._setAllSections(this.checks.allSections.checked, false));
    this.checks.mute.addEventListener('change', () => this._muteFromCheck());
    this.checks.solo.addEventListener('change', () => this._soloFromCheck());
    // The track row's Volume and Pan sliders (Windows 0.9.15, _build_track_row): they follow the track selected in
    // the Tracks list. Page Up and Page Down step by 10, as every slider of the web edition.
    this.trackRow = { el: $('track-row'), volume: $('track-volume'), pan: $('track-pan') };
    for (const what of ['volume', 'pan']) {
      const el = this.trackRow[what];
      blockWhenUnavailable(el, (text) => app.announcer.say(text, 'pressed'));
      el.addEventListener('input', () => this._trackRowMoved(what));
      el.addEventListener('keydown', (e) => {
        if ((e.key !== 'PageUp' && e.key !== 'PageDown') || e.ctrlKey || e.altKey || e.metaKey || el.getAttribute('aria-disabled') === 'true') return;
        e.preventDefault();
        el.value = String(Math.max(Number(el.min), Math.min(Number(el.max), Number(el.value) + (e.key === 'PageUp' ? 10 : -10))));
        el.dispatchEvent(new Event('input'));
      });
    }
    this.checks.select.addEventListener('change', () => this._setSelectMode(this.checks.select.checked, false));
    this.checks.writeAutomation.addEventListener('change', () => this._setWriteAutomation(this.checks.writeAutomation.checked));
    this.checks.metronome.setAttribute('aria-keyshortcuts', ariaKey('metronome'));
    this.checks.allSections.setAttribute('aria-keyshortcuts', ariaKey('allSections'));
    this.checks.select.setAttribute('aria-keyshortcuts', ariaKey('selectMode'));

    for (const b of this.el.querySelectorAll('button[data-cmd]')) {
      b.addEventListener('click', () => this.cmd(b.dataset.cmd, 'pressed'));
      const k = ariaKey(b.dataset.cmd);
      if (k) b.setAttribute('aria-keyshortcuts', k);
    }
    $('resume-sound').addEventListener('click', async () => { await app.engine.resume(); if (app.engine.running) { app.log.add('sound: resumed'); $('resume-sound').hidden = true; this._updateStatus(true); } });

    this._buildMenus();
    this.el.addEventListener('keydown', (e) => this._windowKey(e));

    // (the track row's sliders show what you hear while Write automation writes, and the track's own setting after)
    app.transport.on('state', () => { this._updateHeader(); this._updateStatus(true); if (this.song) this._refreshTrackChecks(); });
    app.transport.on('end', (info) => this._atEnd(info));
    // (a region played on its own that reached its end: the safety limiter's words, Windows 0.9.15)
    app.transport.on('limited', (words) => this.app.announcer.say(words, 'news'));
    setInterval(() => { if (!this.el.hidden) this._updateStatus(false); }, 100);
  }

  // ---- Opening and closing ------------------------------------------------
  open(song, entry) {
    this.app.song = song; this.app.entry = entry;
    this.app.selected = Math.min(song.place?.track ?? 0, Math.max(0, song.tracks.length - 1));
    this.undoStack = []; this.redoStack = [];
    this.changed = false;
    this.effectPreview = null; this.app.transport.effectsOverride = null;
    this.automationWrite = false; this.checks.writeAutomation.checked = false; this.writePass = new Map();
    Rg.normalize(song);
    this.app.audio.setProject(entry);
    this.app.transport.setSong(song);
    this.app.transport.setPlayhead(Math.min(song.place?.tick ?? 0, S.songEndTick(song)));
    // The page title is the project's name, with no unsaved mark (title_text).
    const name = entry?.name || song.title;
    this.titleEl.textContent = name;
    document.title = `${name} - Musician Forge`;
    this.refreshTracks();
    this.keyboard.update();
    this._syncKeyboardControls();
    this.checks.metronome.checked = !!this.app.settings.metronome;
    this.checks.allSections.checked = !!this.app.settings.all_sections;
    this._updateHeader();
    this._updateStatus(true);
    this.el.hidden = false;
    this.tracks.focus();
  }

  close() { this.app.transport.stopAll(); this.keyboard.releaseAll(); this.el.hidden = true; }

  get song() { return this.app.song; }
  get selected() { return this.app.selected; }
  get track() { return this.song.tracks[this.selected] || null; }

  // Called after every change to the song. An edit that began with snapshot() is finished as Windows' Session.edit
  // finishes one (js/edits.js, finishEdit): the last section long enough for what is in the song, regions in order,
  // and a moved rhythm player keeping the tempos its feel came from. If the song would then be past its limits (30
  // minutes, 100,000 notes, bar 9999) it is put back as it was, no undo step is kept, and the refusal is thrown in
  // words. An edit that changed nothing leaves no undo step, and the project does not count as changed.
  markChanged() {
    const taken = this._edit; this._edit = null;
    if (taken) {
      const was = this._editSong; this._editSong = null;
      try { finishEdit(this.song, () => JSON.parse(was)); } catch (e) { this.rollBack(); throw e; }
      if (JSON.stringify(this.song) === was) { this.dropSnapshot(); this.app.transport.refresh(); return; }
    } else Rg.normalize(this.song);
    this.changed = true;
    this.app.transport.refresh(); this.app.scheduleRecovery();
  }
  // After the song got shorter (a section deleted or shortened): a playhead past the end goes to the start of the
  // last bar. The end of the song itself is a place the playhead may stay.
  clampPlayhead() {
    const song = this.song, tr = this.app.transport;
    if (tr.playhead > S.songEndTick(song)) tr.setPlayhead(Math.max(0, S.barStartTick(song, Math.max(1, S.totalBars(song)))));
  }

  snapshot(label = 'change') {
    const songNow = JSON.stringify(this.song);
    const taken = `{"song":${songNow},"selected":${JSON.stringify(this.selected)},"label":${JSON.stringify(label)}}`;
    this._editSong = songNow; // (to tell, once the edit is done, whether it changed anything)
    this.undoStack.push(taken);
    if (this.undoStack.length > 50) this.undoStack.shift();
    this._redoWas = this.redoStack; // (put back if the edit turns out not to have happened: dropSnapshot)
    this.redoStack = [];
    this.lastMerge = null;
    this._edit = taken; // the edit this begins is checked when markChanged is next called
    this._last = taken;
    return true;
  }
  // The undo step the last snapshot() made is taken back: the edit it began did not happen, so what could be redone
  // before it still can be, as on Windows. (Nothing if that step is no longer the newest one, so calling it twice
  // is safe.)
  dropSnapshot() {
    if (this._last && this.undoStack[this.undoStack.length - 1] === this._last) {
      this.undoStack.pop();
      if (this._redoWas && !this.redoStack.length) this.redoStack = this._redoWas;
    }
    this._last = null; this._edit = null; this._editSong = null; this._redoWas = null;
  }
  // The undo step the last snapshot() made gets another name (one known only once the edit is done).
  relabel(label) {
    const taken = this._last, top = this.undoStack.length - 1;
    if (!taken || top < 0 || this.undoStack[top] !== taken) return;
    const renamed = `${taken.slice(0, taken.lastIndexOf(',"label":'))},"label":${JSON.stringify(label)}}`;
    this.undoStack[top] = renamed; this._last = renamed;
    if (this._edit === taken) this._edit = renamed;
  }
  // The song is put back as the last snapshot() took it, and that undo step is taken back.
  rollBack() {
    const taken = this._last;
    if (!taken) return;
    this.dropSnapshot();
    const changed = this.changed;
    this._restore(taken);
    this.changed = changed; // (nothing happened: the project is as changed as it was)
  }
  // An edit that no command began (a take's notes arrive from the engine), as Windows' Session.edit: `run` changes
  // the song, and the edit is finished and checked as every edit is. recordUndo false: it makes no undo step of
  // its own (a later pass of a looping take joins the step its first pass made). Returns the undo step it made, or
  // null. If the song would be past its limits it is put back as it was and the refusal is thrown on.
  editNow(label, recordUndo, run) {
    const was = JSON.stringify(this.song);
    const entry = `{"song":${was},"selected":${JSON.stringify(this.selected)},"label":${JSON.stringify(label)}}`;
    try { run(); finishEdit(this.song, () => JSON.parse(was)); } catch (e) {
      const changed = this.changed;
      this._restore(entry);
      this.changed = changed;
      throw e;
    }
    this.lastMerge = null;
    if (JSON.stringify(this.song) === was) { this.app.transport.refresh(); return null; }
    if (recordUndo) {
      this.undoStack.push(entry);
      if (this.undoStack.length > 50) this.undoStack.shift();
      this.redoStack = [];
    }
    this.changed = true;
    this.app.transport.refresh(); this.app.scheduleRecovery();
    return recordUndo ? entry : null;
  }

  // ---- Takes ---------------------------------------------------------------------
  // A take's edit: every pass of one take shares a single undo step, as long as nothing else was changed in
  // between (a volume change during a looping take is its own step, and the passes after it make a new one:
  // Control+Z then takes back only what it says).
  takeEdit(label, run, take = null) {
    const top = this.undoStack.length ? this.undoStack[this.undoStack.length - 1] : null;
    const joined = !!take && take.undoOpen && top !== null && top === take.undoEntry;
    const entry = this.editNow(label, !joined, run);
    if (take && !joined && entry !== null) take.undoEntry = entry;
  }
  // Notes from a take (or from one pass of a looping take) go into the song. Returns what the take did, for the
  // words after "Stopped", or null while the take goes on.
  takeNotes(take, notes, partial, stopTick) {
    let result;
    try { result = Tk.finishRecording(this.editCtx(), take, notes, partial, stopTick, (label, run, ofTake) => this.takeEdit(label, run, ofTake)); } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      // (the song is as it was; the passes still to come make an undo step of their own)
      take.undoOpen = false; take.count = 0; take.notes = []; delete take.regions;
      return partial ? null : { refused: e.message };
    }
    if (result === null) return null;
    this.markedRegions.clear();
    return { kind: 'notes', trackId: take.trackId, start: take.start, count: result.count, words: result.words, recorded: result.recorded };
  }
  // What a take that just ended did. Its words go after Stop's own, in the same message, so the screen reader
  // reads one sentence after another (area 3, What Stop says after a take): first what the take did to the song,
  // then what is only said when asked for ("Recorded 12 notes on Piano") or so that a take never seems lost. The
  // lists are brought up to date, and the Regions list goes to the take's region.
  _takeWords(result, parts) {
    if (!result) return;
    if (result.failed) { this.refreshTracks(); this.app.wentWrong(result.failed); return; }
    if (result.refused) { this.refreshTracks(); parts.push(result.refused); return; }
    if (result.words) parts.push(result.words);
    const index = this.song.tracks.findIndex((t) => t.id === result.trackId);
    this.refreshTracks();
    if (index >= 0 && index === this.selected) {
      const t = this.song.tracks[index];
      let at = -1;
      if (result.kind === 'audio') at = result.region ? t.regions.indexOf(result.region) : -1;
      else if (result.count) at = t.note_regions.findIndex((r) => r[0] <= result.start && result.start < r[1]);
      if (at >= 0) this.refreshRegions(at);
    }
    if (result.kind === 'audio') parts.push(...result.said);
    else if (this.app.settings.announce_recorded && result.recorded) parts.push(result.recorded);
  }
  _restore(json) {
    const { song, selected, label } = JSON.parse(json);
    this.app.song = song; this.app.selected = Math.min(selected, Math.max(0, song.tracks.length - 1));
    this.app.transport.song = song;
    this.effectPreview = null; this.app.transport.effectsOverride = null; this.writePass = new Map();
    this.refreshTracks(); this.markChanged();
    return label;
  }

  // ---- Tracks list ---------------------------------------------------------
  refreshTracks(index = this.selected) {
    const song = this.song;
    const texts = song.tracks.map((t, i) => this._trackText(i, this.selectMode ? this.marked.has(t.id) : i === index));
    this.tracks.setItems(texts, index);
    this.app.selected = this.tracks.index;
    this._refreshTrackChecks();
    this.keyboard.update();
    this.app.transport.applyTracks();
    this.refreshRegions();
    this._updateStatus(true);
  }

  // ---- Regions list (area 10) -------------------------------------------------
  get regionIndex() { const t = this.track; return t && t.kind !== 'audio' && t.note_regions.length ? Math.min(this.regions.index, t.note_regions.length - 1) : -1; }
  // The place in the Regions list, on an instrument track or an audio track (-1: the list is empty).
  get anyRegionIndex() { const t = this.track, n = t ? RE.regionsOf(t).length : 0; return n ? Math.max(0, Math.min(this.regions.index, n - 1)) : -1; }
  get onRecordings() { const t = this.track; return !!(t && t.kind === 'audio'); }
  get region() { const t = this.track; return this.regionIndex >= 0 ? t.note_regions[this.regionIndex] : null; }
  // One line of the Regions list, as Windows reads it (session.py, describe_region_item).
  _regionLine(t, i, index = this.regions.index) {
    const item = RE.regionsOf(t)[i];
    return RE.describeRegionItem(this.song, t, i, { selected: this.selectMode ? this.markedRegions.has(item) : i === index, missing: (take) => !!(this.app.audio.missing && this.app.audio.missing.has(take[0])), silent: (region) => this.app.players.silent(region) });
  }
  refreshRegions(index = this.regions.index) {
    const t = this.track;
    const count = t ? RE.regionsOf(t).length : 0;
    if (count) index = Math.max(0, Math.min(index, count - 1));
    const texts = t ? RE.regionsOf(t).map((r, i) => this._regionLine(t, i, index)) : [];
    this.regions.emptyText = t && t.kind === 'audio' ? 'No recordings on this track yet. Press R to record from the microphone, or import a sound file.' : 'No regions on this track yet. Record, import or paste to make one.';
    this.regions.setItems(texts, index);
  }
  _setRegionText(i) { const t = this.track; if (t && RE.regionsOf(t)[i]) this.regions.setItemText(i, this._regionLine(t, i)); }
  _regionKey(e, i) {
    this.lastList = 'regions';
    const k = (e.key || '').toUpperCase();
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.altKey && !ctrl) {
      if (e.key === 'Enter') { this.cmd('regionSettings', 'reply'); return true; }
      if (e.key === 'ArrowRight' && e.shiftKey) { this.cmd('regionEndLater', 'reply'); return true; }
      if (e.key === 'ArrowLeft' && e.shiftKey) { this.cmd('regionEndEarlier', 'reply'); return true; }
      if (e.key === 'ArrowRight') { this.cmd('nudgeLater', 'reply'); return true; }
      if (e.key === 'ArrowLeft') { this.cmd('nudgeEarlier', 'reply'); return true; }
      return false;
    }
    if (ctrl) {
      const map = { R: 'reforge', X: 'cut', C: 'copy', V: 'paste', D: 'duplicate', A: 'selectAll' };
      if (map[k] && !e.shiftKey) { this.cmd(map[k], 'reply'); return true; }
      return false;
    }
    if (e.key === 'F2') { this.cmd('renameRegion', 'reply'); return true; }
    if (e.key === 'Delete') { if (!e.repeat) this.cmd('delete', 'reply'); return true; }
    if (e.key === ' ' && this.selectMode) { if (!e.repeat) this.cmd('selectToggle', 'reply'); return true; }
    if (e.code === 'BracketLeft') { this.cmd(e.shiftKey ? 'regionEndEarlier' : 'regionStartEarlier', 'reply'); return true; }
    if (e.code === 'BracketRight') { this.cmd(e.shiftKey ? 'regionEndLater' : 'regionStartLater', 'reply'); return true; }
    if (!e.shiftKey) { // (in an empty list too, as on Windows: S, J and M say there is no region here)
      const map = { P: 'newPlayerRegion', S: 'split', J: 'join', M: 'muteRegion', N: 'nudgeStep' };
      if (map[k]) { this.cmd(map[k], 'reply'); return true; }
      if (k === 'R' && this.region && this.region[Rg.R.PLAYER] && !['recording', 'count-in'].includes(this.app.transport.state)) { this.cmd('reforge', 'reply'); return true; } // (while recording, R is Record's key here too, as on Windows)
    }
    if (e.shiftKey && k === 'N') { this.cmd('nudgeStepBack', 'reply'); return true; }
    if (/^[0-9]$/.test(e.key)) { const t = this.regions.numberTarget(e.key); if (t >= 0) this.regions.select(t); return true; }
    return false;
  }
  // The track row (Windows 0.9.15, refresh_controls): the selected track's Mute, Solo, Volume and Pan. While Write
  // automation writes, the sliders show what you hear (the lane at the playhead), as the bracket keys step from it,
  // so a slider just moved is not put back to the track's own setting.
  _refreshTrackChecks() {
    const t = this.track;
    this.checks.mute.checked = !!t?.mute; this.checks.solo.checked = !!t?.solo;
    setUnavailable(this.checks.mute, t ? '' : M.noTrackYet);
    setUnavailable(this.checks.solo, t ? '' : M.noTrackYet);
    const writing = !!t && this.writing();
    for (const what of ['volume', 'pan']) {
      const el = this.trackRow[what];
      const value = t ? (writing ? this.heardSetting(t, what) : t[what]) : 0;
      if (Number(el.value) !== value) el.value = String(value);
      el.setAttribute('aria-valuetext', what === 'volume' ? `${value} percent` : S.panText(value));
      setUnavailable(el, t ? '' : M.noTrackYet);
    }
  }
  // The Volume or Pan slider of the track row moved (Windows 0.9.15, track_row_moved): the selected track's volume or
  // pan, a run of moves of one slider on one track being one undo step (set_volume and set_pan with merge). The
  // slider says its own value, so nothing more is said. While Write automation writes, the value is written into the
  // track's lane at the moment heard instead, as the bracket keys do.
  _trackRowMoved(what) {
    const t = this.track, el = this.trackRow[what];
    if (!t) { this._refreshTrackChecks(); return; }
    const value = what === 'volume' ? Math.max(0, Math.min(100, Math.trunc(Number(el.value)))) : Math.max(-100, Math.min(100, Math.trunc(Number(el.value))));
    if (this.writing()) this.writeAutomation(t.id, [what === 'volume' ? Au.VOLUME : Au.PAN, null, null], value, false);
    else if (value !== t[what]) this._regionEdit(what === 'volume' ? 'change volume' : 'change pan', (finish) => { t[what] = value; finish(); }, `${what}|${t.id}`);
    this.app.transport.applyTrack(this.selected);
    this._setTrackText(this.selected); this._refreshTrackChecks(); this._updateStatus(true);
  }
  _setTrackText(i) { this.tracks.setItemText(i, this._trackText(i, this.selectMode ? this.marked.has(this.song.tracks[i].id) : i === this.selected)); }
  // A track's line. (A track that plays a guitar pack's instrument while the packs are not both added says it is silent.)
  _trackText(i, selected) { return S.describeTrack(this.song, i, selected, this.app.players.silentTrack(this.song.tracks[i])); }

  _trackKey(e, i) {
    this.lastList = 'tracks';
    if (e.ctrlKey || e.metaKey || e.altKey) {
      for (const s of SHORTCUTS) if (s.where === 'tracks' && matches(s, e)) { this.cmd(s.id, 'reply'); return true; }
      return false;
    }
    if (e.key === 'F2') { this.cmd('rename', 'reply'); return true; }
    if (/^[0-9]$/.test(e.key) && !this.tracks.empty) {
      const target = this.tracks.numberTarget(e.key);
      if (target >= 0) this.tracks.select(target);
      return true;
    }
    if (e.key === ' ' && this.selectMode && !e.repeat) { this.cmd('selectToggle', 'reply'); return true; }
    for (const s of SHORTCUTS) {
      if (s.where === 'tracks' && matches(s, e)) {
        if (e.key === 'Delete' && e.repeat) return true;
        this.cmd(s.id, 'reply'); return true;
      }
    }
    return false; // window keys go on to the page
  }

  // ---- Keys anywhere in the project window ----------------------------------
  // Keys that work anywhere in the project window (area 6). Single keys
  // (Space, R, Enter, Escape, comma, period, and Shift with comma and
  // period) reach the page only in the Tracks and Regions lists, the
  // musical keyboard and the Status box; elsewhere the browser and the screen
  // reader keep them. Control and function keys work everywhere outside
  // text fields and menus.
  _windowKey(e) {
    if (e.isComposing) return;
    if (e.target.closest('.menu')) return;
    const tag = e.target.tagName;
    const inField = (tag === 'INPUT' && e.target.type !== 'checkbox') || tag === 'SELECT' || (tag === 'TEXTAREA' && e.target !== this.statusBox);
    const letterOk = e.target === this.statusBox || !!e.target.closest('[role=listbox]') || e.target === this.keyboard.el;
    for (const s of SHORTCUTS) {
      if (s.where !== 'window' && s.where !== 'start') continue;
      if (!matches(s, e)) continue;
      const usesModifier = /Control\+|Alt\+/.test(s.key);
      const functionKey = /F\d+$/.test(s.key);
      const single = !usesModifier && !functionKey;
      if (single && (!letterOk || inField)) return;
      if (inField && e.target.type !== 'range' && (s.id === 'undo' || s.id === 'redo')) return; // a text field's own undo (a slider has none)
      if (s.once && e.repeat) { e.preventDefault(); return; }
      e.preventDefault(); e.stopPropagation();
      this.cmd(s.id, 'reply');
      return;
    }
  }

  // ---- Commands ---------------------------------------------------------------
  // `how` is how the command was run: 'pressed' (a button or check box) or
  // 'reply' (a key), which sets the announcer's timing (area 5).
  // Every command runs through here, so none can fail without a word: a refusal is shown as it is, and anything
  // unexpected is written to the console and said once.
  async cmd(id, how = 'pressed') {
    this.app.log.add(`command: ${id}`); // (the activity log, for problem reports)
    try {
      // A rhythm player that follows a recorded track plays by the hits found in its recordings. While they are
      // still being found (a moment for a riff, longer for a long recording), a command that plays, changes or
      // writes out the song waits for them, so it never works from a player that has not heard its track yet.
      // The same goes for a track with pitch correction: its recordings are worked out away from the page.
      const work = NEVER_WAITS.has(id) ? null : this.app.working();
      if (work) {
        const notice = setTimeout(() => this.app.announcer.say(work.words, 'news'), 1000);
        try { await work.done; } finally { clearTimeout(notice); }
      }
      return await this._cmd(id, how);
    } catch (e) {
      if (e instanceof Refusal || e instanceof PlayerError) { await showMessage(e.message); return undefined; }
      console.error(`The command ${id} failed`, e);
      this.app.wentWrong(e);
      return undefined;
    }
  }
  async _cmd(id, how = 'pressed') {
    const a = this.app.announcer;
    const say = (text, kind = how === 'reply' ? 'reply' : 'pressed') => a.say(text, kind);
    const tr = this.app.transport;
    const song = this.song;
    const recording = tr.state === 'recording' || tr.state === 'count-in';
    const needTrack = () => { if (!song.tracks.length) { say(M.noTrackYet); return false; } if (!this.track) { say(M.noTrackSelected); return false; } return true; };
    switch (id) {
      // Transport
      case 'playStop': return tr.state === 'stopped' ? this.cmd('play', how) : this.cmd('stop', how);
      case 'play': {
        if (tr.state !== 'stopped') return;
        if (!this.app.engine.running) return this.app.soundPaused();
        if (tr.finishing) await tr.finishing; // (a take that just ended is still going into the song)
        if (tr.playhead >= S.songEndTick(this.song)) tr.playhead = this.app.settings.all_sections ? 0 : S.barStartTick(this.song, S.sectionStartBar(this.song, this.song.sections.length - 1));
        this.newWritePass();
        tr.play();
        if (this.app.settings.announce_play) say(M.play);
        return;
      }
      case 'stop': {
        const r = await tr.stop();
        const pos = S.positionAt(this.song, tr.playhead); // (the song as it is once the take is in it)
        if (r.was === 'stopped') { say(S.describeBar(this.song, pos.bar)); return; }
        const parts = [M.stopped(pos.bar, S.formatNumber(pos.beat))];
        this._takeWords(r.recording, parts);
        if (r.limited) parts.push(r.limited); // (the safety limiter's words come last, as Windows 0.9.15)
        say(joinSentences(parts));
        return;
      }
      case 'record': {
        if (recording) return this.cmd('stop', how);
        if (!song.tracks.length) return say(M.noTrackYet);
        if (!this.track) return say(M.noTrackSelected);
        if (!this.app.engine.running) return this.app.soundPaused();
        if (tr.finishing) await tr.finishing; // (a take that just ended is still going into the song)
        // a song that already holds every note it can: nothing more can be recorded (checked before anything starts)
        if (this.track.kind !== 'audio' && S.noteCount(this.song) >= S.LIMITS.notes) return say(M.noteLimit);
        if (this.track.kind === 'audio' && !(await AT.prepareMicrophone(this.app, this.track))) { this._updateStatus(true); return; }
        const whilePlaying = tr.state === 'playing';
        if (!whilePlaying) this.newWritePass();
        if (!tr.record(this.selected)) { if (this.track.kind === 'audio') await AT.releaseMicrophone(this.app); return; }
        if (this.app.settings.announce_record) say(M.recordOn(this.track.name, tr.state === 'count-in' ? this.app.settings.count_in : 0, whilePlaying));
        return;
      }
      // Moving the playhead: the Windows moves and words (js/moves.js). While recording, Go to start says why not, and
      // the others do nothing and say nothing.
      case 'goToStart': {
        if (recording) return say(M.stopBeforeMoving);
        return this._moved(Mv.goToStart(song, !!this.app.settings.all_sections, this.positionTick()), say);
      }
      case 'rewind': case 'forward': case 'previousBeat': case 'nextBeat': case 'previousSection': case 'nextSection': {
        if (recording) return;
        const all = !!this.app.settings.all_sections, tick = this.positionTick();
        const moved = id === 'rewind' ? Mv.moveBars(song, all, tick, -1) : id === 'forward' ? Mv.moveBars(song, all, tick, 1)
          : id === 'previousBeat' ? Mv.moveBeats(song, all, tick, -1) : id === 'nextBeat' ? Mv.moveBeats(song, all, tick, 1)
            : id === 'previousSection' ? Mv.previousSection(song, tick) : Mv.nextSection(song, tick);
        return this._moved(moved, say);
      }
      case 'metronome': this._setMetronome(!this.app.settings.metronome, true); return;
      case 'allSections': this._setAllSections(!this.app.settings.all_sections, true); return;
      case 'countIn': { const s = this.app.settings; s.count_in = (s.count_in + 1) % 3; this.app.library.saveSettings(); say(M.countIn(s.count_in)); return; }
      case 'speakPosition': say(this._stateLine()); return;
      case 'stopAllSound': {
        // (session.py, stop_all_sound: a take being recorded is stopped first, so it is kept)
        const parts = [M.allSoundStopped];
        if (tr.state !== 'stopped') { const r = await tr.stop(); this._takeWords(r.recording, parts); if (r.limited) parts.push(r.limited); }
        tr.stopAll(); this.keyboard.releaseAll();
        say(joinSentences(parts)); return;
      }
      case 'goToBar': {
        if (recording) return say(M.stopBeforeMoving);
        const r = await T.goToBarBeat(this);
        if (r) this._moved(Mv.goToBar(this.song, r.bar, r.beat), (words) => a.say(words, 'window'));
        return;
      }

      // Tracks
      case 'newTrack': return this.newTrack(say, recording);
      case 'newAudioTrack': return this.addTrack('audio', null, say, recording);
      case 'newPlayer': return this.newPlayer(say, recording, false);
      case 'newPlayerRegion': {
        if (recording) return say('Stop recording before adding a region');
        if (!song.tracks.length) return say(M.noTrackYet);
        if (!this.track) return say(M.noTrackSelected);
        const t = this.track;
        try {
          const plan = this.app.players.planRegionHere(t, tr.playhead, (i) => Rg.regionName(t, t.note_regions[i]));
          this.snapshot(this.app.players.addStepName(plan.settings.player, true));
          const [index, words] = this.app.players.addRegionHere(t, plan);
          this.markChanged(); this.refreshTracks(); this.refreshRegions(index);
          a.say(words, 'window');
        } catch (e) { if (e instanceof PlayerError) return say(e.message); throw e; }
        return;
      }
      case 'reforge': {
        if (!needTrack()) return;
        // (the words of Windows' reforge_region, shown in a message as the other region commands' refusals are)
        if (recording) throw new Refusal('Stop recording before opening or changing a region');
        if (this.anyRegionIndex < 0) throw new Refusal('There is no region here. Choose one in the Regions list (Control+5) first.');
        const t = this.track;
        const chosen = t.kind === 'audio' ? [] : this._chosenRegions().filter((r) => r[Rg.R.PLAYER]);
        if (!chosen.length) throw new Refusal('Reforge works on rhythm player regions. This region holds ordinary notes; add a rhythm player with Control+Shift+R.');
        this.snapshot('reforge');
        for (const r of chosen) this.app.players.reforge(t.id, t.note_regions.indexOf(r));
        this.markChanged();
        say('Regenerated performance');
        const r0 = chosen[0], s0 = this.app.players.clean(r0);
        if (s0 && s0.play_after_reforge !== false && tr.state === 'stopped' && this.app.engine.running) tr.playSpan(r0[0], r0[1]);
        return;
      }
      case 'importFile': return this.importFile(say, recording, false);
      case 'instrument': {
        if (!needTrack()) return;
        if (this.track.kind === 'audio') return say(M.audioTrackNoInstrument(this.track.name));
        const r = await D.chooseInstrumentDialog(this.track.instrument, (ins) => this._preview(ins), this.app.engine.presets);
        if (r) { this.snapshot('change instrument'); this.track.instrument = r; this.refreshTracks(); this.markChanged(); a.say(`Instrument ${r.name}`, 'window'); }
        return;
      }
      case 'trackSettings': {
        if (!needTrack()) return;
        const r = await D.trackSettingsDialog(this.track, (cur) => D.chooseInstrumentDialog(cur, (ins) => this._preview(ins), this.app.engine.presets), this.app.players.trackHasDrummer(this.track.id));
        if (!r) return;
        // (Volume, Pan, Mute and Solo are in the track row since Windows 0.9.15.) While Write automation writes, OK with
        // nothing changed keeps the play-through one undo step, with Windows' words (update_track)
        if (this.writing() && Object.keys(r).every((k) => JSON.stringify(r[k]) === JSON.stringify(this.track[k]))) { a.say('Written into the automation', 'window'); return; }
        this.snapshot('track settings'); Object.assign(this.track, r); this.refreshTracks(); this.markChanged();
        a.say('Track settings saved', 'window');
        return;
      }
      case 'rename': {
        if (!needTrack()) return;
        const name = await D.nameDialog(`Rename track: ${this.track.name}`, 'Track name', this.track.name, M.aTrackNeedsAName);
        if (name) { this.snapshot('rename'); this.track.name = name; this.refreshTracks(); this.markChanged(); a.say(M.renamed(name), 'window'); }
        return;
      }
      case 'exportAudio': { if (recording) return say(M.stopRecordingBefore('exporting')); const X = await import('../export/export.js'); return X.exportAudio(this); }
      case 'effects': {
        if (!needTrack()) return;
        const W = await import('./effectwindows.js');
        await W.effectsWindow(this, this.track.id);
        this.endEffectPreview(true);
        return;
      }
      case 'automation': {
        if (!needTrack()) return;
        const W = await import('./automationwindows.js');
        await W.automationWindow(this, this.track.id);
        return;
      }
      case 'writeAutomation': return this._setWriteAutomation(!this.automationWrite);
      case 'chordTrack': {
        const W = await import('./chordwindows.js');
        await W.chordTrackWindow(this);
        return;
      }
      case 'customizeStrips': {
        const W = await import('./chordwindows.js');
        await W.chordStripsWindow(this);
        return;
      }
      case 'audioSettings': return this.app.audioSettings(false);
      case 'measureDelay': return this.app.audioSettings(true); // (the window opens on its Measure button)
      case 'eventList': {
        if (!needTrack()) return;
        // (a take adds notes under the open list)
        if (recording) throw new Refusal(`Stop recording before opening the ${this.track.kind === 'audio' ? 'list of recordings' : 'event list'}`);
        if (this.track.kind === 'audio') { await AT.recordingsWindow(this, this.track.id); this.refreshTracks(); this.refreshRegions(); return; }
        await T.eventList(this, this.track.id); return;
      }
      case 'quantize': {
        // the region the Regions list is on, the selected track, or all tracks
        if (!needTrack()) return;
        const words = await T.quantizeWindow(this);
        if (words) a.say(words, 'window'); // (after the window has closed)
        return;
      }
      case 'tempoChanges': await T.tempoChanges(this); return;
      case 'timeSignatures': await T.timeSignatureChanges(this); return;
      case 'keyChanges': await T.keyChanges(this); return;
      case 'sections': await T.sectionsWindow(this); return;
      // the Song menu's two items work on the section the playhead is in, as on Windows
      case 'addSection': await T.addSectionAfterThisOne(this); this._updateStatus(true); return;
      case 'sectionSettings': await T.sectionSettingsHere(this); this._updateStatus(true); return;
      case 'openRegion': case 'split': case 'join': case 'muteRegion': case 'renameRegion': case 'regionSettings':
      case 'nudgeLater': case 'nudgeEarlier': case 'regionStartEarlier': case 'regionStartLater': case 'regionEndEarlier': case 'regionEndLater':
      case 'nudgeStep': case 'nudgeStepBack':
        return this._regionCmd(id, say, recording);
      case 'mute': case 'solo': {
        if (!needTrack()) return;
        const t = this.track;
        this.snapshot(id);
        if (id === 'mute') { t.mute = !t.mute; say(t.mute ? M.muted : M.unmuted); } else { t.solo = !t.solo; say(t.solo ? M.soloOn : M.soloOff); }
        this._afterTrackChange(); return;
      }
      case 'volumeDown': case 'volumeUp': {
        if (!needTrack()) return;
        const t = this.track, delta = id === 'volumeUp' ? 5 : -5;
        // Write automation on and the song playing: the brackets step from the value heard and write a point instead
        if (this.writing()) { this.writeAutomation(t.id, [Au.VOLUME, null, null], Math.max(0, Math.min(100, this.heardSetting(t, 'volume') + delta)), true, say); return; }
        const volume = Math.max(0, Math.min(100, t.volume + delta));
        if (volume !== t.volume) { this.snapshot('change volume'); t.volume = volume; }
        say(M.volume(t.volume) + this.laneNote(t, 'volume')); this._afterTrackChange(); return;
      }
      case 'panLeft': case 'panRight': {
        if (!needTrack()) return;
        const t = this.track, delta = id === 'panRight' ? 10 : -10;
        if (this.writing()) { this.writeAutomation(t.id, [Au.PAN, null, null], Math.max(-100, Math.min(100, this.heardSetting(t, 'pan') + delta)), true, say); return; }
        const pan = Math.max(-100, Math.min(100, t.pan + delta));
        if (pan !== t.pan) { this.snapshot('change pan'); t.pan = pan; }
        say(`Pan ${S.panText(t.pan)}${this.laneNote(t, 'pan')}`); this._afterTrackChange(); return;
      }
      case 'moveTrackUp': case 'trackUp': case 'moveTrackDown': case 'trackDown': {
        if (!needTrack()) return;
        if (recording) return say(M.stopRecordingBefore('moving tracks'));
        const up = id === 'moveTrackUp' || id === 'trackUp';
        const i = this.selected, j = up ? i - 1 : i + 1;
        if (j < 0) return say(M.alreadyTop);
        if (j >= song.tracks.length) return say(M.alreadyBottom);
        this.snapshot('move track');
        [song.tracks[i], song.tracks[j]] = [song.tracks[j], song.tracks[i]];
        this.refreshTracks(j); this.markChanged();
        say(M.movedTo(j + 1)); return;
      }
      case 'deleteTrack': return this.deleteTracks(say, recording, false);
      case 'delete': return this.lastList === 'regions' ? this._regionCmd('delete', say, recording) : this.deleteTracks(say, recording, true);
      case 'selectMode': this._setSelectMode(!this.selectMode, true); return;
      case 'selectToggle': {
        if (this.lastList === 'regions') return this._regionCmd('selectToggle', say, recording);
        if (!needTrack()) return;
        if (!this.selectMode) this._setSelectMode(true, true);
        const t = this.track;
        if (this.marked.has(t.id)) { this.marked.delete(t.id); say(`${t.name} unselected`); } else { this.marked.add(t.id); say(`${t.name} selected`); }
        this._setTrackText(this.selected); return;
      }
      case 'selectAll': {
        if (this.lastList === 'regions') return this._regionCmd('selectAll', say, recording);
        if (!needTrack()) return;
        if (!this.selectMode) this._setSelectMode(true, true);
        song.tracks.forEach((t) => this.marked.add(t.id));
        song.tracks.forEach((t, i) => this._setTrackText(i));
        say(`${song.tracks.length} tracks selected`); return;
      }
      case 'cut': case 'copy': {
        if (this.lastList === 'regions') return this._regionCmd(id, say, recording);
        if (!needTrack()) return;
        if (recording && id === 'cut') return say(M.stopRecordingBefore('removing tracks'));
        const chosen = this._chosen();
        this.clipboard = { tracks: chosen.map((t) => structuredClone(t)) };
        if (id === 'copy') return say(`Copied ${chosen.length} track${chosen.length === 1 ? '' : 's'}`);
        this.snapshot('cut tracks');
        song.tracks = song.tracks.filter((t) => !chosen.includes(t));
        this.marked.clear();
        this.refreshTracks(Math.min(this.selected, song.tracks.length - 1)); this.markChanged();
        say(`Cut ${chosen.length} track${chosen.length === 1 ? '' : 's'}`); return;
      }
      case 'paste': case 'duplicate': {
        if (this.lastList === 'regions' || (id === 'paste' && this.clipboard && this.clipboard.kind)) return this._regionCmd(id, say, recording);
        if (recording) return say(M.stopRecordingBefore(id === 'paste' ? 'pasting' : 'duplicating tracks'));
        let source = id === 'paste' ? (this.clipboard && this.clipboard.tracks) : (this.track ? this._chosen().map((t) => structuredClone(t)) : null);
        if (id === 'paste' && (!source || !source.length)) return say('There are no copied tracks to paste');
        if (!source) return say(M.noTrackYet);
        if (song.tracks.length + source.length > S.LIMITS.tracks) return say(M.trackLimit);
        this.snapshot(id === 'paste' ? 'paste tracks' : 'duplicate tracks');
        const copies = source.map((t) => ({ ...structuredClone(t), id: song.next_track_id++, solo: false }));
        const at = this.selected + 1;
        song.tracks.splice(at, 0, ...copies);
        this.refreshTracks(at); this.markChanged();
        say(`${id === 'paste' ? 'Pasted' : 'Duplicated'} ${copies.length} track${copies.length === 1 ? '' : 's'}`); return;
      }
      case 'undo': case 'redo': {
        const from = id === 'undo' ? this.undoStack : this.redoStack, to = id === 'undo' ? this.redoStack : this.undoStack;
        this.lastMerge = null; // (the next change is a step of its own, never joined to one made before the undo)
        if (!from.length) return say(id === 'undo' ? 'Nothing to undo' : 'Nothing to redo');
        // (playing goes on through an undo, as on Windows; a take being recorded is finished first)
        if (tr.state === 'recording' || tr.state === 'count-in') await tr.stop({ speak: false });
        const entry = JSON.parse(from.pop());
        to.push(JSON.stringify({ song: this.song, selected: this.selected, label: entry.label }));
        const label = this._restore(JSON.stringify(entry));
        say(`${id === 'undo' ? 'Undo' : 'Redo'} ${label}`); return;
      }

      // Areas
      case 'nextArea': return this._jumpArea(1);
      case 'previousArea': return this._jumpArea(-1);
      case 'goTracks': return this._goArea(0);
      case 'goRegions': return this._goArea(1);
      case 'goKeyboard': return this._goArea(2);
      case 'goKeyboardControls': { if (this.kc.hidden) this._toggleKeyboardControls(true); return this._goArea(3); }
      case 'goStatus': return this._goArea(10);
      case 'speakKeyboard': { // the keyboard settings, plus the chord on every key when chord strips are on
        const kb = this.keyboard;
        say(kb.typing.mode === km.MODE_CHORDS && !kb.onKit ? `${kb.describe()} ${kb.describeChordStrips()}` : kb.describe());
        return;
      }

      // File
      case 'openProject': return this.app.openProjectFromWindow();
      case 'saveProject': return this.app.saveProject(false);
      case 'saveProjectAs': return this.app.saveProject(true);
      case 'exportMidi': return this.app.exportMidi();
      case 'shortcutsHelp': return this.app.helpItems(this)[0].run();
      case 'layoutsHelp': return this.app.helpItems(this)[1].run();
      default: console.warn('No command', id);
    }
  }

  // ---- Effects and automation (session.py, session_automation.py) ---------------------
  // (Pitch correction is worked out for whole recordings, away from the page: js/pitchstore.js looks at the song
  // after every change and asks for what is new.)
  effectsChanged() { this.markChanged(); this.refreshTracks(); }
  automationChanged() { this.markChanged(); this.refreshTracks(); }
  // The chord track changed: the rhythm players that follow it play the new chords (their performances are worked
  // out again when the playback plan is rebuilt), and the Status box names the chord at the playhead.
  chordsChanged() { this.markChanged(); this._updateStatus(true); }
  // Your own chord strips changed (or went back to the key's): the keyboard plays and shows the new chords.
  stripsChanged() { this.markChanged(); this.keyboard.update(); this._updateStatus(true); }
  // The playhead as a whole tick (while playing it lies between two ticks).
  positionTick() { return Math.max(0, pyRound(this.app.transport.playhead)); }
  // The settings being tried in an effect's settings window are heard at once, with no undo step yet.
  setEffectPreview(trackId, trial) {
    if (!this.effectPreview) this.effectPreview = new Map();
    this.effectPreview.set(trackId, trial);
    this.app.transport.effectsOverride = this.effectPreview;
    this.app.transport.refresh();
  }
  // Cancel in the settings window: back to the saved settings.
  endEffectPreview(refresh = true) {
    if (!this.effectPreview) return;
    this.effectPreview = null; this.app.transport.effectsOverride = null;
    if (refresh) this.app.transport.refresh();
  }
  // Where a window that adds something at the playhead starts: the playhead, or at the end of the
  // song the start of the last bar, where what is added is heard.
  addingTick() {
    const tick = this.app.transport.playhead;
    return tick >= S.songEndTick(this.song) ? Math.max(0, S.barStartTick(this.song, Math.max(1, S.totalBars(this.song)))) : tick;
  }
  _setWriteAutomation(on) {
    this.automationWrite = !!on; this.checks.writeAutomation.checked = !!on;
    this.app.announcer.say(on ? "Write automation on. While the song plays, changing a track's volume or pan, or an effect setting, writes it into that track's automation." : 'Write automation off', 'pressed');
    this._refreshTrackChecks(); this._updateStatus(true);
  }
  writing() { const state = this.app.transport.state; return !!this.automationWrite && (state === 'playing' || state === 'recording'); }
  // Called when playing or recording starts: a new play-through is a new undo step.
  newWritePass() { this.writePass = new Map(); this.lastMerge = null; }
  // A track's volume or pan as heard now: its automation lane's value at the playhead, or its own
  // setting (so the brackets step from what you hear).
  heardSetting(track, target) {
    const lane = (track.automation || []).find((l) => l.target === target && l.on !== false && l.points.length);
    return lane ? pyRound(Au.valueAt(lane.points, this.app.transport.playhead)) : track[target];
  }
  // Said after a volume or pan change that a lane overrides.
  laneNote(track, target) {
    return (track.automation || []).some((l) => l.target === target && l.on !== false && l.points.length) ? M.laneIsOn(target) : '';
  }
  // True if the song has played straight on from the last point written (no jump, no loop back to
  // the start): only then is what lies between replaced.
  _continuesPass(last, tick) {
    if (!last) return false;
    const [lastTick, lastTime] = last, song = this.song;
    const expected = S.secondsToTick(song, S.tickToSeconds(song, lastTick) + (performance.now() - lastTime) / 1000);
    return lastTick < tick && Math.abs(tick - expected) <= S.ticksPerBeat(S.positionAt(song, tick).sig);
  }
  // Write one value into a lane at the moment being heard (creating the lane if needed). The value
  // holds until the next point, exactly as it was heard while writing. Everything written in one
  // play-through is one undo step.
  writeAutomation(trackId, target, value, speak = true, say = null) {
    const track = this.song.tracks.find((t) => t.id === trackId);
    if (!track) return value;
    say = say || ((text) => this.app.announcer.say(text, 'pressed'));
    const tick = Math.round(this.app.transport.playhead);
    let lane = track.automation.find((l) => Au.sameTarget(Au.targetKey(l), target));
    if (lane && lane.points.length >= Au.MAX_POINTS) { say(`This lane already has ${Au.MAX_POINTS} points, the most it can hold`); return value; }
    const key = [trackId, ...target].join('|'), last = this.writePass.get(key), continuing = this._continuesPass(last, tick);
    if (this.lastMerge !== 'write automation') { this.snapshot('write automation'); this.lastMerge = 'write automation'; }
    if (!lane) { lane = Au.newLane(...target); track.automation.push(lane); }
    lane.on = true;
    value = Au.clampValue(track, lane, value);
    // (continuing: replace what was there since the last point written in this play-through)
    const kept = continuing ? lane.points.filter((p) => !(p[0] > last[0] && p[0] <= tick)) : lane.points.filter((p) => p[0] !== tick);
    lane.points = Au.sortPoints([...kept, [tick, value, false]]);
    this.writePass.set(key, [tick, performance.now()]);
    this.markChanged();
    setTimeout(() => { this.song.tracks.forEach((x, i) => this._setTrackText(i)); }, 50);
    if (speak) { const words = Au.spokenValue(track, lane, value); say(words[0].toUpperCase() + words.slice(1)); }
    return value;
  }

  _chosen() {
    if (this.selectMode && this.marked.size) return this.song.tracks.filter((t) => this.marked.has(t.id));
    return this.track ? [this.track] : [];
  }

  _afterTrackChange() {
    this.markChanged();
    this.app.transport.applyTrack(this.selected);
    // The item's text changes after the message has gone out (area 5).
    setTimeout(() => { this._setTrackText(this.selected); this._refreshTrackChecks(); this._updateStatus(true); }, 50);
  }

  _muteFromCheck() {
    const t = this.track;
    if (!t) { this.checks.mute.checked = false; return this.app.announcer.say(M.noTrackYet, 'pressed'); }
    const chosen = this._chosen();
    this.snapshot('mute');
    chosen.forEach((x) => { x.mute = this.checks.mute.checked; });
    this.markChanged(); this.app.transport.applyTracks();
    this.song.tracks.forEach((x, i) => this._setTrackText(i));
    if (chosen.length > 1) this.app.announcer.say(this.checks.mute.checked ? M.mutedTracks(chosen.length) : M.unmutedTracks(chosen.length), 'pressed');
  }
  _soloFromCheck() {
    const t = this.track;
    if (!t) { this.checks.solo.checked = false; return this.app.announcer.say(M.noTrackYet, 'pressed'); }
    const chosen = this._chosen();
    this.snapshot('solo');
    chosen.forEach((x) => { x.solo = this.checks.solo.checked; });
    this.markChanged(); this.app.transport.applyTracks();
    this.song.tracks.forEach((x, i) => this._setTrackText(i));
    if (chosen.length > 1) this.app.announcer.say(this.checks.solo.checked ? M.soloOnTracks(chosen.length) : M.soloOffTracks(chosen.length), 'pressed');
  }

  _setMetronome(on, fromKey) {
    this.app.settings.metronome = on; this.checks.metronome.checked = on; this.app.library.saveSettings();
    this.app.transport.settingsChanged();
    if (fromKey) this.app.announcer.say(on ? M.metronomeOn : M.metronomeOff, 'reply');
  }
  _setAllSections(on, fromKey) {
    this.app.settings.all_sections = on; this.checks.allSections.checked = on; this.app.library.saveSettings();
    this.app.transport.settingsChanged();
    if (fromKey) this.app.announcer.say(on ? M.allSectionsPlay : M.currentSectionLoops, 'reply');
    this._updateStatus(true);
  }
  _setSelectMode(on, fromKey) {
    this.selectMode = on; this.checks.select.checked = on;
    if (!on) { this.marked.clear(); this.markedRegions.clear(); }
    this.song.tracks.forEach((t, i) => this._setTrackText(i));
    this.refreshRegions();
    if (fromKey) this.app.announcer.say(on ? 'Selection mode on. Space marks a track' : 'Selection mode off', 'reply');
  }

  _preview(ins) {
    const e = this.app.engine;
    if (!e.running || !ins) return;
    e.preview(ins.bank, ins.program, ins.bank === 128 ? 38 : 60, 100, 0.6);
  }

  // ---- Moving the playhead (area 3) ------------------------------------------
  // The playhead goes where a move put it, and the move's words are said.
  _moved(moved, say) {
    if (moved.tick !== undefined) this.app.transport.setPlayhead(moved.tick);
    if (moved.words) say(moved.words);
  }
  // The engine stopped by itself: at the end of the song, or a take stopped where it had to (the place a song can
  // grow no further, or a song full of notes). What the take did is said in the same message.
  _atEnd(info = {}) {
    const pos = S.positionAt(this.song, this.app.transport.playhead);
    const parts = [info.reason === 'notes' ? M.stopped(pos.bar, S.formatNumber(pos.beat)) : M.endOfSongStopped(pos.bar, S.formatNumber(pos.beat))];
    if (info.recorded) this._takeWords(info.recording, parts);
    if (info.limited) parts.push(info.limited);
    this.app.announcer.say(joinSentences(parts), 'news');
    this._updateStatus(true);
  }

  // ---- Tracks: adding and deleting ---------------------------------------------
  async newTrack(say, recording) {
    if (recording) return say(M.stopRecordingBefore('adding a track'));
    if (this.song.tracks.length >= S.LIMITS.tracks) return say(M.trackLimit);
    const kind = await D.newTrackDialog();
    if (!kind) return;
    if (kind === 'instrument') {
      const ins = await D.chooseInstrumentDialog(this.track?.kind !== 'audio' ? this.track?.instrument : null, (i) => this._preview(i), this.app.engine.presets);
      if (!ins) return;
      return this.addTrack('instrument', ins, say, false);
    }
    if (kind === 'audio') return this.addTrack('audio', null, say, false);
    if (kind === 'player') return this.newPlayer(say, false, true);
    return this.importFile(say, false, true);
  }
  // Import file: a sound file onto an audio track (a new one from the New track list), or a MIDI file as new tracks.
  importFile(say, recording, newTrack) {
    if (recording) return say('Stop recording before importing');
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'audio/*,.wav,.mp3,.m4a,.mp4,.aac,.flac,.ogg,.oga,.opus,.aif,.aiff,.w64,.au,.mid,.midi,.rmi,.kar';
    input.addEventListener('change', () => { const file = input.files[0]; if (file) { this.app.log.keepOut(file.name); this.importChosenFile(file, newTrack); } });
    this.importInput = input;
    input.click();
  }
  // A file chosen in the Import window: a MIDI file (by its ending or, failing that, by how it starts) as new
  // tracks, any other file as sound. Like every command, it cannot fail without a word.
  async importChosenFile(file, newTrack = false) {
    try {
      const W = await import('./midiwindows.js');
      if (await W.isMidiFile(file)) await W.importMidiFile(this, file);
      else await AT.importAudioFile(this, file, newTrack);
    } catch (e) {
      if (e instanceof Refusal || e instanceof PlayerError) { await showMessage(e.message); return; }
      console.error('The import failed', e);
      this.app.wentWrong(e);
    }
  }
  // New rhythm player: its window, then the region (on a new track or the selected one).
  async newPlayer(say, recording, newTrack) {
    if (recording) return say('Stop recording before adding a rhythm player');
    const v = await PW.newPlayerDialog(this, { newTrack });
    if (!v) return;
    try {
      this.snapshot(this.app.players.addStepName(v.player));
      const at = this.song.tracks.length ? this.selected + 1 : 0;
      const [track, index, words] = this.app.players.addPlayerRegion(v.player, v.style, v.startTick, v.endTick, v.trackId, at);
      this.markChanged(); this.refreshTracks(this.song.tracks.indexOf(track)); this.refreshRegions(index);
      this.regions.focus();
      this.app.announcer.say(words, 'window');
    } catch (e) { this.dropSnapshot(); if (e instanceof PlayerError) return showMessage(e.message); throw e; }
  }
  addTrack(kind, instrument, say, recording) {
    if (recording) return say(M.stopRecordingBefore('adding a track'));
    if (this.song.tracks.length >= S.LIMITS.tracks) return say(M.trackLimit);
    this.snapshot(kind === 'audio' ? 'add audio track' : 'add track'); // (Windows' words for the undo step: Session.add_track, add_audio_track)
    const t = S.newTrack(this.song, kind, instrument);
    const at = this.song.tracks.length ? this.selected + 1 : 0;
    this.song.tracks.splice(at, 0, t);
    this.refreshTracks(at); this.markChanged();
    this.tracks.focus();
    const desc = this._trackText(at, false);
    this.app.announcer.say(kind === 'audio' ? M.addedAudio(desc) : M.added(desc), 'window');
  }
  async deleteTracks(say, recording, fromEditGroup) {
    if (!this.song.tracks.length) return say(M.noTrackYet);
    if (!this.track) return say(M.noTrackSelected);
    if (recording) return say(M.stopRecordingBefore('removing tracks'));
    const chosen = this._chosen();
    const q = chosen.length > 1 ? M.deleteTracksQuestion(chosen.length) : M.deleteTrackQuestion(chosen[0].name, S.trackHolds(chosen[0]));
    const opener = document.activeElement;
    if (await askYesNo(q) !== 'yes') return;
    this.snapshot('delete tracks');
    const i = this.selected;
    this.song.tracks = this.song.tracks.filter((t) => !chosen.includes(t));
    this.marked.clear();
    this.refreshTracks(Math.min(i, this.song.tracks.length - 1)); this.markChanged();
    this.app.announcer.say(chosen.length > 1 ? M.deletedTracks(chosen.length) : M.deleted(chosen[0].name), 'window');
    // Delete in the Tracks list stays in the list; the button returns to itself.
    if (opener && opener.closest('[role=listbox]')) this.tracks.focus();
  }

  // ---- Region commands (area 10) --------------------------------------------------
  // Every command is the Windows Session's own (js/regionedits.js), for regions on instrument tracks and
  // recordings on audio tracks alike, with the Windows words.

  // What the edit commands work on: the song, what each track plays, the copied regions and the missing files.
  editCtx() {
    const pw = this;
    return { get song() { return pw.song; }, players: pw.app.players, get clipboard() { return pw.clipboard; }, set clipboard(value) { pw.clipboard = value; },
      missing: (take) => !!(pw.app.audio.missing && pw.app.audio.missing.has(take[0])) };
  }
  // The regions a command works on: the ones marked with Space in selection mode, or the region you are on.
  _regionIndices() {
    const t = this.track; if (!t) return [];
    const items = RE.regionsOf(t);
    if (this.selectMode && this.markedRegions.size) return items.map((r, k) => (this.markedRegions.has(r) ? k : -1)).filter((k) => k >= 0);
    return this.anyRegionIndex >= 0 ? [this.anyRegionIndex] : [];
  }
  _chosenRegions() { const t = this.track; return t ? this._regionIndices().map((k) => RE.regionsOf(t)[k]) : []; }
  // One region command as one undo step. merge: presses of the same key in a row are one undo step.
  _regionEdit(label, run, merge = null) {
    const merged = merge !== null && this.lastMerge === merge;
    this.snapshot(label);
    try {
      const out = run(() => this.markChanged());
      if (merged && this.undoStack.length > 1) this.dropSnapshot();
      this.lastMerge = merge;
      return out;
    } catch (e) { this.rollBack(); throw e; }
  }
  async _regionCmd(id, say, recording) {
    const a = this.app.announcer, tr = this.app.transport, s = this.app.settings;
    const t = this.track;
    if (!t) return say(M.noTrackYet);
    const ctx = this.editCtx();
    const i = this.anyRegionIndex;
    const audio = t.kind === 'audio';
    const step = RE.NUDGE_STEPS.includes(s.nudge_step) ? s.nudge_step : RE.DEFAULT_NUDGE_STEP;
    // (a take adds notes and regions under an open window, which then changes the wrong one)
    const needRegion = () => {
      if (recording) throw new Refusal('Stop recording before opening or changing a region');
      if (i < 0) throw new Refusal('There is no region here. Choose one in the Regions list (Control+5) first.');
      return i;
    };
    const needRegions = (indices) => { if (!indices.length) throw new Refusal(RE.NO_REGION_HERE); if (recording) throw new Refusal(RE.STOP_RECORDING_REGIONS); return indices; };
    // after a command: the lists as they now are, on the region it left you on, and its words
    const show = (index, words, kind = 'reply') => { this.refreshTracks(); this.refreshRegions(index === null || index === undefined ? undefined : Math.max(0, index)); if (words) a.say(words, kind); };
    switch (id) {
      case 'openRegion': {
        needRegion();
        // a recording's settings (where it starts, its take and gain) are in Region settings, as Windows 0.9.15
        if (audio) return this._regionCmd('regionSettings', say, recording);
        const r = t.note_regions[i];
        if (r[Rg.R.PLAYER]) {
          // With several rhythm player regions selected, every change in the editor is made to all of them.
          const ps = this.app.players;
          const chosen = this.selectMode ? this._regionIndices().filter((k) => t.note_regions[k] && t.note_regions[k][Rg.R.PLAYER]) : [];
          const starts = new Set([...chosen.map((k) => t.note_regions[k][Rg.R.START]), r[Rg.R.START]]);
          // (a guitar player region while a guitar pack is missing can be read but not changed)
          if (ps.silent(r)) { await PW.silentPlayerWindow(this, t.id, i); return; }
          if (starts.size > 1) { ps.playerGroup = { trackId: t.id, starts }; a.say(`Editing ${starts.size} rhythm player regions together`, 'window'); } // (after the window's own title and first control)
          try { await PW.playerEditor(this, t.id, i, starts.size); } finally { ps.playerGroup = null; }
          this.refreshTracks(); return;
        }
        // a region's notes: the event list of the bars it holds
        await T.eventList(this, t.id, [r[Rg.R.START], r[Rg.R.END]], RE.regionName(t, i)); return;
      }
      case 'muteRegion': {
        const indices = needRegions(this._regionIndices());
        const words = this._regionEdit('mute regions', (finish) => RE.toggleRegionsMute(ctx, t, indices, finish));
        show(i, words); return;
      }
      case 'split': {
        needRegion();
        const [second, words] = this._regionEdit('split region', (finish) => RE.splitRegion(ctx, t, i, tr.playhead, finish));
        this.markedRegions.clear();
        show(second, words); return;
      }
      case 'join': {
        const indices = needRegions(this._regionIndices());
        const [joined, words] = this._regionEdit('join regions', (finish) => RE.joinRegions(ctx, t, indices, finish));
        this.markedRegions.clear();
        show(joined, words); return;
      }
      case 'renameRegion': {
        needRegion();
        if (audio) throw new Refusal('Recordings are named by where they start. You can rename regions on instrument tracks.');
        const name = await D.nameDialog('Rename region', 'Region name (empty uses the track\'s name)', t.note_regions[i][Rg.R.NAME], '');
        if (name === null) return;
        const words = this._regionEdit('rename region', (finish) => RE.renameRegion(ctx, t, i, name, finish));
        show(i, words, 'window'); return;
      }
      case 'regionSettings': {
        // Alt+Enter in the Regions list, the Region settings button, and Enter on a recording: a region's settings in
        // one window (Windows 0.9.15, region_settings). The changes are made when OK is pressed, while the window is
        // still open: a change the song refuses keeps the window open with everything typed still in it, and the
        // changes that work are said then ("Renamed, muted, trimmed"), before the window closes and the Regions list
        // reads the region's new line.
        needRegion();
        const trackId = t.id;
        const track = () => this.song.tracks.find((x) => x.id === trackId) || null;
        let trimmedWords = ''; // where a loop the trim made stop somewhere else now plays to
        const apply = ({ index, start, end, loops, changes: more }) => {
          if (start !== null && more.move !== null) throw new Refusal('Move the whole region or trim it, not both at once: do one, press OK, then open Region settings again for the other.');
          const tk = track();
          const startOf = (r) => (audio ? r[S.A.TICK] : r[Rg.R.START]);
          const words = [], extra = [];
          let at = index;
          // several changes are one undo step, "region settings"; a single one keeps its own name ("trim region").
          // Inside the group each change is finished as Windows finishes an edit inside edit_group, and the group's
          // own edit (markChanged) finishes and checks the whole at the end.
          const planned = [more.name !== null, more.mute !== null, !!more.transpose, more.take !== null || more.gainDb !== null, start !== null, more.move !== null].filter(Boolean).length;
          const group = planned > 1;
          const step = (label, run) => (group ? run((song) => finishEdit(song)) : this._regionEdit(label, run));
          if (group) this.snapshot('region settings');
          try {
            if (more.name !== null) { step('rename region', (finish) => RE.renameRegion(ctx, tk, at, more.name, finish)); words.push('renamed'); }
            if (more.mute !== null) { step('mute regions', (finish) => RE.toggleRegionsMute(ctx, tk, [at], finish)); words.push(more.mute ? 'muted' : 'unmuted'); }
            if (more.transpose) {
              const semitones = more.transpose;
              const [first, last] = RE.regionSpan(new S.Timing(this.song), tk, at);
              const chosen = tk.notes.map((n, k) => (first <= n[0] && n[0] < last ? k : -1)).filter((k) => k >= 0);
              if (chosen.some((k) => !(tk.notes[k][2] + semitones >= 0 && tk.notes[k][2] + semitones <= 127))) throw new Refusal(`Transposing by ${semitones} semitones would take some notes outside the playable range`);
              if (chosen.length) {
                step('transpose', (finish) => NE.transposeNotes(ctx, tk, chosen, semitones, finish));
                words.push(`transposed ${semitones > 0 ? 'up' : 'down'} ${Math.abs(semitones)} semitone${Math.abs(semitones) === 1 ? '' : 's'}`);
              }
            }
            if (more.take !== null || more.gainDb !== null) {
              const [placed, , held] = step('recording settings', (finish) => RE.updateRecording(ctx, tk, at, { take: more.take, gainDb: more.gainDb }, finish, ctx.missing));
              at = placed;
              if (more.take !== null) words.push(`take ${more.take + 1}`);
              if (more.gainDb !== null) words.push(`gain ${more.gainDb} dB`);
              if (held) extra.push(held); // (the song's new length, where a loop now plays to)
            }
            if (start !== null) {
              const out = step(audio ? 'trim recording' : 'trim region', (finish) => RE.trimRegion(ctx, tk, at, start, end, finish));
              at = out.index; trimmedWords = out.loopWords;
              words.push('trimmed');
            } else if (more.move !== null) {
              // every region chosen in selection mode moves together, as the Move region button did: this region to
              // the bar and beat typed, the others by as much
              const items = RE.regionsOf(tk);
              const here = startOf(items[at]);
              const to = RE.barBeatTick(this.song, more.move[0], more.move[1]);
              const indices = this.selectMode && this.markedRegions.size ? items.map((r, k) => (this.markedRegions.has(r) ? k : -1)).filter((k) => k >= 0) : [at];
              if (audio && indices.length === 1) {
                const [placed, , held] = step('recording settings', (finish) => RE.updateRecording(ctx, tk, indices[0], { tick: to }, finish, ctx.missing));
                at = placed;
                words.push('moved');
                if (held) extra.push(held);
              } else {
                const first = Math.min(...indices.map((k) => startOf(items[k])));
                if (first + (to - here) < 0) throw new Refusal('The regions chosen would start before the beginning of the song');
                const pos = S.positionAt(this.song, first + (to - here));
                const [, moved] = step('move regions', (finish) => RE.moveRegions(ctx, tk, indices, pos.bar, pos.beat, finish));
                const placed = RE.regionsOf(tk); // this region: the one that starts where it was typed
                at = placed.reduce((best, r, k) => (Math.abs(startOf(r) - to) < Math.abs(startOf(placed[best]) - to) ? k : best), 0);
                this.markedRegions.clear();
                words.push(moved[0].toLowerCase() + moved.slice(1)); // ("Moved 1 region to Bar 3, beat 1", its length and loops)
              }
            }
            if (group) this.markChanged();
          } catch (e) { if (group) this.rollBack(); throw e; }
          let said = words.join(', ');
          if (said && extra.length) said += `. ${extra.filter((w) => w).map((w) => w.replace(/\.+$/, '')).join('. ')}`;
          return { index: at, loops, words: said ? said[0].toUpperCase() + said.slice(1) : null };
        };
        // Quantize the notes... in the window: Quantize for this region, as Control+Q on it (its own undo step)
        const quantize = async (where) => { this.refreshRegions(where); await this.cmd('quantize', 'pressed'); };
        const made = await T.regionSettings(this, trackId, i, apply, audio ? null : quantize);
        if (!made) return;
        // said after the list has read the region, in one go: where a loop the trim made stop somewhere else now
        // plays to, then a new loop count's words
        const tk = track();
        const saidNow = trimmedWords ? [trimmedWords] : [];
        const loopsNow = RE.regionsOf(tk)[made.index][audio ? S.A.LOOPS : Rg.R.LOOPS];
        if (made.loops !== loopsNow) {
          saidNow.push(this._regionEdit('loop region', (finish) => RE.setRegionLoops(ctx, tk, made.index, made.loops, finish)));
          // one sentence names each loop once, where it finally plays to, and the new length once
          if (trimmedWords) { const again = RE.loopWordsAgain(ctx); saidNow.splice(0, 1, ...(again ? [again] : [])); }
        }
        show(made.index, saidNow.join('. '), 'window'); return;
      }
      case 'nudgeLater': case 'nudgeEarlier': case 'regionStartEarlier': case 'regionStartLater': case 'regionEndEarlier': case 'regionEndLater': {
        // A nudge key that cannot do anything (something in the way, the start of the song) says why and lets you
        // press the next key at once: a message window to close after every key would be too much.
        try {
          needRegion();
          const direction = id.endsWith('Later') ? 1 : -1;
          if (id.startsWith('nudge')) {
            const indices = this._regionIndices();
            const [first, words] = this._regionEdit(indices.length > 1 ? 'nudge regions' : 'nudge region', (finish) => RE.nudgeRegions(ctx, t, indices, direction, step, finish), `${t.id}|move`);
            show(first, words); return;
          }
          const edge = id.includes('Start') ? 'start' : 'end';
          const [index, words] = this._regionEdit(audio ? 'trim recording' : 'trim region', (finish) => RE.nudgeRegionEdge(ctx, t, i, edge, direction, step, finish), `${t.id}|${edge}`);
          show(index, words); return;
        } catch (e) { if (!(e instanceof Refusal)) throw e; return say(e.message); }
      }
      case 'nudgeStep': case 'nudgeStepBack': {
        const next = RE.NUDGE_STEPS[(RE.NUDGE_STEPS.indexOf(step) + (id === 'nudgeStep' ? 1 : -1) + RE.NUDGE_STEPS.length) % RE.NUDGE_STEPS.length];
        s.nudge_step = next; this.app.library.saveSettings();
        return say(`Nudge step: ${RE.NUDGE_NAMES[next]}`);
      }
      case 'selectToggle': {
        if (i < 0) return say('There is no region here. Choose one in the Regions list (Control+5) first.');
        const r = RE.regionsOf(t)[i];
        if (!this.selectMode) this._setSelectMode(true, true);
        if (this.markedRegions.has(r)) this.markedRegions.delete(r); else this.markedRegions.add(r);
        this._setRegionText(i);
        return say(`${this.markedRegions.size} region${this.markedRegions.size === 1 ? '' : 's'} selected`);
      }
      case 'selectAll': {
        const items = RE.regionsOf(t);
        if (!items.length) return say('There is no region here. Choose one in the Regions list (Control+5) first.');
        if (!this.selectMode) this._setSelectMode(true, true);
        items.forEach((x) => this.markedRegions.add(x));
        items.forEach((x, k) => this._setRegionText(k));
        return say(`${this.markedRegions.size} region${this.markedRegions.size === 1 ? '' : 's'} selected`);
      }
      case 'copy': {
        const indices = needRegions(this._regionIndices());
        return say(RE.copyRegions(ctx, t, indices));
      }
      case 'cut': {
        const indices = needRegions(this._regionIndices());
        const words = this._regionEdit('cut regions', (finish) => RE.cutRegions(ctx, t, indices, finish));
        this.markedRegions.clear();
        show(Math.min(i, RE.regionsOf(t).length - 1), words); return;
      }
      case 'paste': {
        if (recording) { RE.checkPaste(ctx, t); throw new Refusal('Stop recording before pasting'); }
        const [first, words] = this._regionEdit('paste regions', (finish) => RE.pasteRegions(ctx, t, tr.playhead, finish));
        this.markedRegions.clear();
        show(first, words); this.regions.focus(); return;
      }
      case 'duplicate': {
        const indices = needRegions(this._regionIndices());
        const [first, words] = this._regionEdit('duplicate regions', (finish) => RE.duplicateRegions(ctx, t, indices, finish));
        this.markedRegions.clear();
        show(first, words); return;
      }
      case 'delete': {
        // Ask before deleting regions, every time: one region by its name, several by how many. Nothing to delete,
        // or recording, says why instead of asking.
        const indices = needRegions(this._regionIndices());
        const question = indices.length === 1 ? `Delete region ${indices[0] + 1}, ${RE.regionName(t, indices[0])}? You can undo this with Control+Z.` : `Delete ${indices.length} regions? You can undo this with Control+Z.`;
        if (await askYesNo(question) !== 'yes') { this.regions.focus(); return; }
        const words = this._regionEdit('delete regions', (finish) => RE.deleteRegions(ctx, t, indices, finish));
        this.markedRegions.clear();
        show(Math.min(i, RE.regionsOf(t).length - 1), words, 'window');
        this.regions.focus(); return;
      }
      default: return say(M.notYet('That'));
    }
  }

  // ---- The F6 ring (area 2) ----------------------------------------------------
  _areas() {
    const groups = [...this.el.querySelectorAll('.group')];
    const song = this.song, t = this.track;
    const usable = (g) => [...g.querySelectorAll('button, input[type=checkbox]')].filter((c) => !c.hidden && c.getAttribute('aria-disabled') !== 'true');
    const groupArea = (g) => {
      const cs = usable(g), buttons = cs.filter((c) => c.tagName === 'BUTTON').length, checks = cs.length - buttons;
      return { focus: cs[0], words: M.areaGroup(g.querySelector('h3').textContent, buttons, checks), skip: !cs.length };
    };
    const regionsCount = t ? (t.kind === 'audio' ? t.regions.length : t.note_regions.length) : 0;
    return [
      { focus: this.tracks.el, words: M.areaTracks(song.tracks.length), list: this.tracks },
      { focus: this.regions.el, words: t ? M.areaRegions(t.name, regionsCount, t.kind === 'audio' ? 'recording' : 'region') : '', skip: !t || !regionsCount, list: this.regions },
      { focus: this.keyboard.el, words: M.areaKeyboard },
      { focus: this.kc.hidden ? this.kcToggle : document.getElementById('kc-layout'), words: this.kc.hidden ? M.areaKeyboardControlsHidden : M.areaKeyboardControlsShown(8) },
      ...groups.map(groupArea),
      { focus: this.statusBox, words: M.areaStatus },
    ];
  }
  _currentArea(areas) {
    const f = document.activeElement;
    if (!f) return -1;
    if (this.tracks.el.contains(f) || this.trackRow.el.contains(f)) return 0; // (the track row belongs to Tracks)
    if (this.regions.el.contains(f)) return 1;
    if (this.keyboard.el === f) return 2;
    if (this.kc.contains(f) || f === this.kcToggle) return 3;
    const groups = [...this.el.querySelectorAll('.group')];
    const gi = groups.findIndex((g) => g.contains(f));
    if (gi >= 0) return 4 + gi;
    if (f === this.statusBox) return 10;
    return -1;
  }
  _jumpArea(dir) {
    const areas = this._areas();
    let i = this._currentArea(areas);
    for (let k = 0; k < areas.length; k++) {
      i = (i + dir + areas.length) % areas.length;
      if (!areas[i].skip) break;
    }
    this._goArea(i, areas);
  }
  _goArea(i, areas = this._areas()) {
    const a = areas[i];
    if (!a || !a.focus) return;
    if (a.list) a.list.focus(); else a.focus.focus();
    const recording = this.app.transport.state === 'recording';
    this.app.announcer.dropWaiting();
    if (!recording && a.words) this.app.announcer.say(a.words, 'pressed');
  }

  // ---- Keyboard controls ---------------------------------------------------------
  _buildKeyboardControls() {
    const $ = (id) => document.getElementById(id);
    const kb = this.keyboard;
    const fill = (el, texts) => { el.replaceChildren(); texts.forEach((text, i) => { const op = document.createElement('option'); op.value = String(i); op.textContent = text; el.appendChild(op); }); };
    fill($('kc-scale'), KEYBOARD_SCALE_CHOICES);
    fill($('kc-velocity'), km.VELOCITY_STEPS.map(String));
    fill($('kc-arp-pattern'), Arp.PATTERNS);
    fill($('kc-arp-speed'), Arp.RATE_NAMES);
    fill($('kc-arp-range'), Arp.OCTAVE_CHOICES);
    // the screen reader reads a new choice itself, so nothing is said here
    const guard = (run) => (e) => { try { run(Number(e.target.value), e.target); } catch (err) { showMessage(err.message); } };
    $('kc-layout').addEventListener('change', guard((i) => { if (!kb.onKit) kb.setLayout(km.MODES[i], false); }));
    $('kc-scale').addEventListener('change', guard((i) => kb.setScale(i === 0 ? '' : SCALE_NAMES[i - 1])));
    $('kc-octave').addEventListener('change', guard((i) => kb.setOctave(km.OCTAVES[i])));
    $('kc-velocity').addEventListener('change', guard((i) => kb.setVelocity(km.VELOCITY_STEPS[i])));
    $('kc-arp').addEventListener('change', (e) => kb.setArpeggiator({ on: e.target.checked }));
    $('kc-arp-pattern').addEventListener('change', guard((i) => kb.setArpeggiator({ pattern: Arp.PATTERNS[i] })));
    $('kc-arp-speed').addEventListener('change', guard((i) => kb.setArpeggiator({ rate: Arp.RATE_NAMES[i] })));
    $('kc-arp-range').addEventListener('change', guard((i) => kb.setArpeggiator({ octaves: i + 1 })));
    $('kc-strips').addEventListener('click', () => this.cmd('customizeStrips', 'pressed'));
    $('kc-strips').setAttribute('aria-keyshortcuts', ariaKey('customizeStrips') || '');
    this.kc.hidden = !this.app.settings.keyboard_controls_shown;
    this.kcToggle.textContent = this.kc.hidden ? 'Show keyboard controls' : 'Hide keyboard controls';
  }
  // {setting: the place of its current choice} (null for the layout on a drum kit, which has only drums).
  keyboardSettingIndexes() {
    const kb = this.keyboard, t = kb.typing, steps = km.VELOCITY_STEPS;
    let nearest = 0;
    steps.forEach((v, i) => { if (Math.abs(v - t.velocity) < Math.abs(steps[nearest] - t.velocity)) nearest = i; });
    return {
      layout: kb.onKit ? null : Math.max(0, km.MODES.indexOf(t.mode)),
      scale: SCALE_NAMES.includes(t.scale) ? SCALE_NAMES.indexOf(t.scale) + 1 : 0,
      octave: Math.max(0, km.OCTAVES.indexOf(t.octave)),
      velocity: nearest,
      arp_pattern: Math.max(0, Arp.PATTERNS.indexOf(kb.arp.pattern)),
      arp_rate: Math.max(0, Arp.RATE_NAMES.indexOf(kb.arp.rate)),
      arp_octaves: kb.arp.octaves - 1,
    };
  }
  // Keep the keyboard controls in step with the keys (Z, X, C, V, B) and the selected track.
  _syncKeyboardControls() {
    if (!this.song) return;
    const $ = (id) => document.getElementById(id);
    const kb = this.keyboard;
    // filled again only when the words change, so the screen reader is not given the same words again
    const refill = (el, texts) => {
      const have = [...el.options].map((o) => o.textContent);
      if (have.length === texts.length && have.every((text, i) => text === texts[i])) return;
      el.replaceChildren();
      texts.forEach((text, i) => { const op = document.createElement('option'); op.value = String(i); op.textContent = text; el.appendChild(op); });
    };
    refill($('kc-layout'), kb.onKit ? ['Drums (this track is a drum kit)'] : km.MODES.map((m) => km.MODE_NAMES[m]));
    refill($('kc-octave'), kb.octaveChoices()); // what the octave means in this layout
    const found = this.keyboardSettingIndexes();
    for (const [id, key] of [['kc-layout', 'layout'], ['kc-scale', 'scale'], ['kc-octave', 'octave'], ['kc-velocity', 'velocity'], ['kc-arp-pattern', 'arp_pattern'], ['kc-arp-speed', 'arp_rate'], ['kc-arp-range', 'arp_octaves']]) {
      const value = String(found[key] ?? 0);
      if ($(id).value !== value) $(id).value = value;
    }
    if ($('kc-arp').checked !== kb.arp.on) $('kc-arp').checked = kb.arp.on;
  }
  // A choice of one of the Keyboard menu's submenus: the same as choosing it in the keyboard controls, and it is
  // said (a menu closes without reading the new value).
  chooseKeyboardSetting(key, index) {
    const kb = this.keyboard;
    try {
      if (key === 'layout') kb.setLayout(km.MODES[index], true, 'pressed'); // on a drum kit it says the drum layout stays
      else if (key === 'scale') kb.setScale(index === 0 ? '' : SCALE_NAMES[index - 1], true);
      else if (key === 'octave') kb.setOctave(km.OCTAVES[index], true);
      else if (key === 'velocity') kb.setVelocity(km.VELOCITY_STEPS[index], true);
      else { // the arpeggiator: says the new setting, and when it is off, how to turn it on
        const [what, value, words] = { arp_pattern: ['pattern', Arp.PATTERNS[index], 'pattern'], arp_rate: ['rate', Arp.RATE_NAMES[index], 'speed'], arp_octaves: ['octaves', index + 1, 'octave range'] }[key];
        kb.setArpeggiator({ [what]: value });
        const name = key === 'arp_octaves' ? Arp.OCTAVE_CHOICES[index] : value;
        this.app.announcer.say(`Arpeggiator ${words}: ${name}${kb.arp.on ? '' : `. ${M.arpeggiatorIsOff}`}`, 'pressed');
      }
    } catch (e) { showMessage(e.message); }
  }
  _toggleKeyboardControls(show) {
    const hidden = show === undefined ? !this.kc.hidden : !show;
    this.kc.hidden = hidden;
    this.kcToggle.textContent = hidden ? 'Show keyboard controls' : 'Hide keyboard controls';
    this.app.settings.keyboard_controls_shown = !hidden; this.app.library.saveSettings();
    if (show === undefined) this.app.announcer.say(hidden ? M.keyboardControlsHidden : M.keyboardControlsShown, 'pressed');
  }

  // ---- Menus (area 2) ------------------------------------------------------------
  _buildMenus() {
    const app = this.app;
    const item = (label, id, run) => ({ label: keyLabel(id) ? `${label}, ${keyLabel(id)}` : label, cmd: id, run: run || (() => this.cmd(id, 'pressed')) });
    // (the names are the Windows ones, with "..." where an item opens a window; Open recent is a submenu, as there)
    new MenuButton(document.getElementById('menu-file'), () => [
      { label: 'New project...', run: () => app.newProjectFromWindow() },
      item('Open project...', 'openProject'),
      { label: 'Open recent', items: () => app.recentItems() },
      item('Save project', 'saveProject'),
      item('Save project as...', 'saveProjectAs'),
      { label: 'Save a copy to a file...', run: () => app.saveCopy() },
      { label: 'Open a project file from this computer...', run: () => app.openFileFromComputer() },
      { label: 'Close project', run: () => app.closeProject() },
      item(app.canM4a ? 'Export audio (WAV or M4A)...' : 'Export audio (WAV)...', 'exportAudio'),
      item('Export MIDI file...', 'exportMidi'),
      { label: 'Song title...', run: () => app.songTitle() },
    ]);
    new MenuButton(document.getElementById('menu-region'), () => [
      { label: 'Nudge region later (Alt+Right in the Regions list)', run: () => this.cmd('nudgeLater') },
      { label: 'Nudge region earlier (Alt+Left in the Regions list)', run: () => this.cmd('nudgeEarlier') },
      { label: 'Region start earlier (left bracket in the Regions list)', run: () => this.cmd('regionStartEarlier') },
      { label: 'Region start later (right bracket in the Regions list)', run: () => this.cmd('regionStartLater') },
      { label: 'Region end earlier, shorter (Shift+left bracket in the Regions list)', run: () => this.cmd('regionEndEarlier') },
      { label: 'Region end later, longer (Shift+right bracket in the Regions list)', run: () => this.cmd('regionEndLater') },
      { label: 'Nudge step', items: () => {
        const now = RE.NUDGE_STEPS.includes(app.settings.nudge_step) ? app.settings.nudge_step : RE.DEFAULT_NUDGE_STEP;
        return Rg.NUDGE_STEPS.map(([id, label]) => ({ label, checked: now === id, run: () => { app.settings.nudge_step = id; app.library.saveSettings(); app.announcer.say(`Nudge step: ${label.toLowerCase()}`, 'pressed'); } }));
      } },
    ]);
    new MenuButton(document.getElementById('menu-track'), () => [item('Rename track or region...', 'rename')]);
    new MenuButton(document.getElementById('menu-transport'), () => [
      // (Windows writes these keys in brackets, since they are keys of the window and not of the menu)
      { label: 'Previous beat (Shift+comma)', run: () => this.cmd('previousBeat', 'pressed') },
      { label: 'Next beat (Shift+period)', run: () => this.cmd('nextBeat', 'pressed') },
      item('Count-in: off, 1 bar or 2 bars', 'countIn'),
      item('Speak position and song details', 'speakPosition'),
      { label: 'Stop all sound (Escape)', run: () => this.cmd('stopAllSound', 'pressed') },
    ]);
    new MenuButton(document.getElementById('menu-song'), () => [
      { label: 'Add a section after this one', run: () => this.cmd('addSection') },
      { label: 'Section settings...', run: () => this.cmd('sectionSettings') },
    ]);
    new MenuButton(document.getElementById('menu-keyboard'), () => {
      const kb = this.keyboard, found = this.keyboardSettingIndexes();
      const choices = (key, names) => names.map((name, index) => ({ label: name, checked: found[key] === index, run: () => this.chooseKeyboardSetting(key, index) }));
      return [
        item('Go to the musical keyboard', 'goKeyboard'), item('Go to the keyboard controls', 'goKeyboardControls'),
        item('Go to the tracks', 'goTracks'), item('Go to the regions', 'goRegions'), item('Go to the status', 'goStatus'),
        { label: 'Go to the next area: tracks, regions, keyboard, button groups, status (F6)', run: () => this.cmd('nextArea') },
        { label: 'Go to the previous area (Shift+F6)', run: () => this.cmd('previousArea') },
        { label: 'Switch layout: piano, scale or chord strips (B)', run: () => kb.toggleLayout('pressed') },
        { label: 'Arpeggiator on or off', run: () => kb.toggleArpeggiator('pressed') },
        { label: 'Octave down (Z)', run: () => kb.octaveStep(false, 'pressed') },
        { label: 'Octave up (X)', run: () => kb.octaveStep(true, 'pressed') },
        { label: 'Velocity down (C)', run: () => kb.velocityStep(false, 'pressed') },
        { label: 'Velocity up (V)', run: () => kb.velocityStep(true, 'pressed') },
        item('Speak keyboard settings and chords', 'speakKeyboard'),
        item('Customize chord strips...', 'customizeStrips'),
        { label: 'Layout', items: choices('layout', km.MODES.map((m) => km.MODE_NAMES[m])) },
        { label: 'Scale (for the Scale and Chord strips layouts)', items: choices('scale', KEYBOARD_SCALE_CHOICES) },
        { label: 'Octave', items: choices('octave', kb.octaveChoices()) },
        { label: 'Velocity', items: choices('velocity', km.VELOCITY_STEPS.map((v) => `Velocity ${v}`)) },
        { label: 'Arpeggiator pattern', items: choices('arp_pattern', Arp.PATTERNS) },
        { label: 'Arpeggiator speed', items: choices('arp_rate', Arp.RATE_NAMES) },
        { label: 'Arpeggiator octave range', items: choices('arp_octaves', Arp.OCTAVE_CHOICES) },
      ];
    });
    new MenuButton(document.getElementById('menu-options'), () => [
      item('Audio settings...', 'audioSettings'), item('Measure the recording delay...', 'measureDelay'),
      { label: 'Preferences...', run: () => app.preferences() },
      { label: 'Download the instrument sounds...', run: () => app.downloadInstruments(true) },
    ]);
    new MenuButton(document.getElementById('menu-help'), () => app.helpItems(this));
  }

  // ---- Status (areas 2 and 5) ------------------------------------------------------
  // Stopped, Playing or Recording: the count-in before a take is recording too, as on Windows (session.py,
  // describe_status). The summary line alone names the count-in (ui/main_window.py, on_timer).
  _stateWord(nameCountIn = false) { const s = this.app.transport.state; return s === 'count-in' ? (nameCountIn ? 'Count-in' : 'Recording') : s.charAt(0).toUpperCase() + s.slice(1); }
  // 'Stopped. Bar 5, beat 1. Verse, 2 of 4. 120 BPM, 4 4 time, C major.'
  _stateLine() {
    const song = this.song, tr = this.app.transport;
    const pos = S.positionAt(song, pyRound(tr.playhead));
    const sec = S.sectionAt(song, pos.bar);
    const sig = pos.sig, key = S.keyAt(song, pos.bar);
    return `${this._stateWord()}. ${S.describePosition(song, tr.playhead)}. ${sec.name}, ${sec.index + 1} of ${song.sections.length}. ${S.formatNumber(S.tempoAt(song, tr.playhead))} BPM, ${sig.num} ${sig.den} time, ${S.keyName(key)}.`;
  }
  _updateHeader() {
    const s = this.app.transport.state;
    this.headerState.className = s === 'recording' || s === 'count-in' ? 'recording' : s;
    this.headerWords.textContent = this._stateWord();
    document.getElementById('resume-sound').hidden = this.app.engine.running !== false;
  }
  _updateStatus(force) {
    const song = this.song; if (!song) return;
    const tr = this.app.transport, s = this.app.settings;
    const pos = S.positionAt(song, pyRound(tr.playhead));
    const tempo = S.formatNumber(S.tempoAt(song, tr.playhead));
    // (the Windows status bar: 'Playing | Bar 5, beat 1 | 120 BPM | 4/4 | C major')
    const summary = `${this._stateWord(true)} | ${S.describePosition(song, tr.playhead)} | ${tempo} BPM | ${pos.sig.num}/${pos.sig.den} | ${S.keyName(S.keyAt(song, pos.bar))}`;
    if (this.summary.textContent !== summary) this.summary.textContent = summary;
    this.headerWords.textContent = `${this._stateWord()}, bar ${pos.bar}, beat ${S.formatNumber(pos.beat)}, ${tempo} BPM`;
    const t = this.track;
    // the keyboard follows the selected track (a drum kit has its own layout) and the key at the playhead
    const kbNow = `${this.keyboard.describe()}|${t && t.kind !== 'audio' && t.instrument ? `${t.instrument.bank}.${t.instrument.program}` : ''}|${JSON.stringify(song.strips || null)}`;
    if (kbNow !== this._kbNow) { this._kbNow = kbNow; this.keyboard.update(); this._syncKeyboardControls(); }
    const lines = [
      // (the Windows lines: ui/main_window.py, status_lines)
      this._stateLine(),
      `Section ${S.sectionAt(song, pos.bar).index + 1} of ${song.sections.length}: ${describeSection(song, S.sectionAt(song, pos.bar).index)}. ${s.all_sections ? 'All sections play' : 'The current section loops'}.`,
      `Selected track: ${t ? this._trackText(this.selected, false) : 'none'}`,
      `Chord: ${describeChordAt(song, this.positionTick())}`,
      this.selectMode ? `Selection on: ${RE.countWords(this.marked.size, 'track')} and ${RE.countWords(this.markedRegions.size, 'region')} selected.` : 'Selection off (Shift+F8 turns it on).',
      `Musical keyboard: ${this.keyboard.describe()}`,
      `Write automation ${this.automationWrite ? 'on: changes while playing are written' : 'off'}.`,
      `Metronome ${s.metronome ? 'on' : 'off'}. ${M.countIn(s.count_in)}.`,
      this.app.audioLine(),
      this.app.microphoneLine(),
      this.app.announcer.howText(),
      // (only in a project that keeps something silent while a guitar pack is missing: the web edition's own line)
      ...(this.app.players.silentWords(song) ? [this.app.players.silentWords(song)] : []),
    ].join('\n');
    if (lines !== this.statusBox.value) {
      const { selectionStart, selectionEnd } = this.statusBox;
      this.statusBox.value = lines;
      try { this.statusBox.setSelectionRange(Math.min(selectionStart, lines.length), Math.min(selectionEnd, lines.length)); } catch (e) { /* ignore */ }
    }
  }
}
