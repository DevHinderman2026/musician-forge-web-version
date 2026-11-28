// The effects windows (area 10): a track's list of effects, adding one, and
// one effect's settings. They follow the Windows windows control for control
// (ui/effects_dialogs.py) and say the same words (session.py).

import { listWindow } from './listwindow.js';
import { openDialog, buttonRow, field, select, slider, checkBox, numberBox, parseDecimal, markInvalid, clearInvalid, askYesNo, showMessage } from './widgets.js';
import { progressDialog } from './dialogs.js';
import * as Fx from '../effects.js';
import * as Au from '../automation.js';
import { M } from '../messages.js';

export const TRACK_GONE = 'This track is no longer in the song, so the window closed';
export const countWords = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const OWN_SETTINGS = 'Your own settings';

// ---- What the commands do to the song (session.py) --------------------------------
const trackOf = (pw, trackId) => pw.song.tracks.find((t) => t.id === trackId) || null;
function effectTrack(pw, trackId, index = null) {
  const track = trackOf(pw, trackId);
  if (!track) throw new Error('Choose a track first');
  if (index !== null && !(index >= 0 && index < track.effects.length)) throw new Error('That effect is not there any more');
  return track;
}

// Add an effect at the end of the track's list (pitch correction always goes first). Returns its place.
export function addEffect(pw, trackId, typeKey, preset, say) {
  const track = effectTrack(pw, trackId), kind = Fx.TYPE_BY_KEY[typeKey];
  if (!kind) throw new Error('Unknown effect');
  if (!kind.kinds.includes(Fx.trackKind(track))) throw new Error(`${kind.name} is for recordings, so it goes on audio tracks.`);
  if (track.effects.length >= Fx.MAX_EFFECTS) throw new Error(M.effectsFull);
  if (typeKey === 'pitch' && track.effects.some((e) => e.type === 'pitch')) throw new Error('This track already has pitch correction. Open it to change its settings.');
  const effect = Fx.newEffect(typeKey, preset);
  pw.snapshot(`add ${kind.name}`);
  let index;
  if (typeKey === 'pitch') { track.effects.unshift(effect); index = 0; } else { track.effects.push(effect); index = track.effects.length - 1; }
  Fx.ensureIds(track.effects);
  pw.effectsChanged(track);
  say(`Added ${Fx.describeEffect(effect)} to ${track.name}`);
  return index;
}

export function removeEffect(pw, trackId, index, say) {
  const track = effectTrack(pw, trackId, index), name = Fx.TYPE_BY_KEY[track.effects[index].type].name;
  pw.snapshot(`remove ${name}`);
  const [removed] = track.effects.splice(index, 1);
  track.automation = track.automation.filter((lane) => !(lane.target === Au.EFFECT && lane.effect === removed.id)); // its automation goes with it
  pw.effectsChanged(track);
  say(`Removed ${name}. ${countWords(track.effects.length, 'effect')}`);
}

// Move an effect up or down the list. Returns its new place.
export function moveEffect(pw, trackId, index, delta, say) {
  const track = effectTrack(pw, trackId, index), target = index + delta;
  if (!(target >= 0 && target < track.effects.length)) { say(`Already ${delta < 0 ? 'first' : 'last'}`); return index; }
  if (track.effects[index].type === 'pitch' || track.effects[target].type === 'pitch') { say('Pitch correction always comes first'); return index; }
  pw.snapshot('move effect');
  track.effects.splice(target, 0, track.effects.splice(index, 1)[0]);
  pw.effectsChanged(track);
  say(`${Fx.describeEffect(track.effects[target])}, now ${target + 1} of ${track.effects.length}`);
  return target;
}

// Turn an effect on or off (off keeps its settings). speak false: the Effects list, which has the
// focus, reads the effect's new words itself.
export function setEffectOn(pw, trackId, index, on = null, say = null) {
  const track = effectTrack(pw, trackId, index), effect = track.effects[index];
  const value = on === null ? effect.on === false : !!on;
  pw.snapshot(`turn effect ${value ? 'on' : 'off'}`);
  effect.on = value;
  pw.effectsChanged(track);
  if (say) say(Fx.describeEffect(effect));
}

