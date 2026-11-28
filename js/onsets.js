// Finding the hits in a recording, so a rhythm player can follow a real guitar, piano, voice or tapping recorded
// through the microphone, or an imported sound file (the Windows onsets.py, worked out the same way so both
// editions find the same hits).
//
// The recording is cut into short windows (256 samples apart, about 5 ms). In each window the loudness is measured in
// quarter-octave bands on a log scale, each band's own background noise taken into account, and the "flux" is how
// much louder the bands got than just before, added up. Peaks of the flux that stand out from their surroundings by
// more than the sensitivity allows are hits. Each hit keeps its time (refined to the sample where the sound starts
// rising), its loudness, and how low it is (the share of its energy below about 200 Hz). Only the list of hits is
// kept, never a copy of the sound.
//
// The work is in two parts, so the Hit sensitivity slider answers at once: analyse() does everything that takes
// time and does not depend on the sensitivity (away from the page, in js/onsetsworker.js, the first time a take is
// followed; on the page itself after that, for a recording that was trimmed or split: js/hitfinder.js), and
// hitsAt() picks the hits for one sensitivity from what analyse() found. findHits() is the two together.

export const HOP = 256;
export const WINDOW = 1024;
const MIN_GAP_SECONDS = 0.05; // two hits closer than this count as one
const QUIET_LEVEL = 10 ** (-50 / 20); // windows quieter than -50 dB are never hits
const FLOOR = 2.0; // the least strength a hit needs (a steady tone stays well under it)
const RISE = 1.4; // a hit is at least 3 dB louder than the moment before it
const LOOSEST = 3.0; // how strict the threshold is at sensitivity 100: every hit of any sensitivity passes this one

// ---- A real FFT of 1024 samples (the squared size of each of its 513 bins) ------------------------------------------
const COS = new Float64Array(WINDOW / 2), SIN = new Float64Array(WINDOW / 2), REVERSED = new Uint16Array(WINDOW);
for (let k = 0; k < WINDOW / 2; k++) { COS[k] = Math.cos(2 * Math.PI * k / WINDOW); SIN[k] = -Math.sin(2 * Math.PI * k / WINDOW); }
for (let i = 0; i < WINDOW; i++) { let r = 0; for (let b = 0; b < 10; b++) r |= ((i >> b) & 1) << (9 - b); REVERSED[i] = r; }
const RE = new Float64Array(WINDOW), IM = new Float64Array(WINDOW);
function energyOf(frame, out) {
  for (let i = 0; i < WINDOW; i++) { RE[REVERSED[i]] = frame[i]; IM[i] = 0; }
  for (let size = 2; size <= WINDOW; size <<= 1) {
    const half = size >> 1, step = WINDOW / size;
    for (let start = 0; start < WINDOW; start += size) {
      for (let k = 0; k < half; k++) {
        const c = COS[k * step], s = SIN[k * step];
        const a = start + k, b = a + half;
        const re = RE[b] * c - IM[b] * s, im = RE[b] * s + IM[b] * c;
        RE[b] = RE[a] - re; IM[b] = IM[a] - im;
        RE[a] += re; IM[a] += im;
      }
    }
  }
  for (let k = 0; k <= WINDOW / 2; k++) out[k] = RE[k] * RE[k] + IM[k] * IM[k];
}

// Quarter-octave bands from 40 Hz up to 16 kHz: for each band, the FFT bins it holds.
function bandBins(sampleRate) {
  const bins = WINDOW / 2 + 1, freq = (k) => k * sampleRate / WINDOW;
  const edges = [40.0];
  while (edges[edges.length - 1] * 2 ** 0.25 < Math.min(sampleRate / 2.0, 16000.0)) edges.push(edges[edges.length - 1] * 2 ** 0.25);
  const rows = [];
  for (let e = 0; e + 1 < edges.length; e++) {
    const low = edges[e], high = edges[e + 1];
    const row = [];
    for (let k = 0; k < bins; k++) if (freq(k) >= low && freq(k) < high) row.push(k);
    if (!row.length) { // narrower than one bin: the nearest bin
      let best = 0, distance = Infinity;
      for (let k = 0; k < bins; k++) { const d = Math.abs(freq(k) - (low + high) / 2.0); if (d < distance) { distance = d; best = k; } }
      row.push(best);
    }
    rows.push(row);
  }
  return rows;
}

