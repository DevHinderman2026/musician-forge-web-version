// Works out pitch correction away from the page (js/pitchstore.js asks; js/pitchfix.js does the work): reads a take's
// file from the site's private storage a piece at a time, finds its pitch, and hands back the corrected sound as the
// sound engine plays recordings (16-bit whole numbers). One request at a time, and a long recording is never in
// memory whole: only its corrected copy is.
//
// What is found in a take's sound without the effect's settings (its pitch, and where each wave cycle is) is kept
// here, so other settings, another key, or the same take after the sound was restarted are worked out quickly.
//
// A request: { id, path: the folders of the project's recordings, file, rate, params: the effect's settings
//   { speed, strength, scale }, or null when only the take's pitch is wanted, spans: the song's keys during the
//   take, [[first sample, the allowed pitch classes as twelve bits]] }
// The answer: { id, voiced: frames with a clear pitch, total: all frames, channels: [Int16Array], or null when the
//   take plays exactly as recorded }, or { id, error }.

import { analyse, correct, memorySource } from './pitchfix.js';
import { wavInfo, wavSource, decodeWav } from './wav.js';
import { dirAt } from './storage.js';

const KEPT = 64; // how many takes' pitch is kept (it is small)
const analyses = new Map();
let last = Promise.resolve();
self.onmessage = (e) => { const request = e.data; last = last.then(() => work(request)); };

// The take's sound, read from its file a piece at a time where the browser can read a file on the spot.
async function sourceOf(file) {
  if (typeof FileReaderSync === 'function') {
    const reader = new FileReaderSync();
    const read = (from, to) => reader.readAsArrayBuffer(file.slice(from, to));
    let info;
    try { info = wavInfo(read(0, Math.min(file.size, 65536)), file.size); } catch (e) { info = wavInfo(read(0, file.size)); } // (a header longer than usual)
    return { rate: info.rate, source: wavSource(info, read) };
  }
  const wav = decodeWav(await file.arrayBuffer());
  return { rate: wav.rate, source: memorySource(wav.channels) };
}

async function work(m) {
  try {
    const dir = await dirAt(m.path);
    const file = await (await dir.getFileHandle(m.file)).getFile();
    const { rate, source } = await sourceOf(file);
    if (rate !== m.rate) throw new Error(`the recording is at ${rate} hertz`);
    const key = `${m.path.join('/')}/${m.file}/${file.size}/${file.lastModified}`;
    let analysis = analyses.get(key);
    if (!analysis) {
      analysis = analyse(source, rate);
      if (analyses.size >= KEPT) analyses.delete(analyses.keys().next().value);
      analyses.set(key, analysis);
    }
    const reply = { id: m.id, voiced: analysis.voiced, total: analysis.total, channels: null };
    const transfer = [];
    if (m.params) {
      const starts = m.spans.map((span) => span[0]), masks = m.spans.map((span) => span[1]);
      const allowedAt = (sample) => { let i = 0; while (i + 1 < starts.length && starts[i + 1] <= sample) i++; return masks[i]; };
      let out = null;
      const make = () => { out = Array.from({ length: source.channels }, () => new Int16Array(source.frames)); return out; };
      if (correct(source, rate, m.params, allowedAt, make, analysis)) { reply.channels = out; for (const channel of out) transfer.push(channel.buffer); }
    }
    self.postMessage(reply, transfer);
  } catch (e) {
    self.postMessage({ id: m.id, error: String((e && e.message) || e) });
  }
}
