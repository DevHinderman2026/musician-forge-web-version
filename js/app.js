// Musician Forge Web Edition: the page that holds the three screens and
// ties the library, the announcer, the engine and the windows together.

import { M } from './messages.js';
import { Announcer } from './announcer.js';
import { Library, sizeText } from './library.js';
import { Engine } from './engine/engine.js';
import { Transport } from './engine/transport.js';
import { PlayerSession } from './players/session.js';
import { AudioStore } from './audiostore.js';
import { HitFinder } from './hitfinder.js';
import { PitchStore } from './pitchstore.js';
import { PACKS } from './packs.js';
import * as AT from './ui/audiotracks.js';
import { StartScreen } from './ui/start.js';
import { ProjectWindow } from './ui/project.js';
import * as D from './ui/dialogs.js';
import { askYesNo, showMessage } from './ui/widgets.js';
import * as S from './song.js';
import { normalize } from './regions.js';
import * as H from './help.js';
import { songToMidiBytes, portsUsed } from './midi.js';
import { writeZip, readZip } from './zip.js';
import { ActivityLog, errorLine } from './activitylog.js';
import { moveOldStorage } from './storage.js';
import * as HV from './ui/helpviewer.js';
import { gate as listGate } from './ui/listwindow.js';
import { FONTS } from './engine/sources.js';
import { setupPacksPage, markUnusable } from './ui/packspage.js';

const $ = (id) => document.getElementById(id);
const IS_FIREFOX = /Firefox/.test(navigator.userAgent);
const WINDOWS_LINK = ['Download Musician Forge for Windows', 'https://github.com/DevHinderman2026/Musician-Forge-DAW'];

class App {
  constructor() {
    this.M = M;
    this.announcer = new Announcer();
    this.library = new Library();
    this.engine = new Engine();
    this.settings = this.library.settings;
    this.transport = new Transport(this.engine, this.settings);
    this.players = new PlayerSession(this);
    this.transport.performanceFor = (track, region, leadInto) => this.players.performanceFor(track, region, leadInto);
    // the hits found in recordings, for the rhythm players that follow a recorded track (js/hitfinder.js)
    this.hits = new HitFinder({
      path: () => this.audio.path,
      makeWorker: () => new Worker(new URL('./onsetsworker.js', import.meta.url), { type: 'module' }),
      onFound: () => this.transport.hitsFound(),
    });
    this.players.recordingHits = (recording, sensitivity) => this.hits.hits(recording, sensitivity);
    // the pitch-corrected recordings of the tracks with the Pitch correction effect (js/pitchstore.js)
    this.pitch = new PitchStore({
      path: () => this.audio.path,
      makeWorker: () => new Worker(new URL('./pitchworker.js', import.meta.url), { type: 'module' }),
      give: (id, sound) => this.engine.post({ type: 'buffer', id, buffer: sound ? { channels: sound.channels, frames: sound.frames, scale: 1 / 32768 } : null }, sound ? sound.channels.map((c) => c.buffer) : []),
      onReady: () => this.transport.hitsFound(),
    });
    // (the engine keeps the playback data it has while hits are being found or pitch correction is worked out)
    this.transport.hitsWaiting = (song) => { this.hits.scan(song); this.pitch.scan(song); return this.hits.busy || this.pitch.busy; };
    this.transport.hitsAhead = () => this.hits.ahead > 1; // (more than a second of sound to find hits in)
    this.transport.takeSound = (song, timing, track, region, k) => this.pitch.soundFor(song, timing, track, region, k);
    this.transport.planSentTo = (plan) => this.pitch.release(new Set(Object.keys(plan.corrected || {})));
    this.transport.packs = () => this.engine.packs; // (the guitar packs that are loaded: their channels ring shorter and play quieter)
    listGate.wait = () => { const work = this.working(); return work ? work.done : null; }; // (the commands of every list window wait too)
    this.audio = new AudioStore(this);
    this.micState = { allowed: false };
    this.transport.ensureAudio = (files) => this.audio.ensure(files);
    this.transport.noteTake = (take, notes, partial, stopTick) => this.projectWindow.takeNotes(take, notes, partial, stopTick);
    this.transport.audioTake = (m, chunks) => AT.finishRecording(this, m, chunks);
    this.engine.on('audioChunk', (m) => AT.watchRecordingRoom(this, m.left.length));
    this.song = null; this.entry = null; this.selected = 0;
    this.screens = { site: $('screen-site'), notice: $('screen-notice'), contact: $('screen-contact'), start: $('screen-start'), project: $('screen-project') };
    // the activity log, for problem reports (area 9): what was pressed and said, without any names
    this.namesSeen = new Set();
    this.log = new ActivityLog({ names: () => this.privateNames() });
    this.announcer.onSend = (text) => this.log.add(`said: ${text}`);
    this.engine.onDevices = (found) => { for (const d of [...found.outputs, ...found.microphones]) this.log.keepOut(d.name); };
    this.engine.on('error', (m) => this.log.add(`sound engine error: ${m.text || ''}`));
    this.engine.on('audioThreadFailed', () => { this.log.add('sound engine error: the audio thread stopped'); this.wentWrong(new Error('The audio thread stopped')); });
    this._watchActivity();
    // an error nothing caught: written to the console and to the activity log, and said once (area 9)
    window.addEventListener('error', (e) => { this.wentWrong(e.error || e.message); });
    window.addEventListener('unhandledrejection', (e) => { console.error('Not caught', e.reason); this.wentWrong(e.reason); });
  }

  // ---- Device and browser checks (decided platform support) ------------------------
  deviceCheck() {
    const ua = navigator.userAgent;
    const mobileData = navigator.userAgentData && (navigator.userAgentData.mobile || navigator.userAgentData.platform === 'Android');
    const iPad = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    if (/iPhone|Android/.test(ua) || mobileData || iPad) return 'device';
    const safari = /Safari/.test(ua) && !/Chrome|Chromium|Edg|Firefox|CriOS|FxiOS/.test(ua) && navigator.vendor === 'Apple Computer, Inc.';
    if (safari) return 'safari';
    if (!window.AudioWorkletNode || !window.WebAssembly || !navigator.storage?.getDirectory) return 'features';
    return 'ok';
  }

