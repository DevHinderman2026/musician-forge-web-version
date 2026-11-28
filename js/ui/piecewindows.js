// The Piece settings and Step pattern windows (area 4): one piece of a rhythm player (a kit piece of Anvil's, or the
// part of Bellows, Ember, Spark or Hammer), with Windows' controls, order and words (ui/music_dialogs.py,
// PieceSettingsDialog and StepPatternDialog). Every change is heard at once and is one undo step; Control+Z and
// Control+Y work here, and the web edition adds Undo and Redo buttons.

import { ListBox, openDialog, buttonRow, field, select, slider, checkBox, setUnavailable, blockWhenUnavailable, showMessage } from './widgets.js';
import * as C from '../players/core.js';
import * as pp from '../players/pieces.js';
import { PlayerError } from '../players/session.js';
import { wholeBars } from '../players/perform.js';
import { R } from '../regions.js';
import { Refusal } from '../refusal.js';

const OCTAVE_CHOICES = [[-2, 'Two octaves down'], [-1, 'One octave down'], [0, 'As the style plays it'], [1, 'One octave up'], [2, 'Two octaves up']];
// what a hand-made drum piece's steps decide instead (unavailable while it is hand-made)
const STEPS_DECIDE = ['pattern', 'time', 'ghosts', 'ghost_level'];
const GONE = 'This region is no longer a rhythm player, so the window closed';
const HAND_MADE_REASON = 'the hand-made steps set this, until Back to the pattern';
const REGION_LEVEL_LABEL = "This region's own loudness for this piece, from an older version, in percent (50 is none; the kit's loudness is in Track settings)";
const capital = (words) => words[0].toUpperCase() + words.slice(1);
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
function readOnlyText(value, rows = 3) { const t = document.createElement('textarea'); t.readOnly = true; t.rows = rows; t.value = value; return t; }

// What the two windows share: they find their region again after an undo or redo (by where it starts, as the editor
// does), make their changes as undo steps, and say words after what the screen reader reads by itself.
function regionWindow(pw, trackId, firstIndex) {
  const app = pw.app, ps = app.players, a = app.announcer;
  const track = () => app.song.tracks.find((t) => t.id === trackId);
  const regionStart = track().note_regions[firstIndex][R.START];
  const w = {
    app, ps, index: firstIndex,
    track,
    region: () => track().note_regions[w.index],
    stillThere() { const i = ps.indexAt(trackId, regionStart); if (i === null) return false; w.index = i; return true; },
    say: (text) => { if (text) a.say(text, 'pressed'); },
    // after the screen reader has read the control or the list item that changed, not over it
    sayAfter: (text) => { if (text) setTimeout(() => a.say(text, 'news'), 150); },
    applied() { pw.markChanged(); pw.refreshTracks(); pw.refreshRegions(w.index); },
    // One change to one piece, as one undo step (moving one slider several times in a row is a single step). Returns
    // what the session answered, or null after showing why the change was refused.
    update(pieceKey, changes) {
      const last = pw.lastMerge; // (snapshot() forgets it)
      pw.snapshot('piece settings');
      let result;
      try { result = ps.updatePiece(trackId, w.index, pieceKey, changes); } catch (e) {
        pw.dropSnapshot();
        if (e instanceof PlayerError || e instanceof Refusal) { showMessage(e.message); return null; }
        throw e;
      }
      if (!result.changed) { pw.dropSnapshot(); return result; }
      const merged = !!result.merge && last === result.mergeKey && pw.undoStack.length > 1;
      pw.relabel(result.label);
      w.applied();
      if (merged) pw.dropSnapshot();
      pw.lastMerge = result.merge ? result.mergeKey : null;
      return result;
    },
    playRegion() { const r = w.region(); if (!app.engine.running) return app.soundPaused(); return app.transport.playSpan(r[R.START], r[R.END]); },
  };
  return w;
}

