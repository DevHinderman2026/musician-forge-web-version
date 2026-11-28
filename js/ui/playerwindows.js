// The rhythm player windows (area 4): New rhythm player and the Player
// editor, with Windows' controls, order and words.

import { ListBox, openDialog, buttonRow, field, select, slider, checkBox, numberBox, parseNumber, markInvalid, clearInvalid, setUnavailable, blockWhenUnavailable, showMessage, askYesNo, wholeNumberIn } from './widgets.js';
import { chooseInstrumentDialog } from './dialogs.js';
import { pieceSettingsDialog } from './piecewindows.js';
import * as pp from '../players/pieces.js';
import * as C from '../players/core.js';
import * as pv from '../players/variations.js';
import { availablePlayers, HAMMER_NOTE, FOLLOW_CHOICES, FOLLOW_NAMES, REFORGE_WORDS, HandMadeSteps, PlayerError } from '../players/session.js';
import * as S from '../song.js';
import { percentLabel } from '../effects.js';
import { R } from '../regions.js';
import { Refusal } from '../refusal.js';
import { NOTE_LIMIT } from '../edits.js';

const SLIDERS = [
  ['intensity', 'Intensity (how hard it plays: softer or heavier, never more notes)'],
  ['complexity', 'Complexity (how busy: how many notes, extra notes and variations)'],
  ['fills', 'Fill amount (0 none, from 1 every 8th bar, 40 every 4th, 70 every 2nd, 100 every bar)'],
  ['fill_complexity', 'Fill complexity (how big each fill is: from a short pickup up to a whole bar)'],
  ['swing', 'Swing (0 is straight; more delays every second eighth or sixteenth)'],
];

function readOnlyText(value, rows = 3) { const t = document.createElement('textarea'); t.readOnly = true; t.rows = rows; t.value = value; return t; }

// ---- New rhythm player --------------------------------------------------------------
// Returns { player, style, trackId (null for a new track), startTick, endTick } or null.
export function newPlayerDialog(pw, { newTrack = false } = {}) {
  const app = pw.app, song = pw.song, ps = app.players;
  const offered = availablePlayers(app), order = offered.map((k) => C.PLAYERS[k]);
  return openDialog('New rhythm player', (body, done) => {
    const player = field(body, 'Player', select(order.map((p, i) => [i, p.title]), 0));
    // (the missing player is explained, not silently gone)
    if (!offered.includes('hammer')) field(body, 'About Hammer, the guitar player', readOnlyText(HAMMER_NOTE, 2));
    const style = field(body, 'Style', select([], undefined));
    const about = field(body, 'About this style', readOnlyText('', 3));
    const selected = newTrack ? null : pw.track;
    const trackId = selected && selected.kind !== 'audio' ? selected.id : null;
    const places = [[0, 'On a new track']];
    if (trackId !== null) places.push([1, `On the selected track, ${selected.name} (replaces what is there)`]);
    const place = field(body, 'Where', select(places, 0));
    const sec = S.sectionAt(song, S.positionAt(song, app.transport.playhead).bar);
    const sectionSpan = [sec.start, sec.end], songSpan = [1, S.totalBars(song)];
    const span = field(body, 'How long', select([[0, `The section the playhead is in: ${sec.name}, bars ${sec.start} to ${sec.end}`], [1, `The whole song, bars 1 to ${songSpan[1]}`], [2, 'Bars I choose']], 0));
    const first = field(body, 'From bar', numberBox(1, 9999, sec.start));
    const last = field(body, 'To bar (included)', numberBox(1, 9999, sec.end));
    const chosen = () => order[Number(player.value) || 0];
    const onStyle = () => { const p = chosen(), st = p.styles[Number(style.value) || 0]; about.value = `${st.description} Patch: ${ps.playerPatch(p.key, st.key)[2]}.`; };
    const onPlayer = () => { const p = chosen(); style.replaceChildren(); p.styles.forEach((st, i) => { const o = document.createElement('option'); o.value = String(i); o.textContent = C.styleLabel(p, st); style.appendChild(o); }); style.value = '0'; onStyle(); };
    // the bars count only with "Bars I choose": unavailable otherwise (still in the Tab order, with the reason)
    const onSpan = () => {
      const custom = span.value === '2';
      if (!custom) { const [a, b] = span.value === '0' ? sectionSpan : songSpan; first.setValue(a); last.setValue(b); }
      for (const box of [first, last]) setUnavailable(box, custom ? '' : 'How long is not Bars I choose');
    };
    for (const box of [first, last]) blockWhenUnavailable(box, (text) => app.announcer.say(text, 'reply'));
    player.addEventListener('change', onPlayer); style.addEventListener('change', onStyle); span.addEventListener('change', onSpan);
    onPlayer(); onSpan();
    const ok = () => {
      clearInvalid(first); clearInvalid(last);
      const a = wholeNumberIn(first, 'From bar', 1, 9999); if (a === null) return undefined;
      const b = wholeNumberIn(last, 'To bar (included)', 1, 9999); if (b === null) return undefined;
      if (b < a) return markInvalid(last, 'The last bar must be the same as the first bar or later');
      const p = chosen();
      done({ player: p.key, style: p.styles[Number(style.value) || 0].key, trackId: place.value === '1' ? trackId : null, startTick: S.barStartTick(song, a), endTick: S.barStartTick(song, b + 1) });
    };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    return player;
  });
}

