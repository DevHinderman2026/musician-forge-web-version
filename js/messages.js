// Every message the workstation speaks or shows lives here (area 5).
// Rule 7 of area 6: a message names a key only if it works in every
// supported browser; otherwise it names the button. The automated check
// (area 9) searches this file for the 7 keys browsers keep for themselves.

import { PACK_WORDS } from './packs.js';

// Whether an error from opening the microphone is the browser saying it cannot bring a microphone into a sound
// engine that runs at another rate (Firefox: "Connecting AudioNodes from AudioContexts with different sample-rate is
// currently not supported").
export function rateProblem(error) {
  return !!error && (error.name === 'NotSupportedError' || /sample.?rate/i.test(String(error.message || '')));
}

export const M = {
  // Screens
  siteTitle: 'Musician Forge Web Edition',
  chooseProject: 'Choose a project',
  loadingInstruments: (pct) => `Loading instruments, ${pct} percent`,
  ready: 'Ready',
  soundPaused: 'Sound was paused by the browser. Press Resume sound.',
  // said when a command has waited a second for the hits in a recording a rhythm player follows
  findingHits: 'Finding the hits in the recording',
  workingOutPitch: 'Working out pitch correction',
  // the guitar packs (js/packs.js keeps their words; decided 24 October 2026)
  silentRegions: (count) => PACK_WORDS.silentRegions(count),
  silentWords: (regions, tracks) => PACK_WORDS.silentWords(regions, tracks),
  packNotLoaded: (pack) => PACK_WORDS.notLoaded(pack),
  pitchRecording: (number, count) => `Recording ${number} of ${count}`,
  pitchCancelled: 'Pitch correction cancelled. Nothing was changed.',
  instrumentsMissing: 'The instrument sounds are not loaded, so instruments are silent. Choose Download the instrument sounds in the Options menu.',

  // Device and browser messages (decided platform support)
  unsupportedDevice: 'Due to compatibility, Musician Forge Web Edition is not supported on iPhones, iPads or Android devices. Please open this page on a Windows computer, a Chromebook or a Mac, in Chrome, Edge or Firefox.',
  unsupportedSafari: 'Due to compatibility, Safari is not supported. Please open this page in Chrome, Edge or Firefox.',
  missingFeatures: 'This browser is missing features Musician Forge Web Edition needs. Please update Chrome, Edge or Firefox to the newest version.',
  macNotice: 'Musician Forge Web Edition works on Mac, but it is tested by the community rather than the developer. Please report any problems.',
  chromebookNotice: 'Musician Forge Web Edition works on Chromebooks, but it is tested by the community rather than the developer. Please report any problems.',
  // (Russell, 28 Nov 2026: the site is supported on Windows, but it is more limited, so it recommends the Windows
  // version there and is the backup for people who cannot install it)
  windowsNotice: 'On a Windows computer, Musician Forge for Windows is recommended: it is the full version, and this web edition is more limited. If you cannot install it on this computer, the web edition is your backup: choose Continue to use it here. Please report any problems.',
  alreadyOpenHeading: 'Musician Forge is already open',
  alreadyOpenText: 'Musician Forge is open in another tab or window of this browser. Use that one, so a project is never changed in two places at once.',

  // Tracks
  noTracksItem: 'No tracks yet. Press N, or use the New track button, to add one.',
  noTrackYet: 'There is no track yet. Use the New track button to add one.',
  noTrackSelected: 'There is no track selected. Choose one in the Tracks list (Control+1), or use the New track button to add one.',
  trackLimit: 'A song can have up to 24 tracks in the web edition',
  aTrackNeedsAName: 'A track needs a name',
  stopRecordingBefore: (what) => `Stop recording before ${what}`,
  audioTrackNoInstrument: (name) => `${name} is an audio track: it plays recordings, so it has no instrument.`,
  audioTrackPressR: (name) => `${name} is an audio track. Press R to record from the microphone.`,
  arpeggiatorIsOff: 'The arpeggiator is off; the Arpeggiator check box in the keyboard controls turns it on',
  deleteTrackQuestion: (name, holds) => `Delete the track ${name}${holds ? ' and its ' + holds : ''}? You can undo this with Control+Z.`,
  deleteTracksQuestion: (n) => `Delete ${n} tracks and everything on them? You can undo this with Control+Z.`,
  deleted: (name) => `Deleted ${name}`,
  deletedTracks: (n) => `Deleted ${n} tracks`,
  added: (desc) => `Added ${desc}`,
  addedAudio: (desc) => `Added ${desc}. Press R to record from the microphone.`,
  muted: 'Muted', unmuted: 'Unmuted', soloOn: 'Solo on', soloOff: 'Solo off',
  mutedTracks: (n) => `Muted ${n} tracks`, unmutedTracks: (n) => `Unmuted ${n} tracks`,
  soloOnTracks: (n) => `Solo on for ${n} tracks`, soloOffTracks: (n) => `Solo off for ${n} tracks`,
  volume: (v) => `Volume ${v}`,
  movedTo: (pos) => `Moved to position ${pos}`,
  alreadyTop: 'Already at the top', alreadyBottom: 'Already at the bottom',
  renamed: (name) => `Renamed to ${name}`,

  // Transport
  startOfSong: 'Start of song',
  startOf: (section) => `Start of ${section}`,
  endOfSong: 'End of song',
  endOfSongStopped: (bar, beat) => `End of song, stopped. Bar ${bar}, beat ${beat}`,
  bar: (n) => `Bar ${n}`,
  barBeat: (bar, beat) => `Bar ${bar}, beat ${beat}`,
  stopped: (bar, beat) => `Stopped, Bar ${bar}, beat ${beat}`,
  play: 'Play',
  // (session.py, toggle_record: pressed while playing, recording starts at once)
  recordOn: (track, countIn, whilePlaying = false) => (whilePlaying ? `Recording on ${track}` : `Record on ${track}${countIn ? `, ${countIn} bar count-in` : ''}`),
  recordedNotes: (n, track) => `Recorded ${n} notes on ${track}`,
  nothingRecorded: 'Nothing was recorded',
  stopBeforeMoving: 'Stop recording before moving the playhead',
  metronomeOn: 'Metronome on', metronomeOff: 'Metronome off',
  allSectionsPlay: 'All sections play', currentSectionLoops: 'Current section loops',
  countIn: (bars) => bars === 0 ? 'Count-in off' : `Count-in ${bars} bar${bars === 1 ? '' : 's'}`,
  allSoundStopped: 'All sound stopped',
  firstSection: 'First section', lastSection: 'Last section',
  sectionBar: (name, bar) => `${name}, bar ${bar}`,
  songNowBars: (n) => `The song is now ${n} bars long`,

  // Areas (F6 ring)
  areaTracks: (n) => `Tracks, ${n} track${n === 1 ? '' : 's'}`,
  areaRegions: (track, n, word) => `Regions of ${track}, ${n} ${word}${n === 1 ? '' : 's'}`,
  areaKeyboard: 'Musical keyboard: the letter keys play notes',
  areaKeyboardControlsShown: (n) => `Keyboard controls, ${n} settings`,
  areaKeyboardControlsHidden: 'Keyboard controls are hidden. Space shows them.',
  areaGroup: (name, buttons, checks) => `${name} group, ${buttons} button${buttons === 1 ? '' : 's'}${checks ? `, ${checks} check box${checks === 1 ? '' : 'es'}` : ''}`,
  areaStatus: 'Status, 11 lines',
  keyboardControlsShown: 'Keyboard controls shown. Tab to reach them.',
  keyboardControlsHidden: 'Keyboard controls hidden',

  // Projects and files (area 7)
  noProjectsItem: 'No projects yet',
  noProjectsYet: 'There are no projects yet. Choose New project, or Open a project file from this computer.',
  noOtherProjects: 'No other projects yet. Open a project file from this computer brings one in.',
  newProject: (title, bpm) => `New project ${title}, ${bpm} BPM`,
  opening: (name) => `Opening ${name}`,
  opened: (name, tracks, place, backup = false, missing = 0) => `Opened ${backup ? 'the backup of ' : ''}${name}, ${tracks} track${tracks === 1 ? '' : 's'}${place ? '. ' + place : ''}${missing ? `. ${missing} recording${missing === 1 ? '' : 's'} could not be found` : ''}`,
  saved: (name) => `Saved ${name}`,
  notSavedStaysOpen: 'Not saved, so the project stays open',
  saveChangesFirst: (name) => `Save changes to ${name} first?`,
  typeAName: 'Type a name for the project',
  nameTaken: (name) => `There is already a project called ${name} in your projects. Replace it?`,
  nameTakenImport: (name) => `There is already a project called ${name} in your projects.`,
  deleteProjectQuestion: (name) => `Delete ${name}? Its recordings are deleted too, and this cannot be undone. To keep a copy, choose No, then Save a copy to a file.`,
  deletedProject: (name) => `Deleted ${name}`,
  readBackMismatch: (name) => `${name} was not saved: reading it back did not give the same project. Your changes are still open. Try again, or use Save a copy to a file.`,
  storageFull: (name) => `There is not enough space in this browser to save ${name}. Delete projects you no longer need, or save a copy to a file and delete it here.`,
  // A take whose file the browser's storage would not take (Windows 0.9.16 says the same of a full disk): until
  // then the take was lost with only "Something went wrong".
  takeNoRoom: 'The recording could not be kept, so this take is lost: there is not enough space in this browser. Delete projects you no longer need, or save a copy to a file and delete it here, then record again.',
  takeNotKept: (reason) => `The recording could not be kept, so this take is lost: the browser would not write its file${reason ? ` (${reason})` : ''}. Record again; if it happens again, reload the page.`,
  damagedOfferBackup: (name) => `${name} could not be opened: the song file is damaged. A backup of the previous save exists. Open the backup instead?`,
  damagedNoBackup: (name) => `${name} could not be opened: the song file is damaged, and there is no backup.`,
  firefoxPersist: 'Firefox will now ask whether this site may keep your projects. Choose Allow, so they are not cleared when the computer is low on space.',
  storageLine: (mb, persisted) => persisted
    ? `Your projects use ${mb}. This browser keeps them until you delete them.`
    : `Your projects use ${mb}. This browser may clear them if the computer runs low on space, so save a copy to a file to keep a song safe.`,
  recoverQuestion: 'Musician Forge was closed with unsaved changes last time, or did not close properly. Recover the project you were working on?',
  recovered: 'Recovered your unsaved project',
  savedCopy: (name, file, size) => `Saved a copy of ${name} as ${file}, ${size}.`,
  copyReadyHeading: 'Your copy is ready',
  copyGoingToDownloads: (file) => `${file} is going to your Downloads folder, or wherever Firefox is set to save downloads.`,
  windowsProjectFile: 'This is a Musician Forge for Windows project. The web edition cannot open it. To bring a song across, export it as a MIDI file in the Windows version, then import that file here.',
  midiNotProject: 'This is a MIDI file. To bring it in, use New track, then Import file.',
  notAProjectFile: 'This is not a Musician Forge Web Edition project file. Nothing was changed.',
  newerFile: (file) => `${file} was saved by a newer Musician Forge Web Edition. Reload the page to get the newest version, then open the file again. The file was not changed.`,
  damagedFile: (file) => `${file} is damaged, so it was not opened. The file was not changed.`,
  tempoNotNumber: 'Type the tempo as a number, such as 120',
  tempoRange: 'Tempo must be between 20 and 400',
  nothingToExport: 'The song has nothing to export yet',
  noNotesToExportMidi: 'The song has no notes to export yet. MIDI files hold notes; recordings on audio tracks go into WAV exports.',
  exportedMidi: (file, tracks, chords) => `Export finished. ${file}: ${tracks} track${tracks === 1 ? '' : 's'}${chords ? ' and the chord track' : ''}.`,
  audioTracksNotInMidi: 'Audio tracks are not in it, since a MIDI file holds notes only.',
  midiPorts: 'More than 15 instrument tracks play, so from the 16th on they use a second MIDI port; a program that ignores MIDI ports plays them on the same channels as the first 15.',
  noRecentProjects: 'No recent projects',

  // Effects and automation
  effectsFull: 'A track can have up to 6 effects in the web edition',
  laneIsOn: (target) => `. The ${target} automation lane is on, so you hear the lane; turn it off with the Automation button in the Track group to hear this`,

  noteLimit: 'A song can have up to 100,000 notes, so this cannot be added.',
  somethingWentWrong: 'Something went wrong. Your work is kept. To report it, open the Help menu, then Contact and reporting problems.',
  // Not yet built in this version
  notYet: (what) => `${what} is not in this version of the web edition yet.`,

  // Status box
  statusAudioPlaceholder: 'Audio: the instrument sounds are not loaded. Options, Download the instrument sounds fetches them.',
  statusAudio: (delayMs, output = '') => `Audio: ${output || "the computer's default output"}, sound delay ${delayMs} millisecond${delayMs === 1 ? '' : 's'}.`,
  statusMicNotAllowed: 'Microphone: not allowed yet',
  statusMic: (name, raw = true) => `Microphone: ${name}, ${raw ? 'raw sound' : 'raw sound not available in this browser'}`,
  statusMicRefused: "Microphone: access refused in this site's browser settings",

  // The microphone (area 3) and the sound (area 1)
  micWillAsk: 'The browser will ask to use the microphone.',
  micRefused: "Microphone access was refused. Allow the microphone in this site's browser settings, then press Record again.",
  micNeeded: 'Recording sound needs a microphone. Choose one in Options, Audio settings.',
  // A browser that gives the microphone but cannot bring its sound to the sound engine: Firefox, when the computer's
  // sound runs at another rate than Musician Forge's 48,000 hertz (rateProblem above tells it by the browser's error).
  micRate: "This browser cannot record here yet: the computer's sound runs at another rate than Musician Forge's 48,000 hertz, and Firefox cannot bring a microphone across. Set the computer's sound output to 48,000 hertz in its sound settings, then load this page again; or use Chrome or Edge.",
  // said once, before the first recording with a built-in microphone whose level was never set (Windows 0.9.15,
  // Session.BUILT_IN_WORDS; js/micsetup.js)
  builtInMicrophone: "Recording with the computer's built-in microphone. If it sounds quiet, Options, Audio settings, Set the microphone level sets it while you sing.",
  restartingSound: (pct) => `Restarting the sound, ${pct} percent`,
  soundDelayNow: (ms) => `Sound delay is now ${ms} millisecond${ms === 1 ? '' : 's'}.`,
  soundNowOnDefault: "Sound now on the computer's default output",
  outputDisconnected: (name) => `${name} was disconnected. Sound now on the computer's default output.`,
  outputNotOpened: (name) => `${name} could not be opened. Sound now on the computer's default output.`,
  struggling: 'The computer is struggling to play this many tracks. Muting some tracks or exporting may help.',
  statusAnnounceNotify: 'Announcements: through your screen reader, as notifications.',
  statusAnnounceLive: 'Announcements: through your screen reader, by live regions.',
};

// Keys the supported browsers keep for themselves (area 6). A message that
// names one of these fails the automated check.
export const LEFT_OUT_KEYS = ['Control+N', 'Control+W', 'Control+T', 'Control+Shift+T', 'Control+Shift+N', 'Control+Shift+W', 'Control+Shift+P'];