// The effect settings window's OK: every change as one undo step.
export function updateEffect(pw, trackId, index, { params = null, preset = null, on = null }, say) {
  const track = effectTrack(pw, trackId, index), effect = track.effects[index], kind = Fx.TYPE_BY_KEY[effect.type];
  if (preset !== null && !kind.presetNames().includes(preset)) throw new Error('Unknown preset');
  let cleaned = null;
  if (params) {
    cleaned = { ...effect.params };
    for (const p of kind.params) if (p.key in params) cleaned[p.key] = p.clamp(params[p.key]);
  }
  pw.endEffectPreview(false);
  if (pw.writing() && cleaned) {
    // moved while writing: those settings went into the automation, the effect's own stay
    for (const p of kind.params) if (p.automatable) cleaned[p.key] = effect.params[p.key];
    if (kind.params.every((p) => cleaned[p.key] === effect.params[p.key]) && (on === null || !!on === (effect.on !== false))) {
      pw.app.transport.refresh();
      say(`${kind.name} changes were written into the automation`);
      return false;
    }
  }
  pw.snapshot(`${kind.name} settings`);
  if (preset !== null) effect.preset = preset;
  if (cleaned) effect.params = cleaned;
  if (on !== null) effect.on = !!on;
  pw.effectsChanged(track);
  say(`${kind.name} settings saved. ${Fx.describeEffect(effect)}`);
  return true;
}

// After a change to a track's pitch correction its recordings are worked out away from the page (js/pitchstore.js).
// When that takes more than a second a window says so and counts the recordings as they are finished; Cancel or
// Escape there takes the change back, so nothing is changed. Returns false when it was cancelled.
export async function pitchWork(pw) {
  const app = pw.app, store = app.pitch;
  const wait = app.pitchWaiting();
  if (!wait) return true;
  let stopped = false, shown = null;
  const words = () => { const total = Math.max(1, store.progress.total); return M.pitchRecording(Math.min(store.progress.done + 1, total), total); };
  const timer = setTimeout(() => {
    // (Cancel is offered when there is a change to take back: the step this command just made. Work left over from
    // something earlier, an undo say, can only be waited for.)
    const step = pw._last && pw.undoStack[pw.undoStack.length - 1] === pw._last;
    shown = progressDialog(M.workingOutPitch, words(), step ? () => {
      if (stopped) return;
      stopped = true;
      pw.rollBack(); // (first the song as it was, so what is looked for next is what it needed before)
      store.cancel();
    } : null);
    shown.setPct(Math.floor(100 * store.progress.done / Math.max(1, store.progress.total)));
    store.onProgress = (done, total) => { const text = words(); shown.setLine(text); shown.setPct(Math.floor(100 * done / Math.max(1, total))); app.announcer.say(text, 'news'); };
  }, 1000);
  try { await wait; } finally { clearTimeout(timer); store.onProgress = null; }
  if (shown) { if (!stopped) shown.close(); await shown.promise; }
  if (stopped) app.announcer.say(M.pitchCancelled, 'window');
  return !stopped;
}

// Hear changed settings straight away while the settings window is open (no undo step yet). Pitch
// correction is worked out for whole recordings, so it is heard after OK.
export function previewEffect(pw, trackId, index, { params = null, on = null }) {
  const track = effectTrack(pw, trackId, index);
  if (track.effects[index].type === 'pitch') return;
  const trial = Fx.copyEffects(track.effects), kind = Fx.TYPE_BY_KEY[trial[index].type];
  if (params) for (const p of kind.params) if (p.key in params) trial[index].params[p.key] = p.clamp(params[p.key]);
  if (on !== null) trial[index].on = !!on;
  if (pw.writing() && params) {
    // Write automation: a setting moved while the song plays is written at the moment heard
    const before = ((pw.effectPreview && pw.effectPreview.get(trackId)) || track.effects)[index].params;
    for (const p of kind.params) {
      if (p.automatable && p.key in params && trial[index].params[p.key] !== before[p.key]) pw.writeAutomation(trackId, [Au.EFFECT, track.effects[index].id, p.key], trial[index].params[p.key], false);
    }
  }
  pw.setEffectPreview(trackId, trial);
}

