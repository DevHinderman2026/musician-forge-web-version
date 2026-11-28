// One table lists each command once (area 6): its id, its web keys, where it
// works, and its Windows key. Handlers, menu item names, aria-keyshortcuts
// and the Keyboard shortcuts help are all made from this table.
//
// Where: 'window' (anywhere in the project window), 'tracks', 'regions',
// 'keyboard' (the musical typing keyboard), 'start' (the start screen too).
// A key is written with Control; on a Mac the help and menus say Command and
// the handler matches the Meta key.

export const IS_MAC = /Mac/.test(navigator.platform) && !/CrOS/.test(navigator.userAgent);

export const SHORTCUTS = [
  // Anywhere in the project window
  { id: 'playStop', key: 'Space', where: 'window', name: 'play or stop', windows: 'Space', once: true },
  { id: 'record', key: 'R', where: 'window', name: 'record', windows: 'R', once: true, letter: true },
  { id: 'goToStart', key: 'Enter', where: 'window', name: 'go to the start of the section, or of the song with All sections on', windows: 'Enter', once: true },
  { id: 'stopAllSound', key: 'Escape', where: 'window', name: 'stop all sound (outside windows; with NVDA or JAWS the first Escape may only leave focus mode)', windows: 'Escape', once: true },
  { id: 'rewind', key: 'Comma', where: 'window', name: 'back one bar', windows: 'comma', code: true },
  { id: 'forward', key: 'Period', where: 'window', name: 'forward one bar', windows: 'period', code: true },
  { id: 'previousBeat', key: 'Shift+Comma', where: 'window', name: 'previous beat', windows: 'Shift+comma', code: true },
  { id: 'nextBeat', key: 'Shift+Period', where: 'window', name: 'next beat', windows: 'Shift+period', code: true },
  { id: 'previousSection', key: 'Control+Comma', where: 'window', name: 'previous section', windows: 'Control+comma', code: true },
  { id: 'nextSection', key: 'Control+Period', where: 'window', name: 'next section', windows: 'Control+period', code: true },
  { id: 'nextArea', key: 'F6', where: 'window', name: 'next area: tracks, regions, keyboard, button groups, status', windows: 'F6' },
  { id: 'previousArea', key: 'Shift+F6', where: 'window', name: 'previous area', windows: 'Shift+F6' },
  { id: 'goTracks', key: 'Control+1', where: 'window', name: 'go to the tracks', windows: 'Control+1' },
  { id: 'goKeyboard', key: 'Control+2', where: 'window', name: 'go to the musical keyboard', windows: 'Control+2' },
  { id: 'goStatus', key: 'Control+3', where: 'window', name: 'go to the status', windows: 'Control+3' },
  { id: 'goKeyboardControls', key: 'Control+4', where: 'window', name: 'go to the keyboard controls', windows: 'Control+4' },
  { id: 'goRegions', key: 'Control+5', where: 'window', name: 'go to the regions', windows: 'Control+5' },
  { id: 'undo', key: 'Control+Z', where: 'window', name: 'undo', windows: 'Control+Z' },
  { id: 'redo', key: 'Control+Y', where: 'window', name: 'redo', windows: 'Control+Y' },
  { id: 'metronome', key: 'Control+K', where: 'window', name: 'metronome on or off', windows: 'Control+K' },
  { id: 'allSections', key: 'Control+Shift+L', where: 'window', name: 'all sections on or off', windows: 'Control+Shift+L' },
  { id: 'countIn', key: 'Control+Shift+C', where: 'window', name: 'count-in: off, 1 bar or 2 bars', windows: 'Control+Shift+C' },
  { id: 'speakPosition', key: 'Control+P', where: 'window', name: 'speak position and song details', windows: 'Control+P' },
  { id: 'speakKeyboard', key: 'Control+J', where: 'window', name: 'speak keyboard settings and chords', windows: 'Control+J' },
  { id: 'instrument', key: 'Control+I', where: 'window', name: 'choose the instrument', windows: 'Control+I' },
  { id: 'newAudioTrack', key: 'Control+U', where: 'window', name: 'new audio track', windows: 'Control+U' },
  { id: 'newPlayer', key: 'Control+Shift+R', where: 'window', name: 'new rhythm player', windows: 'Control+Shift+R' },
  { id: 'importFile', key: 'Control+Shift+I', where: 'window', name: 'import an audio or MIDI file', windows: 'Control+Shift+I' },
  { id: 'trackSettings', key: 'Alt+Enter', where: 'window', name: 'track or region settings', windows: 'Alt+Enter' },
  { id: 'effects', key: 'Control+F', where: 'window', name: 'effects', windows: 'Control+F' },
  { id: 'automation', key: 'Control+Shift+U', where: 'window', name: 'automation', windows: 'Control+Shift+U' },
  { id: 'eventList', key: 'Control+L', where: 'window', name: 'event list', windows: 'Control+L' },
  { id: 'quantize', key: 'Control+Q', where: 'window', name: 'quantize', windows: 'Control+Q', noMac: true },
  { id: 'goToBar', key: 'Control+G', where: 'window', name: 'go to bar', windows: 'Control+G' },
  { id: 'selectMode', key: 'Shift+F8', where: 'window', name: 'selection mode on or off', windows: 'Shift+F8' },
  { id: 'moveTrackUp', key: 'Control+Shift+ArrowUp', where: 'window', name: 'move the selected track up', windows: 'Control+Shift+Up' },
  { id: 'moveTrackDown', key: 'Control+Shift+ArrowDown', where: 'window', name: 'move the selected track down', windows: 'Control+Shift+Down' },
  { id: 'timeSignatures', key: 'Control+Shift+M', where: 'window', name: 'time signature changes', windows: 'Control+Shift+M' },
  { id: 'keyChanges', key: 'Control+Shift+K', where: 'window', name: 'key changes', windows: 'Control+Shift+K' },
  { id: 'sections', key: 'Control+Shift+A', where: 'window', name: 'sections', windows: 'Control+Shift+A' },
  { id: 'chordTrack', key: 'Control+Shift+H', where: 'window', name: 'chord track', windows: 'Control+Shift+H' },
  { id: 'customizeStrips', key: 'Control+Shift+J', where: 'window', name: 'customize the chord strips', windows: 'Control+Shift+J' },
  { id: 'openProject', key: 'Control+O', where: 'window', name: 'open project', windows: 'Control+O' },
  { id: 'saveProject', key: 'Control+S', where: 'window', name: 'save project', windows: 'Control+S' },
  { id: 'saveProjectAs', key: 'Control+Shift+S', where: 'window', name: 'save project as', windows: 'Control+Shift+S' },
  { id: 'exportAudio', key: 'Control+E', where: 'window', name: 'export audio', windows: 'Control+E' },
  { id: 'exportMidi', key: 'Control+Shift+E', where: 'window', name: 'export MIDI file', windows: 'Control+Shift+E' },
  { id: 'audioSettings', key: 'Control+Shift+O', where: 'window', name: 'audio settings', windows: 'Control+Shift+O' },
  { id: 'measureDelay', key: 'Control+Shift+D', where: 'window', name: 'measure the recording delay', windows: 'Control+Shift+D' },
  { id: 'rename', key: 'F2', where: 'window', name: 'rename the track or region', windows: 'F2' },
  { id: 'shortcutsHelp', key: 'F1', where: 'start', name: 'keyboard shortcuts', windows: 'F1' },
  { id: 'layoutsHelp', key: 'Shift+F1', where: 'start', name: 'musical keyboard layouts', windows: 'Shift+F1' },
  // Tracks list
  { id: 'newTrack', key: 'N', where: 'tracks', name: 'new track', windows: 'Control+T', label: 'N', letter: true }, // (Control+T stays with the browser: the web key is N)
  { id: 'mute', key: 'M', where: 'tracks', name: 'mute or unmute', windows: 'M', letter: true },
  { id: 'solo', key: 'S', where: 'tracks', name: 'solo on or off', windows: 'S', letter: true },
  { id: 'volumeDown', key: 'BracketLeft', where: 'tracks', name: 'volume down 5', windows: 'left bracket', code: true },
  { id: 'volumeUp', key: 'BracketRight', where: 'tracks', name: 'volume up 5', windows: 'right bracket', code: true },
  { id: 'panLeft', key: 'Shift+BracketLeft', where: 'tracks', name: 'pan 10 to the left', windows: 'Shift+left bracket', code: true },
  { id: 'panRight', key: 'Shift+BracketRight', where: 'tracks', name: 'pan 10 to the right', windows: 'Shift+right bracket', code: true },
  { id: 'deleteTrack', key: 'Delete', where: 'tracks', name: 'delete the track', windows: 'Delete' },
  { id: 'trackUp', key: 'Control+ArrowUp', where: 'tracks', name: 'move the track up', windows: 'Control+Up' },
  { id: 'trackDown', key: 'Control+ArrowDown', where: 'tracks', name: 'move the track down', windows: 'Control+Down' },
  { id: 'cut', key: 'Control+X', where: 'tracks', name: 'cut', windows: 'Control+X' },
  { id: 'copy', key: 'Control+C', where: 'tracks', name: 'copy', windows: 'Control+C' },
  { id: 'paste', key: 'Control+V', where: 'tracks', name: 'paste', windows: 'Control+V' },
  { id: 'duplicate', key: 'Control+D', where: 'tracks', name: 'duplicate', windows: 'Control+D' },
  { id: 'selectAll', key: 'Control+A', where: 'tracks', name: 'select all', windows: 'Control+A' },
  // Musical keyboard
  { id: 'octaveDown', key: 'Z', where: 'keyboard', name: 'octave down', windows: 'Z', letter: true },
  { id: 'octaveUp', key: 'X', where: 'keyboard', name: 'octave up', windows: 'X', letter: true },
  { id: 'velocityDown', key: 'C', where: 'keyboard', name: 'velocity down', windows: 'C', letter: true },
  { id: 'velocityUp', key: 'V', where: 'keyboard', name: 'velocity up', windows: 'V', letter: true },
  { id: 'nextLayout', key: 'B', where: 'keyboard', name: 'next layout', windows: 'B', letter: true },
];

