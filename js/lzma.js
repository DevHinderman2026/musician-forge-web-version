// Unpacking LZMA and LZMA2, the two ways the FreePats guitar packs' .7z files are packed (js/sevenzip.js reads the
// archive around them). Python has this in its standard library, which is what the Windows edition uses; a browser
// does not, so here it is written out: the LZMA decoder as Igor Pavlov's specification describes it (public domain).
//
// The unpacked bytes go to `sink` a piece at a time, so a pack of 400 megabytes is never in memory whole: only the
// dictionary is (the last so many megabytes, which the packed data points back into).
//
// read(): the next piece of the packed data as a Uint8Array (never empty), or null at its end.

export class LzmaError extends Error {}

const STATES = 12, POS_STATES_MAX = 16, END_POS_MODEL = 14, FULL_DISTANCES = 128, MATCH_MIN = 2;
const HALF = 1024; // a probability of one half (probabilities are 11 bits)

// The probabilities are kept in one array, each group at its own place.
const IS_MATCH = 0, IS_REP = IS_MATCH + STATES * POS_STATES_MAX, IS_REP_G0 = IS_REP + STATES, IS_REP_G1 = IS_REP_G0 + STATES;
const IS_REP_G2 = IS_REP_G1 + STATES, IS_REP0_LONG = IS_REP_G2 + STATES, POS_SLOT = IS_REP0_LONG + STATES * POS_STATES_MAX;
const POS = POS_SLOT + 4 * 64, ALIGN = POS + 1 + FULL_DISTANCES - END_POS_MODEL, LEN = ALIGN + 16;
const LEN_SIZE = 2 + 2 * POS_STATES_MAX * 8 + 256; // choice, choice2, low and mid for each position state, high
const REP_LEN = LEN + LEN_SIZE, LITERAL = REP_LEN + LEN_SIZE;

class Decoder {
  constructor(read, sink, dictSize) {
    this.read = read; this.sink = sink;
    this.dict = new Uint8Array(Math.max(4096, dictSize));
    this.dictPos = 0; // where the next byte goes
    this.flushed = 0; // every byte of the dictionary before this place has gone to the sink
    this.total = 0; // bytes unpacked so far
    this.history = 0; // how many bytes back the packed data may point (the dictionary may have been emptied)
    this.buf = new Uint8Array(0); this.pos = 0; this.ended = false; this.taken = 0;
    this.probs = null; this.lc = 0; this.lp = 0; this.pb = 0;
    this.state = 0; this.rep0 = 0; this.rep1 = 0; this.rep2 = 0; this.rep3 = 0;
    this.range = 0; this.code = 0;
  }

  setProps(lc, lp, pb) {
    if (lc > 8 || lp > 4 || pb > 4) throw new LzmaError('settings out of range');
    this.lc = lc; this.lp = lp; this.pb = pb;
    const size = LITERAL + (0x300 << (lc + lp));
    if (!this.probs || this.probs.length !== size) this.probs = new Uint16Array(size);
    this.resetState();
  }
  resetState() { this.probs.fill(HALF); this.state = 0; this.rep0 = this.rep1 = this.rep2 = this.rep3 = 0; }
  resetDict() { this.history = 0; }

  // One byte of the packed data.
  byte() {
    if (this.pos >= this.buf.length) this.fill();
    return this.buf[this.pos++];
  }
  fill() {
    this.taken += this.pos;
    const next = this.ended ? null : this.read();
    if (!next || !next.length) { this.ended = true; throw new LzmaError('the packed data ends too early'); }
    this.buf = next; this.pos = 0;
  }
  // How many bytes of the packed data have been used.
  get used() { return this.taken + this.pos; }

  initRange() {
    if (this.byte() !== 0) throw new LzmaError('the packed data is damaged');
    let code = 0;
    for (let i = 0; i < 4; i++) code = ((code << 8) | this.byte()) >>> 0;
    this.code = code; this.range = 0xFFFFFFFF;
    if (code === 0xFFFFFFFF) throw new LzmaError('the packed data is damaged');
  }

  flush(all = false) {
    if (this.dictPos > this.flushed && (all || this.dictPos === this.dict.length || this.dictPos - this.flushed >= (1 << 22))) {
      this.sink(this.dict.subarray(this.flushed, this.dictPos));
      this.flushed = this.dictPos;
    }
    if (this.dictPos === this.dict.length) { this.dictPos = 0; this.flushed = 0; }
  }

