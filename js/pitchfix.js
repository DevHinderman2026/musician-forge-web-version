// Pitch correction for recordings on audio tracks (the Windows pitchfix.py, worked out the same way so both editions
// pull the same recording onto the same notes).
//
// It is worked out ahead of time for each recording (it needs to look at the whole note), then played like any
// recording. Three steps:
//
// 1. Find the pitch every 5 milliseconds with the YIN method (de Cheveigne and Kawahara, 2002): compare the sound
//    with itself shifted by every possible period and pick the best match.
// 2. Decide the target: the nearest note of the song's key at that moment (or any note, for chromatic), then glide
//    towards it at the chosen speed. Strength scales how far it goes.
// 3. Move the pitch with PSOLA (pitch-synchronous overlap-add): the recording is cut into slices one wave cycle long,
//    centred on each cycle, and the slices are laid down again closer together (higher) or further apart (lower).
//    The length and timing stay exactly the same, and the sound keeps its own character.
//
// Works best on one voice or one instrument at a time (a singer, a solo line). Chords and noisy sounds are left as
// they are where no clear pitch is found. Only what is really moved is processed: where the pitch is not clear, or
// the correction is smaller than a hundredth of a semitone, the recording plays exactly as recorded.
//
// Where Windows holds a whole recording several times over while it works (in 64-bit numbers), this file reads the
// recording a piece at a time through a "source" and writes the result as it goes, so a long recording needs little
// more memory than its own sound. A source is { frames, channels, fill(dest, from, count, channel) }: fill puts
// `count` samples from sample `from` on into dest, silence outside the recording; channel -1 is the mean of the
// channels (what the pitch is found in).
//
// Not choppy (Windows 0.9.16; Russell, 2 Dec 2026: "the pitch correction sounds a bit choppy"). Three things chopped a
// corrected note up, whatever the microphone:
// - the note was chosen afresh for every reading, 188 times a second. A singer a third of a semitone sharp of B in C
//   major, with an ordinary vibrato, crosses the halfway point to C several times a second, and the correction
//   pulled to B, then C, then B. Now a note is chosen from the steady pitch around each moment (targetNotes), and
//   kept until the singer has clearly moved to another: the vibrato is still heard, on one note;
// - one missed reading inside a note sent the note back to where it was sung, to glide to the note again. A gap of
//   up to 21 ms inside a note is now read across (bridgeGaps);
// - after every consonant the correction started again from nothing, so with a slow Speed each syllable slid into
//   tune. After a short gap (up to 117 ms) it now carries on from where it was, though never further than the new
//   syllable needs, and never the other way (corrections).
// Where none of this happens, every frame is moved exactly as before.
//
// No part of this file touches the page: it runs in a worker (js/pitchworker.js), in the export worker and in Node.

export const HOP = 256; // pitch is measured every 256 samples (5.3 ms at 48 kHz)
export const WINDOW = 2048;
const MIN_FREQ = 70.0, MAX_FREQ = 1000.0;
const YIN_THRESHOLD = 0.15;
const VOICED_LIMIT = 0.3; // a frame whose best match is worse than this has no clear pitch
const QUIET_DB = -45.0; // frames quieter than this are left alone
const UNVOICED_STEP = 480; // slice spacing where there is no pitch (10 ms)
const DEAD_ZONE = [0.08, 0.16]; // semitones: nothing under 8 cents off is corrected; full correction from 16 cents
const MOVED = 0.01; // semitones: a correction smaller than this leaves the recording as it was
const CROSSFADE = 0.010; // seconds of crossfade where processing starts and stops
const OCTAVE_WINDOW = 7; // frames on each side that a pitch reading is checked against
const TAPER = 0.2; // the crossfade between slices, as a share of a cycle
export const BRIDGE_FRAMES = 4; // a gap in the pitch readings this short (21 ms), inside a note, is read across
const BRIDGE_SEMITONES = 1.0; // ... when the pitch after the gap is within this of the pitch before it
export const HOLD_FRAMES = 22; // after a gap this short (117 ms: a consonant) the correction carries on; longer, it starts afresh
export const NOTE_WINDOW = 16; // frames each side that the steady pitch is taken over (33 frames, 176 ms: a turn of a vibrato)
export const NOTE_STICK = 0.2; // semitones nearer another note the steady pitch must be before the note changes
export const NOTE_FAR = 0.9; // a quick note this much nearer its own note than the held one is pulled to its own
const BLOCK = 16384; // how much of the result is finished at a time

