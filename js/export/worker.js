// The export worker: plays a song through its own copy of the engine as fast
// as the computer can, off the page's thread, and writes the result into the
// browser's private file storage a piece at a time, so a long song never sits
// in memory. The page then copies the finished file to where the user chose.
//
// Jobs (one at a time):
//   song    one plan -> one WAV or M4A file
//   tracks  one plan for each track -> one WAV file, or a zip of numbered WAV files
//   loud    one plan for each track, measured where the mix distorted

import '../engine/sf2.js';
import '../engine/fx.js';
import '../engine/synth.js';
import '../engine/effects.js';
import '../engine/limiter.js';
import '../engine/core.js';
import { FONTS } from '../engine/sources.js';
import { PACKS } from '../packs.js';
import { PcmEncoder, wavHeader, decodeWav, wavSizeBytes, MAX_WAV_BYTES } from '../wav.js';
import { FTYP, moov, audioSpecificConfig, FRAME } from './mp4.js';
import { ClipFinder, CLIP_LEVEL } from './check.js';
import { resample } from './resample.js';
import { correct, memorySource } from '../pitchfix.js';
import { dirAt } from '../storage.js';

const MFE = globalThis.MFE;
const BLOCK_FRAMES = 4096;
let fonts = null; // the parsed SoundFonts, read once
const sounds = new Map(); // recordings by rate and file


async function loadFonts(job) {
  if (fonts) return;
  fonts = [];
  for (const f of FONTS) {
    let buffer = null;
    try {
      const file = await (await (await dirAt(['instruments'])).getFileHandle(f.file)).getFile();
      if (f.size ? file.size === f.size : file.size > 1000) buffer = await file.arrayBuffer();
    } catch (e) { /* not kept in this browser */ }
    if (!buffer) {
      try { const r = await fetch(new URL(`../../instruments/${f.file}`, import.meta.url)); if (r.ok) buffer = await r.arrayBuffer(); } catch (e) { /* not on the site */ }
    }
    if (buffer) fonts.push({ font: new MFE.SoundFont(buffer, f.file), bankOffset: f.bankOffset || 0 });
    else if (f.main) throw new Error('The instrument sounds could not be read, so nothing was exported.');
  }
  // The guitar packs (js/packs.js): the ones the page has loaded, and of those only what this export plays, since
  // each is about 400 megabytes. A pack that cannot be read stops the export: a song is never exported with its
  // guitar missing.
  const plans = job.plan ? [job.plan] : (job.plans || []).map((p) => p.plan);
  for (const pack of PACKS) {
    if (!(job.packs || []).includes(pack.bank) || !plans.some((plan) => plan.setups.some((s) => s.bank === pack.bank))) continue;
    try {
      const file = await (await (await dirAt(['instruments'])).getFileHandle(pack.file)).getFile();
      if (file.size !== pack.sf2Size) throw new Error('it is not whole');
      fonts.push({ font: new MFE.SoundFont(await file.arrayBuffer(), pack.file), bankOffset: pack.bank });
    } catch (e) {
      console.warn(`${pack.title} could not be read for the export`, e);
      throw new Error(`${pack.title} could not be read, so nothing was exported.`);
    }
  }
}

// A recording's sound at the export's rate. corrected: { file, params, spans } when `id` names a pitch-corrected
// sound (js/pitchstore.js): it is worked out here from the take's file, as the page's worker does for playing, but
// kept at the file's full quality.
async function loadSound(audio, id, rate, corrected = null) {
  const key = `${rate}:${audio.dir.join('/')}/${id}`;
  if (sounds.has(key)) return sounds.get(key);
  let buffer = null;
  try {
    const f = await (await (await dirAt(audio.dir)).getFileHandle(corrected ? corrected.file : id)).getFile();
    const wav = decodeWav(await f.arrayBuffer());
    let heard = wav.channels;
    if (corrected && wav.rate === 48000) { // (recordings are kept at 48 kHz, and the song's keys are laid over them in its samples)
      try {
        const starts = corrected.spans.map((span) => span[0]), masks = corrected.spans.map((span) => span[1]);
        const allowedAt = (sample) => { let i = 0; while (i + 1 < starts.length && starts[i + 1] <= sample) i++; return masks[i]; };
        let out = null;
        const make = () => { out = heard.map((c) => new Float32Array(c.length)); return out; };
        if (correct(memorySource(heard), wav.rate, corrected.params, allowedAt, make)) heard = out;
      } catch (e) { console.warn('Pitch correction failed for a recording; it is exported as recorded', e); }
    }
    const channels = heard.map((c) => resample(c, wav.rate, rate));
    buffer = { channels, frames: channels[0].length, scale: 1 };
  } catch (e) { /* a missing or damaged recording plays as silence */ }
  sounds.set(key, buffer);
  return buffer;
}

