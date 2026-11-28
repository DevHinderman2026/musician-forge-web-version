// The Audio settings window (area 1): the Windows window (ui/dialogs.py, AudioSettingsDialog) as far as a browser
// allows. There is no audio driver to choose; the output can be chosen where the browser can send Web Audio to one;
// the microphone list is filled once this site may use the microphone; Buffer size is Sound delay, which takes
// effect when the sound is restarted on OK. The microphone test and the recording delay measurement are the Windows
// ones (js/miclevels.js, js/latency.js). Windows 0.9.15 added what kind of microphone it is, its raw sound for that
// kind, Musician Forge's own Microphone level with Set the microphone level, and the Safety limiter (js/micsetup.js,
// js/engine/limiter.js).

import { openDialog, buttonRow, field, select, slider, numberBox, checkBox, parseNumber, markInvalid, clearInvalid, setUnavailable, wholeNumberIn } from './widgets.js';
import * as L from '../latency.js';
import * as ML from '../miclevels.js';
import * as MS from '../micsetup.js';
import { openChosenMicrophone } from './audiotracks.js';

const RATE = 48000;
export const SOUND_DELAYS = [['shortest', 'Shortest'], ['balanced', 'Balanced'], ['steadiest', 'Steadiest']];
const DEFAULT_NAME = "Computer's default";
export const NOT_TESTED = 'Not tested yet. The test listens for 3 seconds.';
export const NOT_MEASURED = 'Not measured yet. It takes about five seconds in a quiet room.';

// How a measured recording delay is remembered: for this output and this microphone together.
export function devicePairKey(output, microphone) { return `${output || 'default'}|${microphone || 'default'}`; }
export function rememberedOffset(settings, key) {
  for (const [stored, ms] of settings.microphone_offsets || []) if (stored === key) return Math.trunc(ms);
  return null;
}
export function rememberOffset(settings, key, ms) {
  const others = (settings.microphone_offsets || []).filter(([stored]) => stored !== key);
  settings.microphone_offsets = [[key, Math.trunc(ms)], ...others.slice(0, 19)];
}

// Why the microphone could not be opened, in words (the browser's own reasons).
export function microphoneProblem(error) {
  const name = error && error.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return "Microphone access was refused. Allow the microphone in this site's browser settings, then try again.";
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone could be opened. Plug one in, or choose another one here.';
  return `The microphone could not be opened. ${(error && error.message) || ''}`.trim();
}

function readOnlyText(value, rows = 3) { const t = document.createElement('textarea'); t.readOnly = true; t.rows = rows; t.value = value; return t; }
function readOnlyLine(value) { const i = document.createElement('input'); i.type = 'text'; i.readOnly = true; i.value = value; return i; }