// Python's round(): a half goes to the even whole number.
function roundEven(x) {
  const f = Math.floor(x), d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}
const toInt16 = (v) => { const n = Math.round(v * 32768); return n > 32767 ? 32767 : n < -32768 ? -32768 : n; };

// A recording held in memory as one array for each channel.
export function memorySource(channels) {
  const frames = channels[0].length, n = channels.length;
  return {
    frames, channels: n,
    fill(dest, from, count, channel = -1) {
      const first = Math.min(count, Math.max(0, -from)), last = Math.min(count, frames - from);
      let i = 0;
      for (; i < first; i++) dest[i] = 0;
      if (channel >= 0 || n === 1) { const c = channels[Math.max(0, channel)]; for (; i < last; i++) dest[i] = c[from + i]; }
      else if (n === 2) { const l = channels[0], r = channels[1]; for (; i < last; i++) dest[i] = (l[from + i] + r[from + i]) / 2; }
      else for (; i < last; i++) { let sum = 0; for (let c = 0; c < n; c++) sum += channels[c][from + i]; dest[i] = sum / n; }
      for (; i < count; i++) dest[i] = 0;
    },
  };
}

// ---- Step 1: the pitch ----------------------------------------------------------------------------------------------
// A complex FFT of `size` points, in place (size is a power of two). re and im come in bit-reversed order.
const FFTS = new Map();
function fftOf(size) {
  let f = FFTS.get(size);
  if (f) return f;
  const bits = Math.round(Math.log2(size));
  const cos = new Float64Array(size / 2), sin = new Float64Array(size / 2), reversed = new Uint32Array(size);
  for (let k = 0; k < size / 2; k++) { cos[k] = Math.cos(2 * Math.PI * k / size); sin[k] = -Math.sin(2 * Math.PI * k / size); }
  for (let i = 0; i < size; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); reversed[i] = r; }
  // each pass's twiddles side by side
  const passes = [];
  for (let span = 4; span <= size; span <<= 1) {
    const half = span >> 1, step = size / span, c = new Float64Array(half), s = new Float64Array(half);
    for (let k = 0; k < half; k++) { c[k] = cos[k * step]; s[k] = sin[k * step]; }
    passes.push([c, s]);
  }
  f = {
    size, reversed, cos, sin,
    run(re, im) {
      for (let a = 0; a < size; a += 2) { // the first pass: its twiddle is 1
        const b = a + 1, xr = re[b], xi = im[b];
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
      let pass = 0;
      for (let span = 4; span <= size; span <<= 1, pass++) {
        const half = span >> 1, c = passes[pass][0], s = passes[pass][1];
        if (half < 16) {
          for (let start = 0; start < size; start += span) {
            for (let k = 0; k < half; k++) {
              const ck = c[k], sk = s[k], a = start + k, b = a + half;
              const xr = re[b] * ck - im[b] * sk, xi = re[b] * sk + im[b] * ck;
              re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
            }
          }
        } else {
          for (let k = 0; k < half; k++) {
            const ck = c[k], sk = s[k];
            for (let a = k; a < size; a += span) {
              const b = a + half;
              const xr = re[b] * ck - im[b] * sk, xi = re[b] * sk + im[b] * ck;
              re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
            }
          }
        }
      }
    },
  };
  FFTS.set(size, f);
  return f;
}

// numpy's way of adding up a row (in pairs, eight at a time), so the sum rounds as it does on Windows.
function pairwise(a, from, n) {
  if (n < 8) { let res = 0.0; for (let i = 0; i < n; i++) res += a[from + i]; return res; }
  if (n <= 128) {
    let r0 = a[from], r1 = a[from + 1], r2 = a[from + 2], r3 = a[from + 3], r4 = a[from + 4], r5 = a[from + 5], r6 = a[from + 6], r7 = a[from + 7];
    let i = 8;
    for (const end = n - (n % 8); i < end; i += 8) {
      r0 += a[from + i]; r1 += a[from + i + 1]; r2 += a[from + i + 2]; r3 += a[from + i + 3];
      r4 += a[from + i + 4]; r5 += a[from + i + 5]; r6 += a[from + i + 6]; r7 += a[from + i + 7];
    }
    let res = ((r0 + r1) + (r2 + r3)) + ((r4 + r5) + (r6 + r7));
    for (; i < n; i++) res += a[from + i];
    return res;
  }
  let n2 = n >> 1;
  n2 -= n2 % 8;
  return pairwise(a, from, n2) + pairwise(a, from + n2, n - n2);
}