const medianOf = (values) => { const v = Float64Array.from(values).sort(); const n = v.length; return n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2; };
// numpy's percentile (linear between the two nearest)
function percentile(values, q) {
  const v = Float64Array.from(values).sort();
  const at = (q / 100) * (v.length - 1), lower = Math.floor(at), frac = at - lower;
  return lower + 1 < v.length ? v[lower] + frac * (v[lower + 1] - v[lower]) : v[lower];
}
function maxOf(values, from = 0, to = values.length) { let m = -Infinity; for (let i = Math.max(0, from); i < Math.min(values.length, to); i++) if (values[i] > m) m = values[i]; return m; }

// The part of a take that plays: the take from `offset` on, `length` frames of it (0: to its end), as Windows takes
// it (data[offset:][:length]). channels: one array of samples for each channel. Nothing is copied: analyse() reads
// the samples where they are, a take in stereo as the mean of its two channels.
export function playedPart(channels, offset = 0, length = 0) {
  const frames = channels[0].length;
  const from = Math.min(Math.max(0, offset), frames), to = length ? Math.min(frames, from + length) : frames;
  return { channels, from, to, length: to - from };
}

// Reads a part as one channel of numbers. Returns fill(out, first, count): the part's samples from `first` on go
// into out, less a steady offset; before the part's start (first below 0) and past its end there is silence.
function reader(part, offset) {
  const { channels, from } = part, n = part.length, a = channels[0], count = channels.length, b = count > 1 ? channels[1] : null;
  return (out, first, many) => {
    let i = 0;
    const lead = Math.min(many, Math.max(0, -first)), last = Math.min(many, n - first);
    for (; i < lead; i++) out[i] = 0;
    const base = from + first;
    if (count === 1) for (; i < last; i++) out[i] = a[base + i] - offset;
    else if (count === 2) for (; i < last; i++) out[i] = (a[base + i] + b[base + i]) / 2 - offset;
    else for (; i < last; i++) { let sum = 0; for (let c = 0; c < count; c++) sum += channels[c][base + i]; out[i] = sum / count - offset; }
    for (; i < many; i++) out[i] = 0;
  };
}

// The sample where the hit starts, near the window that found it: the moment the short-term energy jumps most above
// the energy just before it, backed up to where the rise begins. (Places count from the silence put in front.)
function refine(fill, frames, windowStart, sampleRate) {
  const lo = Math.max(0, windowStart - WINDOW / 2), hi = Math.min(frames, windowStart + WINDOW + WINDOW / 2);
  const n = hi - lo;
  const piece = new Float64Array(n);
  fill(piece, lo - WINDOW, n);
  const width = Math.max(1, Math.trunc(0.001 * sampleRate)); // energy over 1 millisecond
  // (numpy's convolve in its "same" mode: each value is the mean of the squares around it, nothing beyond the ends)
  const energy = new Float64Array(n), shift = Math.floor((width - 1) / 2);
  for (let k = 0; k < n; k++) {
    let sum = 0;
    for (let m = k + shift - (width - 1); m <= k + shift; m++) if (m >= 0 && m < n) { const v = piece[m]; sum += v * v / width; }
    energy[k] = sum;
  }
  const back = Math.max(1, Math.trunc(0.005 * sampleRate)); // compared with the 5 milliseconds before
  if (n <= back) return windowStart;
  const total = new Float64Array(n + 1);
  for (let k = 0; k < n; k++) total[k + 1] = total[k] + energy[k];
  const top = maxOf(energy);
  const before = (index) => { const begin = Math.max(0, index - back); return (total[index] - total[begin]) / Math.max(1, index - begin); };
  let best = back, bestRatio = -Infinity;
  for (let k = back; k < n; k++) { const ratio = energy[k] / (before(k) + 1e-12 + 1e-6 * top); if (ratio > bestRatio) { bestRatio = ratio; best = k; } }
  const level = before(best) * 2;
  let k = best;
  while (k > back && energy[k - 1] > level) k -= 1;
  return lo + k;
}