  showNotice(heading, text, { links = [], cont = null } = {}) {
    for (const s of Object.values(this.screens)) s.hidden = true;
    $('notice-heading').textContent = heading;
    $('notice-text').textContent = text;
    const l = $('notice-links'); l.replaceChildren();
    for (const [label, href, onClick] of links) {
      const a = document.createElement('a'); a.href = href; a.textContent = label;
      if (onClick) a.addEventListener('click', (e) => { e.preventDefault(); onClick(); });
      l.appendChild(a); l.appendChild(document.createElement('br'));
    }
    const b = $('notice-continue');
    b.hidden = !cont;
    b.onclick = cont;
    this.screens.notice.hidden = false;
    document.title = heading;
    $('notice-heading').focus();
  }

  start() {
    this.applyTheme();
    const check = this.deviceCheck();
    const helpLink = ['Read the Quick start guide', 'help.html?page=quick-start']; // (a page of its own, which every device can read)
    const windowsLink = WINDOWS_LINK;
    if (check === 'device') return this.showNotice('Musician Forge Web Edition', M.unsupportedDevice, { links: [windowsLink, helpLink] });
    if (check === 'safari') return this.showNotice('Safari is not supported', M.unsupportedSafari, { links: [windowsLink, helpLink] });
    if (check === 'features') return this.showNotice('This browser is missing features', M.missingFeatures, { links: [windowsLink, helpLink] });
    $('open-workstation').addEventListener('click', () => this.openWorkstation());
    this.packsPage = setupPacksPage(this); // (Optional guitar sounds: adding and removing the two guitar packs)
    // Contact is a fourth screen, shown without loading a new address; its place in the address (#contact) lets
    // a link and the browser's Back button reach and leave it.
    HV.fillContact($('contact-body'), this, { viewer: false });
    $('contact-version').textContent = `Musician Forge Web Edition, version ${H.VERSION}.`;
    // (the address loses its #contact without going back in the browser's history: a Contact page opened in a tab
    // of its own has nothing to go back to)
    $('contact-back').addEventListener('click', () => { if (location.hash === '#contact') history.replaceState(null, '', location.pathname + location.search); this.showSite(); });
    window.addEventListener('hashchange', () => this._route());
    this._route();
    $('file-input').addEventListener('change', () => this._fileChosen());
    window.addEventListener('beforeunload', (e) => { if (this.projectWindow && !this.projectWindow.el.hidden && this.projectWindow.changed) { e.preventDefault(); e.returnValue = ''; } });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.writeRecoveryNow(); });
  }

  // The main page or the Contact screen, by the address (only while the workstation is not open in this tab).
  _route() {
    if (!this.screens.start.hidden || !this.screens.project.hidden || !this.screens.notice.hidden) return;
    if (location.hash === '#contact') this.showContact(); else if (!this.screens.contact.hidden) this.showSite();
  }
  showContact() {
    for (const s of Object.values(this.screens)) s.hidden = true;
    this.screens.contact.hidden = false;
    document.title = 'Contact - Musician Forge Web Edition';
    $('contact-heading').focus();
    this.log.add('window opened: Contact');
  }
  showSite() {
    for (const s of Object.values(this.screens)) s.hidden = true;
    this.screens.site.hidden = false;
    document.title = M.siteTitle;
    $('link-contact').focus();
  }

  applyTheme() {
    const s = this.settings.colour_scheme;
    if (s === 'light' || s === 'dark') document.documentElement.dataset.theme = s; else delete document.documentElement.dataset.theme;
  }

  // ---- Opening the workstation ---------------------------------------------------------
  async openWorkstation() {
    // One tab at a time.
    const locked = await new Promise((resolve) => {
      if (!navigator.locks) return resolve(true);
      navigator.locks.request('musician-forge-workstation', { ifAvailable: true }, (lock) => {
        if (!lock) { resolve(false); return; }
        resolve(true);
        return new Promise(() => {}); // hold the lock until the tab closes
      });
    });
    if (!locked) return this.showNotice(M.alreadyOpenHeading, M.alreadyOpenText, { cont: () => location.reload() });

    if (this.packsPage) await this.packsPage.settled(); // (a guitar pack that is being added is added first)
    this.log.add('workstation opened');
    const moved = await moveOldStorage(); // (versions before 0.13.0 kept their files at the top of the storage)
    if (moved !== 'none') this.log.add(`storage: the files of an older version ${moved === 'moved' ? 'were moved into the site\'s own folder' : 'could not all be moved'}`);
    await this.library.open();
    this.settings = this.library.settings; this.transport.settings = this.settings;
    this.announcer.mode = this.settings.send_messages;
    this.applyTheme();

    const ua = navigator.userAgent;
    // (a Chromebook and a Mac are tested by the community; on a Windows computer the Windows version is recommended and
    // the site is the backup, with its download link in the notice: Russell, 28 Nov 2026)
    const onWindows = !/CrOS/.test(ua) && /Win/.test(navigator.platform);
    const notice = /CrOS/.test(ua) ? M.chromebookNotice : /Mac/.test(navigator.platform) ? M.macNotice : onWindows ? M.windowsNotice : null;
    if (notice) {
      const contact = ['Contact and reporting problems', '#contact', () => HV.contactViewer(this)];
      await new Promise((resolve) => this.showNotice('Musician Forge Web Edition', `${notice} Contact: russellhinderman425@gmail.com.`, {
        links: onWindows ? [WINDOWS_LINK, contact] : [contact], cont: resolve,
      }));
      this.screens.notice.hidden = true;
    } else this.screens.site.hidden = true;

    // The instrument sounds: on the site, in storage, or offered as a download.
    const missing = await this.engine.whatIsMissing();
    if (missing.soundfont) await this.downloadInstruments(false);

    this.screens.site.hidden = true;
    await this.engine.start(this._everyTen(M.loadingInstruments), this.settings);
    this.engine.onPaused = () => this.soundPaused();
    await this.applyOutput(); // (the output chosen in Audio settings; gone, the computer's default)
    this.watchMicrophonePermission();
    this.watchDevices();
    this.watchStruggle();
    this.log.add(this.soundLine());
    this.storageLine().then((line) => this.log.add(line));
    this.canM4a = false; // (whether this browser can make M4A files: the File menu's Export audio item says which formats there are)
    import('./export/export.js').then((X) => X.canEncodeAac()).then((can) => { this.canM4a = can; }).catch(() => {});
    this.announcer.say(M.ready, 'news');
    if (this.engine.kind !== 'engine') this.announcer.say(M.instrumentsMissing, 'news');
    this.packsLoaded();

    this.startScreen = new StartScreen(this);
    this.projectWindow = new ProjectWindow(this);

    // Crash recovery, before the start screen.
    const rec = await this.library.readRecovery();
    if (rec) {
      const answer = await askYesNo(M.recoverQuestion, { mustAnswer: true });
      if (answer === 'yes') {
        try {
          const song = S.checkSong(rec.song);
          const entry = rec.id ? this.library.entry(rec.id) : null;
          this.projectWindow.open(song, entry);
          this.projectWindow.changed = true;
          this.announcer.say([M.recovered, this.players.silentWords(song)].filter(Boolean).join('. '), 'window');
          return;
        } catch (e) { await showMessage(M.damagedNoBackup('The recovered project')); }
      }
      await this.library.clearRecovery();
    }
    await this.startScreen.show();
  }

  // After the sound engine has loaded its instruments. A guitar pack that was added on an earlier visit and cannot
  // be loaded now has been removed, and that is said once (decided 24 October 2026). The main page says afterwards
  // that this computer could not hold it.
  packsLoaded() {
    for (const pack of this.engine.packsFailed) {
      markUnusable(pack.key);
      this.log.add(`guitar pack removed: ${pack.key} could not be loaded`);
      this.announcer.say(M.packNotLoaded(pack), 'kept');
    }
    if (this.engine.packsFailed.length && this.packsPage) this.packsPage.refresh();
  }

  async downloadInstruments(fromMenu) {
    const missing = await this.engine.whatIsMissing();
    if (!missing.soundfont) { if (fromMenu) this.announcer.say('The instrument sounds are already here. Reload the page if they are not playing.', 'pressed'); return; }
    if (!navigator.onLine) { if (fromMenu) this.announcer.say('The computer is offline, so the sounds cannot be downloaded now.', 'pressed'); return; }
    const go = await D.downloadGuideDialog(missing.sizeText);
    if (!go) return;
    const p = D.progressDialog('Downloading the instrument sounds', 'Downloading GeneralUser GS');
    try {
      await this.engine.downloadSoundFont((pct) => { p.setPct(pct); this.announcer.say(`${pct} percent`, 'news'); });
      p.close();
      await showMessage('The instrument sounds are downloaded and kept in this browser.' + (fromMenu ? ' Reload the page to start playing with them.' : ''));
    } catch (e) {
      p.close();
      await showMessage('The download did not finish. Check the internet connection and try again from the Options menu. Until then, the instruments are silent.');
    }
  }

  // Something unexpected failed: said at most once every 3 seconds, and the same failure not again within a minute.
  wentWrong(error) {
    this.log.add(`error: ${errorLine(error)}`);
    const now = Date.now(), words = String(error && error.message || error);
    this._wrong ||= { at: 0, seen: new Map() };
    if (now - this._wrong.at < 3000) return;
    if (now - (this._wrong.seen.get(words) || 0) < 60000) return;
    this._wrong.at = now; this._wrong.seen.set(words, now);
    this.announcer.say(M.somethingWentWrong, 'news');
  }
  soundPaused() {
    this.log.add('sound: paused by the browser');
    $('resume-sound').hidden = false;
    this.announcer.say(M.soundPaused, 'reply');
  }

  closeWorkstation() { location.reload(); }

  // Says progress every 10 percent, each number once: "Loading instruments, 40 percent".
  _everyTen(words) {
    let last = 0;
    return (pct) => { const ten = Math.floor(pct / 10) * 10; if (ten > last && ten < 100) { last = ten; this.announcer.say(words(ten), 'news'); } };
  }

  // ---- Audio settings (area 1) -----------------------------------------------------------------
  // What the Status box says of the sound and of the microphone (area 5, lines 9 and 10).
  outputName() { const s = this.settings; return this.engine.canChooseOutput && s.output_id ? (s.output_name || 'the chosen output') : ''; }
  audioLine() {
    const line = this.engine.kind === 'engine' ? M.statusAudio(this.engine.delayMs(), this.outputName()) : M.statusAudioPlaceholder;
    // (the struggle warning stays on this line, so the box keeps its 11 lines and nothing below it moves)
    return this.struggle && this.struggle.on ? `${line} ${M.struggling}` : line;
  }
  microphoneLine() {
    const m = this.micState, s = this.settings;
    if (m.blocked) return M.statusMicRefused;
    if (!m.allowed) return M.statusMicNotAllowed;
    // (every microphone records raw sound, Windows 0.9.16; when the browser left some of its own processing on for
    // the microphone last opened, the line says so)
    const name = (s.microphone_id && s.microphone_name) || m.label || '';
    return M.statusMic(name || "the computer's default microphone", !(this.engine.micProcessing || []).length);
  }

  // ---- When the computer struggles (area 1) ------------------------------------------
  // Once a second the page asks whether the sound dropped out in the second that just passed. Where the browser
  // counts its own dropouts (Chrome and Edge 146 and later) a rise in that count is a dropout. Elsewhere, and
  // while the tab is hidden with the microphone not allowed (the browser's count stands still then), the audio
  // thread's own clock is used: more than 80 percent of the second spent making sound counts as one. Dropouts in
  // 3 of the last 5 seconds are said once, politely, and the Audio line of Status says the same until 10 seconds
  // pass with no new one. Only a playing or recording song counts: the words are about the song's tracks.
  watchStruggle() {
    if (this.struggle) return;
    this.struggle = { seconds: [], counted: null, busyMs: 0, made: 0, on: false, quiet: 0, dropouts: 0, warnings: 0 };
    this.struggle.timer = setInterval(() => this._struggleSecond(), 1000);
  }
  _struggleSecond() {
    const z = this.struggle, e = this.engine;
    const busyMs = e.health.busyMs - z.busyMs, made = e.health.seconds - z.made;
    z.busyMs = e.health.busyMs; z.made = e.health.seconds;
    const counted = e.dropouts(), before = z.counted;
    z.counted = counted;
    if (counted !== null && before !== null && counted > before) z.dropouts += counted - before; // (for the activity log)
    let dropped = false;
    if (e.running && this.transport.state !== 'stopped') {
      if (counted !== null && before !== null && (!document.hidden || this.micState.allowed)) dropped = counted > before;
      else dropped = made > 0.25 && busyMs / 1000 / made > 0.8;
    }
    z.seconds.push(dropped); if (z.seconds.length > 5) z.seconds.shift();
    z.quiet = dropped ? 0 : z.quiet + 1;
    if (!z.on && z.seconds.filter(Boolean).length >= 3) {
      z.on = true; z.warnings++;
      this.log.add(`sound: struggling (the audio thread was busy ${Math.round(100 * (made > 0 ? busyMs / 1000 / made : 0))} percent of the last second)`);
      this.announcer.say(M.struggling, 'news');
      this.projectWindow?._updateStatus(true);
    } else if (z.on && z.quiet >= 10) {
      z.on = false; z.seconds = [];
      this.log.add('sound: no longer struggling');
      this.projectWindow?._updateStatus(true);
    }
  }

  // Whether this site may use the microphone, as the browser says it: 'granted', 'denied', 'prompt' (it will ask),
  // or 'unknown' where the browser does not say.
  async microphonePermission() {
    try { return (await navigator.permissions.query({ name: 'microphone' })).state; } catch (e) { return 'unknown'; }
  }
  // The Status box says so before anything is recorded, and when the answer changes in the browser's settings.
  async watchMicrophonePermission() {
    let status;
    try { status = await navigator.permissions.query({ name: 'microphone' }); } catch (e) { return; }
    const read = () => {
      if (status.state === 'denied') this.micState = { allowed: false, blocked: true };
      else if (status.state === 'granted') this.micState = { allowed: true, label: this.micState.label || '' };
      else this.micState = { allowed: false };
      this.projectWindow?._updateStatus(true);
    };
    status.onchange = read;
    read();
  }

  // Options, Audio settings; with measure, the window opens on Measure the recording delay.
  async audioSettings(measure = false) {
    const { audioSettingsDialog } = await import('./ui/audiosettings.js');
    const result = await audioSettingsDialog(this, { measure });
    if (result) {
      await this.library.saveSettings();
      this.transport.settingsChanged(); // (the timing adjustments)
      if (result.soundDelayChanged) await this.restartSound();
      else {
        const problem = result.outputChanged ? await this.applyOutput() : '';
        this.announcer.say(problem || this.audioLine(), 'window');
      }
      this.defaultOutput = await this._defaultOutput();
    }
    this.microphoneFree();
    this.projectWindow?._updateStatus(true);
  }

  // Send the sound to the output chosen in Audio settings (where the browser can: Chrome and Edge). An output that
  // cannot be opened is given up for the computer's default, and the words say so. Returns those words, or ''.
  async applyOutput() {
    const s = this.settings;
    if (!this.engine.canChooseOutput) return '';
    try { await this.engine.setOutput(s.output_id || ''); return ''; } catch (e) {
      const name = s.output_name || 'The chosen output';
      s.output_id = ''; s.output_name = '';
      try { await this.engine.setOutput(''); } catch (e2) { /* the sound is on the default already */ }
      try { await this.library.saveSettings(); } catch (e3) { /* said either way */ }
      return M.outputNotOpened(name);
    }
  }

  // A new Sound delay takes effect only when the browser makes a new sound engine (the delay is asked for when the
  // engine is made). The song stops, the page says "Restarting the sound, 40 percent" every 10 percent while the
  // engine is made again and the instruments are loaded again, the new audio thread is told everything the old one
  // knew, and then the page says the real figure: "Sound delay is now 23 milliseconds."
  async restartSound() {
    const pw = this.projectWindow, tr = this.transport;
    const open = !!pw && !pw.el.hidden;
    if (open && tr.state !== 'stopped') await pw.cmd('stop', 'pressed'); // (a take being recorded is kept)
    this.restarting = true;
    try {
      await this.engine.restart(this._everyTen(M.restartingSound), this.settings);
      this.audio.loaded.clear(); this.audio.missing.clear(); // (the new audio thread has none of the recordings)
      this.pitch.engineLost(); // (nor of their pitch-corrected copies, which are worked out again before the song is handed over)
      const work = this.working();
      if (work) await work.done;
      await tr.engineRestarted();
      const problem = await this.applyOutput();
      if (open) pw.keyboard.sendArpeggiator();
      const delay = await this.engine.settledDelayMs();
      this.announcer.say([M.soundDelayNow(delay), problem].filter(Boolean).join(' '), 'news');
      if (this.engine.kind !== 'engine') this.announcer.say(M.instrumentsMissing, 'news');
      // (the guitar packs were loaded again with everything else: one that could not be is said, and the lists say
      // what is silent now)
      this.packsLoaded();
      if (open) { pw.refreshTracks(); pw.refreshRegions(); }
    } finally { this.restarting = false; pw?._updateStatus(true); }
  }

  // Following the computer's default output (area 1). The browser says when outputs or microphones come or go.
  watchDevices() {
    const devices = navigator.mediaDevices;
    if (!devices || !devices.addEventListener) return;
    this._defaultOutput().then((found) => { this.defaultOutput = found; });
    // (a headphone jack's contacts can bounce: the list is read once it has been still for a moment)
    devices.addEventListener('devicechange', () => { clearTimeout(this._devicesTimer); this._devicesTimer = setTimeout(() => this.devicesChanged(), 600); });
  }
  // The computer's default output as the browser has it now (what changes when another output becomes the default),
  // or null where the browser does not say.
  async _defaultOutput() {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const found = list.find((d) => d.kind === 'audiooutput' && d.deviceId === 'default');
      return found ? (found.groupId || found.label || null) : null;
    } catch (e) { return null; }
  }
  async devicesChanged() {
    if (!this.engine.ctx || this.restarting) return;
    // as on Windows, a switch waits while recording or while the microphone is open, and happens when it closes
    const tr = this.transport;
    if (tr.state === 'recording' || tr.state === 'count-in' || this.engine.micOpen) { this.devicesWaiting = true; return; }
    this.devicesWaiting = false;
    const s = this.settings;
    const found = await this.engine.devices();
    const now = await this._defaultOutput();
    if (this.engine.canChooseOutput && s.output_id) {
      // a chosen output was unplugged: the sound moves to the computer's default output
      if (found.named && !found.outputs.some((o) => o.id === s.output_id)) {
        const name = s.output_name || 'The chosen output';
        s.output_id = ''; s.output_name = '';
        try { await this.engine.setOutput(''); } catch (e) { /* the sound is on the default already */ }
        try { await this.library.saveSettings(); } catch (e) { /* said either way */ }
        this.announcer.say(M.outputDisconnected(name), 'news');
      }
    } else if (now !== null && this.defaultOutput !== null && this.defaultOutput !== undefined && now !== this.defaultOutput) {
      // "Computer's default" is chosen and the default changed (headphones in or out): the sound follows it
      try { await this.engine.setOutput(''); } catch (e) { /* the browser follows by itself */ }
      this.announcer.say(M.soundNowOnDefault, 'news');
    }
    this.defaultOutput = now;
    this.projectWindow?._updateStatus(true);
  }
  // The microphone was let go, or a take ended: a change of output that waited is seen to now.
  microphoneFree() { if (this.devicesWaiting) this.devicesChanged(); }

  // ---- Projects --------------------------------------------------------------------------
  async newProjectFromStart() {
    const r = await D.newProjectDialog(this.settings.default_song);
    if (!r) return;
    this._newSong(r);
    this.startScreen.hide();
    this.projectWindow.open(this.song, null);
    this.announcer.say(M.newProject(this.song.title, r.tempo), 'window');
    setTimeout(() => this.projectWindow.cmd('newTrack', 'pressed'), 100);
  }
  async newProjectFromWindow() {
    if (!await this._saveFirst()) return;
    const r = await D.newProjectDialog(this.settings.default_song);
    if (!r) return;
    this.projectWindow.close();
    this._newSong(r);
    this.projectWindow.open(this.song, null);
    this.announcer.say(M.newProject(this.song.title, r.tempo), 'window');
    setTimeout(() => this.projectWindow.cmd('newTrack', 'pressed'), 100);
  }
  _newSong(r) {
    this.song = S.newSong(r);
    this.entry = null;
    this.audio.clearUnsaved(); // the recordings of an unsaved project that was closed without saving
    if (r.remember) { this.settings.default_song = { tempo: r.tempo, beatsPerBar: r.beatsPerBar, beatUnit: r.beatUnit, keyRoot: r.keyRoot, keyScale: r.keyScale }; this.library.saveSettings(); }
  }

  // Ask "Save changes first?" when the project has unsaved changes. Returns
  // false when the user cancels.
  async _saveFirst() {
    const pw = this.projectWindow;
    if (!pw || pw.el.hidden) return true;
    if (this.transport.state !== 'stopped') await pw.cmd('stop', 'pressed');
    if (!pw.changed) return true;
    const a = await askYesNo(M.saveChangesFirst(this.song.title), { cancel: true });
    if (a === null) return false;
    if (a === 'yes') { const ok = await this.saveProject(false); if (!ok) { this.announcer.say(M.notSavedStaysOpen, 'window'); return false; } }
    return true;
  }

  async openProject(id, useBackup = false) {
    let song;
    try { song = await this.library.load(id, useBackup); } catch (e) {
      const name = this.library.entry(id)?.name || 'The project';
      if (e.hasBackup) { if (await askYesNo(M.damagedOfferBackup(name)) === 'yes') return this.openProject(id, true); return; }
      await showMessage(M.damagedNoBackup(name)); return;
    }
    const entry = this.library.entry(id);
    this.startScreen.hide();
    if (this.projectWindow.el.hidden === false) this.projectWindow.close();
    this.projectWindow.open(song, entry);
    if (useBackup) this.projectWindow.changed = true;
    await this.library.clearRecovery();
    // (session.py, open: the title and tracks, where the playhead was saved when not at the start, and recordings
    // whose files are gone)
    const tick = this.transport.playhead;
    const place = tick ? `${S.sectionAt(song, S.positionAt(song, tick).bar).name}, ${S.describePosition(song, tick)}` : '';
    const missing = await this.audio.missingTakes(song);
    // (and what the project keeps silent while a guitar pack is missing: said once, when it opens)
    this.announcer.say([M.opened(song.title, song.tracks.length, place, useBackup, missing), this.players.silentWords(song)].filter(Boolean).join('. '), 'window');
  }

  async openProjectFromWindow() {
    // (the question about unsaved changes comes first, before the Open project window, as on Windows: main_window.py,
    // _open_song; a project file chosen from that window is then not asked about again)
    this._askedToSave = false;
    if (!await this._saveFirst()) return;
    const entries = this.library.list().filter((e) => e.id !== this.entry?.id).map((e) => ({ id: e.id, text: `${e.name}, saved ${new Date(e.savedAt).toLocaleString()}` }));
    const id = await D.openProjectDialog(entries, () => this.openFileFromComputer(true));
    if (!id) return;
    this.announcer.say(M.opening(this.library.entry(id).name), 'news');
    await this.openProject(id);
  }

  // The items of the File menu's Open recent submenu: "1 My Song", or "No recent projects" (ui/main_window.py,
  // refresh_recent).
  recentItems() {
    const recent = this.settings.recent.map((id) => this.library.entry(id)).filter((e) => e && e.id !== this.entry?.id).slice(0, 8);
    if (!recent.length) return [{ label: 'No recent projects', disabled: true, run: () => {} }];
    return recent.map((e, i) => ({ label: `${i + 1} ${e.name}`, run: async () => { if (await this._saveFirst()) await this.openProject(e.id); } }));
  }

  async saveProject(saveAs, typed = null) {
    const pw = this.projectWindow;
    let projectName = this.entry?.name || null;
    if (!this.entry || saveAs) {
      const name = await D.nameDialog('Save project as', 'Project name', typed ?? (this.entry?.name || Library.safeName(this.song.title)), M.typeAName);
      if (name === null) return false;
      const safe = Library.safeName(name);
      const taken = this.library.byName(safe);
      if (taken && taken.id !== this.entry?.id) {
        // (No or Escape brings the window back with what was typed, as Windows does: main_window.py, save_as)
        if (await askYesNo(M.nameTaken(safe)) !== 'yes') return this.saveProject(saveAs, name);
        await this.library.delete(taken.id);
      }
      // A song still called Untitled takes the project's name as its title.
      if (this.song.title === 'Untitled') this.song.title = safe;
      if (saveAs) this.entry = null; // a new project in the library
      projectName = safe;
    }
    this.song.place = { tick: this.transport.playhead, track: this.selected };
    try {
      this.entry = await this.library.save(this.song, this.entry?.id, projectName);
    } catch (e) {
      this.log.add(`storage: the project could not be saved (${e.message === 'storage-full' ? 'the storage is full' : e.message === 'read-back' ? 'what was written did not read back the same' : errorLine(e)})`);
      if (e.message === 'storage-full') { await showMessage(M.storageFull(this.song.title)); return false; }
      await showMessage(M.readBackMismatch(this.song.title)); return false;
    }
    this.log.add('storage: project saved');
    await this.audio.adopt(this.entry, this.song);
    this.hitsWaiting(); // (a take that could not be read where the unsaved project kept it is tried again)
    try { this.entry.bytes = await this.library.folderBytes(this.entry.id); await this.library.saveIndex(); } catch (e) { /* the size is only for the storage line */ }
    pw.changed = false;
    pw.titleEl.textContent = this.entry.name; document.title = `${this.entry.name} - Musician Forge`;
    await this.library.clearRecovery();
    if (!this.persistAsked) {
      this.persistAsked = true;
      if (IS_FIREFOX && !(await this.library.persisted())) this.announcer.say(M.firefoxPersist, 'news');
      this.library.persist();
    }
    this.announcer.say(M.saved(this.entry.name), 'window');
    return true;
  }

  async songTitle() {
    const t = await D.nameDialog('Song title', 'Song title', this.song.title, '');
    if (t === null) return;
    this.projectWindow.snapshot();
    this.song.title = t || 'Untitled';
    this.projectWindow.markChanged();
  }

  async closeProject() {
    if (!await this._saveFirst()) return;
    this.projectWindow.close();
    await this.library.clearRecovery();
    this.song = null; this.entry = null;
    await this.startScreen.show();
  }

  // While the hits in a recording some rhythm player follows are still being found: a promise that resolves once
  // they all are. null when they are known already, so a command that need not wait runs exactly as it always did.
  hitsWaiting() {
    if (!this.song) return null;
    this.hits.scan(this.song);
    if (!this.hits.busy) return null;
    // (each answer may show something more to find: a second part of the same take, say. Never for ever.)
    return (async () => { for (let round = 0; round < 40 && this.song && this.hits.busy; round++) { await this.hits.settled(); if (this.song) this.hits.scan(this.song); } })();
  }

  // While pitch correction is still being worked out for a recording: a promise that resolves once every corrected
  // sound the song needs is with the engine. null when they all are.
  pitchWaiting() {
    if (!this.song) return null;
    this.pitch.scan(this.song);
    if (!this.pitch.busy) return null;
    return (async () => { for (let round = 0; round < 40 && this.song && this.pitch.busy; round++) { await this.pitch.settled(); if (this.song) this.pitch.scan(this.song); } })();
  }

  // What a command that plays, changes or writes out the song waits for: { done: a promise, words: what to say when
  // the wait is long }, or null when there is nothing to wait for (and the command runs exactly as it always did).
  working() {
    const hits = this.hitsWaiting(), pitch = this.pitchWaiting();
    if (!hits && !pitch) return null;
    return { done: Promise.all([hits, pitch]), words: hits ? M.findingHits : M.workingOutPitch };
  }

  // Where this project's recordings are kept in the browser's private storage.
  recordingsPath() { return this.audio.path; }

  // ---- Crash recovery ----------------------------------------------------------------------
  scheduleRecovery() {
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = setTimeout(() => this.writeRecoveryNow(), 5000);
    if (!this.recoveryInterval) this.recoveryInterval = setInterval(() => this.writeRecoveryNow(), 120000);
  }
  async writeRecoveryNow() {
    const pw = this.projectWindow;
    if (!pw || pw.el.hidden || !pw.changed || this.transport.state === 'recording') return;
    try { await this.library.writeRecovery(this.song, this.entry?.id || null); } catch (e) { /* best effort */ }
  }

  // ---- Files: a copy to the computer, a file from the computer, MIDI ---------------------
  _songBytes(song) { return new TextEncoder().encode(JSON.stringify({ ...song, place: { tick: this.transport.playhead, track: this.selected } })); }

  async saveCopy() { await this._saveZip(this.song, this.song.title, this.audio.path); }
  async saveCopyOf(id) {
    try { const song = await this.library.load(id); await this._saveZip(song, this.library.entry(id).name, ['projects', id, 'Recordings']); }
    catch (e) { await showMessage(M.damagedNoBackup(this.library.entry(id)?.name || 'The project')); }
  }
  async _saveZip(song, name, recordings) {
    const zip = writeZip([{ name: 'song.json', data: new TextEncoder().encode(JSON.stringify(song)) }, ...await this.audio.zipEntries(song, recordings)]);
    const file = `${Library.safeName(name)}.mfweb`;
    await this._saveBytes(zip, file, 'Musician Forge Web Edition project', '.mfweb', (size) => M.savedCopy(name, file, size));
  }
  async _saveBytes(bytes, file, description, ext, words, { heading = M.copyReadyHeading, mime = 'application/octet-stream' } = {}) {
    if (window.showSaveFilePicker) {
      let handle;
      try { handle = await window.showSaveFilePicker({ suggestedName: file, startIn: ext === '.mid' ? 'music' : 'documents', types: [{ description, accept: { [mime]: [ext] } }] }); }
      catch (e) { return null; } // cancelled (null: the computer's Save window was closed, and nothing is said, as on Windows)
      const w = await handle.createWritable();
      await w.write(bytes); await w.close();
      const text = words(sizeText(bytes.length));
      if (text) this.announcer.say(text, 'window');
      return true;
    }
    // Firefox: a Save the file button that starts the download from a key press.
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const { openDialog, buttonRow } = await import('./ui/widgets.js');
    const saved = await openDialog(heading, (body, done) => {
      const [b] = buttonRow(body, [{ label: 'Save the file', run: () => { const a = document.createElement('a'); a.href = url; a.download = file; a.click(); this.announcer.say(M.copyGoingToDownloads(file), 'news'); done(true); }, primary: true }, { label: 'Cancel', run: () => done(null) }]);
      return b;
    });
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return !!saved;
  }

  openFileFromComputer(asked = false) { this._askedToSave = asked; $('file-input').value = ''; $('file-input').click(); }

  async _fileChosen() {
    const file = $('file-input').files[0];
    const asked = this._askedToSave; this._askedToSave = false; // (Open project asked about unsaved changes already)
    if (!file) return;
    this.log.keepOut(file.name);
    const bytes = new Uint8Array(await file.arrayBuffer());
    let data = null, zipped = null;
    try {
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) { const files = readZip(bytes); zipped = files; const s = files.get('song.json'); if (!s) throw new Error('no song'); data = JSON.parse(new TextDecoder().decode(s)); }
      else if (bytes[0] === 0x4d && bytes[1] === 0x54 && bytes[2] === 0x68 && bytes[3] === 0x64) return showMessage(M.midiNotProject);
      else data = JSON.parse(new TextDecoder().decode(bytes));
    } catch (e) { return showMessage(M.notAProjectFile); }
    let song;
    try { song = S.checkSong(data); } catch (e) {
      const msg = { windows: M.windowsProjectFile, newer: M.newerFile(file.name), damaged: M.damagedFile(file.name) }[e.message] || M.notAProjectFile;
      return showMessage(msg);
    }
    let name = Library.safeName(song.title);
    const taken = this.library.byName(name);
    if (taken) {
      const { openDialog, buttonRow } = await import('./ui/widgets.js');
      const choice = await openDialog('Musician Forge', (body, done) => buttonRow(body, [
        { label: 'Replace', run: () => done('replace'), primary: true }, { label: 'Keep both', run: () => done('both') }, { label: 'Cancel', run: () => done(null) }])[0],
      { role: 'alertdialog', description: M.nameTakenImport(name) });
      if (!choice) return;
      if (choice === 'replace') await this.library.delete(taken.id);
      else { let n = 2; while (this.library.byName(`${name} ${n}`)) n++; name = `${name} ${n}`; song.title = name; }
    }
    if (!asked && !await this._saveFirst()) return;
    const entry = await this.library.save(song, null);
    if (zipped) { await AudioStore.unpack(entry.id, zipped); try { entry.bytes = await this.library.folderBytes(entry.id); await this.library.saveIndex(); } catch (e) { /* only for the storage line */ } }
    if (this.projectWindow.el.hidden === false) this.projectWindow.close();
    this.startScreen.hide();
    await this.openProject(entry.id);
  }

  // The whole song as one MIDI file: every track with notes, rhythm players and loops included, and the chord track.
  async exportMidi() {
    const song = this.song;
    const notes = this.players.allSoundingNotes();
    if (![...notes.values()].some((list) => list.length)) return showMessage(M.noNotesToExportMidi);
    const bytes = songToMidiBytes(song, notes);
    const file = `${Library.safeName(song.title)}.mid`;
    const saved = await this._saveBytes(bytes, file, 'MIDI file', '.mid', () => '');
    if (saved === null) return undefined; // (Cancel in the computer's Save window says nothing, as on Windows and as Export audio)
    if (!saved) return this.announcer.say('Export cancelled', 'window');
    const count = song.tracks.filter((t) => t.kind !== 'audio' && notes.get(t.id).length).length;
    let words = M.exportedMidi(file, count, song.chords.length > 0);
    if (song.tracks.some((t) => t.kind === 'audio' && t.regions.length)) words += ` ${M.audioTracksNotInMidi}`;
    if (portsUsed(song, notes) > 1) words += ` ${M.midiPorts}`;
    await showMessage(words, 'Export finished');
  }

  // ---- Preferences and help -------------------------------------------------------------------
  async preferences() {
    const r = await D.preferencesDialog(this.settings);
    if (!r) return;
    Object.assign(this.settings, r);
    await this.library.saveSettings();
    this.announcer.mode = r.send_messages;
    this.transport.settingsChanged();
    this.applyTheme();
    this.projectWindow?._updateStatus(true);
  }

  helpItems(pw) {
    const strips = () => (pw && this.song && !pw.el.hidden ? pw.keyboard.describeChordStrips() : '');
    return [
      { label: 'Keyboard shortcuts, F1', run: () => HV.helpViewer('shortcuts') },
      { label: 'Musical keyboard layouts, Shift+F1', run: () => HV.helpViewer('layouts', { rightNow: strips() }) },
      { label: 'Quick start guide', run: () => HV.helpViewer('quick-start') },
      { label: "What's new", run: () => HV.helpViewer('whats-new') },
      { label: 'Credits', run: () => HV.helpViewer('credits') },
      { label: 'About Musician Forge Web Edition', run: () => HV.aboutViewer(this) },
      { label: 'Contact and reporting problems', run: () => HV.contactViewer(this) },
    ];
  }

  // ---- The activity log and problem reports (area 9) ----------------------------------------------------------
  // The names that must never be written down: the song's, its tracks', regions' and sections', the projects', and
  // the sound devices'. Names seen earlier in the session stay on the list, so a line said just after something
  // was deleted or renamed is scrubbed of its old name too.
  privateNames() {
    const seen = this.namesSeen, add = (name) => { if (name && typeof name === 'string') seen.add(name); };
    const song = this.song;
    if (song) {
      add(song.title);
      for (const t of song.tracks) { add(t.name); for (const r of t.note_regions || []) add(r[2]); }
      for (const section of song.sections) add(section[2]);
    }
    if (this.entry) add(this.entry.name);
    for (const p of (this.library.index && this.library.index.projects) || []) add(p.name);
    add(this.settings.output_name); add(this.settings.microphone_name); add(this.micState && this.micState.label);
    if (seen.size > 3000) { const keep = [...seen].slice(-2000); seen.clear(); for (const name of keep) seen.add(name); }
    return [...seen];
  }
  _watchActivity() {
    const log = this.log;
    const nameOf = (el) => {
      const label = el.id ? document.querySelector(`label[for="${el.id}"]`) : null;
      return ((label && label.textContent) || el.getAttribute('aria-label') || el.textContent || el.id || el.tagName).trim().slice(0, 100);
    };
    document.addEventListener('mf:window', (e) => {
      const d = e.detail;
      log.add(d.opened ? `window opened: ${d.title}${d.description ? `. ${d.description}` : ''}` : `window closed: ${d.title}`);
    });
    // a control pressed, by its name; nothing typed, no item of a list, and no key of the musical keyboard
    document.addEventListener('click', (e) => {
      const el = e.target.closest && e.target.closest('button, a, [role=menuitem], [role=menuitemradio]');
      if (!el || el.closest('#musical-keyboard, #keyboard-drawing')) return;
      log.add(`pressed: ${nameOf(el)}`);
    }, true);
    document.addEventListener('change', (e) => {
      const el = e.target;
      if (!el || !el.tagName) return;
      if (el.tagName === 'SELECT') log.add(`chose in: ${nameOf(el)}`);
      else if (el.type === 'checkbox' || el.type === 'radio') log.add(`${el.checked ? 'checked' : 'unchecked'}: ${nameOf(el)}`);
      else if (el.type === 'range') log.add(`moved: ${nameOf(el)}`);
    }, true);
    window.addEventListener('pagehide', () => { if (this.engine.ctx) log.add(this.healthLine()); log.flush(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) log.flush(); });
  }
  soundLine() {
    const e = this.engine;
    if (!e.ctx) return 'sound: not started';
    return `sound: sample rate ${e.ctx.sampleRate} hertz, sound delay ${e.delayMs()} milliseconds, output ${this.outputName() ? 'chosen by name' : "the computer's default"}${e.kind === 'engine' ? '' : ', the instrument sounds are not loaded'}`;
  }
  // "Audio health: 12.5 minutes of sound made, 3 dropouts, 0 engine errors, 1 struggle warning", as Windows writes
  // when it closes.
  healthLine() {
    const h = this.engine.health, z = this.struggle;
    const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const dropouts = this.engine.dropouts() === null ? 'dropouts not counted by this browser' : count(z ? z.dropouts : 0, 'dropout');
    return `Audio health: ${(h.seconds / 60).toFixed(1)} minutes of sound made, ${dropouts}, ${count(h.errors, 'engine error')}, ${count(z ? z.warnings : 0, 'struggle warning')}`;
  }
  async storageLine() {
    try {
      const { usage = 0, quota = 0 } = await navigator.storage.estimate();
      const kept = await navigator.storage.persisted();
      return `storage: ${sizeText(usage)} used, ${sizeText(Math.max(0, quota - usage))} free, ${kept ? 'kept until you delete it' : 'the browser may clear it when the computer runs low on space'}`;
    } catch (e) { return 'storage: the browser does not say how much is used'; }
  }
  // The About details, one per line (area 8): also the head of a problem report.
  async aboutLines() {
    const e = this.engine, lines = [`Musician Forge Web Edition, version ${H.VERSION}`, 'A free, accessible digital audio workstation that runs in the browser.'];
    if (e.ctx) {
      const fonts = FONTS.filter((f) => e.fontsLoaded.includes(f.file)).map((f) => (f.main ? `${f.title} 2.0.3` : f.title));
      for (const pack of PACKS) if (e.packs.has(pack.bank)) fonts.push(pack.title);
      lines.push(e.kind === 'engine' ? `Sound engine: Musician Forge's own, version ${H.VERSION}` : 'Sound engine: a plain placeholder sound, since the instrument sounds are not loaded');
      const named = fonts.length > 2 ? `${fonts.slice(0, -1).join(', ')} and ${fonts[fonts.length - 1]}` : fonts.join(' and ');
      lines.push(`Instruments: ${fonts.length ? `${named}, ${e.presets.length} instruments` : 'none loaded'}`);
      lines.push(`Audio: ${this.soundLine().replace(/^sound: /, '')}`);
    } else lines.push('Sound engine: not started, since the workstation is not open in this tab');
    lines.push(`Browser: ${navigator.userAgent}`);
    const ua = navigator.userAgent;
    const computer = /CrOS/.test(ua) ? 'Chromebook' : /Mac/.test(navigator.platform) ? 'Mac' : /Win/.test(navigator.platform) ? 'Windows' : (navigator.platform || 'not known');
    lines.push(`Computer: ${computer}, ${navigator.hardwareConcurrency || 'an unknown number of'} processor threads${navigator.deviceMemory ? `, about ${navigator.deviceMemory} gigabytes of memory` : ''}`);
    lines.push(`Storage: ${(await this.storageLine()).replace(/^storage: /, '')}`);
    lines.push(this.announcer.howText());
    return lines;
  }
  async problemReport() {
    if (this.engine.ctx) this.log.add(this.healthLine());
    return this.log.report(await this.aboutLines());
  }
  async saveProblemReport() {
    const bytes = new TextEncoder().encode((await this.problemReport()).replace(/\n/g, '\r\n'));
    const saved = await this._saveBytes(bytes, 'musician-forge-web-report.txt', 'Text file', '.txt', () => 'Saved the problem report. Attach it to your email.', { heading: 'The problem report is ready', mime: 'text/plain' });
    if (!saved) this.announcer.say('The problem report was not saved', 'window');
  }
}

const app = new App();
window.musicianForge = app;
app.start();