// Pitch in hertz for each frame (0 where there is no clear pitch). Frame i is centred on sample i * HOP.
export function detectPitch(source, rate) {
  const frames = source.frames, count = Math.ceil(frames / HOP);
  const pitches = new Float64Array(count);
  if (!frames) return pitches;
  const half = WINDOW >> 1;
  const minLag = Math.trunc(rate / MAX_FREQ), maxLag = Math.min(Math.trunc(rate / MIN_FREQ), half);
  // The sound's first half laid over itself at every lag, by FFT. No lag that is looked at wraps round.
  const fft = fftOf(half + maxLag + 2 <= WINDOW ? WINDOW : 2 * WINDOW), size = fft.size, reversed = fft.reversed;
  const back = fftOf(size / 2), mid = size / 2, backReversed = back.reversed, turnCos = fft.cos, turnSin = fft.sin;
  const chunk = new Float64Array(WINDOW), squares = new Float64Array(WINDOW), curve = new Float64Array(maxLag + 2);
  const re = new Float64Array(size), im = new Float64Array(size), pr = new Float64Array(mid + 1), pi = new Float64Array(mid + 1);
  const zr = new Float64Array(mid), zi = new Float64Array(mid);
  for (let f = 0; f < count; f++) {
    source.fill(chunk, f * HOP - half, WINDOW, -1);
    let sum = 0.0;
    for (let j = 0; j < WINDOW; j++) { const v = chunk[j]; sum += v * v; squares[j] = v * v; }
    if (sum === 0) continue;
    const energy = pairwise(squares, 0, half);
    if (!(10.0 * Math.log10(Math.max(energy / half, 1e-12)) > QUIET_DB)) continue; // too quiet
    for (let j = 1; j < WINDOW; j++) squares[j] += squares[j - 1]; // (the running total of the squares)
    // z = first half + i * whole chunk: one FFT gives both spectra, A of the first half and B of the whole
    for (let j = 0; j < size; j++) { const r = reversed[j]; re[r] = j < half ? chunk[j] : 0.0; im[r] = j < WINDOW ? chunk[j] : 0.0; }
    fft.run(re, im);
    for (let k = 0; k <= mid; k++) { // conj(A) * B: the spectrum of the first half laid over the whole
      const m = (size - k) & (size - 1);
      const ar = (re[k] + re[m]) / 2, ai = (im[k] - im[m]) / 2, br = (im[k] + im[m]) / 2, bi = (re[m] - re[k]) / 2;
      pr[k] = ar * br + ai * bi; pi[k] = ar * bi - ai * br;
    }
    // Back again. What comes out is real, so an FFT of half the size does it: the even samples and the odd ones as
    // the two parts of one complex signal.
    for (let k = 0; k < mid; k++) {
      const ur = pr[mid - k], ui = k ? -pi[mid - k] : pi[mid]; // the spectrum half a turn on (its mirror image)
      const er = (pr[k] + ur) / 2, ei = (pi[k] + ui) / 2, dr = (pr[k] - ur) / 2, di = (pi[k] - ui) / 2;
      const c = turnCos[k], s = -turnSin[k];
      const or = dr * c - di * s, oi = dr * s + di * c;
      const r = backReversed[k];
      zr[r] = er - oi; zi[r] = -(ei + or);
    }
    back.run(zr, zi);
    // the difference function, and each lag's difference against the mean of those before it
    curve[0] = 1.0;
    let running = 0.0;
    for (let tau = 1; tau <= maxLag + 1; tau++) {
      const shifted = squares[tau + half - 1] - squares[tau - 1];
      const diff = energy + shifted - 2.0 * ((tau & 1 ? -zi[tau >> 1] : zr[tau >> 1]) / mid);
      running += diff;
      curve[tau] = diff / Math.max(running / tau, 1e-12);
    }
    let tau = -1;
    for (let t = minLag; t < maxLag; t++) if (curve[t] < YIN_THRESHOLD) { tau = t; break; }
    if (tau >= 0) { while (tau + 1 < maxLag && curve[tau + 1] < curve[tau]) tau++; }
    else {
      tau = minLag;
      for (let t = minLag + 1; t < maxLag; t++) if (curve[t] < curve[tau]) tau = t;
      if (curve[tau] > VOICED_LIMIT) continue;
    }
    let offset = 0.0;
    if (tau >= 1 && tau < maxLag + 1) { // refine between samples
      const a = curve[tau - 1], b = curve[tau], c = curve[tau + 1], bend = a - 2 * b + c;
      offset = Math.abs(bend) > 1e-12 ? 0.5 * (a - c) / bend : 0.0;
    }
    pitches[f] = rate / (tau + Math.max(-0.5, Math.min(0.5, offset)));
  }
  return pitches;
}