  // Bytes that are not packed (an LZMA2 piece stored as it is).
  copy(count) {
    while (count > 0) {
      if (this.pos >= this.buf.length) this.fill();
      const n = Math.min(count, this.buf.length - this.pos, this.dict.length - this.dictPos);
      this.dict.set(this.buf.subarray(this.pos, this.pos + n), this.dictPos);
      this.pos += n; this.dictPos += n; this.total += n; count -= n;
      this.history = Math.min(this.dict.length, this.history + n);
      this.flush();
    }
  }

  // Unpack `count` bytes (the range decoder must have been started). Returns false if the end marker came first.
  decode(count) {
    const probs = this.probs, dict = this.dict, size = dict.length;
    const lc = this.lc, lpMask = (1 << this.lp) - 1, pbMask = (1 << this.pb) - 1;
    let range = this.range, code = this.code, state = this.state;
    let rep0 = this.rep0, rep1 = this.rep1, rep2 = this.rep2, rep3 = this.rep3;
    let dictPos = this.dictPos, total = this.total, history = this.history;
    let buf = this.buf, pos = this.pos, end = buf.length;
    const until = total + count;
    // (the pieces of the range decoder are written out where they are used: this loop is all the time there is)
    const refill = () => { this.pos = pos; this.fill(); buf = this.buf; pos = this.pos; end = buf.length; };
    let finished = true;
    while (total < until) {
      const posState = total & pbMask;
      let p = IS_MATCH + (state << 4) + posState, prob = probs[p], bound = (range >>> 11) * prob;
      if (code < bound) { // a literal: one byte as it is
        range = bound; probs[p] = prob + ((2048 - prob) >> 5);
        if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
        const prev = history ? dict[dictPos ? dictPos - 1 : size - 1] : 0;
        const base = LITERAL + 0x300 * (((total & lpMask) << lc) + (prev >> (8 - lc)));
        let symbol = 1;
        if (state >= 7) {
          let matchByte = dict[dictPos - rep0 - 1 < 0 ? dictPos - rep0 - 1 + size : dictPos - rep0 - 1];
          do {
            const matchBit = (matchByte >> 7) & 1;
            matchByte <<= 1;
            p = base + ((1 + matchBit) << 8) + symbol; prob = probs[p]; bound = (range >>> 11) * prob;
            let bit;
            if (code < bound) { range = bound; probs[p] = prob + ((2048 - prob) >> 5); bit = 0; } else { range -= bound; code -= bound; probs[p] = prob - (prob >> 5); bit = 1; }
            if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
            symbol = (symbol << 1) | bit;
            if (matchBit !== bit) break;
          } while (symbol < 0x100);
        }
        while (symbol < 0x100) {
          p = base + symbol; prob = probs[p]; bound = (range >>> 11) * prob;
          if (code < bound) { range = bound; probs[p] = prob + ((2048 - prob) >> 5); symbol <<= 1; } else { range -= bound; code -= bound; probs[p] = prob - (prob >> 5); symbol = (symbol << 1) | 1; }
          if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
        }
        dict[dictPos++] = symbol & 0xFF; total++;
        if (history < size) history++;
        if (dictPos === size || dictPos - this.flushed >= 4194304) { this.dictPos = dictPos; this.flush(); dictPos = this.dictPos; }
        state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
        continue;
      }
      range -= bound; code -= bound; probs[p] = prob - (prob >> 5);
      if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
      let length, lenBase;
      p = IS_REP + state; prob = probs[p]; bound = (range >>> 11) * prob;
      if (code < bound) { // a match: bytes that came before, so far back
        range = bound; probs[p] = prob + ((2048 - prob) >> 5);
        if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
        rep3 = rep2; rep2 = rep1; rep1 = rep0;
        lenBase = LEN;
        state = state < 7 ? 7 : 10;
        rep0 = -1; // (read below, once the length is known)
      } else { // a match as far back as one of the last four
        range -= bound; code -= bound; probs[p] = prob - (prob >> 5);
        if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
        if (!history) throw new LzmaError('the packed data is damaged');
        p = IS_REP_G0 + state; prob = probs[p]; bound = (range >>> 11) * prob;
        if (code < bound) {
          range = bound; probs[p] = prob + ((2048 - prob) >> 5);
          if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
          p = IS_REP0_LONG + (state << 4) + posState; prob = probs[p]; bound = (range >>> 11) * prob;
          if (code < bound) { // one byte from as far back as last time
            range = bound; probs[p] = prob + ((2048 - prob) >> 5);
            if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
            state = state < 7 ? 9 : 11;
            if (rep0 >= history) throw new LzmaError('the packed data is damaged');
            dict[dictPos] = dict[dictPos - rep0 - 1 < 0 ? dictPos - rep0 - 1 + size : dictPos - rep0 - 1];
            dictPos++; total++;
            if (history < size) history++;
            if (dictPos === size || dictPos - this.flushed >= 4194304) { this.dictPos = dictPos; this.flush(); dictPos = this.dictPos; }
            continue;
          }
          range -= bound; code -= bound; probs[p] = prob - (prob >> 5);
          if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
        } else {
          range -= bound; code -= bound; probs[p] = prob - (prob >> 5);
          if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
          let dist;
          p = IS_REP_G1 + state; prob = probs[p]; bound = (range >>> 11) * prob;
          if (code < bound) {
            range = bound; probs[p] = prob + ((2048 - prob) >> 5);
            if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
            dist = rep1;
          } else {
            range -= bound; code -= bound; probs[p] = prob - (prob >> 5);
            if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
            p = IS_REP_G2 + state; prob = probs[p]; bound = (range >>> 11) * prob;
            if (code < bound) {
              range = bound; probs[p] = prob + ((2048 - prob) >> 5);
              if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
              dist = rep2;
            } else {
              range -= bound; code -= bound; probs[p] = prob - (prob >> 5);
              if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
              dist = rep3; rep3 = rep2;
            }
            rep2 = rep1;
          }
          rep1 = rep0; rep0 = dist;
        }
        lenBase = REP_LEN;
        state = state < 7 ? 8 : 11;
      }
      // the length
      p = lenBase; prob = probs[p]; bound = (range >>> 11) * prob;
      let tree, bits, add;
      if (code < bound) {
        range = bound; probs[p] = prob + ((2048 - prob) >> 5);
        tree = lenBase + 2 + (posState << 3); bits = 3; add = 0;
      } else {
        range -= bound; code -= bound; probs[p] = prob - (prob >> 5);
        if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
        p = lenBase + 1; prob = probs[p]; bound = (range >>> 11) * prob;
        if (code < bound) {
          range = bound; probs[p] = prob + ((2048 - prob) >> 5);
          tree = lenBase + 2 + POS_STATES_MAX * 8 + (posState << 3); bits = 3; add = 8;
        } else {
          range -= bound; code -= bound; probs[p] = prob - (prob >> 5);
          tree = lenBase + 2 + 2 * POS_STATES_MAX * 8; bits = 8; add = 16;
        }
      }
      if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
      let m = 1;
      for (let i = 0; i < bits; i++) {
        p = tree + m; prob = probs[p]; bound = (range >>> 11) * prob;
        if (code < bound) { range = bound; probs[p] = prob + ((2048 - prob) >> 5); m <<= 1; } else { range -= bound; code -= bound; probs[p] = prob - (prob >> 5); m = (m << 1) | 1; }
        if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
      }
      length = m - (1 << bits) + add;
      if (rep0 < 0) { // how far back
        tree = POS_SLOT + ((length < 4 ? length : 3) << 6);
        m = 1;
        for (let i = 0; i < 6; i++) {
          p = tree + m; prob = probs[p]; bound = (range >>> 11) * prob;
          if (code < bound) { range = bound; probs[p] = prob + ((2048 - prob) >> 5); m <<= 1; } else { range -= bound; code -= bound; probs[p] = prob - (prob >> 5); m = (m << 1) | 1; }
          if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
        }
        const slot = m - 64;
        if (slot < 4) rep0 = slot;
        else {
          const direct = (slot >> 1) - 1;
          let dist = ((2 | (slot & 1)) << direct) >>> 0;
          if (slot < END_POS_MODEL) {
            tree = POS + dist - slot; m = 1;
            for (let i = 0; i < direct; i++) {
              p = tree + m; prob = probs[p]; bound = (range >>> 11) * prob;
              if (code < bound) { range = bound; probs[p] = prob + ((2048 - prob) >> 5); m <<= 1; } else { range -= bound; code -= bound; probs[p] = prob - (prob >> 5); m = (m << 1) | 1; dist += 1 << i; }
              if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
            }
          } else {
            let high = 0;
            for (let i = direct - 4; i > 0; i--) {
              range >>>= 1;
              high *= 2;
              if (code >= range) { code -= range; high += 1; }
              if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
            }
            dist += high * 16;
            m = 1;
            for (let i = 0; i < 4; i++) {
              p = ALIGN + m; prob = probs[p]; bound = (range >>> 11) * prob;
              if (code < bound) { range = bound; probs[p] = prob + ((2048 - prob) >> 5); m <<= 1; } else { range -= bound; code -= bound; probs[p] = prob - (prob >> 5); m = (m << 1) | 1; dist += 1 << i; }
              if (range < 16777216) { if (pos === end) refill(); range = (range << 8) >>> 0; code = ((code << 8) | buf[pos++]) >>> 0; }
            }
            if (dist === 0xFFFFFFFF) { finished = false; rep0 = 0; break; } // the end marker
          }
          rep0 = dist;
        }
      }
      if (rep0 >= history) throw new LzmaError('the packed data is damaged');
      length += MATCH_MIN;
      if (length > until - total) throw new LzmaError('the packed data is damaged');
      // copy `length` bytes from rep0 + 1 back
      let from = dictPos - rep0 - 1;
      if (from < 0) from += size;
      total += length;
      history = history + length < size ? history + length : size;
      while (length > 0) {
        let n = length;
        if (n > size - dictPos) n = size - dictPos;
        if (n > size - from) n = size - from;
        if (from + n <= dictPos || from >= dictPos + n) { dict.copyWithin(dictPos, from, from + n); dictPos += n; from += n; } // (they do not overlap)
        else for (let i = 0; i < n; i++) dict[dictPos++] = dict[from++]; // (overlapping: a byte at a time, so a run repeats)
        length -= n;
        if (from === size) from = 0;
        if (dictPos === size || dictPos - this.flushed >= 4194304) { this.dictPos = dictPos; this.flush(); dictPos = this.dictPos; }
      }
    }
    this.range = range; this.code = code; this.state = state;
    this.rep0 = rep0; this.rep1 = rep1; this.rep2 = rep2; this.rep3 = rep3;
    this.dictPos = dictPos; this.total = total; this.history = history; this.pos = pos;
    return finished;
  }
}