// ---- Piece settings ---------------------------------------------------------------------------------------
export function pieceSettingsDialog(pw, trackId, firstIndex, pieceKey) {
  const w = regionWindow(pw, trackId, firstIndex), ps = w.ps;
  const piece = pp.PIECE_BY_KEY[pieceKey];
  const part = piece.kind === 'part';
  const first = ps.settings(trackId, w.index);
  const player = C.PLAYERS[first.player];
  const kit = ps.kitProgram(trackId), kitNotes = ps.kitNotes(trackId);
  const full = () => ps.pieceSettings(trackId, w.index, pieceKey);
  const hasSounds = () => part || pp.kitVoices(piece, kitNotes).length > 0;
  const shortName = (words) => words.split(': ')[0]; // "Variation 3's: ride on every beat" is "Variation 3's"
  return openDialog(`${part ? 'The part' : piece.name}: ${player.name} on ${w.track().name}`, (body, done, dialog) => {
    let filling = false, closed = false, options = [];
    const start = full();
    const choices = {}, checks = {}, numbers = {};
    const about = field(body, 'This piece now', readOnlyText('', 3));
    const check = (key, label) => { checks[key] = checkBox(body, label, false); };
    const choice = (key, label, pairs) => { choices[key] = { el: field(body, label, select(pairs.map(([value, words]) => [value, capital(words)]), undefined)), values: pairs.map(([value]) => value) }; };
    if (!part) check('on', 'Play this piece');
    // The ride and the hi-hat take turns on the drummers a person plays: the other cymbal's check box is here too,
    // right after this piece's, so both hands are in reach of Tab. Both are read back from the session after every
    // change, never guessed: ticking one unticks the other.
    let partnerKey = null, partner = null;
    const partners = part ? [] : pp.takesTurns(first.style, pieceKey);
    if (partners.length) {
      partnerKey = partners[0];
      const names = pp.TURN_NAMES;
      partner = checkBox(body, `Play the ${names[partnerKey]} (the ${names[pieceKey]} and the ${names[partnerKey]} take turns)`, false);
    }
    const pattern = field(body, 'Pattern', select([], undefined));
    // No Complexity of its own any more (Windows 0.9.15; Russell, 16 Nov 2026: "just be able to switch the pattern of
    // the kit piece ... a drummer has 2 hands"; the other players' part too). The region's Complexity still decides
    // how busy the whole player is. A piece or part given its own Complexity in an older version keeps playing that
    // way, says so here, and can be put back to play as the style does.
    const what = part ? 'part' : 'piece';
    let busyNote = null, busyReset = null;
    if (start.busy !== pp.BUSY_DEFAULT) {
      busyNote = field(body, 'Complexity from an older version', readOnlyText('', 2));
      [busyReset] = buttonRow(body, [{ label: `Play this ${what} as the style does`, run: () => run(playAsTheStyleDoes) }]);
      blockWhenUnavailable(busyReset, w.say);
    }
    // Each kind's own extras (pieces.js, EXTRAS); what the taking of turns keeps for itself has no control here.
    const extras = (pp.EXTRAS[piece.kind] || []).filter((key) => !pp.TURN_KEYS.includes(key));
    if (extras.includes('time')) choice('time', 'Time', pp.TIME);
    if (extras.includes('ghosts')) choice('ghosts', 'Ghost notes', pp.GHOSTS);
    if (extras.includes('ghost_level')) numbers.ghost_level = field(body, 'Ghost note loudness in percent (50 as the style plays them; more is bigger)', slider(0, 100, pp.LEVEL_DEFAULT, (v) => `${v} percent`));
    if (extras.includes('rim')) choice('rim', 'Rim click (cross-stick) instead of the snare', pp.RIM_CHOICES);
    if (extras.includes('openness')) choice('openness', 'How open the hi-hat is', pp.OPENNESS);
    if (extras.includes('open_offbeats')) check('open_offbeats', 'Open the hi-hat on the and of each beat');
    if (extras.includes('in_fills')) check('in_fills', 'Play the toms in fills (off: the fills use the snare)');
    if (extras.includes('when')) choice('when', 'When a crash comes', pp.WHEN);
    if (extras.includes('which')) {
      // only the kit's own cymbals; one chosen with another kit stays listed and says which cymbal plays it instead
      const which = pp.whichChoices(kitNotes).map(([key]) => [key, pp.whichWords(key, kit)]);
      if (!which.some(([key]) => key === start.which)) which.push([start.which, pp.whichWords(start.which, kit) + pp.missingWords((pp.WHICH.find(([key]) => key === start.which) || [null, []])[1], kitNotes, kit)]);
      choice('which', 'Which cymbal', which);
    }
    if (extras.includes('ride_sound')) {
      const pairs = [];
      for (const [key, words, note] of pp.RIDE_SOUNDS) {
        if (kitNotes === null || kitNotes.has(note)) pairs.push([key, words]);
        else if (key === start.ride_sound) pairs.push([key, words + pp.missingWords(note, kitNotes, kit)]);
      }
      choice('ride_sound', 'Which ride', pairs);
    }
    if (extras.includes('bell') && (kitNotes === null || kitNotes.has(C.RIDE_BELL) || start.bell)) check('bell', 'Play the bell on the beats');
    if (part) {
      check('chords', "Follow the chord track (off: the key's own chord)");
      choice('octave', 'Octave', OCTAVE_CHOICES);
      choice('length', 'Note length', pp.LENGTHS);
      check('root_only', 'Play the root only');
      check('passing', 'Add passing notes into each chord change');
    }
    // A kit piece's loudness is the drummer track's (Track settings), so a kit piece's window has none, unless this
    // region has one of its own (it still plays, on top of the track's, and the slider is here so it can be put back
    // to 50). The part of the other players keeps its Loudness here always.
    const ownLoudness = part || start.level !== pp.LEVEL_DEFAULT;
    if (ownLoudness) numbers.level = field(body, part ? 'Loudness of this piece in percent (50 is as the style plays it, 100 the loudest, 0 silent)' : REGION_LEVEL_LABEL, slider(0, 100, pp.LEVEL_DEFAULT, (v) => `${v} percent`));
    const [stepsButton] = buttonRow(body, [{ label: 'Step pattern...', run: () => run(openSteps) }]);
    const [clearButton] = buttonRow(body, [{ label: 'Back to the pattern (the hand-made steps go)', run: () => run(backToPattern) }]);
    const controls = () => ({ pattern, ...numbers, ...Object.fromEntries(Object.entries(choices).map(([key, c]) => [key, c.el])) });
    for (const el of [...Object.values(controls()), ...Object.values(checks), ...(partner ? [partner] : [])]) blockWhenUnavailable(el, w.say);
    stepsButton.id = `${dialog.id}-steps`; clearButton.id = `${dialog.id}-clear`;
    if (busyReset) busyReset.id = `${dialog.id}-busy`;

    const close = (words) => { if (closed) return; closed = true; done(true); if (words) setTimeout(() => w.app.announcer.say(words, 'window'), 50); };
    const closeIfGone = () => { if (closed) return true; if (w.stillThere()) return false; close(GONE); return true; };
    const patternOptions = () => {
      const s = ps.settings(trackId, w.index);
      if (part) return pp.partPatternOptions(player, s.style, s.variation);
      // the region's fastest tempo: above it, no sixteenth-note patterns on the ride
      const region = w.region();
      const tempo = C.fastestTempo(C.timelineOf(w.app.song), region[R.START], region[R.END]);
      return pp.drumPatternOptions(s.style, s.variation, pieceKey, C.DRUM_STYLES, kit, kitNotes, tempo, full().pattern);
    };
    const fill = () => {
      const now = full();
      filling = true;
      try {
        let text = ps.describePiece(trackId, w.index, pieceKey);
        if (now.steps) {
          text += `. Your steps set its rhythm and each step's loudness${part ? '' : ', so Pattern, Time and Ghost notes are unavailable until Back to the pattern'}`
            + `${ownLoudness ? '; Loudness now changes only what comes by itself (fills, and crashes where the region starts and after fills)' : ''}`;
        }
        options = patternOptions();
        if (!options.some(([key]) => key === now.pattern)) options.splice(1, 0, [now.pattern, 'The pattern chosen before']); // chosen from a list that has changed since
        // The list says only which pattern ("Variation 3's", "Eighth notes"); what it plays is in This piece now.
        const names = options.map(([, words]) => shortName(words));
        const chosen = options.find(([key]) => key === now.pattern)[1];
        if (shortName(chosen) !== chosen && !chosen.endsWith('none in the groove') && !chosen.endsWith('plays it: off')) text += `. Pattern: ${chosen}`;
        if (about.value !== text) about.value = text;
        if ([...pattern.options].map((o) => o.textContent).join('\n') !== names.join('\n')) { // only when it changed, so the screen reader is not disturbed
          pattern.replaceChildren();
          names.forEach((name, i) => { const o = document.createElement('option'); o.value = String(i); o.textContent = name; pattern.appendChild(o); });
        }
        pattern.value = String(options.findIndex(([key]) => key === now.pattern));
        for (const [key, c] of Object.entries(choices)) c.el.selectedIndex = Math.max(0, c.values.indexOf(now[key]));
        for (const [key, el] of Object.entries(checks)) el.checked = !!now[key];
        if (partner) { // the other cymbal's toggle as the session has it now
          partner.checked = !!ps.pieceSettings(trackId, w.index, partnerKey).on;
          // unavailable if an undo in here changed the style to a drum machine, where the two do not take turns
          const turns = pp.takesTurns(ps.settings(trackId, w.index).style, pieceKey).length > 0;
          if (!turns && document.activeElement === partner) checks.on.focus();
          setUnavailable(partner, turns ? '' : 'the ride and the hi-hat do not take turns in this style');
        }
        for (const [key, el] of Object.entries(numbers)) if (Number(el.value) !== now[key]) { el.value = String(now[key]); el.setAttribute('aria-valuetext', `${now[key]} percent`); }
        const decided = now.steps && !part ? STEPS_DECIDE : [];
        const all = controls();
        // about to become unavailable: the focus goes somewhere useful first
        if (decided.some((key) => all[key] && document.activeElement === all[key])) stepsButton.focus();
        for (const [key, el] of Object.entries(all)) {
          setUnavailable(el, decided.includes(key) ? HAND_MADE_REASON : (key === 'ghost_level' && now.ghosts === 'none' ? 'while Ghost notes is No ghost notes' : ''));
        }
        if (busyNote) {
          const oldBusy = now.busy !== pp.BUSY_DEFAULT;
          const words = oldBusy ? `This ${what} has its own Complexity of ${now.busy} percent from an older version, so it plays ${now.busy > pp.BUSY_DEFAULT ? 'busier' : 'simpler'} than the style does.` : `This ${what} plays as the style does.`;
          if (busyNote.value !== words) busyNote.value = words;
          if (!oldBusy && document.activeElement === busyReset) busyNote.focus(); // about to be unavailable: the focus goes somewhere useful first
          setUnavailable(busyReset, !oldBusy ? `this ${what} already plays as the style does` : now.steps && !part ? HAND_MADE_REASON : '');
        }
        setUnavailable(stepsButton, hasSounds() ? '' : `this kit has no ${piece.name.toLowerCase()} sounds`);
        if (!now.steps && document.activeElement === clearButton) stepsButton.focus();
        setUnavailable(clearButton, now.steps ? '' : 'there are no hand-made steps');
      } finally { filling = false; }
    };
    // Run a command of the window's own; a refusal is shown, and the window re-reads the region afterwards.
    async function run(action) {
      if (closeIfGone()) return;
      try { await action(); } catch (e) { if (e instanceof PlayerError || e instanceof Refusal) await showMessage(e.message); else throw e; }
      if (!closeIfGone()) fill();
    }
    const update = (key, changes) => {
      if (filling || closeIfGone()) return;
      const result = w.update(key, changes);
      fill(); // (after a refusal too: the check box or list goes back to what the piece really is)
      // Play this piece or a Pattern turned the ride or the hi-hat off or back on: said briefly ("Ride on, hi-hat
      // off"), after the screen reader has read the check box's new state or the Pattern list's new choice. Nothing
      // more is said: the lists, check boxes and sliders are read by the screen reader as they change.
      // (several regions together: how many could not take the change is said too)
      if (result) w.sayAfter([ps.turnWords, ps.stayedWords].filter(Boolean).join('. '));
    };
    const change = (changes) => update(pieceKey, changes);
    async function openSteps() {
      if (!hasSounds()) throw new PlayerError(`This kit has no ${piece.name.toLowerCase()} sounds, so there are no steps to set.`);
      await stepPatternDialog(pw, trackId, w.index, pieceKey);
      stepsButton.focus();
    }
    // The piece or part's Complexity from an older version goes: it plays as the style does (Windows 0.9.15), one
    // undo step.
    function playAsTheStyleDoes() {
      if (busyReset.getAttribute('aria-disabled') === 'true') return w.say(`Unavailable: ${busyReset.dataset.reason}`);
      busyNote.focus(); // the button is unavailable once it is done
      const result = w.update(pieceKey, { busy: pp.BUSY_DEFAULT });
      fill();
      if (result) w.sayAfter([result.text, ps.stayedWords].filter(Boolean).join('. '));
      return undefined;
    }
    function backToPattern() {
      if (!full().steps) return w.say('Unavailable: there are no hand-made steps');
      stepsButton.focus(); // Back to the pattern is unavailable once the steps are gone
      const result = w.update(pieceKey, { steps: null });
      fill();
      // after the screen reader has read the Step pattern button the focus went to, not cut off by it
      if (result) w.sayAfter([result.text, ps.stayedWords].filter(Boolean).join('. '));
      return undefined;
    }
    const undo = async (redo) => {
      await pw.cmd(redo ? 'redo' : 'undo', 'pressed');
      if (!closeIfGone()) fill();
    };
    const available = (el) => el.getAttribute('aria-disabled') !== 'true';
    pattern.addEventListener('change', () => { const here = Number(pattern.value); if (available(pattern) && here >= 0 && here < options.length) change({ pattern: options[here][0] }); });
    for (const [key, el] of Object.entries(numbers)) el.addEventListener('input', () => { if (available(el)) change({ [key]: Number(el.value) }); });
    for (const [key, c] of Object.entries(choices)) c.el.addEventListener('change', () => { const here = c.el.selectedIndex; if (available(c.el) && here >= 0 && here < c.values.length) change({ [key]: c.values[here] }); });
    for (const [key, el] of Object.entries(checks)) el.addEventListener('change', () => change({ [key]: el.checked }));
    // The other cymbal's toggle: the same as Space on it in the Kit pieces list, one undo step with what it does to
    // this piece.
    if (partner) partner.addEventListener('change', () => { if (available(partner)) update(partnerKey, { on: partner.checked }); });
    buttonRow(body, [{ label: 'Undo', run: () => undo(false) }, { label: 'Redo', run: () => undo(true) }, { label: 'Close', run: () => close() }]);
    dialog.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k === 'z' || k === 'y') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) undo(k === 'y'); }
    });
    fill();
    return checks.on || pattern;
  });
}