// ---- The windows ------------------------------------------------------------------
// A track's effects, top to bottom: the order its sound goes through them.
export function effectsWindow(pw, trackId) {
  const a = pw.app.announcer, say = (text) => a.say(text, 'list');
  const track = () => trackOf(pw, trackId), effects = () => (track() ? track().effects : []);
  const name = track().name;
  const none = () => (effects().length ? '' : 'this track has no effects yet');
  const guard = async (action) => { try { return await action(); } catch (e) { await showMessage(e.message); return undefined; } };
  // A change to pitch correction is said once its recordings are worked out, with what was found in them, as on
  // Windows (session.py adds _pitch_report to the sentence). Cancelled while they are worked out: the change is
  // taken back and false comes back.
  const pitchDone = async (words, report = true) => {
    if (!await pitchWork(pw)) return false;
    const found = report && track() ? pw.app.pitch.report(track()) : '';
    say(words && found ? `${words}. ${found}` : words || found);
    return true;
  };
  const add = () => guard(async () => {
    if (effects().length >= Fx.MAX_EFFECTS) { a.say(M.effectsFull, 'pressed'); return undefined; }
    const r = await addEffectDialog(Fx.typesFor(Fx.trackKind(track())));
    if (!r) return undefined;
    if (r.type !== 'pitch') return addEffect(pw, trackId, r.type, r.preset, say);
    let words = '';
    const index = addEffect(pw, trackId, r.type, r.preset, (text) => { words = text; });
    return await pitchDone(words) ? index : undefined;
  });
  const settings = (i) => guard(async () => {
    if (!effects().length) return undefined;
    const pitch = effects()[i].type === 'pitch';
    const r = await effectSettingsDialog(pw, trackId, i);
    if (!r) pw.endEffectPreview(true);
    else if (!pitch) updateEffect(pw, trackId, i, r, say);
    else { let words = ''; const saved = updateEffect(pw, trackId, i, r, (text) => { words = text; }); await pitchDone(words, saved); }
    return i;
  });
  // (the list reads the effect's line again with "on" or "off": not said twice. Pitch correction turned on is
  // worked out first; cancelled there, it stays off)
  const toggle = (i) => guard(async () => {
    if (!effects().length) return undefined;
    const pitch = effects()[i].type === 'pitch';
    setEffectOn(pw, trackId, i);
    if (pitch) await pitchWork(pw);
    return i;
  });
  const move = (i, delta) => guard(() => (effects().length ? moveEffect(pw, trackId, i, delta, say) : undefined));
  const remove = (i) => guard(async () => {
    if (!effects().length) return undefined;
    const kind = Fx.TYPE_BY_KEY[effects()[i].type];
    if (await askYesNo(`Remove ${kind.name} from this track? You can undo this with Control+Z.`) !== 'yes') return i;
    removeEffect(pw, trackId, i, say);
    return i;
  });
  const undo = (id) => async () => { await pw.cmd(id, 'list'); if (!track()) a.say(TRACK_GONE, 'window'); return undefined; };
  return listWindow({
    title: `Effects: ${name}`, label: `Effects on ${name}, in the order the sound goes through them`,
    hint: `Enter opens the selected effect's settings. Alt+A adds an effect, Delete removes one, Space turns it on or off, Control+Up and Control+Down move it. Effects work on the track's sound before its volume and pan. Up to ${Fx.MAX_EFFECTS} effects.`,
    empty: 'No effects yet. Press Alt+A, or the Add effect button, to add one.',
    items: () => effects().map((e, i) => Fx.describeEffect(e, i + 1)),
    say: (text) => a.say(text, 'pressed'),
    onEnter: settings, onAdd: add, onDelete: remove, onSpace: toggle, onMoveUp: (i) => move(i, -1), onMoveDown: (i) => move(i, 1),
    buttons: [
      { label: 'Add effect...', run: add, unavailable: () => (effects().length >= Fx.MAX_EFFECTS ? M.effectsFull : '') },
      { label: 'Settings...', run: settings, unavailable: none },
      { label: 'Turn on or off', run: toggle, unavailable: none },
      { label: 'Move up', run: (i) => move(i, -1), unavailable: none },
      { label: 'Move down', run: (i) => move(i, 1), unavailable: none },
      { label: 'Remove', run: remove, unavailable: none },
    ],
    onUndo: undo('undo'), onRedo: undo('redo'), stillOpen: () => !!track(),
  });
}

// Choose an effect and the preset it starts from (every setting can be changed afterwards).
export function addEffectDialog(types) {
  return openDialog('Add effect', (body, done) => {
    const kind = field(body, 'Effect', select(types.map((t) => [t.key, `${t.name}: ${Fx.SUMMARIES[t.key] || ''}`]), types[0].key));
    const preset = field(body, 'Starting preset (every setting can be changed afterwards)', select([], undefined));
    const about = document.createElement('textarea'); about.readOnly = true; about.rows = 3;
    field(body, 'About this effect', about);
    const chosen = () => types.find((t) => t.key === kind.value) || types[0];
    const fill = () => {
      const t = chosen();
      preset.replaceChildren(...t.presetNames().map((n) => { const o = document.createElement('option'); o.value = n; o.textContent = n; return o; }));
      preset.selectedIndex = 0;
      about.value = t.description;
    };
    kind.addEventListener('change', fill);
    fill();
    const ok = () => done({ type: chosen().key, preset: preset.value });
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); ok(); } });
    return kind;
  });
}

