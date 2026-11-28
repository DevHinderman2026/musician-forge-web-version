// Unpacking .7z archives in the browser (the Windows sevenzip.py, which reads the format itself with Python's
// standard library). The FreePats guitar packs are published as .7z files; this reads the archive's table of
// contents (a packed one too) and archives packed with LZMA or LZMA2, which is what the guitar packs use
// (js/lzma.js does the unpacking). Every file is checked against the CRC the archive stores, so a damaged download
// is always caught.
//
// An archive is read through `file`: { size, read(from, to) } gives its bytes from..to as a Uint8Array, at once (in
// a worker, FileReaderSync on a slice of the chosen file), so an archive of 300 megabytes is never in memory whole.
//
// Format reference: 7zFormat.txt from the 7-Zip source (Igor Pavlov, public domain).

import { unpackLzma, unpackLzma2, LzmaError } from './lzma.js';

const SIGNATURE = [0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C];
const K_END = 0x00, K_HEADER = 0x01, K_ARCHIVE_PROPERTIES = 0x02, K_ADDITIONAL_STREAMS = 0x03;
const K_MAIN_STREAMS = 0x04, K_FILES = 0x05, K_PACK_INFO = 0x06, K_UNPACK_INFO = 0x07, K_SUBSTREAMS = 0x08;
const K_SIZE = 0x09, K_CRC = 0x0A, K_FOLDER = 0x0B, K_CODERS_UNPACK_SIZE = 0x0C, K_NUM_UNPACK_STREAM = 0x0D;
const K_EMPTY_STREAM = 0x0E, K_NAME = 0x11, K_ENCODED_HEADER = 0x17;
const CHUNK = 1 << 20;

// The archive is damaged, or packed in a way this reader does not handle.
export class ArchiveError extends Error {}

const TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
// The CRC of some bytes, carried on from `crc` (0 to begin).
export function crc32(bytes, crc = 0) {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

class Reader {
  constructor(data) { this.data = data; this.pos = 0; }
  byte() {
    if (this.pos >= this.data.length) throw new ArchiveError("the archive's table of contents ends too early");
    return this.data[this.pos++];
  }
  bytes(count) {
    if (!(count >= 0) || this.pos + count > this.data.length) throw new ArchiveError("the archive's table of contents ends too early");
    const value = this.data.subarray(this.pos, this.pos + count);
    this.pos += count;
    return value;
  }
  number() {
    const first = this.byte();
    let mask = 0x80, value = 0;
    for (let i = 0; i < 8; i++) {
      if ((first & mask) === 0) return value + (first & (mask - 1)) * 2 ** (8 * i);
      value += this.byte() * 2 ** (8 * i);
      mask >>= 1;
    }
    return value;
  }
  uint32() { const b = this.bytes(4); return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0; }
  // A count of items no table of contents this size can hold is damage.
  checkCount(count) { if (!(count <= this.data.length)) throw new ArchiveError("the archive's table of contents is damaged"); }
  bits(count) {
    const result = [];
    let mask = 0, current = 0;
    for (let i = 0; i < count; i++) {
      if (mask === 0) { current = this.byte(); mask = 0x80; }
      result.push(!!(current & mask));
      mask >>= 1;
    }
    return result;
  }
  // 'All defined' byte, then (if not all) a bit for each item.
  definedBits(count) {
    this.checkCount(count);
    return this.byte() ? new Array(count).fill(true) : this.bits(count);
  }
}

const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const folderUnpackSize = (folder) => {
  const bound = new Set(folder.bindPairs.map(([, out]) => out));
  for (let i = 0; i < folder.unpackSizes.length; i++) if (!bound.has(i)) return folder.unpackSizes[i];
  return folder.unpackSizes[folder.unpackSizes.length - 1];
};

function readPackInfo(r, streams) {
  streams.packPos = r.number();
  const count = r.number();
  r.checkCount(count);
  for (;;) {
    const kind = r.number();
    if (kind === K_END) break;
    if (kind === K_SIZE) { streams.packSizes = []; for (let i = 0; i < count; i++) streams.packSizes.push(r.number()); }
    else if (kind === K_CRC) { for (const flag of r.definedBits(count)) if (flag) r.uint32(); }
    else throw new ArchiveError(`unexpected item ${kind} in the pack information`);
  }
}

function readFolder(r) {
  const folder = { coders: [], bindPairs: [], packed: [], unpackSizes: [], crc: null, totalOut: 0 };
  let totalIn = 0, totalOut = 0;
  const coders = r.number();
  r.checkCount(coders);
  for (let c = 0; c < coders; c++) {
    const flags = r.byte();
    const method = r.bytes(flags & 0x0F);
    let inStreams = 1, outStreams = 1;
    if (flags & 0x10) { inStreams = r.number(); outStreams = r.number(); }
    const props = flags & 0x20 ? r.bytes(r.number()) : new Uint8Array(0);
    if (flags & 0x80) throw new ArchiveError('this archive uses alternative coder methods, which are not supported');
    folder.coders.push({ method, props, inStreams, outStreams });
    totalIn += inStreams; totalOut += outStreams;
  }
  r.checkCount(totalIn); r.checkCount(totalOut);
  for (let i = 0; i < totalOut - 1; i++) folder.bindPairs.push([r.number(), r.number()]);
  const packedCount = totalIn - (totalOut - 1);
  if (packedCount === 1) {
    const boundIn = new Set(folder.bindPairs.map(([i]) => i));
    let free = -1;
    for (let i = 0; i < totalIn && free < 0; i++) if (!boundIn.has(i)) free = i;
    if (free < 0) throw new ArchiveError("the archive's table of contents is damaged");
    folder.packed = [free];
  } else { r.checkCount(packedCount); for (let i = 0; i < packedCount; i++) folder.packed.push(r.number()); }
  folder.totalOut = totalOut;
  return folder;
}

function readUnpackInfo(r, streams) {
  if (r.number() !== K_FOLDER) throw new ArchiveError('the folder list is missing');
  const count = r.number();
  r.checkCount(count);
  if (r.byte() !== 0) throw new ArchiveError('folders stored elsewhere in the archive are not supported');
  streams.folders = [];
  for (let i = 0; i < count; i++) streams.folders.push(readFolder(r));
  if (r.number() !== K_CODERS_UNPACK_SIZE) throw new ArchiveError('the unpacked sizes are missing');
  for (const folder of streams.folders) for (let i = 0; i < folder.totalOut; i++) folder.unpackSizes.push(r.number());
  for (;;) {
    const kind = r.number();
    if (kind === K_END) break;
    if (kind === K_CRC) { const defined = r.definedBits(count); streams.folders.forEach((folder, i) => { if (defined[i]) folder.crc = r.uint32(); }); }
    else throw new ArchiveError(`unexpected item ${kind} in the folder information`);
  }
}

function readSubstreams(r, streams) {
  let counts = streams.folders.map(() => 1);
  let kind = r.number();
  if (kind === K_NUM_UNPACK_STREAM) { counts = streams.folders.map(() => r.number()); kind = r.number(); }
  const sizes = [];
  if (kind === K_SIZE) {
    streams.folders.forEach((folder, f) => {
      const count = counts[f];
      if (count === 0) return;
      r.checkCount(count);
      const these = [];
      for (let i = 0; i < count - 1; i++) these.push(r.number());
      these.push(folderUnpackSize(folder) - these.reduce((sum, v) => sum + v, 0));
      sizes.push(...these);
    });
    kind = r.number();
  } else streams.folders.forEach((folder, f) => { if (counts[f] === 1) sizes.push(folderUnpackSize(folder)); });
  let crcs = [];
  let unknown = 0;
  streams.folders.forEach((folder, f) => { if (!(counts[f] === 1 && folder.crc !== null)) unknown += counts[f]; });
  while (kind !== K_END) {
    if (kind === K_CRC) {
      const defined = r.definedBits(unknown), digests = defined.map((flag) => (flag ? r.uint32() : null));
      let next = 0;
      streams.folders.forEach((folder, f) => {
        if (counts[f] === 1 && folder.crc !== null) crcs.push(folder.crc);
        else for (let i = 0; i < counts[f]; i++) { if (next >= digests.length) throw new ArchiveError("the archive's table of contents is damaged"); crcs.push(digests[next++]); }
      });
    } else throw new ArchiveError(`unexpected item ${kind} in the file sizes`);
    kind = r.number();
  }
  if (!crcs.length) { crcs = []; streams.folders.forEach((folder, f) => { if (counts[f] === 1) crcs.push(folder.crc); else for (let i = 0; i < counts[f]; i++) crcs.push(null); }); }
  streams.substreamCounts = counts; streams.substreamSizes = sizes; streams.substreamCrcs = crcs;
}

function readStreamsInfo(r) {
  const streams = { packPos: 0, packSizes: [], folders: [], substreamCounts: [], substreamSizes: [], substreamCrcs: [] };
  for (;;) {
    const kind = r.number();
    if (kind === K_END) break;
    if (kind === K_PACK_INFO) readPackInfo(r, streams);
    else if (kind === K_UNPACK_INFO) readUnpackInfo(r, streams);
    else if (kind === K_SUBSTREAMS) readSubstreams(r, streams);
    else throw new ArchiveError(`unexpected item ${kind} in the streams information`);
  }
  if (!streams.substreamCounts.length) {
    streams.substreamCounts = streams.folders.map(() => 1);
    streams.substreamSizes = streams.folders.map(folderUnpackSize);
    streams.substreamCrcs = streams.folders.map((folder) => folder.crc);
  }
  return streams;
}

// The unpacked bytes of one folder go to sink(piece), a piece at a time.
function unpackFolder(file, start, folder, packSize, sink) {
  if (folder.coders.length !== 1 || folder.packed.length !== 1) throw new ArchiveError('archives with several coders in a row (filters) are not supported');
  if (!(packSize >= 0) || start + packSize > file.size) throw new ArchiveError('the archive ends too early');
  const coder = folder.coders[0], wanted = folderUnpackSize(folder);
  let at = start;
  const end = start + packSize;
  const read = () => { if (at >= end) return null; const piece = file.read(at, Math.min(end, at + CHUNK)); if (!piece.length) return null; at += piece.length; return piece; };
  if (sameBytes(coder.method, [0x00])) { // stored as it is
    for (let piece = read(); piece; piece = read()) sink(piece);
    if (at !== end) throw new ArchiveError('the archive ends too early');
    return;
  }
  let produced;
  if (sameBytes(coder.method, [0x21])) produced = unpackLzma2(read, sink, coder.props.length ? coder.props[0] : 24, wanted);
  else if (sameBytes(coder.method, [0x03, 0x01, 0x01])) {
    if (coder.props.length < 5) throw new ArchiveError('LZMA settings are missing');
    produced = unpackLzma(read, sink, coder.props, wanted);
  } else throw new ArchiveError(`this archive is packed with a method Musician Forge cannot unpack (${[...coder.method].map((b) => b.toString(16).padStart(2, '0')).join('')})`);
  if (produced !== wanted) throw new ArchiveError("the archive's data is shorter than its table of contents says");
}

function readHeader(file) {
  if (file.size < 32) throw new ArchiveError('this is not a 7z archive');
  const start = file.read(0, 32);
  if (start.length < 32 || !SIGNATURE.every((b, i) => start[i] === b)) throw new ArchiveError('this is not a 7z archive');
  const view = new DataView(start.buffer, start.byteOffset, 32);
  const nextOffset = Number(view.getBigUint64(12, true)), nextSize = Number(view.getBigUint64(20, true)), nextCrc = view.getUint32(28, true);
  if (crc32(start.subarray(12, 32)) !== view.getUint32(8, true)) throw new ArchiveError("the archive's start is damaged");
  if (!(32 + nextOffset + nextSize <= file.size) || nextSize > 2 ** 30) throw new ArchiveError("the archive's table of contents is damaged (it may not have downloaded completely)");
  const header = file.read(32 + nextOffset, 32 + nextOffset + nextSize);
  if (header.length !== nextSize || crc32(header) !== nextCrc) throw new ArchiveError("the archive's table of contents is damaged (it may not have downloaded completely)");
  let r = new Reader(header);
  let kind = r.number();
  while (kind === K_ENCODED_HEADER) {
    const streams = readStreamsInfo(r);
    if (!streams.folders.length || !streams.packSizes.length) throw new ArchiveError("the archive's table of contents is damaged");
    const size = folderUnpackSize(streams.folders[0]);
    if (!(size <= 2 ** 28)) throw new ArchiveError("the archive's table of contents is damaged");
    const data = new Uint8Array(size);
    let got = 0;
    unpackFolder(file, 32 + streams.packPos, streams.folders[0], streams.packSizes[0], (piece) => { if (got + piece.length > size) throw new ArchiveError("the archive's table of contents is damaged"); data.set(piece, got); got += piece.length; });
    if (streams.folders[0].crc !== null && crc32(data) !== streams.folders[0].crc) throw new ArchiveError("the archive's table of contents is damaged");
    r = new Reader(data);
    kind = r.number();
  }
  if (kind !== K_HEADER) throw new ArchiveError("the archive's table of contents is not recognised");
  return r;
}

function readFiles(r, count) {
  r.checkCount(count);
  let names = new Array(count).fill(''), empty = new Array(count).fill(false);
  for (;;) {
    const kind = r.number();
    if (kind === K_END) break;
    const size = r.number(), end = r.pos + size;
    if (!(end <= r.data.length)) throw new ArchiveError("the archive's table of contents ends too early");
    if (kind === K_NAME) {
      if (r.byte() !== 0) throw new ArchiveError('file names stored elsewhere are not supported');
      const raw = r.bytes(end - r.pos);
      if (raw.length % 2) throw new ArchiveError('the archive is damaged (a file name is not text)');
      let text = '';
      for (let i = 0; i < raw.length; i += 2) text += String.fromCharCode(raw[i] | (raw[i + 1] << 8));
      names = text.split('\0').slice(0, count);
    } else if (kind === K_EMPTY_STREAM) empty = r.bits(count);
    r.pos = end;
  }
  return [names, empty];
}

// [{ name, size, crc, folder, offset }] for every file with data in the archive (folders and empty files are left
// out). Throws ArchiveError for an archive that is damaged or packed another way.
export function listFiles(file) {
  try {
    const r = readHeader(file);
    let streams = { packPos: 0, packSizes: [], folders: [], substreamCounts: [], substreamSizes: [], substreamCrcs: [] };
    let names = [], empty = [];
    for (;;) {
      const kind = r.number();
      if (kind === K_END) break;
      if (kind === K_ARCHIVE_PROPERTIES) { while (r.number() !== K_END) r.bytes(r.number()); }
      else if (kind === K_ADDITIONAL_STREAMS) readStreamsInfo(r);
      else if (kind === K_MAIN_STREAMS) streams = readStreamsInfo(r);
      else if (kind === K_FILES) [names, empty] = readFiles(r, r.number());
      else throw new ArchiveError(`unexpected item ${kind} in the table of contents`);
    }
    const entries = [], dataNames = names.filter((n, i) => !empty[i]);
    let next = 0;
    streams.substreamCounts.forEach((count, folder) => {
      let offset = 0;
      for (let i = 0; i < count; i++, next++) {
        const size = streams.substreamSizes[next];
        if (size === undefined) throw new ArchiveError('the archive is damaged (sizes are missing from its table of contents)');
        entries.push({ name: dataNames[next] ?? 'file', size, crc: streams.substreamCrcs[next] ?? null, folder, offset, streams });
        offset += size;
      }
    });
    return entries;
  } catch (e) {
    if (e instanceof ArchiveError) throw e;
    if (e instanceof LzmaError || e instanceof RangeError || e instanceof TypeError) throw new ArchiveError(`the archive is damaged (${e.message})`);
    throw e;
  }
}

// Unpack one file from the archive: its bytes go to sink(piece) in order, and its CRC is checked at the end.
// progress(fraction) is called now and then. Throws ArchiveError when the file comes out damaged or the wrong
// length; anything sink throws (the disk is full) comes through as it is.
export function extractFile(file, entry, sink, progress = null) {
  const streams = entry.streams, folder = streams.folders[entry.folder];
  let packStart = 32 + streams.packPos;
  for (let i = 0; i < entry.folder; i++) packStart += streams.packSizes[i];
  const end = entry.offset + entry.size;
  let position = 0, written = 0, crc = 0, sinkError = null;
  const done = {};
  try {
    unpackFolder(file, packStart, folder, streams.packSizes[entry.folder], (piece) => {
      const pieceEnd = position + piece.length;
      if (pieceEnd > entry.offset && position < end) {
        const part = piece.subarray(Math.max(0, entry.offset - position), Math.min(piece.length, end - position));
        try { sink(part); } catch (e) { sinkError = e; throw e; }
        crc = crc32(part, crc);
        written += part.length;
        if (progress && entry.size) progress(written / entry.size);
      }
      position = pieceEnd;
      if (position >= end) throw done; // (nothing after this file is wanted)
    });
  } catch (e) {
    if (sinkError) throw sinkError;
    if (e !== done) {
      if (e instanceof ArchiveError) throw e;
      if (e instanceof LzmaError || e instanceof RangeError || e instanceof TypeError) throw new ArchiveError(`${entry.name} is damaged and cannot be unpacked (${e.message})`);
      throw e;
    }
  }
  if (written !== entry.size) throw new ArchiveError(`${entry.name} came out ${written} bytes long instead of ${entry.size}`);
  if (entry.crc !== null && crc !== entry.crc) throw new ArchiveError(`${entry.name} is damaged (its check sum does not match)`);
  return { size: written, crc };
}
