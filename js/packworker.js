// Adds a guitar pack away from the page (the main page asks: js/ui/packspage.js; js/packadd.js does the checking
// and unpacking): reads the file the user chose a piece at a time, unpacks its SoundFont straight into the site's
// private storage, and then loads it whole once, as the sound engine will, to find out whether this computer can
// hold it. Whatever goes wrong, nothing of the pack is left behind.
//
// The three stages decided on 24 October 2026, so a computer that cannot hold a pack is caught whenever it shows:
// 1. before unpacking: is there room in the browser's storage for the unpacked pack and a margin;
// 2. while unpacking: the storage running full, memory running out, or this worker stopping (the page notices);
// 3. after unpacking: the whole pack read into memory and parsed as the sound engine parses it.
//
// A request: { id, file: the chosen File, packs: the packs it may be (js/packs.js, PACKS), margin: the room to
//   leave free in the storage besides the pack (ROOM_MARGIN when it is left out) }
// Answers: { id, pack: key } once it is known which pack the file is; { id, percent } now and then;
//   then { id, done: key } ({ id, done: key, already: true } when that pack was here already, whole), or
//   { id, problem: { kind, detail, pack: key or null } } (js/packs.js, PackProblem).

import './engine/sf2.js';
import { identify, unpack } from './packadd.js';
import { PackProblem, ROOM_MARGIN } from './packs.js';
import { dirAt } from './storage.js';

const MFE = globalThis.MFE;
let last = Promise.resolve();
self.onmessage = (e) => { const request = e.data; last = last.then(() => work(request)); };

// The storage is full, or the browser could not find the memory.
const noRoom = (e) => !!e && (e.name === 'QuotaExceededError' || e instanceof RangeError || /out of memory|allocation failed|quota/i.test(String(e.message || '')));

async function work(m) {
  let dir = null, access = null, found = null, began = false;
  try {
    const reader = new FileReaderSync();
    const source = { size: m.file.size, read: (from, to) => new Uint8Array(reader.readAsArrayBuffer(m.file.slice(from, to))) };
    found = identify(source, m.packs);
    const pack = found.pack;
    dir = await dirAt(['instruments'], true);
    // (the pack is here already, whole: it is left as it is, and the page is never told a pack is being added, so
    // nothing it does afterwards can touch the copy that is here)
    try {
      const kept = await (await dir.getFileHandle(pack.file)).getFile();
      if (kept.size === pack.sf2Size) { found = null; self.postMessage({ id: m.id, done: pack.key, already: true }); return; }
    } catch (e) { /* it is not here */ }
    self.postMessage({ id: m.id, pack: pack.key });
    // 1. room in the storage (what an interrupted adding left of this pack is given back first)
    try { await dir.removeEntry(pack.file); } catch (e) { /* there was none */ }
    if (navigator.storage && navigator.storage.estimate) {
      const { quota = 0, usage = 0 } = await navigator.storage.estimate();
      const need = pack.sf2Size + (typeof m.margin === 'number' ? m.margin : ROOM_MARGIN);
      if (quota && quota - usage < need) throw new PackProblem('no-room', `the browser has ${quota - usage} bytes of storage left, and the pack needs ${need}`, pack);
    }
    // 2. unpacked straight into the storage
    began = true;
    const handle = await dir.getFileHandle(pack.file, { create: true });
    access = await handle.createSyncAccessHandle();
    access.truncate(0);
    let at = 0, shown = -1;
    unpack(source, found, (piece) => {
      for (let done = 0; done < piece.length;) {
        const n = access.write(piece.subarray(done), { at: at + done });
        if (!(n > 0)) throw Object.assign(new Error('the storage took no more'), { name: 'QuotaExceededError' });
        done += n;
      }
      at += piece.length;
    }, (fraction) => { const percent = Math.floor(fraction * 90); if (percent !== shown) { shown = percent; self.postMessage({ id: m.id, percent }); } });
    access.flush(); access.close(); access = null;
    // 3. the whole pack in memory once, read as the sound engine reads it
    const kept = await handle.getFile();
    if (kept.size !== pack.sf2Size) throw new PackProblem('damaged', `what was kept is ${kept.size} bytes long instead of ${pack.sf2Size}`, pack);
    let font = null;
    try { font = new MFE.SoundFont(await kept.arrayBuffer(), pack.file); } catch (e) {
      throw new PackProblem(noRoom(e) ? 'no-room' : 'damaged', `it could not be loaded (${e && e.message})`, pack);
    }
    if (!font.presets.some((p) => p.bank === 0 && p.program === 0)) throw new PackProblem('damaged', 'it has no instrument on bank 0, program 0', pack);
    font = null;
    self.postMessage({ id: m.id, percent: 100 });
    self.postMessage({ id: m.id, done: pack.key });
  } catch (e) {
    try { if (access) access.close(); } catch (closing) { /* closed already */ }
    // every partly unpacked or stored file for the pack is deleted at once, so no space is left taken up
    if (began && dir && found) { try { await dir.removeEntry(found.pack.file); } catch (removing) { /* nothing was kept */ } }
    const pack = e instanceof PackProblem ? e.pack : (found ? found.pack : null);
    const kind = e instanceof PackProblem ? e.kind : noRoom(e) ? 'no-room' : 'failed';
    self.postMessage({ id: m.id, problem: { kind, detail: String((e && (e.detail || e.message)) || e), pack: pack ? pack.key : null } });
  }
}
