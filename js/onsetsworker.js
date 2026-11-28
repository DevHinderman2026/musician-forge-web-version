// Finds the hits in a recording away from the page (js/hitfinder.js asks; js/onsets.js does the finding): reads a
// take's file from the site's private storage, finds the hits in the part of it that plays, and hands back what was
// found and, when the page has room for it, the take's sound, so later changes to that recording are worked out on
// the page at once. One request at a time, so two long recordings are never in memory together.
//
// A request: { id, path: the folders of the project's recordings, file, offset, length (frames; 0: to the end),
//   rate, hits: find the hits, data: hand the take's sound back }
// The answer: { id, analysis (what analyse() gives) or null, channels: [Float32Array] or null }, or { id, error }.

import { analyse, playedPart } from './onsets.js';
import { decodeWav } from './wav.js';
import { dirAt } from './storage.js';

let last = Promise.resolve();
self.onmessage = (e) => { const request = e.data; last = last.then(() => work(request)); };

async function work(m) {
  try {
    const dir = await dirAt(m.path);
    const file = await (await dir.getFileHandle(m.file)).getFile();
    const buffer = await file.arrayBuffer();
    const reply = { id: m.id, analysis: null, channels: null };
    const transfer = [];
    if (m.data) {
      const wav = decodeWav(buffer);
      if (m.hits) reply.analysis = analyse(playedPart(wav.channels, m.offset, m.length), m.rate);
      reply.channels = wav.channels;
      for (const channel of wav.channels) transfer.push(channel.buffer);
    } else {
      // only the part that plays is read: a long recording the page has no room for
      const wav = decodeWav(buffer, 2, m.offset, m.length || Infinity);
      reply.analysis = analyse(playedPart(wav.channels), m.rate);
    }
    self.postMessage(reply, transfer);
  } catch (e) {
    self.postMessage({ id: m.id, error: String((e && e.message) || e) });
  }
}