async function makeEngine(rate, plan, audio) {
  const engine = new MFE.Engine(rate, { channels: 40, live: false });
  for (const f of fonts) engine.synth.addSoundFont(f.font, f.bankOffset);
  const ids = new Set(plan.audio.map((p) => p.id));
  for (const id of ids) { const b = await loadSound(audio, id, rate, (plan.corrected && plan.corrected[id]) || null); if (b) engine.setBuffer(id, b); }
  return engine;
}

// ---- Writers ------------------------------------------------------------------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crcAdd(crc, bytes) { let c = crc; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8); return c; }

class Out { // one file in private storage, written in order with a few places filled in later
  static async open(path, name) {
    const dir = await dirAt(path, true);
    const fh = await dir.getFileHandle(name, { create: true });
    const o = new Out();
    o.handle = await fh.createSyncAccessHandle(); o.handle.truncate(0); o.at = 0;
    return o;
  }
  write(bytes) { this.handle.write(bytes, { at: this.at }); this.at += bytes.length; }
  patch(bytes, at) { this.handle.write(bytes, { at }); }
  close() { this.handle.flush(); this.handle.close(); }
}

class WavPart { // a WAV file's bytes inside an Out (the whole file, or one file of a zip)
  constructor(out, rate, bits, limit = MAX_WAV_BYTES) {
    this.out = out; this.rate = rate; this.bits = bits; this.limit = limit; this.frames = 0; this.start = out.at;
    this.pcm = new PcmEncoder(bits);
    this._put(wavHeader(0, 2, rate, bits));
  }
  _put(bytes) { this.out.write(bytes); }
  write(left, right) {
    if (wavSizeBytes(this.frames + left.length, 2, this.bits) >= this.limit) throw new Error('This export would reach 1 gigabyte. Export a shorter range or use 16-bit.');
    this._put(this.pcm.encode([left, right], left.length)); this.frames += left.length;
  }
  // The header is written again now the length is known; returns [crc, bytes] for a zip.
  finish() {
    const header = wavHeader(this.frames, 2, this.rate, this.bits), size = this.out.at - this.start;
    this.out.patch(header, this.start);
    // the checksum covers the final header: the first 44 bytes are taken out and put back
    return { size, header };
  }
}

function le(n, bytes) { const o = []; for (let i = 0; i < bytes; i++) o.push((n >>> (8 * i)) & 255); return o; }

// options.limiter: the safety limiter is on (Windows 0.9.15). The clip finder then looks for where it turned the mix
// down by more than 3 dB (its levels are before the limiter), not for where full scale cut it off.
async function renderTo(engine, plan, options, onBlock, progress) {
  let frames = 0, peak = 0, last = -1;
  const clips = new ClipFinder(engine.rate, options.limiter ? MFE.limiter.WORKED_LEVEL : CLIP_LEVEL);
  for (const b of MFE.renderSteps(engine, plan, { ...options, blockFrames: BLOCK_FRAMES, onProgress: (f) => { const pct = Math.floor(f * 100); if (pct !== last) { last = pct; progress(f); } } })) {
    clips.add(b.levels, frames);
    for (let i = 0; i < b.left.length; i++) { const x = Math.abs(b.left[i]), y = Math.abs(b.right[i]); if (x > peak) peak = x; if (y > peak) peak = y; }
    frames += b.left.length;
    const wait = onBlock(b.left, b.right);
    if (wait) await wait;
  }
  return { frames, peak, clips: clips.windows() };
}

