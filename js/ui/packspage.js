// "Optional guitar sounds" on the site's main page (decided 24 October 2026): the two links to FreePats' own
// downloads, the button that adds a downloaded pack, what is added, and a Remove button for each added pack.
// The adding itself runs in a worker (js/packworker.js), so the page stays responsive while 400 megabytes are
// unpacked. While a pack is added a progress window is open, as for an export: its progress is said every 10
// percent, and its Cancel button stops the adding and leaves nothing behind.

import { PACKS, PACK_WORDS, PackProblem, ROOM_MARGIN } from '../packs.js';
import { existingDir } from '../storage.js';
import { askYesNo } from './widgets.js';
import { progressDialog } from './dialogs.js';

const NOTED = 'musician-forge-web.guitar-packs'; // the packs this computer could not hold: { dist1: true }
const QUIET_MS = 120000; // a worker that has said nothing for this long has stopped (the browser ran out of memory)
const SOON_MS = 1000; // a file that is refused sooner than this shows no progress window at all
const $ = (id) => document.getElementById(id);

function noted() { try { return JSON.parse(localStorage.getItem(NOTED) || '{}') || {}; } catch (e) { return {}; } }
function note(key, unusable) {
  const all = noted();
  if (unusable) all[key] = true; else delete all[key];
  try { localStorage.setItem(NOTED, JSON.stringify(all)); } catch (e) { /* not kept: said again next time */ }
}
// A pack this computer could not hold (the main page's status says so until the pack is added).
export function markUnusable(key) { note(key, true); }