// Plain LZMA, as a .7z file holds it (no end marker: it is as long as `unpackSize` says).
//   props: the five settings bytes of the archive. Returns how many bytes were unpacked.
export function unpackLzma(read, sink, props, unpackSize) {
  if (props.length < 5) throw new LzmaError('LZMA settings are missing');
  const d = props[0];
  if (d >= 9 * 5 * 5) throw new LzmaError('settings out of range');
  const lc = d % 9, rest = Math.floor(d / 9), lp = rest % 5, pb = Math.floor(rest / 5);
  const dictSize = (props[1] | (props[2] << 8) | (props[3] << 16) | (props[4] << 24)) >>> 0;
  const decoder = new Decoder(read, sink, Math.min(Math.max(dictSize, 4096), Math.max(4096, unpackSize)));
  decoder.setProps(lc, lp, pb);
  decoder.initRange();
  decoder.decode(unpackSize);
  decoder.flush(true);
  return decoder.total;
}

// LZMA2: LZMA in pieces, each with a few bytes in front that say how long it is and what starts afresh.
//   prop: the one settings byte of the archive (the dictionary's size). Unpacks until the end piece, or until
//   unpackSize bytes are out. Returns how many bytes were unpacked.
export function unpackLzma2(read, sink, prop, unpackSize = Infinity) {
  if (prop > 40) throw new LzmaError('settings out of range');
  const dictSize = prop === 40 ? 0xFFFFFFFF : ((2 | (prop & 1)) * 2 ** (Math.floor(prop / 2) + 11));
  const decoder = new Decoder(read, sink, Math.min(dictSize, 2 ** 30, Number.isFinite(unpackSize) ? Math.max(4096, unpackSize) : 2 ** 30));
  let needProps = true, needDict = true;
  while (decoder.total < unpackSize) {
    const control = decoder.byte();
    if (control === 0) break;
    if (control < 0x80) {
      if (control > 2) throw new LzmaError('the packed data is damaged');
      if (control === 1) { decoder.resetDict(); needDict = false; } else if (needDict) throw new LzmaError('the packed data is damaged');
      const size = ((decoder.byte() << 8) | decoder.byte()) + 1;
      decoder.copy(size);
      continue;
    }
    const size = (((control & 0x1F) << 16) | (decoder.byte() << 8) | decoder.byte()) + 1;
    const packed = ((decoder.byte() << 8) | decoder.byte()) + 1;
    const mode = (control >> 5) & 3;
    if (mode === 3) { decoder.resetDict(); needDict = false; } else if (needDict) throw new LzmaError('the packed data is damaged');
    if (mode >= 2) {
      const d = decoder.byte();
      if (d >= 9 * 5 * 5) throw new LzmaError('settings out of range');
      const lc = d % 9, rest = Math.floor(d / 9), lp = rest % 5, pb = Math.floor(rest / 5);
      if (lc + lp > 4) throw new LzmaError('settings out of range');
      decoder.setProps(lc, lp, pb);
      needProps = false;
    } else if (needProps) throw new LzmaError('the packed data is damaged');
    else if (mode === 1) decoder.resetState();
    const before = decoder.used;
    decoder.initRange();
    decoder.decode(size);
    if (decoder.used - before !== packed) throw new LzmaError('the packed data is damaged');
  }
  decoder.flush(true);
  return decoder.total;
}