function renderOptions(job) { return { tailSeconds: job.tail ? 10 : 0, untilSilent: !!job.untilSilent, fadeSeconds: job.fadeSeconds || 0, limiter: job.limiter !== false }; }

async function exportSong(job, progress) {
  const engine = await makeEngine(job.rate, job.plan, job.audio);
  const out = await Out.open(job.out.dir, job.out.file);
  try {
    if (job.format === 'm4a') {
      const config = { codec: job.codec || 'mp4a.40.2', sampleRate: job.rate, numberOfChannels: 2, bitrate: 192000 };
      const sizes = []; let description = null, failed = null, skip = 0, first = true;
      out.write(FTYP); const mdatAt = out.at; out.write(new Uint8Array([0, 0, 0, 0, 0x6d, 0x64, 0x61, 0x74])); const dataAt = out.at;
      const encoder = new AudioEncoder({
        output: (chunk, meta) => {
          if (meta && meta.decoderConfig && meta.decoderConfig.description && !description) description = new Uint8Array(meta.decoderConfig.description.slice ? meta.decoderConfig.description.slice(0) : meta.decoderConfig.description);
          if (first) { first = false; if (chunk.timestamp < 0) skip = Math.round(-chunk.timestamp * job.rate / 1e6); }
          const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes);
          sizes.push(bytes.length); out.write(bytes);
        },
        error: (e) => { failed = e; },
      });
      encoder.configure(config);
      let sent = 0;
      const result = await renderTo(engine, job.plan, renderOptions(job), (left, right) => {
        if (failed) throw failed;
        const data = new Float32Array(left.length * 2); data.set(left, 0); data.set(right, left.length);
        const frame = new AudioData({ format: 'f32-planar', sampleRate: job.rate, numberOfFrames: left.length, numberOfChannels: 2, timestamp: Math.round(sent * 1e6 / job.rate), data });
        sent += left.length;
        encoder.encode(frame); frame.close();
        // let the encoder catch up, so its frames reach the file as the song is made
        if (encoder.encodeQueueSize > 8) return new Promise((resolve) => setTimeout(resolve, 0));
        return null;
      }, progress);
      await encoder.flush(); encoder.close();
      if (failed) throw failed;
      const total = out.at - dataAt;
      const size = 8 + total;
      out.patch(new Uint8Array([size >>> 24, (size >>> 16) & 255, (size >>> 8) & 255, size & 255]), mdatAt);
      out.write(moov({ rate: job.rate, channels: 2, config: description || audioSpecificConfig(job.rate, 2), sizes, dataAt, skip }));
      const bytes = out.at; out.close();
      return { ...result, bytes, seconds: result.frames / job.rate, limited: job.limiter !== false };
    }
    const wav = new WavPart(out, job.rate, job.bits);
    const result = await renderTo(engine, job.plan, renderOptions(job), (left, right) => { wav.write(left, right); }, progress);
    wav.finish();
    const bytes = out.at; out.close();
    return { ...result, bytes, seconds: result.frames / job.rate, limited: job.limiter !== false };
  } catch (e) { try { out.close(); } catch (x) { /* closed */ } throw e; }
}