// Octave mistakes put right: a reading about twice or half its neighbours' is folded back, and one still more than
// 7 semitones from them is dropped (no correction there).
export function repairOctaves(raw) {
  const pitches = Float64Array.from(raw);
  const voiced = [];
  for (let i = 0; i < pitches.length; i++) if (pitches[i] > 0) voiced.push(i);
  if (voiced.length < 3) return pitches;
  const values = voiced.map((i) => pitches[i]);
  const near = [];
  for (let n = 0; n < voiced.length; n++) {
    const i = voiced[n];
    const lo = Math.max(0, n - OCTAVE_WINDOW), hi = Math.min(voiced.length, n + OCTAVE_WINDOW + 1);
    near.length = 0;
    for (let k = lo; k < hi; k++) if (k !== n && Math.abs(voiced[k] - i) <= 2 * OCTAVE_WINDOW) near.push(values[k]);
    if (near.length < 2) continue;
    near.sort((a, b) => a - b);
    const m = near.length >> 1;
    const median = near.length % 2 ? near[m] : (near[m - 1] + near[m]) / 2;
    const ratio = pitches[i] / median;
    if (Math.abs(ratio - 2.0) < 0.06 * 2.0) pitches[i] /= 2.0;
    else if (Math.abs(ratio - 0.5) < 0.06 * 0.5) pitches[i] *= 2.0;
    if (Math.abs(12.0 * Math.log2(pitches[i] / median)) > 7.0) pitches[i] = 0.0;
  }
  return pitches;
}

// Short gaps in the pitch readings, inside a note, read across (Windows 0.9.16, bridge_gaps): up to BRIDGE_FRAMES
// frames with no clear pitch, between two readings within BRIDGE_SEMITONES of each other, get the pitches in between
// (a straight line in semitones). One missed reading inside a note no longer cuts the note in two: until now the
// correction let go there and started again, and the note was heard dropping back to where it was sung.
export function bridgeGaps(repaired) {
  const pitches = Float64Array.from(repaired), count = pitches.length;
  let i = 0;
  while (i < count) {
    if (pitches[i] > 0) { i++; continue; }
    let j = i;
    while (j < count && pitches[j] <= 0) j++;
    if (i > 0 && j < count && j - i <= BRIDGE_FRAMES) {
      const before = pitches[i - 1], after = pitches[j];
      const step = Math.log2(after / before);
      if (Math.abs(12.0 * step) <= BRIDGE_SEMITONES) {
        for (let k = i; k < j; k++) pitches[k] = before * Math.pow(2.0, step * (k - i + 1) / (j - i + 1));
      }
    }
    i = j;
  }
  return pitches;
}

// ---- Step 2: where each frame should go -----------------------------------------------------------------------------
// How much of a deviation (semitones) to correct: none under 8 cents, all of it from 16 cents.
export function deadZone(deviation) {
  const size = Math.abs(deviation), [low, high] = DEAD_ZONE;
  if (size <= low) return 0.0;
  if (size >= high) return deviation;
  const x = (size - low) / (high - low);
  return deviation * x * x * (3.0 - 2.0 * x);
}

// The pitch classes a set of notes allows, as twelve bits (bit 0 is C).
export function classesMask(pitchClasses) { let mask = 0; for (const pc of pitchClasses) mask |= 1 << (((pc % 12) + 12) % 12); return mask; }
export const EVERY_NOTE = 0xFFF;

// The nearest note (a whole MIDI number) whose pitch class is allowed.
export function nearestAllowed(midi, mask) {
  const base = Math.floor(midi);
  let best = base, bestDistance = 99.0;
  for (let candidate = base - 6; candidate < base + 8; candidate++) {
    if (mask & (1 << (((candidate % 12) + 12) % 12))) {
      const distance = Math.abs(candidate - midi);
      if (distance < bestDistance) { best = candidate; bestDistance = distance; }
    }
  }
  return best;
}

