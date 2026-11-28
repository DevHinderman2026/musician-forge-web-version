// Writing and reading WAV files (Windows' wavfile.py): 16-bit and 24-bit PCM.
// 16-bit files get a tiny amount of dither noise (TPDF), the standard way to
// avoid harsh distortion on quiet fades when reducing to 16 bits.

export const MAX_WAV_BYTES = 1000000000; // Russell's rule: no WAV of a gigabyte or more

export function wavSizeBytes(frames, channels = 2, bits = 24) { return 44 + frames * channels * (bits >> 3); }

export function wavHeader(frames, channels, rate, bits) {
  const bytes = bits >> 3, data = frames * channels * bytes;
  const b = new ArrayBuffer(44), v = new DataView(b);
  const text = (at, s) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); v.setUint32(4, 36 + data, true); text(8, 'WAVE'); text(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, channels, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * channels * bytes, true);
  v.setUint16(32, channels * bytes, true); v.setUint16(34, bits, true);
  text(36, 'data'); v.setUint32(40, data, true);
  return new Uint8Array(b);
}

function roundEven(x) { const r = Math.round(x); return (r - x === 0.5 && (r & 1)) ? r - 1 : r; }

// Float samples (-1 to 1) to little-endian PCM, a block at a time.
export class PcmEncoder {
  constructor(bits = 24, seed = 12345) {
    if (bits !== 16 && bits !== 24) throw new Error('Only 16-bit and 24-bit WAV files are supported');
    this.bits = bits; this.state = seed >>> 0 || 1;
  }
  _random() { // xorshift32, 0 to 1
    let x = this.state; x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; this.state = x;
    return x / 4294967296;
  }
  // channels: [Float32Array, ...] of the same length; returns interleaved bytes
  encode(channels, frames = channels[0].length) {
    const n = channels.length;
    if (this.bits === 16) {
      const out = new Int16Array(frames * n), lsb = 1 / 32768;
      for (let i = 0; i < frames; i++) for (let c = 0; c < n; c++) {
        const dither = (this._random() - this._random()) * lsb;
        let v = roundEven((channels[c][i] + dither) * 32768);
        if (!(v === v)) v = 0;
        out[i * n + c] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
      }
      return new Uint8Array(out.buffer);
    }
    const out = new Uint8Array(frames * n * 3);
    let o = 0;
    for (let i = 0; i < frames; i++) for (let c = 0; c < n; c++) {
      let v = roundEven(channels[c][i] * 8388608);
      if (!(v === v)) v = 0;
      v = v > 8388607 ? 8388607 : v < -8388608 ? -8388608 : v;
      out[o++] = v & 255; out[o++] = (v >> 8) & 255; out[o++] = (v >> 16) & 255;
    }
    return out;
  }
}

// A whole recording as the bytes of a WAV file.
export function encodeWav(channels, rate = 48000, bits = 24) {
  const frames = channels[0].length;
  const pcm = new PcmEncoder(bits).encode(channels, frames);
  const out = new Uint8Array(44 + pcm.length);
  out.set(wavHeader(frames, channels.length, rate, bits), 0); out.set(pcm, 44);
  return out;
}

// `audio` exactly as a 24-bit WAV file of it holds it (as_saved_24bit).
export function asSaved24(samples) {
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    let v = roundEven(samples[i] * 8388608);
    if (!(v === v)) v = 0;
    out[i] = (v > 8388607 ? 8388607 : v < -8388608 ? -8388608 : v) / 8388608;
  }
  return out;
}

export const LOWEST_RATE = 1000, HIGHEST_RATE = 384000;

// Reads a WAV file's header: { rate, bits, channels, frames, float, dataAt } or throws. whole: the size of the whole
// file in bytes, when `buffer` holds only its beginning (the header is read without the sound: wavSource).
export function wavInfo(buffer, whole = buffer.byteLength) {
  const v = new DataView(buffer), size = buffer.byteLength;
  const tag = (at) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
  if (size < 12 || (tag(0) !== 'RIFF' && tag(0) !== 'RF64') || tag(8) !== 'WAVE') throw new Error('not-wav');
  let at = 12, fmt = null, dataAt = -1, dataSize = 0, ds64 = null;
  while (at + 8 <= size) {
    const id = tag(at); let len = v.getUint32(at + 4, true);
    if (id === 'ds64') ds64 = { data: Number(v.getBigUint64(at + 16, true)) };
    if (id === 'fmt ') {
      let format = v.getUint16(at + 8, true);
      const channels = v.getUint16(at + 10, true), rate = v.getUint32(at + 12, true), bits = v.getUint16(at + 22, true);
      if (format === 0xfffe && len >= 26) format = v.getUint16(at + 32, true);
      fmt = { format, channels, rate, bits };
    } else if (id === 'data') {
      dataAt = at + 8; dataSize = len === 0xffffffff && ds64 ? ds64.data : len;
      break;
    }
    at += 8 + len + (len & 1);
  }
  if (!fmt || dataAt < 0) throw new Error('not-wav');
  if (fmt.format !== 1 && fmt.format !== 3) throw new Error('unsupported');
  if (![8, 16, 24, 32, 64].includes(fmt.bits) || fmt.channels < 1) throw new Error('unsupported');
  if (!(fmt.rate >= LOWEST_RATE && fmt.rate <= HIGHEST_RATE)) throw Object.assign(new Error('bad-rate'), { rate: fmt.rate });
  const width = fmt.bits >> 3;
  // a header can promise more than the file holds: never more than the file's size allows
  const frames = Math.floor(Math.min(dataSize, Math.max(size, whole) - dataAt) / (width * fmt.channels));
  return { rate: fmt.rate, bits: fmt.bits, channels: fmt.channels, frames, float: fmt.format === 3, dataAt };
}