// The 7 Windows keys the browsers keep, each with its control (area 6).
export const LEFT_OUT = [
  ['Control+N', 'New project', 'File menu, New project; or the start screen\'s New project button'],
  ['Control+W', 'Close project', 'File menu, Close project'],
  ['Control+T', 'New track', 'New track button in the Track group; also N in the Tracks list'],
  ['Control+Shift+T', 'Tempo changes', 'The Tempo changes button in the Song group'],
  ['Control+Shift+N', 'Add a section after this one', 'Song menu, Add a section after this one'],
  ['Control+Shift+W', 'Write automation', 'Write automation check box in the Track group'],
  ['Control+Shift+P', 'Arpeggiator on or off', 'Arpeggiator check box in Keyboard controls; Keyboard menu item'],
];

export function byId(id) { return SHORTCUTS.find((s) => s.id === id); }

// The key as people read it: "Control+K", or "Command+K" on a Mac.
export function keyLabel(id) {
  const s = byId(id);
  if (!s) return '';
  if (s.noMac && IS_MAC) return '';
  let k = s.label || s.windows; // (label: the web key where it is not the Windows one)
  if (IS_MAC) k = k.replace(/Control/g, 'Command');
  return k;
}

// The aria-keyshortcuts value for a control: "Control+K" or "Meta+K".
export function ariaKey(id) {
  const s = byId(id);
  if (!s || (s.noMac && IS_MAC)) return '';
  return IS_MAC ? s.key.replace(/Control/g, 'Meta') : s.key;
}

// Match a keydown event against a shortcut.
export function matches(s, e) {
  const parts = s.key.split('+');
  const main = parts.pop();
  const wantCtrl = parts.includes('Control'), wantShift = parts.includes('Shift'), wantAlt = parts.includes('Alt');
  const ctrl = IS_MAC ? e.metaKey : e.ctrlKey;
  if (ctrl !== wantCtrl || e.shiftKey !== wantShift || e.altKey !== wantAlt) return false;
  if (IS_MAC && e.ctrlKey) return false;
  if (s.noMac && IS_MAC) return false;
  if (s.code) return e.code === main;
  if (s.letter) return (e.key || '').toUpperCase() === main;
  if (main === 'Space') return e.key === ' ' || e.code === 'Space';
  if (main.length === 1 && /[A-Z0-9]/.test(main)) return (e.key || '').toUpperCase() === main || e.code === `Key${main}` || e.code === `Digit${main}`;
  return e.key === main;
}