// The note (a whole MIDI number) each frame with a clear pitch is pulled to (Windows 0.9.16, target_notes); 0 where
// there is none. midi: each frame's pitch as a MIDI number; pitches: its pitch in hertz (0: no clear pitch).
//
// Until now each frame went to the note nearest its own pitch. A voice between two allowed notes, with an ordinary
// vibrato, crosses the halfway point several times a second, and the correction changed its mind each time. Now:
// - the note is chosen from the steady pitch: the middle one of the readings NOTE_WINDOW frames each side, within
//   the same stretch of sound (a turn of a vibrato evens out; a step to another note is seen where it happens). At
//   the start and the end of a stretch the readings are its first or last ones, as many, so a note is judged by
//   where it settles, not by the scoop into it;
// - a note once chosen is kept until the steady pitch is nearer another note by NOTE_STICK, so a voice sitting on the
//   halfway point stays on one note. It is kept across a short gap too (HOLD_FRAMES: a consonant);
// - a quick note the steady pitch does not see (an ornament shorter than half the window) still goes to its own note
//   when it is clearly that note: nearer it than the held one by NOTE_FAR.
export function targetNotes(midi, pitches, allowedAt) {
  const count = pitches.length, notes = new Int32Array(count);
  const whole = 2 * NOTE_WINDOW + 1, around = new Float64Array(whole);
  const allows = (mask, note) => (mask & (1 << (((note % 12) + 12) % 12))) !== 0;
  let held = null, gap = HOLD_FRAMES + 1; // (gap: frames since the last one with a pitch)
  let i = 0;
  while (i < count) {
    if (pitches[i] <= 0) { gap++; i++; continue; }
    let j = i;
    while (j < count && pitches[j] > 0) j++;
    if (gap > HOLD_FRAMES) held = null; // after a real silence the note is chosen afresh
    for (let k = i; k < j; k++) {
      const first = Math.max(i, Math.min(k - NOTE_WINDOW, j - whole)), n = Math.min(j, first + whole) - first;
      const sorted = around.subarray(0, n);
      for (let w = 0; w < n; w++) sorted[w] = midi[first + w];
      sorted.sort();
      const half = n >> 1, steady = n % 2 ? sorted[half] : 0.5 * (sorted[half - 1] + sorted[half]);
      const mask = allowedAt(k * HOP);
      const near = nearestAllowed(steady, mask);
      if (held === null || !allows(mask, held)) held = near;
      else if (near !== held && Math.abs(steady - near) + NOTE_STICK < Math.abs(steady - held)) held = near;
      const own = nearestAllowed(midi[k], mask);
      notes[k] = own !== held && Math.abs(midi[k] - own) + NOTE_FAR < Math.abs(midi[k] - held) ? own : held;
    }
    gap = 0;
    i = j;
  }
  return notes;
}

// How many semitones to move each frame. allowedAt(sample) gives the allowed pitch classes (classesMask).
//
// Each frame is pulled to its note (targetNotes), gliding there at the chosen speed. After a short gap (a consonant:
// up to HOLD_FRAMES frames without a pitch) the glide carries on from where it was (Windows 0.9.16), but never
// further than the new sound needs and never the other way; until now every syllable started again from the pitch as
// sung. After a longer silence it starts from the pitch as sung, as before.
export function corrections(pitches, rate, speedMs, strength, allowedAt) {
  const count = pitches.length, result = new Float64Array(count);
  const alpha = speedMs <= 0 ? 0.0 : Math.exp(-HOP / (speedMs / 1000.0 * rate));
  const midi = new Float64Array(count);
  for (let i = 0; i < count; i++) if (pitches[i] > 0) midi[i] = 69.0 + 12.0 * Math.log2(pitches[i] / 440.0);
  const notes = targetNotes(midi, pitches, allowedAt);
  let current = 0.0, gap = HOLD_FRAMES + 1; // (gap: frames since the last one with a pitch)
  for (let i = 0; i < count; i++) {
    if (pitches[i] <= 0) { gap++; continue; }
    const target = deadZone(notes[i] - midi[i]);
    if (gap) { // the first frame after a gap
      let start = 0.0;
      if (gap <= HOLD_FRAMES) {
        if (current > 0.0 && target > 0.0) start = Math.min(current, target);
        else if (current < 0.0 && target < 0.0) start = Math.max(current, target);
      }
      current = alpha * start + (1.0 - alpha) * target;
    } else current = alpha * current + (1.0 - alpha) * target;
    gap = 0;
    result[i] = current * strength;
  }
  return result;
}

