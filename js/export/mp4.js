// Packing AAC sound into an .m4a file (an MP4 file with one sound track).
// The browser's own encoder (WebCodecs) makes the AAC frames; this file only
// writes the boxes around them.

const enc = new TextEncoder();
function u32(n) { return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]; }
function u16(n) { return [(n >>> 8) & 255, n & 255]; }
function box(type, ...parts) {
  let size = 8;
  for (const p of parts) size += p.length;
  const out = new Uint8Array(size);
  out.set(u32(size), 0); out.set(enc.encode(type), 4);
  let at = 8;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
function full(type, version, flags, ...parts) { return box(type, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts); }
function descriptor(tag, ...parts) {
  let size = 0;
  for (const p of parts) size += p.length;
  const out = new Uint8Array(5 + size);
  out[0] = tag; out[1] = 0x80; out[2] = 0x80; out[3] = 0x80; out[4] = size & 0x7f; // (sizes here are always under 128)
  let at = 5;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const RATE_INDEX = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
// The two bytes that tell a player this is AAC LC at this rate and channel count.
export function audioSpecificConfig(rate, channels) {
  const index = RATE_INDEX.indexOf(rate);
  if (index < 0) throw new Error('rate');
  return new Uint8Array([(2 << 3) | (index >> 1), ((index & 1) << 7) | (channels << 3)]);
}

export const FTYP = box('ftyp', enc.encode('M4A '), u32(0), enc.encode('M4A '), enc.encode('mp42'), enc.encode('isom'));
export const FRAME = 1024; // samples in one AAC frame

// The moov box: where every frame is and how long it lasts.
//   sizes: each frame's bytes; dataAt: where the first frame starts in the file;
//   skip: priming samples at the start a player should leave out.
export function moov({ rate, channels, config, sizes, dataAt, kbps = 192, skip = 0, perChunk = 43 }) {
  const count = sizes.length, duration = count * FRAME, played = Math.max(0, duration - skip);
  const matrix = [...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x40000000)];
  const mvhd = full('mvhd', 0, 0, [...u32(0), ...u32(0), ...u32(rate), ...u32(played), ...u32(0x10000), ...u16(0x100), ...u16(0), ...u32(0), ...u32(0), ...matrix, ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(2)]);
  const tkhd = full('tkhd', 0, 7, [...u32(0), ...u32(0), ...u32(1), ...u32(0), ...u32(played), ...u32(0), ...u32(0), ...u16(0), ...u16(0), ...u16(0x100), ...u16(0), ...matrix, ...u32(0), ...u32(0)]);
  const mdhd = full('mdhd', 0, 0, [...u32(0), ...u32(0), ...u32(rate), ...u32(duration), ...u16(0x55c4), ...u16(0)]);
  const hdlr = full('hdlr', 0, 0, [...u32(0), ...enc.encode('soun'), ...u32(0), ...u32(0), ...u32(0), ...enc.encode('SoundHandler'), 0]);
  const esds = full('esds', 0, 0, descriptor(0x03, [...u16(1), 0],
    descriptor(0x04, [0x40, 0x15, 0, 0x06, 0, ...u32(kbps * 1000), ...u32(kbps * 1000)], descriptor(0x05, config)),
    descriptor(0x06, [0x02])));
  const mp4a = box('mp4a', [0, 0, 0, 0, 0, 0, ...u16(1), ...u32(0), ...u32(0), ...u16(channels), ...u16(16), ...u16(0), ...u16(0), ...u16(rate), ...u16(0)], esds);
  const stsd = full('stsd', 0, 0, u32(1), mp4a);
  const stts = full('stts', 0, 0, [...u32(1), ...u32(count), ...u32(FRAME)]);
  const chunks = Math.ceil(count / perChunk), lastCount = count - (chunks - 1) * perChunk;
  const stscEntries = chunks <= 1 || lastCount === perChunk ? [[1, chunks <= 1 ? count : perChunk]] : [[1, perChunk], [chunks, lastCount]];
  const stsc = full('stsc', 0, 0, [...u32(stscEntries.length), ...stscEntries.flatMap(([first, n]) => [...u32(first), ...u32(n), ...u32(1)])]);
  const stszBytes = new Uint8Array(8 + count * 4), sv = new DataView(stszBytes.buffer);
  sv.setUint32(4, count);
  const stcoBytes = new Uint8Array(4 + chunks * 4), cv = new DataView(stcoBytes.buffer);
  cv.setUint32(0, chunks);
  let at = dataAt;
  for (let i = 0; i < count; i++) {
    if (i % perChunk === 0) cv.setUint32(4 + (i / perChunk) * 4, at);
    sv.setUint32(8 + i * 4, sizes[i]); at += sizes[i];
  }
  const stbl = box('stbl', stsd, stts, stsc, full('stsz', 0, 0, stszBytes), full('stco', 0, 0, stcoBytes));
  const dinf = box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1)));
  const minf = box('minf', full('smhd', 0, 0, [0, 0, 0, 0]), dinf, stbl);
  const mdia = box('mdia', mdhd, hdlr, minf);
  const parts = [tkhd];
  // an edit list tells the player to leave the encoder's priming samples out
  if (skip > 0) parts.push(box('edts', full('elst', 0, 0, [...u32(1), ...u32(played), ...u32(skip), ...u16(1), ...u16(0)])));
  parts.push(mdia);
  return box('moov', mvhd, box('trak', ...parts));
}

// About how big an M4A export will be (192 kbps).
export function m4aSizeBytes(seconds, kbps = 192) { return Math.round(seconds * kbps * 1000 / 8) + 4096; }