// Tracks on their own: every file has the same length, from the start of the
// song, so they line up side by side in another program.
async function exportTracks(job, progress) {
  const out = await Out.open(job.out.dir, job.out.file);
  const single = job.single, central = [];
  let peak = 0, seconds = 0;
  const distorted = [];
  try {
    for (let k = 0; k < job.plans.length; k++) {
      const { plan, name, trackId } = job.plans[k];
      const engine = await makeEngine(job.rate, plan, job.audio);
      const nameBytes = new TextEncoder().encode(name);
      const headerAt = out.at;
      if (!single) out.write(new Uint8Array([...le(0x04034b50, 4), ...le(20, 2), ...le(0x0800, 2), ...le(0, 2), ...le(0, 2), ...le(0x21, 2), ...le(0, 4), ...le(0, 4), ...le(0, 4), ...le(nameBytes.length, 2), ...le(0, 2), ...nameBytes]));
      const dataAt = out.at;
      const wav = new WavPart(out, job.rate, job.bits);
      let crc = 0xffffffff; const pieces = [];
      const result = await renderTo(engine, plan, renderOptions(job), (left, right) => {
        const before = out.at; wav.write(left, right);
        if (!single) pieces.push([before, out.at - before]);
      }, (f) => progress((k + f) / job.plans.length));
      const { size, header } = wav.finish();
      if (!single) {
        // the checksum of the finished file: its header, then the sound as written
        crc = crcAdd(crc, header);
        const buf = new Uint8Array(1 << 20);
        for (const [at, len] of pieces) for (let o = 0; o < len; o += buf.length) { const n = Math.min(buf.length, len - o); const view = buf.subarray(0, n); out.handle.read(view, { at: at + o }); crc = crcAdd(crc, view); }
        crc = (crc ^ 0xffffffff) >>> 0;
        out.patch(new Uint8Array([...le(crc, 4), ...le(size, 4), ...le(size, 4)]), headerAt + 14);
        central.push({ nameBytes, crc, size, headerAt });
      }
      peak = Math.max(peak, result.peak); seconds = Math.max(seconds, result.frames / job.rate);
      if (result.clips.length) distorted.push({ trackId, windows: result.clips });
    }
    if (!single) {
      const start = out.at;
      for (const c of central) out.write(new Uint8Array([...le(0x02014b50, 4), ...le(20, 2), ...le(20, 2), ...le(0x0800, 2), ...le(0, 2), ...le(0, 2), ...le(0x21, 2), ...le(c.crc, 4), ...le(c.size, 4), ...le(c.size, 4), ...le(c.nameBytes.length, 2), ...le(0, 2), ...le(0, 2), ...le(0, 2), ...le(0, 2), ...le(0, 4), ...le(c.headerAt, 4), ...c.nameBytes]));
      const size = out.at - start;
      out.write(new Uint8Array([...le(0x06054b50, 4), ...le(0, 2), ...le(0, 2), ...le(central.length, 2), ...le(central.length, 2), ...le(size, 4), ...le(start, 4), ...le(0, 2)]));
    }
    const bytes = out.at; out.close();
    return { files: job.plans.length, peak, seconds, distorted, bytes, limited: job.limiter !== false };
  } catch (e) { try { out.close(); } catch (x) { /* closed */ } throw e; }
}

// Each track on its own, up to the last place the mix distorts, measured there.
async function loudTracks(job, progress) {
  const rate = job.rate, until = Math.floor(Math.max(...job.windows.map((w) => w[1])) * rate) + 1;
  const spans = job.windows.map(([a, b]) => [Math.floor(a * rate), Math.floor(b * rate) + 1]);
  const found = [];
  for (let k = 0; k < job.plans.length; k++) {
    const { plan, trackId } = job.plans[k];
    const engine = await makeEngine(rate, plan, job.audio);
    let level = 0, done = 0;
    for (const b of MFE.renderSteps(engine, plan, { tailSeconds: 0, fadeSeconds: job.fadeSeconds || 0, blockFrames: BLOCK_FRAMES, stopAtSample: until })) {
      const first = done; done += b.levels.length;
      for (const [a, z] of spans) { const lo = Math.max(a, first), hi = Math.min(z, done); for (let i = lo; i < hi; i++) if (b.levels[i - first] > level) level = b.levels[i - first]; }
      if ((done / BLOCK_FRAMES) % 16 === 0) progress((k + Math.min(1, done / until)) / job.plans.length);
    }
    found.push({ trackId, level });
  }
  found.sort((a, b) => b.level - a.level);
  return { levels: found };
}

self.onmessage = async (e) => {
  const job = e.data;
  const progress = (fraction) => self.postMessage({ type: 'progress', fraction });
  try {
    await loadFonts(job);
    let result;
    if (job.type === 'song') result = await exportSong(job, progress);
    else if (job.type === 'tracks') result = await exportTracks(job, progress);
    else if (job.type === 'loud') result = await loudTracks(job, progress);
    else throw new Error('unknown job');
    self.postMessage({ type: 'done', result });
  } catch (err) {
    self.postMessage({ type: 'failed', text: String((err && err.message) || err) });
  }
};
self.postMessage({ type: 'ready' });