// Where the processed sound is used in full: [[first sample, the sample after the last]]. A whole voiced stretch (a
// note or a phrase) is processed if any of it is really moved, and left exactly as recorded if none of it is, so the
// sound never switches back and forth inside a note. (Between two frames the change falls halfway.)
export function movedStretches(shifts, pitches, frames) {
  const count = pitches.length, runs = [];
  let start = -1;
  for (let i = 0; i <= count; i++) {
    const on = i < count && pitches[i] > 0;
    if (on && start < 0) start = i;
    else if (!on && start >= 0) {
      let moved = false;
      for (let k = start; k < i && !moved; k++) moved = Math.abs(shifts[k]) > MOVED;
      if (moved) runs.push([Math.max(0, HOP * start - (HOP / 2 - 1)), i === count ? frames : HOP * i - HOP / 2]);
      start = -1;
    }
  }
  return runs;
}

// For each sample of a block, how much of the processed sound to use (0: the recording exactly as it was): 1 inside
// the stretches, with crossfades CROSSFADE long around them.
function mixer(runs, frames, rate) {
  const fade = Math.max(1, Math.min(Math.trunc(CROSSFADE * rate), frames));
  const left = fade >> 1, right = fade - left - 1, each = 1 / fade;
  let counts = new Int32Array(BLOCK);
  // the stretches of samples where anything is mixed in at all
  const reach = runs.map(([f, t]) => [Math.max(0, f - right), Math.min(frames, t + left)]);
  return {
    reach,
    into(dest, base, n) {
      if (counts.length < n) counts = new Int32Array(n);
      counts.fill(0, 0, n);
      for (let r = 0; r < runs.length; r++) {
        const [f, t] = runs[r];
        if (reach[r][1] <= base) continue;
        if (reach[r][0] >= base + n) break;
        for (let i = Math.max(base, reach[r][0]), end = Math.min(base + n, reach[r][1]); i < end; i++) {
          if (i >= f && i < t) counts[i - base] = -1; // inside: all of it
          else if (counts[i - base] >= 0) counts[i - base] += Math.max(0, Math.min(i + right + 1, t) - Math.max(i - left, f));
        }
      }
      for (let i = 0; i < n; i++) { const c = counts[i]; dest[i] = c < 0 ? 1.0 : c ? Math.min(1.0, c * each) : 0.0; }
    },
  };
}

// ---- Step 3: moving the pitch ---------------------------------------------------------------------------------------
// What the pitch readings say at any one sample (a straight line from each frame to the next, as numpy.interp draws it).
function between(pitches, shifts, rate) {
  const count = pitches.length, last = count - 1;
  const periods = new Float64Array(count);
  let longest = UNVOICED_STEP;
  for (let i = 0; i < count; i++) { periods[i] = pitches[i] > 0 ? rate / Math.max(pitches[i], 1.0) : UNVOICED_STEP; if (periods[i] > longest) longest = periods[i]; }
  const line = (values, i) => {
    const j = Math.trunc(i / HOP);
    if (j >= last) return values[last];
    const k = i - j * HOP;
    return k ? (values[j + 1] - values[j]) / HOP * k + values[j] : values[j];
  };
  return {
    longest,
    periodAt: (i) => line(periods, i),
    voicedAt: (i) => {
      const j = Math.trunc(i / HOP);
      if (j >= last) return pitches[last] > 0;
      const a = pitches[j] > 0, b = pitches[j + 1] > 0;
      if (a === b) return a;
      const k = i - j * HOP;
      return a ? k < HOP / 2 : k > HOP / 2;
    },
    ratioAt: (i) => 2.0 ** (line(shifts, i) / 12.0),
  };
}

