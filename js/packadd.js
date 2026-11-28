// Adding a guitar pack: which pack a chosen file holds, and unpacking or copying its SoundFont with every check the
// Windows edition makes (packs.py, install_pack): the SoundFont inside must be the one the pack promises, by its
// exact size and the CRC its archive stores, and what comes out must have that size, that CRC, and begin as a
// SoundFont does.
//
// No part of this file touches the page: it runs in a worker (js/packworker.js), and in Node for the checks.

import { listFiles, extractFile, ArchiveError, crc32 } from './sevenzip.js';
import { PACKS, PackProblem } from './packs.js';

const isSoundFont = (head) => head.length >= 12 && String.fromCharCode(head[0], head[1], head[2], head[3]) === 'RIFF' && String.fromCharCode(head[8], head[9], head[10], head[11]) === 'sfbk';
const CHUNK = 1 << 22;

// Which pack a chosen file holds. source: { size, read(from, to) → Uint8Array }. packs: the packs it may be (each
// { key, sf2Size, sf2Crc, ... }). Returns { pack, entry }: entry is the SoundFont inside a .7z archive, or null for
// a SoundFont that is already unpacked. Throws PackProblem.
export function identify(source, packs = PACKS) {
  if (isSoundFont(source.read(0, Math.min(12, source.size)))) {
    const sized = packs.filter((p) => p.sf2Size === source.size);
    if (!sized.length) throw new PackProblem('wrong-file', `a SoundFont of ${source.size} bytes is neither pack`);
    // (which pack, and whether it is that pack at all, by its CRC: read through once before anything is kept)
    let crc = 0;
    for (let at = 0; at < source.size; at += CHUNK) crc = crc32(source.read(at, Math.min(source.size, at + CHUNK)), crc);
    const pack = sized.find((p) => (p.sf2Crc >>> 0) === crc);
    if (!pack) throw new PackProblem('wrong-file', `the SoundFont's CRC is ${crc.toString(16)}, which is neither pack's`, sized.length === 1 ? sized[0] : null);
    return { pack, entry: null };
  }
  let entries;
  try { entries = listFiles(source); } catch (e) {
    if (!(e instanceof ArchiveError)) throw e;
    throw new PackProblem(e.message === 'this is not a 7z archive' ? 'wrong-file' : 'damaged', e.message);
  }
  const fonts = entries.filter((e) => e.name.toLowerCase().endsWith('.sf2'));
  if (!fonts.length) throw new PackProblem('wrong-file', 'the archive has no SoundFont in it');
  const entry = fonts.reduce((best, e) => (e.size > best.size ? e : best));
  // the SoundFont must be the one a pack promises, by its exact size and the CRC the archive stores for it, before
  // 400 megabytes are unpacked for nothing
  const sized = packs.filter((p) => p.sf2Size === entry.size);
  if (!sized.length) throw new PackProblem('wrong-file', `the archive holds a SoundFont of ${entry.size} bytes, which is neither pack`);
  const pack = entry.crc === null ? sized[0] : sized.find((p) => (p.sf2Crc >>> 0) === entry.crc);
  if (!pack) throw new PackProblem('wrong-file', `the SoundFont's CRC is ${entry.crc.toString(16)}, which is neither pack's`, sized.length === 1 ? sized[0] : null);
  return { pack, entry };
}

// Unpack (or copy) the pack's SoundFont: its bytes go to write(piece) in order, and it is checked on the way: its
// CRC against the pack's, its length, and that it begins as a SoundFont does. progress(fraction) is called now and
// then. Throws PackProblem('damaged') when a check fails; what write throws (the storage is full) comes through.
export function unpack(source, found, write, progress = null) {
  const { pack, entry } = found;
  let crc = 0, written = 0, head = null;
  const take = (piece) => {
    if (!head && piece.length) { head = new Uint8Array(12); head.set(piece.subarray(0, Math.min(12, piece.length))); }
    write(piece);
    crc = crc32(piece, crc);
    written += piece.length;
  };
  if (entry) {
    try { extractFile(source, entry, take, progress); } catch (e) {
      if (!(e instanceof ArchiveError)) throw e;
      throw new PackProblem('damaged', e.message, pack);
    }
  } else {
    for (let at = 0; at < source.size; at += CHUNK) {
      const piece = source.read(at, Math.min(source.size, at + CHUNK));
      if (!piece.length) break;
      take(piece);
      if (progress) progress(written / source.size);
    }
  }
  if (written !== pack.sf2Size) throw new PackProblem('damaged', `the SoundFont came out ${written} bytes long instead of ${pack.sf2Size}`, pack);
  if (crc !== (pack.sf2Crc >>> 0)) throw new PackProblem(entry ? 'damaged' : 'wrong-file', `the SoundFont's CRC is ${crc.toString(16)} instead of ${(pack.sf2Crc >>> 0).toString(16)}`, pack);
  if (!head || !isSoundFont(head)) throw new PackProblem('damaged', 'what was unpacked is not a SoundFont', pack);
  return { size: written, crc };
}