// Everything that does not depend on the sensitivity. part: what playedPart() gives, or one channel of samples.
// Returns { rate, candidates, openingIsReal, gapSamples }: every peak that could be a hit at some sensitivity, with
// what the choice needs. A long recording is never copied: only numbers for each window are kept.
export function analyse(part, sampleRate) {
  if (!part.channels) part = { channels: [part], from: 0, to: part.length, length: part.length };
  const empty = { rate: sampleRate, candidates: [], openingIsReal: true, gapSamples: 0 };
  const n = part.length;
  if (n < WINDOW) return empty;
  // A steady offset (a microphone or interface that sits off centre) is taken out first: it counted as loudness, so
  // the rise a hit makes looked small beside it and hits went unfound. A tiny offset is left.
  const some = new Float64Array(4096);
  let sum = 0, peak = 0;
  const plain = reader(part, 0);
  for (let at = 0; at < n; at += some.length) {
    const many = Math.min(some.length, n - at);
    plain(some, at, many);
    for (let i = 0; i < many; i++) { const v = some[i]; sum += v; const size = Math.abs(v); if (size > peak) peak = size; }
  }
  const offset = sum / n;
  const fill = Math.abs(offset) > 0.02 * peak ? reader(part, offset) : plain;
  // silence in front (one window of it), so a hit right at the very start of a recording is found too
  const frames = n + WINDOW;
  const count = 1 + Math.floor((frames - WINDOW) / HOP);
  const hann = new Float64Array(WINDOW);
  for (let i = 0; i < WINDOW; i++) hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (WINDOW - 1));
  // Loudness in quarter-octave bands, on a log scale. Each band's own quiet level (room noise, hum) is added in
  // first, so changes far below it hardly count and noise cannot pass for hits.
  const bands = bandBins(sampleRate), bandCount = bands.length;
  const lowLimit = Math.ceil(200.0 * WINDOW / sampleRate - 1e-9); // the bins below 200 Hz
  const power = new Float64Array(count * bandCount), lowShare = new Float64Array(count), levels = new Float64Array(count);
  const samples = new Float64Array(WINDOW), frame = new Float64Array(WINDOW), energy = new Float64Array(WINDOW / 2 + 1);
  let highest = 0;
  for (let w = 0; w < count; w++) {
    fill(samples, w * HOP - WINDOW, WINDOW);
    let level = 0;
    for (let i = 0; i < WINDOW; i++) { const v = samples[i]; frame[i] = v * hann[i]; const size = Math.abs(v); if (size > level) level = size; }
    levels[w] = level; // peak: a hit at a window's end counts
    energyOf(frame, energy);
    let total = 0, low = 0;
    for (let k = 0; k < energy.length; k++) { total += energy[k]; if (k < lowLimit) low += energy[k]; }
    if (total > 0) lowShare[w] = low / total;
    for (let b = 0; b < bandCount; b++) {
      const row = bands[b];
      let s = 0;
      for (let j = 0; j < row.length; j++) s += energy[row[j]];
      const p = s / row.length;
      power[w * bandCount + b] = p;
      if (p > highest) highest = p;
    }
  }
  const logs = power, column = new Float64Array(count); // (each band's loudness becomes its logarithm where it is)
  for (let b = 0; b < bandCount; b++) {
    for (let w = 0; w < count; w++) column[w] = power[w * bandCount + b];
    const floor = percentile(column, 20);
    for (let w = 0; w < count; w++) logs[w * bandCount + b] = Math.log10(column[w] + floor + 1e-10 * highest + 1e-20);
  }
  // how much louder each band got than in the window before (or the one before that, whichever was louder, so a
  // wobbling held note does not count), summed over the bands
  const raw = new Float64Array(count);
  for (let w = 1; w < count; w++) {
    const one = (w - 1) * bandCount, two = Math.max(0, w - 2) * bandCount, here = w * bandCount;
    let s = 0;
    for (let b = 0; b < bandCount; b++) { const d = logs[here + b] - Math.max(logs[one + b], logs[two + b]); if (d > 0) s += d; }
    raw[w] = s;
  }
  for (let w = 0; w < count; w++) if (levels[w] < QUIET_LEVEL) raw[w] = 0.0;
  // A hit that falls between two windows shows up in both: each window's strength counts the next one too.
  const flux = new Float64Array(count);
  for (let w = 0; w < count; w++) flux[w] = raw[w] + (w + 1 < count ? raw[w + 1] : 0.0);
  // The loudness of each block of 256 samples (root of the mean of the squares), the silence in front included.
  const blocks = Math.floor(frames / HOP), envelope = new Float64Array(blocks), block = new Float64Array(HOP);
  for (let b = 0; b < blocks; b++) { fill(block, b * HOP - WINDOW, HOP); let squares = 0; for (let i = 0; i < HOP; i++) squares += block[i] * block[i]; envelope[b] = Math.sqrt(squares / HOP); }
  // A hit must rise clearly above the flux around it: the background's typical level plus several times its spread
  // (lower sensitivity asks for more), and never below a floor that a steady tone stays under.
  const span = Math.trunc(0.2 * sampleRate / HOP);
  const mirrored = (i) => { const period = 2 * count; const j = ((i % period) + period) % period; return j < count ? flux[j] : flux[period - 1 - j]; };
  const around = new Float64Array(2 * span + 1), apart = new Float64Array(2 * span + 1);
  const gap = Math.trunc(MIN_GAP_SECONDS * sampleRate / HOP);
  const spanBlocks = Math.max(2, Math.trunc(0.04 * sampleRate / HOP));
  const loudest = maxOf(levels);
  const candidates = [];
  for (let i = 1; i < count - 1; i++) {
    const value = flux[i];
    if (value <= 0 || value < flux[i - 1] || value < flux[i + 1]) continue;
    for (let k = 0; k <= 2 * span; k++) around[k] = mirrored(i - span + k);
    const local = medianOf(around);
    for (let k = 0; k <= 2 * span; k++) apart[k] = Math.abs(around[k] - local);
    const spread = 1.4826 * medianOf(apart); // robust: hits do not raise it
    if (value < local + Math.max(FLOOR, LOOSEST * spread)) continue;
    const sample = refine(fill, frames, i * HOP, sampleRate);
    // a real hit makes the sound louder than just before it (a sound that stops suddenly, or is cut off, also
    // changes the spectrum, but it gets quieter)
    const first = Math.floor(sample / HOP);
    const beforeFrom = Math.max(0, first - spanBlocks), beforeTo = Math.max(0, first - 1);
    const afterTo = Math.min(envelope.length, first + spanBlocks);
    const hasAfter = afterTo > first, hasBefore = beforeTo > beforeFrom;
    const rises = hasAfter && !(hasBefore && maxOf(envelope, first, afterTo) < RISE * maxOf(envelope, beforeFrom, beforeTo));
    let following = -Infinity, where = 0;
    for (let k = i; k < Math.min(count, i + 6); k++) if (levels[k] > following) { following = levels[k]; where = k - i; }
    const loudness = loudest > 0 ? following / loudest : 0.0;
    const low = lowShare[Math.min(count - 1, i + where)];
    candidates.push({ value, local, spread, sample, rises, loudness: Math.min(1.0, loudness), low: Math.min(1.0, low * 2.0) });
  }
  // A hit right at the start counts only when it is a real one: background noise that is there from the start is
  // not. (The recording's own blocks come after the four blocks of silence in front.)
  const own = envelope.subarray(WINDOW / HOP);
  const opening = maxOf(own, 0, Math.max(1, Math.trunc(0.04 * sampleRate / HOP)));
  const openingIsReal = !(own.length && opening < 3.0 * medianOf(own));
  return { rate: sampleRate, candidates, openingIsReal, gapSamples: gap * HOP };
}