// One mark per wave cycle. A voiced stretch starts at its cycle's highest peak; each next mark is where the next
// cycle looks most like the one before (the same point of every cycle, steadier than peaks, which wander on low or
// breathy voices), found to a fraction of a sample so the marks never drift through the cycle. Where there is no
// pitch, marks are evenly spaced.
export function analysisMarks(source, at) {
  const frames = source.frames, marks = [];
  let position = 0.0, previous = null; // previous: where the last voiced mark really is (a fraction of a sample)
  let reference = new Float64Array(1024), span = new Float64Array(4096), scores = new Float64Array(1024);
  while (position < frames) {
    let mark = Math.trunc(position);
    const here = Math.min(mark, frames - 1), period = at.periodAt(here);
    let exact = mark;
    if (at.voicedAt(here)) {
      const reach = Math.max(1, Math.trunc(period / 4)), size = Math.max(8, roundEven(period)), half = size >> 1;
      const anchor = previous !== null ? roundEven(previous) : null;
      const guess = previous !== null ? roundEven(previous + period) : mark;
      let lo = Math.max(0, guess - reach), hi = Math.min(frames, guess + reach + 1);
      if (anchor !== null && anchor - half >= 0 && anchor - half + size <= frames && lo - half >= 0 && hi - 1 - half + size <= frames && hi - lo >= 3) {
        const n = hi - lo;
        if (reference.length < size) reference = new Float64Array(size * 2);
        if (span.length < n - 1 + size) span = new Float64Array((n - 1 + size) * 2);
        if (scores.length < n) scores = new Float64Array(n * 2);
        source.fill(reference, anchor - half, size, -1);
        source.fill(span, lo - half, n - 1 + size, -1);
        let own = 0.0;
        for (let j = 0; j < size; j++) own += reference[j] * reference[j];
        const root = Math.sqrt(own) + 1e-12;
        let best = 0, top = -Infinity;
        for (let k = 0; k < n; k++) {
          let squares = 0.0, dot = 0.0;
          for (let j = 0; j < size; j++) { const v = span[k + j]; squares += v * v; dot += v * reference[j]; }
          const score = dot / Math.max(Math.sqrt(squares) * root, 1e-12);
          scores[k] = score;
          if (score > top) { top = score; best = k; }
        }
        let offset = 0.0;
        if (best > 0 && best < n - 1) {
          const a = scores[best - 1], b = scores[best], c = scores[best + 1], bend = a - 2.0 * b + c;
          offset = Math.abs(bend) > 1e-12 ? 0.5 * (a - c) / bend : 0.0;
        }
        exact = lo + best + Math.max(-0.5, Math.min(0.5, offset)) + (previous - anchor);
        mark = roundEven(exact);
      } else {
        lo = Math.max(0, mark - reach); hi = Math.min(frames, mark + reach + 1);
        if (hi > lo) { // the first cycle: its highest peak
          if (span.length < hi - lo) span = new Float64Array((hi - lo) * 2);
          source.fill(span, lo, hi - lo, -1);
          let best = 0;
          for (let k = 1; k < hi - lo; k++) if (span[k] > span[best]) best = k;
          mark = lo + best;
        }
        exact = mark;
      }
      previous = exact;
    } else previous = null;
    if (marks.length && mark <= marks[marks.length - 1]) {
      mark = marks[marks.length - 1] + Math.max(1, Math.trunc(period / 2));
      exact = mark;
      if (previous !== null) previous = exact;
    }
    if (mark >= frames) break;
    marks.push(mark);
    position = (previous !== null ? exact : mark) + period;
  }
  return Int32Array.from(marks);
}

// The crossfade at each end of a slice, `taper` samples long.
const RAMPS = new Map();
function rampOf(taper) {
  let ramp = RAMPS.get(taper);
  if (!ramp) {
    ramp = new Float64Array(taper);
    for (let t = 0; t < taper; t++) ramp[t] = 0.5 - 0.5 * Math.cos(Math.PI * (t + 0.5) / taper);
    if (RAMPS.size > 4096) RAMPS.clear();
    RAMPS.set(taper, ramp);
  }
  return ramp;
}

// ---- The whole of it ------------------------------------------------------------------------------------------------
// What does not depend on the effect's settings or the song's key: found once for a recording.
//   { raw: the pitch of each frame as first read, pitches: with octave mistakes put right and short gaps inside a
//     note read across, voiced: frames with a clear pitch, total: all frames, marks: found when first needed }
export function analyse(source, rate) {
  const raw = detectPitch(source, rate);
  let voiced = 0;
  for (let i = 0; i < raw.length; i++) if (raw[i] !== 0) voiced++;
  return { rate, raw, pitches: bridgeGaps(repairOctaves(raw)), voiced, total: raw.length, marks: null };
}

// (frames with a clear pitch, all frames): to tell whether correction can do anything.
export function summary(source, rate) { const a = analyse(source, rate); return [a.voiced, a.total]; }

// How far each frame is moved for these settings. params: the effect's settings (speed, strength, scale);
// allowedAt(sample) gives the allowed pitch classes for that point of the recording (the song's key there).
export function shiftsFor(analysis, params, allowedAt) {
  const every = params.scale === 'chromatic';
  return corrections(analysis.pitches, analysis.rate, Number(params.speed ?? 60), Number(params.strength ?? 100) / 100.0, every ? () => EVERY_NOTE : allowedAt);
}