// Opens the window. measure: open on the Measure button (Options, Measure the recording delay). Resolves with
// { soundDelayChanged, outputChanged } once OK has saved the settings, or null (Cancel: nothing is changed).
export async function audioSettingsDialog(app, { measure = false } = {}) {
  const settings = app.settings, engine = app.engine, a = app.announcer;
  // what the window changes at once (so the test uses it), put back on Cancel: raw sound for both kinds of
  // microphone, and the microphone levels
  const before = { raw_microphone: settings.raw_microphone !== false, raw_built_in: !!settings.raw_built_in, levels: (settings.microphone_levels || []).map(([name, db]) => [name, db]) };
  let devices = await engine.devices();
  // the microphone the window opens on, and what kind it is (the name decides: js/micsetup.js)
  let kind = await MS.microphoneKind(engine, settings, devices.microphones.some((d) => d.id === settings.microphone_id) ? settings.microphone_id : '');
  const busy = () => app.transport.state !== 'stopped';
  const recording = () => app.transport.state === 'recording' || app.transport.state === 'count-in';
  const result = await openDialog('Audio settings', (body, done) => {
    // ---- Output and microphone ------------------------------------------------------------------
    const canChoose = engine.canChooseOutput;
    const output = canChoose ? field(body, 'Output device', select([['', DEFAULT_NAME]], ''))
      : field(body, 'Output device', readOnlyLine("This browser plays through the computer's default output."));
    const showButton = document.createElement('button');
    showButton.type = 'button';
    showButton.textContent = canChoose ? 'Show the other outputs (asks for the microphone)' : 'Show the other microphones (asks for the microphone)';
    const showWrap = document.createElement('div'); showWrap.className = 'field'; showWrap.appendChild(showButton);
    body.appendChild(showWrap);
    const microphone = field(body, 'Microphone (for audio tracks)', select([['', DEFAULT_NAME]], ''));
    // what kind of microphone it is, in words; its raw sound; its own level; and a button that sets the level while
    // you sing (Windows 0.9.15)
    const micKind = field(body, 'This microphone', readOnlyText(MS.kindWords(kind.builtIn), 3));
    const raw = checkBox(body, "Raw microphone sound for this microphone: the browser's echo cancelling, noise suppression and automatic gain off (best for instruments)", MS.rawFor(settings, kind.builtIn));
    const [lowLevel, highLevel] = MS.MICROPHONE_LEVEL_RANGE;
    const level = field(body, `Microphone level in dB (0 is as the browser sends it, up to ${highLevel} louder)`, slider(lowLevel, highLevel, MS.savedLevel(settings, kind.key) || 0, (v) => `${v} dB`));
    const levelButton = buttonRow(body, [{ label: `Set the microphone level (sing for ${MS.LEVEL_TEST_SECONDS} seconds)`, run: () => runLevel() }])[0];
    const testButton = buttonRow(body, [{ label: 'Test the microphone', run: () => runTest() }])[0];
    const testResult = field(body, 'Microphone test result', readOnlyText(NOT_TESTED));
    const delayNow = engine.delayMs();
    const delay = field(body, 'Sound delay', select(SOUND_DELAYS, SOUND_DELAYS.some(([key]) => key === settings.sound_delay) ? settings.sound_delay : 'balanced'),
      { hint: `Shortest is quickest, Steadiest is safest. The sound delay is ${delayNow} millisecond${delayNow === 1 ? '' : 's'} now. Another choice restarts the sound when you press OK, which takes a few seconds.` });
    const keyboardOffset = field(body, 'Musical keyboard timing adjustment in milliseconds (positive moves notes earlier)', numberBox(-200, 200, settings.keyboard_timing_ms || 0));
    const micOffset = field(body, 'Microphone timing adjustment in milliseconds (positive moves recordings earlier)', numberBox(-200, 200, settings.microphone_timing_ms || 0));
    const measureButton = buttonRow(body, [{ label: 'Measure the recording delay (plays clicks; take headphones off)', run: () => runMeasurement() }])[0];
    const measureResult = field(body, 'Measurement result', readOnlyText(NOT_MEASURED));
    // the safety limiter (Windows 0.9.15): keeps playback and exports from distorting when the mix is too loud
    const limiterCheck = checkBox(body, 'Safety limiter: keep playback and exports from distorting when the mix gets too loud (recommended)', settings.safety_limiter !== false);
    for (const b of [showButton, levelButton, testButton, measureButton]) b.id ||= `audio-settings-${Math.random().toString(36).slice(2, 8)}`;

    const chosenOutput = () => (canChoose ? output.value : '');
    const chosenMicrophone = () => microphone.value;
    const nameOf = (list, id) => (list.find((d) => d.id === id) || {}).name || '';
    const pairKey = () => devicePairKey(chosenOutput(), chosenMicrophone());
    const savedPair = devicePairKey(canChoose ? settings.output_id : '', settings.microphone_id);
    // What the Microphone timing adjustment shows, and where it came from: 'remembered' for this pair, 'measured'
    // here, or null (carried over from another pair, or never measured). Only a remembered, measured or typed value
    // is remembered for the pair on OK.
    let shownOffset = settings.microphone_timing_ms || 0, offsetSource = null;
    const measured = new Map(); // pair -> what was measured for it in this window (kept on OK)
    const offsetNow = () => { const v = parseNumber(micOffset.value); return v !== null && Number.isInteger(v) ? v : null; };
    const showOffset = (value, source) => {
      if (offsetNow() !== value) { micOffset.value = String(value); micOffset.dispatchEvent(new Event('input')); }
      shownOffset = value; offsetSource = source;
    };

    const fill = (wantedOutput, wantedMicrophone) => {
      const options = (el, list, wanted) => {
        el.textContent = '';
        for (const [id, name] of [['', DEFAULT_NAME], ...list.map((d) => [d.id, d.name])]) { const o = document.createElement('option'); o.value = id; o.textContent = name; el.appendChild(o); }
        el.value = list.some((d) => d.id === wanted) ? wanted : '';
      };
      if (canChoose) options(output, devices.outputs, wantedOutput);
      options(microphone, devices.microphones, wantedMicrophone);
      showWrap.hidden = devices.named;
      devicesChanged();
    };
    // The Microphone level shows a level without moving it (the slider says its own value when it is moved).
    const showLevel = (db) => { level.value = String(db); level.setAttribute('aria-valuetext', `${db} dB`); };
    // The slider moved: the level of this microphone, at once (so the test uses it); a level never set stays unset.
    const levelChanged = () => {
      const db = Number(level.value);
      if (db || MS.savedLevel(settings, kind.key) !== null) MS.rememberLevel(settings, kind.key, db);
    };
    level.addEventListener('input', levelChanged);
    // Another microphone: say what kind it is, and show its raw sound and its level (Windows 0.9.15). The browser
    // says a microphone's name only once this site may use it: a level set before then, for the microphone whose
    // name was not known, goes with it to its name.
    let kindAsked = 0, kindPending = null;
    function microphoneChanged() {
      // (OK waits for this, so a microphone chosen just before OK gets its own raw sound and level)
      const pending = lookUpKind();
      kindPending = pending;
      pending.finally(() => { if (kindPending === pending) kindPending = null; });
      return pending;
    }
    async function lookUpKind() {
      const asked = ++kindAsked;
      const found = await MS.microphoneKind(engine, settings, chosenMicrophone());
      if (asked !== kindAsked || !document.contains(micKind)) return;
      if (found.id === kind.id && !kind.name && found.name && found.key !== kind.key) {
        const carried = Number(level.value);
        if (carried || MS.savedLevel(settings, kind.key) !== null) MS.rememberLevel(settings, found.key, carried);
      }
      kind = found;
      const rawNow = MS.rawFor(settings, kind.builtIn);
      if (raw.checked !== rawNow) raw.checked = rawNow;
      const words = MS.kindWords(kind.builtIn);
      if (micKind.value !== words) micKind.value = words;
      const db = MS.savedLevel(settings, kind.key) || 0;
      if (Number(level.value) !== db) showLevel(db);
    }

    // Another output or microphone: use the delay measured for that pair, or say to measure it.
    function devicesChanged() {
      if (chosenMicrophone() !== kind.id || !kind.name) microphoneChanged();
      const notes = [];
      const key = pairKey();
      const known = rememberedOffset(settings, key);
      if (known !== null) {
        showOffset(known, 'remembered');
        notes.push(`Measured before for this output and microphone: the timing adjustment is ${known} milliseconds.`);
      } else {
        shownOffset = offsetNow(); offsetSource = null;
        if (key !== savedPair) notes.push('Not measured yet for this output and microphone. Measure the recording delay (take headphones off) so recordings land on the beat.');
      }
      if ([nameOf(devices.outputs, chosenOutput()), nameOf(devices.microphones, chosenMicrophone())].some((name) => ML.looksLikeBluetooth(name))) {
        notes.push('This looks like a Bluetooth device. Bluetooth adds a fifth of a second or more of delay; wired headphones are best for recording.');
      }
      if (notes.length) measureResult.value = notes.join(' ');
    }
    if (canChoose) output.addEventListener('change', devicesChanged);
    microphone.addEventListener('change', devicesChanged);
    // Browsers name the outputs and microphones only once this site may use the microphone.
    showButton.addEventListener('click', async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const track = stream.getAudioTracks()[0];
        app.micState = { allowed: true, label: app.micState.label || (track ? track.label : '') };
        for (const t of stream.getTracks()) t.stop();
      } catch (e) { const words = microphoneProblem(e); testResult.value = words; a.say(words, 'reply'); await refused(e); return; }
      devices = await engine.devices();
      const keepOutput = chosenOutput(), keepMicrophone = chosenMicrophone();
      fill(keepOutput, keepMicrophone);
      a.say(`${devices.outputs.length && canChoose ? `${devices.outputs.length} output${devices.outputs.length === 1 ? '' : 's'} and ` : ''}${devices.microphones.length} microphone${devices.microphones.length === 1 ? '' : 's'} listed`, 'reply');
      (canChoose ? output : microphone).focus();
    });
    // The Raw microphone sound check box takes effect at once (so the test and the measurement use it), for the kind
    // of microphone chosen; Cancel puts it back.
    raw.addEventListener('change', () => {
      MS.setRawFor(settings, kind.builtIn, raw.checked);
      measureResult.value = `Raw microphone sound is ${raw.checked ? 'on' : 'off'}. Test the microphone, and measure the recording delay again: the browser's processing takes time of its own.`;
    });

    // (a microphone the browser would not open: the Status box says whether this site is refused it)
    const refused = async (e) => { if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) app.micState = { allowed: false, blocked: (await app.microphonePermission()) === 'denied' }; };

    // ---- The microphone test: listens for 3 seconds, then says how loud it was ------------------------------
    let working = false;
    // The chosen microphone, opened as it will record: its raw sound and its level as the window has them (levelDb:
    // another level, 0 for Set the microphone level). A microphone whose name was not known opens with what its kind
    // decides, once the browser says its name.
    const openMicrophone = async (levelDb = Number(level.value)) => {
      const mic = await openChosenMicrophone(app, { id: chosenMicrophone(), raw: kind.name ? raw.checked : null, level: levelDb });
      if (!devices.named) { devices = await engine.devices(); const o = chosenOutput(), m = chosenMicrophone(); fill(o, m); }
      else if (!kind.name && mic.name) await microphoneChanged();
      return mic;
    };
    // (a test or measurement that could not start is shown in its result box and said)
    const refuse = (box, button, words) => { box.value = words; setUnavailable(button, ''); a.say(words, 'news'); working = false; };
    async function runTest() {
      if (working) return;
      working = true;
      // the words first, then the focus on them (the screen reader reads them), then the button is unavailable
      testResult.value = 'Listening for 3 seconds. Speak, sing or play something.';
      testResult.focus();
      setUnavailable(testButton, 'the test is listening');
      if (recording()) return refuse(testResult, testButton, 'Stop recording before testing the microphone');
      try { await openMicrophone(); } catch (e) { await refused(e); return refuse(testResult, testButton, microphoneProblem(e)); }
      const heard = await engine.testMic(3);
      const live = engine.micLive;
      await engine.closeMic();
      const message = ML.describeLevel(heard.peak, live ? heard.frames : 0, ML.quietLevel(heard.levels));
      if (!document.contains(testResult)) { working = false; return; } // the window closed while the test was listening
      testResult.value = message;
      setUnavailable(testButton, '');
      a.say(message, 'news');
      working = false;
    }

    // ---- Set the microphone level: listens for 5 seconds while you sing, at level 0, then sets the level so the
    // loudest moment reaches -10 dB (Windows 0.9.15). Nothing is saved until OK.
    async function runLevel() {
      if (working) return;
      working = true;
      testResult.value = `Listening for ${MS.LEVEL_TEST_SECONDS} seconds. Sing or play as loud as you will when recording.`;
      testResult.focus();
      setUnavailable(levelButton, 'it is listening');
      if (recording()) return refuse(testResult, levelButton, 'Stop recording before setting the microphone level');
      let mic;
      try { mic = await openMicrophone(0); } catch (e) { await refused(e); return refuse(testResult, levelButton, microphoneProblem(e)); }
      const levelKey = mic.key; // the level found is for this microphone
      const heard = await engine.testMic(MS.LEVEL_TEST_SECONDS);
      const live = engine.micLive;
      await engine.closeMic();
      const loudest = live && heard.frames > 0 ? heard.rawPeak : null;
      let db = MS.suggestedLevel(loudest);
      let message = MS.levelWords(loudest || 0, db);
      if (!document.contains(testResult)) { working = false; return; } // the window closed while it was listening
      if (db !== null && levelKey !== kind.key) {
        db = null; // another microphone was chosen while it listened: its level stays
        message += ' Another microphone was chosen meanwhile, so its level was left as it was.';
      }
      if (db !== null) { showLevel(db); levelChanged(); }
      testResult.value = message;
      setUnavailable(levelButton, '');
      a.say(message, 'news');
      working = false;
    }

    // ---- Measuring the recording delay: eight clicks through the speakers, heard by the microphone ------------
    async function runMeasurement() {
      if (working) return;
      working = true;
      measureResult.value = 'Measuring: eight clicks, about five seconds. Keep the room quiet.';
      measureResult.focus();
      setUnavailable(measureButton, 'the measurement is running');
      if (busy()) return refuse(measureResult, measureButton, 'Stop playing before measuring the recording delay');
      if (!engine.running) return refuse(measureResult, measureButton, 'Measuring the recording delay needs the sound to be running. Press Resume sound in the Transport group first.');
      try { await openMicrophone(); } catch (e) { await refused(e); return refuse(measureResult, measureButton, microphoneProblem(e)); }
      const key = pairKey();
      const start = Math.trunc(0.05 * RATE);
      const got = await engine.measureDelay(L.clickTimes(RATE, start), L.clickSound(RATE), start + L.totalFrames(RATE));
      await engine.closeMic();
      if (!document.contains(measureResult)) { working = false; return; } // the window closed while measuring
      if (!got) return refuse(measureResult, measureButton, 'The measurement could not finish, so nothing was changed. Try again.');
      const found = L.measure(got.first, got.audio, got.times, RATE);
      app.lastMeasurement = found;
      const words = found.describe();
      measureResult.value = words;
      if (found.reliable) { showOffset(found.adjustmentMs, 'measured'); measured.set(key, found.adjustmentMs); }
      setUnavailable(measureButton, '');
      a.say(words, 'news');
      working = false;
    }

    // ---- OK and Cancel ----------------------------------------------------------------------------------------
    const ok = async () => {
      if (kindPending) await kindPending; // (the kind of a microphone chosen a moment ago, before anything is saved for it)
      if (!document.contains(micKind)) return undefined;
      [keyboardOffset, micOffset].forEach(clearInvalid);
      // (first: a number out of range changes nothing at all)
      const recordOffset = wholeNumberIn(keyboardOffset, 'Musical keyboard timing adjustment in milliseconds (positive moves notes earlier)', -200, 200);
      if (recordOffset === null) return undefined;
      const offset = wholeNumberIn(micOffset, 'Microphone timing adjustment in milliseconds (positive moves recordings earlier)', -200, 200);
      if (offset === null) return undefined;
      const changed = { soundDelayChanged: delay.value !== settings.sound_delay, outputChanged: canChoose && output.value !== (settings.output_id || '') };
      if (canChoose) { settings.output_id = output.value; settings.output_name = nameOf(devices.outputs, output.value); }
      settings.microphone_id = microphone.value; settings.microphone_name = nameOf(devices.microphones, microphone.value);
      settings.sound_delay = delay.value;
      MS.setRawFor(settings, kind.builtIn, raw.checked);
      settings.safety_limiter = limiterCheck.checked;
      const db = Number(level.value);
      if (db || MS.savedLevel(settings, kind.key) !== null) MS.rememberLevel(settings, kind.key, db); // (a level never set stays unset)
      settings.keyboard_timing_ms = recordOffset;
      settings.microphone_timing_ms = offset;
      for (const [key, ms] of measured) if (key !== pairKey()) rememberOffset(settings, key, ms); // every pair measured here, the chosen one last
      if (offsetSource === 'remembered' || offsetSource === 'measured' || offset !== shownOffset) rememberOffset(settings, pairKey(), offset); // measured, or typed in by hand
      done(changed);
    };
    buttonRow(body, [{ label: 'OK', run: ok, primary: true }, { label: 'Cancel', run: () => done(null) }]);
    fill(settings.output_id || '', settings.microphone_id || '');
    if (measure) {
      // Options, Measure the recording delay: the window opens on the button (it is far down the window)
      return measureButton;
    }
    return canChoose ? output : microphone;
  }, { description: 'Sound runs through the browser.' });
  // (a test or a measurement still running when the window closed: it ends, and its microphone is let go; never the
  // microphone of a take being recorded)
  if (app.transport.state !== 'recording' && app.transport.state !== 'count-in') { engine.cancelMicTest(); engine.post({ type: 'probeCancel' }); await engine.closeMic(); }
  if (result === null) {
    settings.raw_microphone = before.raw_microphone; settings.raw_built_in = before.raw_built_in;
    settings.microphone_levels = before.levels;
    return null;
  }
  return result;
}