// One sample of a WAV file's sound as a number from -1 to 1 (v: a DataView, at: where the sample's bytes begin).
function sampleAt(v, at, width, float) {
  if (float) return width === 4 ? v.getFloat32(at, true) : v.getFloat64(at, true);
  if (width === 2) return v.getInt16(at, true) / 32768;
  if (width === 3) return (v.getUint8(at) | (v.getUint8(at + 1) << 8) | (v.getInt8(at + 2) << 16)) / 8388608;
  if (width === 4) return v.getInt32(at, true) / 2147483648;
  return (v.getUint8(at) - 128) / 128;
}

// A WAV file read a piece at a time, so a long recording never has to be in memory whole (js/pitchfix.js reads its
// recordings through this): { frames, channels, fill(dest, from, count, channel) }, where channel -1 is the mean of
// the channels and anything outside the recording is silence. info: the file's wavInfo. read(from, to): the file's
// bytes from..to as an ArrayBuffer, at once (in a worker, FileReaderSync on a slice of the file). The samples are
// the very numbers decodeWav gives. Reading may go back a little, but mostly moves forward through the file.
export function wavSource(info, read, most = 2) {
  const n = info.channels, keep = Math.min(n, most), width = info.bits >> 3, frames = info.frames;
  const SPAN = 1 << 17, BACK = 1 << 15; // how much is kept at hand, and how much of that lies behind where reading began
  const held = Array.from({ length: keep }, () => new Float32Array(SPAN));
  let first = 0, count = 0; // the frames at hand: first .. first + count
  const load = (at) => {
    first = Math.max(0, Math.min(at - BACK, frames - SPAN));
    count = Math.min(SPAN, frames - first);
    const bytes = read(info.dataAt + first * n * width, info.dataAt + (first + count) * n * width), v = new DataView(bytes);
    for (let c = 0; c < keep; c++) {
      const to = held[c];
      for (let i = 0, p = c * width; i < count; i++, p += n * width) to[i] = sampleAt(v, p, width, info.float);
    }
  };
  return {
    frames, channels: keep,
    fill(dest, from, howMany, channel = -1) {
      let i = 0;
      for (const lead = Math.min(howMany, Math.max(0, -from)); i < lead; i++) dest[i] = 0;
      const end = Math.min(howMany, frames - from);
      while (i < end) {
        const at = from + i;
        if (at < first || at >= first + count) load(at);
        const stop = Math.min(end, first + count - from), base = from - first;
        if (channel >= 0 || keep === 1) { const c = held[Math.max(0, channel)]; for (; i < stop; i++) dest[i] = c[base + i]; }
        else if (keep === 2) { const l = held[0], r = held[1]; for (; i < stop; i++) dest[i] = (l[base + i] + r[base + i]) / 2; }
        else for (; i < stop; i++) { let sum = 0; for (let c = 0; c < keep; c++) sum += held[c][base + i]; dest[i] = sum / keep; }
      }
      for (; i < howMany; i++) dest[i] = 0;
    },
  };
}

// The sound of a WAV file: { rate, bits, frames, channels: [Float32Array] }. first, count: only that many frames from
// frame `first` on are read (a part of a long recording, without the rest of it taking memory); frames is then how
// many were read.
export function decodeWav(buffer, most = 2, first = 0, count = Infinity) {
  const info = wavInfo(buffer), v = new DataView(buffer);
  const n = info.channels, keep = Math.min(n, most), width = info.bits >> 3;
  const from = Math.min(Math.max(0, first), info.frames), frames = Math.max(0, Math.min(info.frames - from, count));
  const channels = [];
  for (let c = 0; c < keep; c++) channels.push(new Float32Array(frames));
  let at = info.dataAt + from * n * width;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < n; c++, at += width) {
      if (c >= keep) continue;
      let x;
      if (info.float) x = width === 4 ? v.getFloat32(at, true) : v.getFloat64(at, true);
      else if (width === 2) x = v.getInt16(at, true) / 32768;
      else if (width === 3) { const u = v.getUint8(at) | (v.getUint8(at + 1) << 8) | (v.getInt8(at + 2) << 16); x = u / 8388608; }
      else if (width === 4) x = v.getInt32(at, true) / 2147483648;
      else x = (v.getUint8(at) - 128) / 128;
      channels[c][i] = x;
    }
  }
  return { rate: info.rate, bits: info.bits, frames, channels };
}