// A pitch-corrected copy of a recording, written into `out` (one Float32Array or Int16Array for each channel, as
// long as the recording; or a function that makes them, called only when there is something to write). Returns
// false, with nothing written, when there is nothing to move: the recording plays exactly as recorded.
// analysis: what analyse() found for this recording, when it is already known.
export function correct(source, rate, params, allowedAt, out, analysis = null) {
  const a = analysis || analyse(source, rate);
  const frames = source.frames, channels = source.channels;
  const shifts = shiftsFor(a, params, allowedAt);
  const runs = movedStretches(shifts, a.pitches, frames);
  if (!runs.length || !frames) return false;
  const at = between(a.pitches, shifts, rate);
  if (!a.marks) a.marks = analysisMarks(source, at);
  const marks = a.marks;
  if (marks.length < 2) return false;
  const mix = mixer(runs, frames, rate), reach = mix.reach;
  if (typeof out === 'function') out = out();
  const ints = out[0] instanceof Int16Array;

  // Slices are laid down in a ring a piece of the recording long; what no later slice can reach is finished and
  // written out. A slice reaches at most `far` samples to each side of where it is laid.
  const far = Math.ceil(2.1 * at.longest) + 32;
  let room = 1 << 16;
  while (room < BLOCK + 3 * far + 64) room <<= 1;
  const mask = room - 1;
  const laid = Array.from({ length: channels }, () => new Float64Array(room)), weight = new Float64Array(room);
  const piece = new Float64Array(2 * far + 64), block = new Float64Array(BLOCK), mixed = new Float64Array(BLOCK);
  let done = 0; // every sample before this one is written
  const finish = (to) => {
    while (done < to) {
      const n = Math.min(BLOCK, to - done);
      mix.into(mixed, done, n);
      for (let c = 0; c < channels; c++) {
        const acc = laid[c], o = out[c];
        source.fill(block, done, n, c);
        for (let i = 0; i < n; i++) {
          const m = mixed[i], dry = block[i];
          let value = dry;
          if (m > 0) {
            const slot = (done + i) & mask, w = weight[slot];
            value = dry * (1.0 - m) + (w < 1e-3 ? dry : acc[slot] / w) * m;
          }
          o[done + i] = ints ? toInt16(Math.fround(value)) : value;
        }
      }
      for (let i = 0; i < n; i++) { const slot = (done + i) & mask; weight[slot] = 0; for (let c = 0; c < channels; c++) laid[c][slot] = 0; }
      done += n;
    }
  };

  let synthesis = marks[0], nearest = 0, stretch = 0;
  while (synthesis < frames) {
    const here = roundEven(synthesis);
    while (nearest + 1 < marks.length && Math.abs(marks[nearest + 1] - here) < Math.abs(marks[nearest] - here)) nearest++;
    const from = marks[nearest];
    const spacing = at.periodAt(from);
    const ratio = at.voicedAt(from) ? at.ratioAt(Math.min(here, frames - 1)) : 1.0;
    const step = Math.max(1.0, spacing) / Math.max(0.25, ratio);
    // Each slice is one cycle (as long as the step to the next slice) plus a short crossfade on each side. Long
    // crossfades (the usual two-cycle slices) mix two slices that are a little out of step with each other, which
    // cancels high frequencies like a comb.
    const taper = Math.max(16, Math.trunc(TAPER * spacing));
    const half = roundEven(step / 2.0 + taper / 2.0), length = 2 * half + 1;
    const lo = Math.max(0, from - half), hi = Math.min(frames, from + half + 1);
    const start = here - (from - lo);
    const a0 = Math.max(0, start), b0 = Math.min(frames, start + (hi - lo));
    if (b0 > a0) {
      while (stretch < reach.length && reach[stretch][1] <= a0 - 2 * far) stretch++; // (stretches no slice reaches any more)
      let wanted = false;
      for (let r = stretch; r < reach.length && reach[r][0] < b0 && !wanted; r++) wanted = reach[r][1] > a0;
      if (wanted) {
        if (a0 - done > BLOCK + far) finish(a0 - far);
        const ramp = rampOf(taper), n = b0 - a0, first = (lo - from + half) + (a0 - start); // (where in the slice's window this starts)
        for (let c = 0; c < channels; c++) {
          source.fill(piece, lo + (a0 - start), n, c);
          const acc = laid[c];
          for (let i = 0; i < n; i++) {
            const w = first + i, gain = w >= length - taper ? ramp[length - 1 - w] : w < taper ? ramp[w] : 1.0;
            acc[(a0 + i) & mask] += piece[i] * gain;
            if (!c) weight[(a0 + i) & mask] += gain;
          }
        }
      }
    }
    synthesis += step;
  }
  finish(frames);
  return true;
}