// ---- The Player editor ----------------------------------------------------------------
// together: how many selected rhythm player regions the editor changes together (the session's playerGroup holds
// them): every change made here goes to all of them, as one undo step.
// A guitar player region while a guitar pack is missing: its settings to read, with nothing to change (decided
// 24 October 2026). The region is kept as it is and plays again, unchanged, once both packs are added.
export function silentPlayerWindow(pw, trackId, index) {
  const app = pw.app, ps = app.players;
  const track = app.song.tracks.find((t) => t.id === trackId), settings = ps.settings(trackId, index);
  const player = C.PLAYERS[settings.player], style = player.style(settings.style);
  let summary = '';
  try { summary = ps.playerSummary(trackId, index); } catch (e) { summary = `${player.name}, ${style.name}`; }
  const lines = [
    `Style: ${C.styleLabel(player, style)}`, `Variation ${settings.variation}`, `Intensity ${settings.intensity}`, `Complexity ${settings.complexity}`,
    `Fills ${settings.fills}`, `Swing ${settings.swing}`, `Follow: ${FOLLOW_NAMES[settings.follow] || settings.follow}`,
  ];
  return openDialog(`${player.title} on ${track.name}`, (body, done) => {
    const note = field(body, 'About this region', readOnlyText(`This guitar player region is kept but silent. ${HAMMER_NOTE}`, 3));
    field(body, 'Summary', readOnlyText(summary, 3));
    field(body, 'Settings (they cannot be changed until both guitar packs are added)', readOnlyText(lines.join('. ') + '.', 3));
    buttonRow(body, [{ label: 'Close', run: () => done(true), primary: true }]);
    return note;
  });
}