// Deletes a pack's file from the browser's storage. A worker that was stopped a moment ago may still hold the
// file, so a refusal is tried again for a second.
async function removeStored(pack) {
  for (let tries = 0; tries < 10; tries++) {
    try { await (await existingDir(['instruments'])).removeEntry(pack.file); return; } catch (e) {
      if (e && e.name === 'NotFoundError') return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

// Which packs are in this browser's storage, whole: { dist1: { added, unusable }, dist2: ... }. A file that is not
// exactly a pack's size is what an interrupted adding left behind: it is deleted (not while a pack is being added
// in this tab: that file is growing).
export async function packStates(keepPartial = false) {
  const states = {}, marks = noted();
  let dir = null;
  try { dir = await existingDir(['instruments']); } catch (e) { /* nothing kept yet */ }
  for (const pack of PACKS) {
    let added = false;
    if (dir) {
      try {
        const file = await (await dir.getFileHandle(pack.file)).getFile();
        if (file.size === pack.sf2Size) added = true; else if (!keepPartial) await dir.removeEntry(pack.file);
      } catch (e) { /* not there, or another tab is adding it now */ }
    }
    states[pack.key] = { added, unusable: !added && !!marks[pack.key] };
  }
  return states;
}

// The workstation is open in another tab (which loaded its instruments when it opened).
async function openElsewhere() {
  try { return (await navigator.locks.query()).held.some((lock) => lock.name === 'musician-forge-workstation'); } catch (e) { return false; }
}

export function setupPacksPage(app) {
  const add = $('pack-add'), input = $('pack-file'), status = $('pack-status'), removes = $('pack-remove');
  const failed = $('pack-failed'), failedText = $('pack-failed-text');
  const say = (text) => app.announcer.say(text, 'kept'); // (a guitar pack's result is always said in full: area 5)
  let states = {}, adding = false;
  PACKS.forEach((pack) => { const link = $(`pack-link-${pack.key}`); if (link) { link.href = pack.url; link.textContent = PACK_WORDS.download(pack); } });

  const show = () => {
    status.textContent = PACK_WORDS.status(states);
    removes.replaceChildren();
    for (const pack of PACKS) {
      if (!states[pack.key] || !states[pack.key].added) continue;
      const button = document.createElement('button');
      button.type = 'button'; button.id = `pack-remove-${pack.key}`; button.textContent = PACK_WORDS.remove(pack);
      button.addEventListener('click', () => remove(pack));
      removes.appendChild(button);
    }
  };
  const refresh = async () => { states = await packStates(adding); show(); return states; };
  const fail = (text) => { failedText.textContent = text; failed.hidden = false; $('pack-failed-heading').focus(); say(text); };

  async function remove(pack) {
    if (await askYesNo(PACK_WORDS.removeQuestion(pack), { focusNo: true }) !== 'yes') return;
    await removeStored(pack);
    failed.hidden = true;
    await refresh();
    add.focus(); // (the button that was pressed is gone)
    say(PACK_WORDS.removed(pack));
    app.log.add(`guitar pack removed: ${pack.key}`);
  }

  // The chosen file goes to the worker. Resolves with { done: key, already }, { problem, began } or
  // { cancelled: true, pack }. began: the worker had said which pack it is adding, so a file of it may be kept.
  function unpackInWorker(file, onPack, onPercent, control) {
    return new Promise((resolve) => {
      let worker, pack = null, quiet = null, over = false;
      const end = (result) => {
        if (over) return; over = true;
        clearTimeout(quiet);
        try { if (worker) worker.terminate(); } catch (e) { /* gone */ }
        resolve(result);
      };
      // (the worker stopping by itself is the browser running out of memory: this computer cannot hold the pack)
      const stopped = (detail) => end({ problem: { kind: pack ? 'no-room' : 'failed', detail, pack }, began: !!pack });
      const heard = () => { clearTimeout(quiet); quiet = setTimeout(() => stopped('the worker went quiet'), QUIET_MS); };
      control.cancel = () => end({ cancelled: true, pack });
      try { worker = new Worker(new URL('../packworker.js', import.meta.url), { type: 'module' }); } catch (e) { stopped(String(e && e.message)); return; }
      worker.onmessage = (e) => {
        const m = e.data;
        heard();
        if (m.pack) { pack = m.pack; onPack(pack); }
        if (typeof m.percent === 'number') onPercent(m.percent);
        if (m.done) end({ done: m.done, already: !!m.already });
        if (m.problem) end({ problem: m.problem, began: !!pack });
      };
      worker.onerror = (e) => { if (e && e.preventDefault) e.preventDefault(); stopped(`the worker stopped (${(e && e.message) || 'no reason given'})`); };
      heard();
      worker.postMessage({ id: 1, file, packs: PACKS, margin: ROOM_MARGIN });
    });
  }

  async function addFile(file) {
    if (adding || !file) return;
    adding = true;
    failed.hidden = true;
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { /* the browser decides */ }
    const byKey = (key) => PACKS.find((p) => p.key === key) || null;
    const control = { cancel: null };
    // The progress window opens once the file is known to be a pack, or after a second of looking (a file that is
    // refused at once never opens it).
    let progress = null, over = false, line = PACK_WORDS.adding(null), shown = 0, next = 10;
    const openWindow = () => {
      if (progress || over) return;
      progress = progressDialog(PACK_WORDS.addingTitle, line, () => { if (control.cancel) control.cancel(); });
      progress.setPct(shown);
    };
    const waiting = setTimeout(openWindow, SOON_MS);
    let result;
    try {
      result = await unpackInWorker(file, (key) => {
        line = PACK_WORDS.adding(byKey(key));
        openWindow();
        if (progress) progress.setLine(line);
        app.announcer.say(line, 'news');
      }, (percent) => {
        shown = Math.min(99, percent);
        if (progress) progress.setPct(shown);
        let reached = null;
        while (next <= Math.min(90, percent)) { reached = next; next += 10; }
        if (reached !== null) app.announcer.say(`${reached} percent`, 'news');
      }, control);
    } finally {
      // (whatever happened, the window never stays open and the Add button works again)
      over = true;
      clearTimeout(waiting);
      if (progress) progress.close();
      adding = false;
    }
    if (result.cancelled) {
      // (nothing of it is left behind)
      if (result.pack) await removeStored(byKey(result.pack));
      await refresh();
      say(PACK_WORDS.cancelled);
      return;
    }
    if (result.done) {
      const pack = byKey(result.done);
      note(pack.key, false);
      await refresh();
      if (result.already) { say(PACK_WORDS.alreadyAdded(pack)); return; }
      const other = PACKS.find((p) => !states[p.key].added) || null;
      say(PACK_WORDS.added(pack, other, !other && await openElsewhere()));
      app.log.add(`guitar pack added: ${pack.key}`);
      return;
    }
    // Not added: nothing of it is left behind, focus goes to a heading of its own, and the reason is said in plain
    // words. A pack this computer could not hold is marked, and the Add button stays for a later try.
    const problem = new PackProblem(result.problem.kind, result.problem.detail, byKey(result.problem.pack));
    console.warn('A guitar pack was not added:', problem.kind, problem.detail);
    // (the worker deletes what it kept when it can; when it stopped by itself, the page does. Only what this try
    // kept: a file refused before the adding began leaves a copy that is here already, whole, as it is.)
    if (problem.pack && result.began) await removeStored(problem.pack);
    if (problem.pack && problem.kind === 'no-room') note(problem.pack.key, true);
    await refresh();
    const other = problem.pack ? PACKS.find((p) => p !== problem.pack && !states[p.key].added) || null : null;
    fail(PACK_WORDS.failed(problem, other));
    app.log.add(`guitar pack not added: ${problem.kind}`);
  }

  add.addEventListener('click', () => {
    if (adding) return;
    if (!navigator.storage || !navigator.storage.getDirectory) { fail(PACK_WORDS.cannotStore); return; }
    input.value = ''; input.click();
  });
  // (settled: resolves once no pack is being added. The workstation waits for it before it loads its instruments,
  // so a pack chosen a moment before Open the workstation was pressed is there when they load.)
  let last = Promise.resolve();
  input.addEventListener('change', () => { last = addFile(input.files[0]).catch((e) => { adding = false; throw e; }); });
  refresh();
  return { refresh, states: () => states, settled: () => last.catch(() => {}) };
}