// One effect: on or off, a preset to start from, and every setting. Changes are heard at once (play
// the song with the Play or stop button); OK keeps them, Cancel puts back what was there.
// Resolves with { on, preset, params }, or null when cancelled.
export function effectSettingsDialog(pw, trackId, index) {
  const track = trackOf(pw, trackId), effect = track.effects[index], kind = Fx.TYPE_BY_KEY[effect.type];
  return openDialog(`${kind.name} settings: ${track.name}`, (body, done) => {
    const names = kind.presetNames(), presetNames = [...names, OWN_SETTINGS];
    const preset = field(body, 'Preset', select(presetNames.map((n) => [n, n]), Fx.matchingPreset(effect) || OWN_SETTINGS));
    const on = checkBox(body, 'Effect on', effect.on !== false);
    const controls = {};
    let filling = false;
    // The settings as they are now in the window. strict: a bad number is marked and null comes back;
    // otherwise a bad number keeps the effect's current value.
    const read = (strict = false) => {
      const params = {};
      for (const p of kind.params) {
        const c = controls[p.key];
        if (p.kind === 'switch') params[p.key] = c.checked;
        else if (p.kind === 'choice') params[p.key] = c.value;
        else if (p.kind === 'percent') params[p.key] = Number(c.value);
        else {
          const v = parseDecimal(c.value);
          if (v === null || v < p.low || v > p.high) {
            if (strict) { markInvalid(c, `${p.label} needs a number from ${Fx.formatValue(p.low)} to ${Fx.formatValue(p.high)}`); return null; }
            params[p.key] = effect.params[p.key];
          } else params[p.key] = p.clamp(v);
        }
      }
      return params;
    };
    const preview = () => { try { previewEffect(pw, trackId, index, { params: read(), on: on.checked }); } catch { /* the effect went: OK will say so */ } };
    const changed = () => {
      if (filling) return;
      const params = read();
      const matching = names.find((n) => { const values = kind.presetValues(n); return kind.params.every((p) => values[p.key] === params[p.key]); });
      if (preset.value !== (matching || OWN_SETTINGS)) preset.value = matching || OWN_SETTINGS;
      preview();
    };
    for (const p of kind.params) {
      const value = effect.params[p.key];
      let c;
      if (p.kind === 'switch') { c = checkBox(body, p.label, !!value); c.addEventListener('change', changed); }
      else if (p.kind === 'choice') { c = field(body, p.label, select(p.choices, value)); c.addEventListener('change', changed); }
      else if (p.kind === 'percent') { c = field(body, Fx.percentLabel(p.label), slider(0, 100, Math.round(value), (v) => `${v} percent`)); c.addEventListener('input', changed); }
      else { c = field(body, p.label, numberBox(p.low, p.high, value, { step: p.step, places: p.decimals, unit: p.unit })); c.addEventListener('input', () => { clearInvalid(c); const v = parseDecimal(c.value); if (v !== null && v >= p.low && v <= p.high) changed(); }); } // (half typed: wait for a whole number, as ui/common.py, DecimalField)
      controls[p.key] = c;
    }
    const fill = (values) => {
      filling = true;
      try {
        for (const p of kind.params) {
          const c = controls[p.key], value = values[p.key];
          if (p.kind === 'switch') c.checked = !!value;
          else if (p.kind === 'choice') c.value = value;
          else if (p.kind === 'percent') { c.value = String(Math.round(value)); c.setAttribute('aria-valuetext', `${Math.round(value)} percent`); }
          else { clearInvalid(c); c.setValue(value); }
        }
      } finally { filling = false; }
    };
    preset.addEventListener('change', () => {
      if (preset.value === OWN_SETTINGS) return;
      fill(kind.presetValues(preset.value));
      preview();
    });
    on.addEventListener('change', preview);
    buttonRow(body, [{ label: 'Play or stop the song (to hear the changes)', run: () => pw.cmd('playStop', 'pressed') }]);
    const note = document.createElement('p'); note.className = 'hint';
    note.textContent = kind.key === 'pitch' ? 'Pitch correction is worked out for each recording when you press OK, then you hear it.' : 'Changes are heard straight away. OK keeps them; Cancel puts back what was there.';
    body.appendChild(note);
    const ok = () => {
      const params = read(true);
      if (!params) return;
      done({ on: on.checked, preset: preset.value === OWN_SETTINGS ? effect.preset : preset.value, params });
    };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName !== 'BUTTON' && e.target.tagName !== 'SELECT' && e.target.type !== 'checkbox') { e.preventDefault(); ok(); } });
    return preset;
  });
}