// ---- Step pattern ------------------------------------------------------------------------------------------
// A piece's steps one by one. Each step is read with where it is in the bar, whether it plays, its sounds and their
// loudness. Space turns a step on or off, Left and Right choose its sound, Page Up and Page Down its loudness. Every
// change is heard at once and is one undo step; it makes the piece hand-made, which Reforge keeps and a change of
// variation resets after a warning. Until something is changed, the steps shown are what the piece plays now
// (without fills), so changing one step changes only that step.
const STEP_LENGTHS = [1, 2, 3, 4];
const STEP_OFF = 'This step is off. Space, or Turn the step on or off, turns it on.';
const STEPS_NOTE = 'Up and Down move one step; the buttons under the list do what its keys do. Until you change a step, this shows what the piece plays now. '
  + 'Changing a step makes the piece hand-made: Reforge keeps it, and the pattern repeats through the whole region. Crashes where the region starts and after fills still come by themselves. '
  + 'At the end of a phrase a fill still takes over the snare, claps and toms (the kick, hi-hat, hi-hat pedal, ride and shaker keep your steps): set Fill amount to 0 to hear only your steps.';

export function stepPatternDialog(pw, trackId, firstIndex, pieceKey) {
  const w = regionWindow(pw, trackId, firstIndex), ps = w.ps;
  const piece = pp.PIECE_BY_KEY[pieceKey];
  const part = piece.kind === 'part';
  const playerKey = ps.settings(trackId, w.index).player;
  const kit = ps.kitProgram(trackId), kitNotes = ps.kitNotes(trackId);
  const sounds = pp.soundNames(piece, playerKey, kit, kitNotes); // [[sound, words]]
  const values = sounds.map(([value]) => value);
  const layout = wholeBars(C.timelineOf(w.app.song), w.region()[R.START], w.region()[R.END]); // bar 1: the first whole one
  const regionBars = layout.length, barSteps = layout[0].steps, beatSteps = layout[0].beat_steps;
  const name = part ? 'the part' : piece.name;
  return openDialog(`Step pattern: ${capital(name)}`, (body, done, dialog) => {
    let closed = false, handMade = false, steps = { bars: [[]] };
    let lastVelocity = 100, lastSound = null;
    const turnedOff = new Map(); // "bar,step" -> its sounds, so Space brings back exactly what it turned off
    const length = field(body, 'Pattern length', select(STEP_LENGTHS.map((n) => [n, plural(n, 'bar')]), 1));
    const listEl = document.createElement('div'); listEl.id = `${dialog.id}-steps`;
    field(body, 'Steps (Space: on or off; Left and Right: the sound; Page Up and Page Down: loudness)', listEl);
    const KEYS = { ' ': 'toggle', ArrowLeft: 'previous', ArrowRight: 'next', PageUp: 'louder', PageDown: 'softer' };
    const lb = new ListBox(listEl, {
      ownKeys: ['PageUp', 'PageDown'],
      onActivate: () => false,
      onKey: (e, here) => {
        const k = (e.key || '').toLowerCase();
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (k === 'c' || k === 'v')) { if (!e.repeat) run(k === 'c' ? copy : paste); return true; }
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
        const what = KEYS[e.key];
        if (!what) return false;
        stepAction(what, here);
        return true;
      },
    });
    // the list's keys as buttons too, for the step the list is on (every feature reachable with Tab)
    buttonRow(body, [
      { label: 'Turn the step on or off (Space)', run: () => stepAction('toggle', lb.index) },
      { label: 'Previous sound (Left)', run: () => stepAction('previous', lb.index) },
      { label: 'Next sound (Right)', run: () => stepAction('next', lb.index) },
    ]);
    buttonRow(body, [{ label: 'Louder (Page Up)', run: () => stepAction('louder', lb.index) }, { label: 'Softer (Page Down)', run: () => stepAction('softer', lb.index) }]);
    const buttons = buttonRow(body, [
      { label: 'Copy steps', run: () => run(copy) }, { label: 'Paste steps', run: () => run(paste) }, { label: 'Clear every step', run: () => run(clear) },
      { label: 'Back to the pattern', run: () => run(backToPattern) }, { label: 'Play the region', run: () => run(() => w.playRegion()) },
      { label: 'Undo', run: () => undo(false) }, { label: 'Redo', run: () => undo(true) }, { label: 'Close', run: () => close() },
    ]);
    const patternButton = buttons[3];
    patternButton.id = `${dialog.id}-pattern`;
    const note = document.createElement('p'); note.className = 'hint'; note.textContent = STEPS_NOTE;
    body.appendChild(note);

    const close = (words) => { if (closed) return; closed = true; done(true); if (words) setTimeout(() => w.app.announcer.say(words, 'window'), 50); };
    const closeIfGone = () => { if (closed) return true; if (w.stillThere()) return false; close(GONE); return true; };
    // The steps: the hand-made ones, or else what the piece plays in the region's first bars (up to four, or
    // `bars`), so changing one step changes only that step in those bars.
    const load = (bars = null) => {
      handMade = !!ps.pieceSettings(trackId, w.index, pieceKey).steps;
      steps = structuredClone(handMade ? ps.pieceSteps(trackId, w.index, pieceKey) : ps.pieceSteps(trackId, w.index, pieceKey, bars || Math.min(pp.MAX_STEP_BARS, regionBars)));
    };
    const afterChange = () => { load(handMade ? null : steps.bars.length); refresh(); };
    const positions = () => { const out = []; for (let bar = 0; bar < steps.bars.length; bar++) for (let step = 0; step < barSteps; step++) out.push([bar, step]); return out; };
    const itemsAt = (bar, step) => steps.bars[bar].filter((item) => item[0] === step); // none when it is off; a drum step can have several
    const soundWords = (sound) => {
      const found = sounds.find(([value]) => value === sound);
      if (found) return found[1];
      // a sound the style plays that this kit does not have
      return typeof sound === 'number' ? pp.noteName(sound, kit) + pp.missingWords(sound, kitNotes, kit) : (pp.SOUND_NAMES[sound] || String(sound));
    };
    // 'Bar 1, step 3, the and of one: on, kick, loudness 90'
    const describe = (bar, step) => {
      const where = `Bar ${bar + 1}, step ${step + 1}, ${pp.stepWords(step, beatSteps)}`;
      const items = itemsAt(bar, step);
      if (!items.length) return `${where}: off`;
      if (items.length > 1) return `${where}: on, ${pp.joinWords(items.map((item) => `${soundWords(item[2])} at ${item[1]}`))}`;
      const item = items[0];
      if (sounds.length > 1 || part) return `${where}: on, ${soundWords(item[2])}, loudness ${item[1]}`;
      return `${where}: on, loudness ${item[1]}`;
    };
    const refresh = (here = null) => {
      here = here === null ? lb.index : here;
      const items = positions().map(([bar, step]) => describe(bar, step));
      lb.showItems(items, Math.max(0, Math.min(here, items.length - 1)));
      length.value = String(STEP_LENGTHS.includes(steps.bars.length) ? steps.bars.length : 1);
      if (!handMade && document.activeElement === patternButton) lb.focus(); // about to become unavailable: the focus stays on the steps
      setUnavailable(patternButton, handMade ? '' : 'there are no hand-made steps');
    };
    const sorted = (items) => [...items].sort((x, y) => x[0] - y[0] || (part ? 0 : x[2] - y[2]));
    // Store the steps as the piece's hand-made steps (one undo step), then say the step that changed (and, the first
    // time, that the pattern now repeats through the region). also: what the command itself says ("Pasted 2 bars of
    // steps"), said in the same message, so that neither cuts the other off.
    const commit = (speakIndex = null, also = '') => {
      const firstTime = !handMade;
      const wasOn = part || ps.pieceSettings(trackId, w.index, pieceKey).on;
      const inList = listEl.contains(document.activeElement);
      const result = w.update(pieceKey, { steps });
      if (!result) { load(handMade ? null : steps.bars.length); refresh(); return; }
      // steps for the ride turn the hi-hat off, and the other way round (one hand, one cymbal)
      const turns = ps.turnWords, stayed = ps.stayedWords;
      handMade = !!ps.pieceSettings(trackId, w.index, pieceKey).steps;
      steps = structuredClone(ps.pieceSteps(trackId, w.index, pieceKey));
      refresh(lb.index);
      let words = '', extra = '';
      if (speakIndex !== null) {
        const [bar, step] = positions()[speakIndex];
        words = describe(bar, step);
        if (firstTime) {
          extra = `${part ? 'The part' : piece.name} is hand-made now`;
          const count = steps.bars.length;
          if (regionBars > count) extra += `; its ${count} bar${count === 1 ? '' : 's'} repeat${count === 1 ? 's' : ''} through the region's ${regionBars} bars`;
        }
      }
      // a piece turned off by hand that is given steps is turned on, said briefly: "Kick on", or "Ride on, hi-hat
      // off" when the ride and the hi-hat take turns
      let turn = '';
      if (turns) turn = turns;
      else if (!wasOn && ps.pieceSettings(trackId, w.index, pieceKey).on) turn = `${piece.name} on`;
      extra = [extra, turn, stayed].filter(Boolean).join('. ');
      // in the list, the screen reader reads the step's new line itself: only what it does not say, after it; from
      // a button, the step's words too
      w.sayAfter([speakIndex !== null && !inList ? words : '', also, extra].filter(Boolean).join('. '));
    };
    async function run(action) {
      if (closeIfGone()) return;
      try { await action(); } catch (e) { if (e instanceof PlayerError || e instanceof Refusal) await showMessage(e.message); else throw e; }
      if (!closeIfGone()) afterChange();
    }
    // What the list's keys and the buttons under it do to the step at line `here`.
    function stepAction(what, here) {
      if (!(here >= 0 && here < positions().length)) return w.say('Choose a step in the list first');
      const action = { toggle: () => toggleStep(here), previous: () => nextSound(here, -1), next: () => nextSound(here, 1), louder: () => louder(here, 10), softer: () => louder(here, -10) }[what];
      return run(action);
    }
    function toggleStep(here) {
      const [bar, step] = positions()[here];
      const items = itemsAt(bar, step);
      let row = steps.bars[bar];
      if (items.length) {
        turnedOff.set(`${bar},${step}`, items.map((item) => [...item]));
        row = row.filter((item) => !items.includes(item));
      } else {
        let back = turnedOff.get(`${bar},${step}`) || null;
        turnedOff.delete(`${bar},${step}`);
        if (back === null) back = [[step, lastVelocity, values.includes(lastSound) ? lastSound : values[0]]];
        row = sorted([...row, ...back]);
      }
      steps.bars[bar] = row;
      commit(here);
    }
    function nextSound(here, direction) {
      const [bar, step] = positions()[here];
      const items = itemsAt(bar, step);
      if (!items.length) return w.say(STEP_OFF);
      if (values.length === 1 && items.length === 1) return w.say(`${piece.name} has one sound`);
      const at = Math.max(0, values.indexOf(items[0][2]));
      const sound = items.length === 1 ? values[(((at + direction) % values.length) + values.length) % values.length] : values[at];
      const loudness = Math.max(...items.map((item) => item[1]));
      steps.bars[bar] = sorted([...steps.bars[bar].filter((item) => item[0] !== step), [step, loudness, sound]]);
      lastSound = sound;
      return commit(here);
    }
    function louder(here, change) {
      const [bar, step] = positions()[here];
      const items = itemsAt(bar, step);
      if (!items.length) return w.say(STEP_OFF);
      for (const item of items) item[1] = Math.max(1, Math.min(127, item[1] + change));
      lastVelocity = Math.max(...items.map((item) => item[1]));
      return commit(here);
    }
    // Another pattern length: hand-made bars are repeated or cut; until then, the region's own bars are shown
    // (nothing becomes hand-made until a step is changed).
    function setLength() {
      const bars = Number(length.value) || 1;
      const current = steps.bars;
      if (bars === current.length) return;
      if (!handMade) {
        load(bars); refresh();
        w.sayAfter(`Showing ${plural(bars, 'bar')} of what the piece plays`);
        return;
      }
      steps = { bars: Array.from({ length: bars }, (_, k) => current[k % current.length].map((item) => [...item])) };
      commit(null, `The pattern is ${plural(bars, 'bar')} long`);
    }
    function copy() {
      ps.stepsClipboard = { piece: pieceKey, player: playerKey, bars: steps.bars.map((bar) => bar.map((item) => [...item])) };
      w.say(`Copied the steps of ${plural(steps.bars.length, 'bar')}`);
    }
    function paste() {
      const clip = ps.stepsClipboard;
      if (!clip) throw new PlayerError('Copy some steps first (Copy steps, or Control+C in a step pattern)');
      const bars = [];
      for (const bar of clip.bars.slice(0, pp.MAX_STEP_BARS)) {
        const found = new Map();
        for (const item of bar) {
          if (item[0] >= barSteps) continue;
          const sound = values.includes(item[2]) ? item[2] : values[0]; // another piece's sound: this one's first
          const key = part ? `${item[0]}` : `${item[0]},${sound}`;
          if (!found.has(key) || item[1] > found.get(key)[1]) found.set(key, [item[0], item[1], sound]);
        }
        bars.push(sorted([...found.values()]));
      }
      steps = { bars: bars.length ? bars : [[]] };
      commit(null, `Pasted ${plural(steps.bars.length, 'bar')} of steps`);
    }
    function clear() {
      steps = { bars: steps.bars.map(() => []) };
      commit(null, 'Every step is off');
    }
    function backToPattern() {
      if (!handMade) return w.say('Unavailable: there are no hand-made steps');
      lb.focus(); // Back to the pattern is unavailable once the steps are gone
      const result = w.update(pieceKey, { steps: null });
      if (result) w.sayAfter([result.text, ps.stayedWords].filter(Boolean).join('. '));
      load(); refresh();
      return undefined;
    }
    const undo = async (redo) => {
      await pw.cmd(redo ? 'redo' : 'undo', 'pressed');
      if (!closeIfGone()) afterChange();
    };
    length.addEventListener('change', () => run(setLength));
    dialog.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k === 'z' || k === 'y') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) undo(k === 'y'); }
    });
    load();
    refresh(0);
    return listEl;
  });
}