export function playerEditor(pw, trackId, firstIndex, together = 1) {
  const app = pw.app, ps = app.players, a = app.announcer;
  const trackNow = () => app.song.tracks.find((t) => t.id === trackId);
  let index = firstIndex;
  const regionStart = trackNow().note_regions[index][R.START];
  const player = C.PLAYERS[ps.settings(trackId, index).player];
  const sayAfter = (text) => { if (text) setTimeout(() => a.say(text, 'news'), 150); };
  return openDialog(`${player.title} on ${trackNow().name}${together > 1 ? `, ${together} regions together` : ''}`, (body, done, dialog) => {
    let filling = false, closed = false, candidates = [], refill = null;
    const say = (text) => a.say(text, 'pressed');
    const settings = () => ps.settings(trackId, index);
    const summary = field(body, 'Summary', readOnlyText('', 3));
    const style = field(body, 'Style', select(player.styles.map((s) => [s.key, C.styleLabel(player, s)]), undefined));
    const variation = field(body, 'Variation (the groove itself; Reforge keeps it)', select([], undefined));
    const [prevVar, nextVar] = buttonRow(body, [{ label: 'Previous variation', run: () => run(() => stepVariation(-1)) }, { label: 'Next variation', run: () => run(() => stepVariation(1)) }]);
    const [patch] = buttonRow(body, [{ label: 'Patch...', run: () => run(choosePatch) }]);
    const sliders = {};
    const first = settings();
    for (const [key, label] of SLIDERS) sliders[key] = field(body, percentLabel(label), slider(0, 100, first[key] ?? 50, (v) => `${v} percent`));
    const swingNote = field(body, 'Swing feel (which notes swing)', select(C.SWING_NOTES.map((n) => [n, C.SWING_NOTE_NAMES[n]]), first.swing_note));
    const follow = field(body, 'Follow', select(FOLLOW_CHOICES.map((c) => [c, FOLLOW_NAMES[c]]), first.follow));
    const followTrack = field(body, 'Track to follow', select([], undefined));
    sliders.follow_amount = field(body, percentLabel('Follow amount (how closely it locks to the followed track)'), slider(0, 100, first.follow_amount, (v) => `${v} percent`));
    sliders.sensitivity = field(body, percentLabel('Hit sensitivity (for a recording: more finds quieter hits)'), slider(0, 100, first.sensitivity, (v) => `${v} percent`));
    // The Kit pieces list (for bass, keys, synth and guitar, the part): Space turns a piece on or off, Enter opens
    // its settings and its step pattern.
    const drums = player.key === 'anvil';
    const piecesEl = document.createElement('div'); piecesEl.id = `${dialog.id}-pieces`;
    field(body, drums ? 'Kit pieces (Space turns one on or off; Enter opens its settings)' : 'The part (Enter opens its settings and its step pattern)', piecesEl);
    let pieceKeys = [];
    const pieces = new ListBox(piecesEl, {
      onActivate: () => { run(openPiece); return true; },
      onKey: (e) => {
        if (e.key !== ' ' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
        if (!e.repeat) run(togglePiece);
        return true;
      },
    });
    buttonRow(body, [{ label: 'Piece settings...', run: () => run(openPiece) }]);
    const playAfter = checkBox(body, 'Play the region after Reforge', true);
    const note = document.createElement('p'); note.className = 'hint';
    note.textContent = 'Every change is heard straight away and is one undo step: Control+Z and Control+Y work here. Reforge plays a new performance of the same variation: new fills and small details.';
    body.appendChild(note);
    for (const c of [...Object.values(sliders), followTrack]) blockWhenUnavailable(c, say);

    const stillThere = () => { const i = ps.indexAt(trackId, regionStart); if (i === null) return false; index = i; return true; };
    const close = (words) => { if (closed) return; closed = true; done(true); if (words) setTimeout(() => a.say(words, 'window'), 50); };
    const fill = () => {
      const s = settings();
      filling = true;
      try {
        style.value = s.style;
        const names = []; for (let n = 1; n <= C.variationCount(s); n++) names.push(`${n}: ${pv.description(s.player, s.style, n)}`);
        if ([...variation.options].map((o) => o.textContent).join('\n') !== names.join('\n')) { variation.replaceChildren(); names.forEach((text, i) => { const o = document.createElement('option'); o.value = String(i + 1); o.textContent = text; variation.appendChild(o); }); }
        variation.value = String(s.variation);
        for (const [key, el] of Object.entries(sliders)) if (Number(el.value) !== s[key]) { el.value = String(s[key]); el.setAttribute('aria-valuetext', `${s[key]} percent`); }
        swingNote.value = s.swing_note; follow.value = s.follow;
        candidates = ps.followCandidates(trackId, index);
        const labels = candidates.length ? candidates.map((c) => c[1]) : ['No other track has notes or a recording in this region'];
        if ([...followTrack.options].map((o) => o.textContent).join('\n') !== labels.join('\n')) { followTrack.replaceChildren(); labels.forEach((text, i) => { const o = document.createElement('option'); o.value = String(i); o.textContent = text; followTrack.appendChild(o); }); }
        const chosen = Math.max(0, candidates.findIndex((c) => c[0] === s.follow_track));
        followTrack.value = String(chosen);
        const following = s.follow === 'track';
        setUnavailable(followTrack, following && candidates.length ? '' : 'while Follow is not Another track');
        setUnavailable(sliders.follow_amount, following ? '' : 'while Follow is not Another track');
        const fillsHere = C.hasFills(s);
        setUnavailable(sliders.fills, fillsHere ? '' : 'this style has no fills');
        setUnavailable(sliders.fill_complexity, fillsHere ? '' : 'this style has no fills');
        const followed = app.song.tracks.find((t) => t.id === s.follow_track);
        setUnavailable(sliders.sensitivity, following && followed && followed.kind === 'audio' ? '' : 'unless a recorded track is followed');
        const lines = ps.describePieces(trackId, index);
        pieceKeys = lines.map(([key]) => key);
        pieces.showItems(lines.map(([, words]) => words), Math.min(pieces.index, lines.length - 1));
        playAfter.checked = s.play_after_reforge !== false;
        const label = `Patch: ${trackNow().instrument.name}...`;
        if (patch.textContent !== label) patch.textContent = label;
        // (a recorded track followed for the first time: its hits are found in a moment, and the summary is
        // written again when they are)
        const finding = app.hitsWaiting();
        summary.value = finding ? `${app.M.findingHits}...` : ps.playerSummary(trackId, index);
        if (finding && !refill) { refill = finding.then(() => { refill = null; if (!closed && stillThere()) fill(); }); }
      } finally { filling = false; }
    };
    // What needs the hits of a followed recording waits until they are found.
    const hitsFirst = async () => { const finding = app.hitsWaiting(); if (finding) await finding; };
    // Run a command; a refusal is shown, and the window re-reads the region afterwards.
    async function run(action) {
      try { await action(); } catch (e) { if (e instanceof PlayerError || e instanceof Refusal) await showMessage(e.message); else throw e; }
      if (closed) return;
      if (stillThere()) fill(); else close('This region is no longer a rhythm player, so the editor closed');
    }
    const applied = () => { pw.markChanged(); pw.refreshTracks(); pw.refreshRegions(index); };
    const change = (changes, quiet = false) => {
      if (filling) return null;
      let result = null;
      try {
        const last = pw.lastMerge; // (snapshot() forgets it)
        const pushed = pw.snapshot('player settings', null);
        result = ps.updatePlayer(trackId, index, changes);
        if (!result.changed) { if (pushed) pw.dropSnapshot(); } else {
          // moving one slider several times in a row is a single undo step
          const merged = !!result.merge && last === result.mergeKey && pw.undoStack.length > 1;
          pw.relabel(result.label);
          applied();
          if (merged) pw.dropSnapshot();
          pw.lastMerge = result.merge ? result.mergeKey : null;
        }
      } catch (e) { pw.dropSnapshot(); if (e instanceof PlayerError || e instanceof Refusal) showMessage(e.message); else throw e; }
      fill();
      // (several regions together: a change that missed some of them is never a surprise)
      if (result && ps.stayedWords && !quiet) sayAfter(ps.stayedWords);
      return result;
    };
    const onStyle = () => {
      if (filling) return;
      const before = settings().variation;
      ps.turnWords = null; ps.intensityWords = null;
      change({ style: style.value }, true);
      const s = settings(), words = [];
      if (s.variation !== before) words.push(`This style has ${C.variationCount(s)} variations, so it is on variation 1`);
      if (ps.turnWords) words.push(ps.turnWords); // which cymbal keeps time in the new style ("Hi-hat off, ride on")
      if (ps.intensityWords) words.push(ps.intensityWords); // metal and hard rock at Intensity 100, or back to 60 (Windows 0.9.15)
      if (ps.stayedWords) words.push(ps.stayedWords);
      sayAfter(words.join('. '));
    };
    const goToVariation = async (number, speak = true) => {
      if (filling || number === settings().variation) return;
      // The cymbal the new groove keeps time on plays, and the editor says what changed after the variation's own
      // words, in one message so neither cuts the other off ("Variation 3 of 6. Hi-hat off, ride on"). From the
      // Variation list, which the screen reader reads itself, only what changed is said, after it.
      const set = (reset) => {
        pw.snapshot('variation'); ps.turnWords = null;
        try {
          const words = ps.setVariation(trackId, index, number, reset);
          pw.relabel(ps.stepName('set variation', 'variation'));
          applied();
          if (speak) say([words, ps.turnWords, ps.stayedWords].filter(Boolean).join('. ')); else sayAfter([ps.turnWords, ps.stayedWords].filter(Boolean).join('. '));
        } catch (e) { pw.dropSnapshot(); throw e; }
      };
      try { set(false); } catch (e) {
        if (!(e instanceof HandMadeSteps)) throw e;
        const yes = await openDialog('Change the variation?', (b, fin) => buttonRow(b, [{ label: 'Change', run: () => fin(true) }, { label: 'Cancel', run: () => fin(false), primary: true }])[1], { role: 'alertdialog', description: e.message });
        if (yes) set(true); else { say(`Cancelled. Still ${ps.variationWords(settings())}`); return; }
      }
    };
    const stepVariation = (step) => {
      const s = settings(), target = s.variation + step;
      if (target < 1 || target > C.variationCount(s)) return say(`${ps.variationWords(s)} is the ${step > 0 ? 'last' : 'first'} variation`);
      return goToVariation(target);
    };
    async function choosePatch() {
      const t = trackNow();
      const r = await chooseInstrumentDialog(t.instrument, (ins) => pw._preview(ins), app.engine.presets);
      if (r) { pw.snapshot('change instrument'); t.instrument = r; applied(); a.say(`Instrument ${r.name}`, 'window'); } // (Windows' set_instrument says it, and names the undo step so)
    }
    const onFollow = () => {
      if (filling) return;
      const choice = follow.value;
      if (choice === 'track') {
        const found = ps.followCandidates(trackId, index);
        if (!found.length) { fill(); return showMessage('No other track has notes or a recording in this region yet, so there is nothing to follow. Record or add one first.'); }
        const current = settings().follow_track;
        change({ follow: 'track', follow_track: found.some((c) => c[0] === current) ? current : found[0][0] });
      } else change({ follow: choice });
    };
    // ---- the pieces ---------------------------------------------------------------------------------
    const selectedPiece = () => (pieces.index >= 0 && pieces.index < pieceKeys.length ? pieceKeys[pieces.index] : null);
    function togglePiece() {
      const key = selectedPiece();
      if (key === null) return;
      if (key === 'part') { say('The part cannot be turned off; mute the region instead (M in the Regions list)'); return; }
      const inList = piecesEl.contains(document.activeElement);
      // one undo step, the other cymbal's turn included
      pw.snapshot('piece settings'); ps.turnWords = null;
      let result;
      try { result = ps.togglePiece(trackId, index, key); } catch (e) { pw.dropSnapshot(); throw e; }
      if (!result.changed) pw.dropSnapshot(); else { pw.relabel(result.label); applied(); }
      const on = ps.pieceSettings(trackId, index, key).on; // as it stands now, read back
      const turns = ps.turnWords;
      fill(); // every line again, so the other cymbal's line shows its new state too; the list reads the piece's new line
      // the ride and the hi-hat take turns: "Ride on, hi-hat off", after the list's own reading of the line
      const stayed = ps.stayedWords;
      if (turns) sayAfter([turns, stayed].filter(Boolean).join('. '));
      else if (!inList) sayAfter([`${pp.PIECE_BY_KEY[key].name} ${on ? 'on' : 'off'}`, stayed].filter(Boolean).join('. '));
      else if (stayed) sayAfter(stayed);
    }
    async function openPiece() {
      const key = selectedPiece();
      if (key === null) return;
      await pieceSettingsDialog(pw, trackId, index, key);
      if (stillThere()) pieces.focus();
    }
    const playRegion = async () => {
      if (!app.engine.running) return app.soundPaused();
      await hitsFirst();
      if (closed || !stillThere()) return undefined;
      const r = trackNow().note_regions[index];
      return app.transport.playSpan(r[R.START], r[R.END]);
    };
    const reforge = () => {
      pw.snapshot('reforge');
      const s = ps.reforge(trackId, index); // (several regions together: each gets a new performance of its own)
      pw.relabel(ps.stepName('reforge', 'reforge'));
      applied(); say(REFORGE_WORDS);
      // while the song plays, the new performance comes in where the playhead is and the playing goes on
      if (s.play_after_reforge !== false && app.transport.state === 'stopped') playRegion();
    };
    const turnIntoNotes = async () => {
      if (await askYesNo('Turn this rhythm player region into ordinary notes you can edit? Its settings and Reforge go away; Control+Z brings them back.') !== 'yes') return;
      await hitsFirst(); // (the notes written are the ones it plays once it has heard the track it follows)
      if (closed || !stillThere()) return;
      pw.snapshot('turn into notes');
      const words = ps.turnIntoNotes(trackId, index);
      // (a song can hold so many notes: the decided words when the player's notes do not fit)
      try { applied(); } catch (e) { if (e instanceof Refusal && e.kind === 'notes') throw new Refusal(NOTE_LIMIT, 'notes'); throw e; }
      close(words);
    };
    const undo = async (redo) => {
      await pw.cmd(redo ? 'redo' : 'undo', 'pressed');
      if (stillThere()) fill(); else close('This region is no longer a rhythm player, so the editor closed');
    };
    style.addEventListener('change', onStyle);
    variation.addEventListener('change', () => run(() => goToVariation(Number(variation.value), false)));
    for (const [key, el] of Object.entries(sliders)) el.addEventListener('input', () => { if (el.getAttribute('aria-disabled') !== 'true') change({ [key]: Number(el.value) }); });
    swingNote.addEventListener('change', () => change({ swing_note: swingNote.value }));
    follow.addEventListener('change', () => run(onFollow));
    followTrack.addEventListener('change', () => { if (!filling && candidates.length) run(() => change({ follow: 'track', follow_track: candidates[Number(followTrack.value) || 0][0] })); });
    playAfter.addEventListener('change', () => change({ play_after_reforge: playAfter.checked }));
    buttonRow(body, [
      { label: 'Reforge (Control+R)', run: () => run(reforge) }, { label: 'Say the summary', run: async () => { await hitsFirst(); if (!closed && stillThere()) say(ps.playerSummary(trackId, index)); } },
      { label: 'Play the region', run: playRegion }, { label: 'Turn into notes...', run: () => run(turnIntoNotes) },
      { label: 'Undo', run: () => undo(false) }, { label: 'Redo', run: () => undo(true) }, { label: 'Close', run: () => close() },
    ]);
    dialog.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k === 'r') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) run(reforge); }
      else if (k === 'z' || k === 'y') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) undo(k === 'y'); }
    });
    fill();
    return style;
  });
}