// The hits at one sensitivity, 0 (only the clearest hits) to 100 (every little one): [{ sample, loudness (0 to 1),
// low (0 bright to 1 deep) }], in order.
export function hitsAt(analysis, sensitivity = 50) {
  const strictness = 3.0 + 9.0 * (1.0 - Number(sensitivity) / 100.0);
  const hits = [], strengths = [];
  for (const c of analysis.candidates) {
    if (c.value < c.local + Math.max(FLOOR, strictness * c.spread)) continue;
    let replace = false;
    if (hits.length && c.sample - hits[hits.length - 1].padded < analysis.gapSamples) {
      if (c.value <= strengths[strengths.length - 1]) continue;
      replace = true; // two candidates close together: the stronger one is the hit
    }
    if (!c.rises) continue;
    const hit = { padded: c.sample, sample: Math.max(0, c.sample - WINDOW), loudness: c.loudness, low: c.low };
    if (replace) { hits[hits.length - 1] = hit; strengths[strengths.length - 1] = c.value; } else { hits.push(hit); strengths.push(c.value); }
  }
  if (hits.length && hits[0].sample < 2 * HOP && !analysis.openingIsReal) hits.shift();
  return hits.map(({ sample, loudness, low }) => ({ sample, loudness, low }));
}

export function findHits(part, sampleRate, sensitivity = 50) { return hitsAt(analyse(part, sampleRate), sensitivity); }

export function describeCount(hits) { return `${hits.length} hit${hits.length === 1 ? '' : 's'} found`; }
