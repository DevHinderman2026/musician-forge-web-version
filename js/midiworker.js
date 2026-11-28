// Reads a MIDI file away from the page, so a big file never freezes it (area 7). The page sends
// { bytes: ArrayBuffer }; this answers with { progress: 0 to 1 } as it goes, then { contents } with
// what the file holds, or { refused: words } for a file that cannot be imported, or { error: words }
// for anything unexpected. Cancelling is the page ending this worker.
import { parseMidi, MidiImportError } from './midi.js';

self.onmessage = (e) => {
  try {
    let last = -1;
    const contents = parseMidi(new Uint8Array(e.data.bytes), (fraction) => {
      const pct = Math.floor(fraction * 100);
      if (pct !== last) { last = pct; self.postMessage({ progress: fraction }); }
    });
    self.postMessage({ contents });
  } catch (err) {
    if (err instanceof MidiImportError) self.postMessage({ refused: err.message });
    else self.postMessage({ error: String(err && err.message || err) });
  }
};
