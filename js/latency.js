// Measuring the recording delay with the computer's own speakers and microphone: a port of the Windows latency.py.
//
// Musician Forge already places every recording by when you heard the song (the browser says how long its output
// and input take). Those figures are never quite exact, and Bluetooth or a laptop's built-in microphone can add a
// few milliseconds more. The measurement plays a few short, sharp clicks through the speakers, listens with the
// microphone, and finds where each click arrived in the recording, placed exactly the way a real recording would
// be. Whatever is left over is the delay the Microphone timing adjustment should remove.
//
// The clicks are spaced unevenly so an echo of one click is never mistaken for the next.

import { pyRound } from './effects.js';

export const CLICKS = 8;
export const LEAD_SECONDS = 0.4; // quiet before the first click (the microphone settles)
export const GAPS = [0.43, 0.51, 0.47, 0.55, 0.45, 0.53, 0.49]; // seconds between clicks (uneven on purpose)
export const LISTEN_AFTER = 0.6; // keep listening this long after the last click
export const SEARCH_BEFORE = 0.08; // look for each click from 80 ms early...
export const SEARCH_AFTER = 0.30; // ...to 300 ms late
export const MIN_FOUND = 5; // clicks that must be heard for a trustworthy result
export const MAX_SPREAD_MS = 4.0; // and they must agree this closely
export const LIMIT_MS = 200; // the timing adjustment goes from -200 to 200 ms

// A 4 millisecond click: a sharp start, bright enough to cut through laptop speakers. One channel, as float32.
export function clickSound(sampleRate, level = 0.8) {
  const length = Math.trunc(0.004 * sampleRate);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const tone = Math.sin(2 * Math.PI * 2500.0 * t) + 0.5 * Math.sin(2 * Math.PI * 4100.0 * t);
    out[i] = tone * Math.exp(-t / 0.0012) / 1.5 * level;
  }
  return out;
}

// Where the clicks start, in samples from `start`.
export function clickTimes(sampleRate, start = 0) {
  const times = [start + Math.trunc(LEAD_SECONDS * sampleRate)];
  for (const gap of GAPS.slice(0, CLICKS - 1)) times.push(times[times.length - 1] + Math.trunc(gap * sampleRate));
  return times;
}

export function totalFrames(sampleRate) {
  return Math.trunc((LEAD_SECONDS + GAPS.slice(0, CLICKS - 1).reduce((a, b) => a + b, 0) + LISTEN_AFTER) * sampleRate);
}

// How strongly each moment of the recording matches the click (a matched filter: noise that does not sound like
// the click mostly cancels out), smoothed over one cycle of the click.
function envelope(mono, sampleRate) {
  const click = Float64Array.from(clickSound(sampleRate, 1.0));
  const n = mono.length, m = click.length;
  if (n < m) return new Float64Array(n);
  const match = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const most = Math.min(m, n - i);
    let sum = 0;
    for (let k = 0; k < most; k++) sum += mono[i + k] * click[k];
    match[i] = Math.abs(sum);
  }
  // (numpy's convolve with a box of `width` samples, mode "same": the mean of the samples around each one)
  const width = Math.max(1, Math.trunc(sampleRate / 2500.0));
  const on = Math.floor((width - 1) / 2), back = width - 1 - on;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = Math.max(0, i - back); k <= Math.min(n - 1, i + on); k++) sum += match[k];
    out[i] = sum / width;
  }
  return out;
}

function median(values) {
  const sorted = Float64Array.from(values).sort();
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}
// numpy.percentile with its default, linear, way between two values.
function percentile(values, q) {
  const sorted = Float64Array.from(values).sort();
  const at = (sorted.length - 1) * q / 100, low = Math.floor(at), high = Math.min(sorted.length - 1, low + 1);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
}

export class Measurement {
  constructor(clicks = CLICKS) {
    this.delaysMs = []; // one per click that was heard
    this.clicks = clicks;
    this.loudest = 0.0; // loudest sound the microphone heard (0 to 1)
  }
  get found() { return this.delaysMs.length; }
  get delayMs() { return this.delaysMs.length ? median(this.delaysMs) : 0.0; }
  get spreadMs() { return this.delaysMs.length < 2 ? 0.0 : percentile(this.delaysMs, 75) - percentile(this.delaysMs, 25); }
  get reliable() { return this.found >= MIN_FOUND && this.spreadMs <= MAX_SPREAD_MS; }
  // The Microphone timing adjustment that removes the delay (whole milliseconds).
  get adjustmentMs() { return Math.trunc(Math.max(-LIMIT_MS, Math.min(LIMIT_MS, pyRound(this.delayMs)))); }
  describe() {
    if (this.loudest < 0.002) {
      return 'The microphone heard nothing. Check that the microphone is on and that this site may use it in the browser, '
        + 'and that the speakers are turned up. Nothing was changed.';
    }
    if (!this.reliable) {
      if (this.found < MIN_FOUND) {
        return `Only ${this.found} of ${this.clicks} clicks were heard clearly, so the measurement is not trustworthy and `
          + 'nothing was changed. Turn the speakers up, make the room quiet, and try again. '
          + 'With headphones on, the microphone cannot hear the clicks: take them off for the measurement.';
      }
      return `The clicks arrived at uneven times (they varied by ${Math.trunc(pyRound(this.spreadMs))} milliseconds), so nothing was changed. `
        + 'Make the room quiet and try again.';
    }
    const direction = this.delayMs >= 0 ? 'late' : 'early';
    return `Measured: recordings arrive ${Math.trunc(pyRound(Math.abs(this.delayMs)))} milliseconds ${direction}, steady over ${this.found} of ${this.clicks} clicks. `
      + `Microphone timing adjustment set to ${this.adjustmentMs} milliseconds. Press OK to keep it.`;
  }
}

// Find each click in a recording. first: the sample (on the same clock as `clicks`) where the recording's first
// frame belongs, placed by when it was heard, as for a real recording. audio: the recording, one channel (a
// Float32Array or Float64Array). clicks: where the clicks were played. Returns a Measurement.
export function measure(first, audio, clicks, sampleRate) {
  const result = new Measurement(clicks.length);
  if (!audio || !audio.length) return result;
  let loudest = 0;
  for (let i = 0; i < audio.length; i++) { const v = Math.abs(audio[i]); if (v > loudest) loudest = v; }
  result.loudest = loudest;
  const env = envelope(audio, sampleRate);
  const before = Math.trunc(SEARCH_BEFORE * sampleRate), after = Math.trunc(SEARCH_AFTER * sampleRate);
  for (const click of clicks) {
    const lo = click - before - first, hi = click + after - first;
    if (lo < 0 || hi > env.length) continue;
    let peakIndex = 0, peak = -Infinity;
    for (let i = lo; i < hi; i++) if (env[i] > peak) { peak = env[i]; peakIndex = i - lo; }
    const noisePart = env.subarray(lo, lo + Math.max(1, before >> 1));
    const noise = noisePart.length ? median(noisePart) : 0.0;
    if (peak < 1e-4 || peak < 5.0 * Math.max(noise, 1e-9)) continue;
    const delay = (lo + peakIndex + first) - click; // where the recording lines up best with the click
    result.delaysMs.push(delay * 1000.0 / sampleRate);
  }
  return result;
}

// '12 milliseconds', '1 millisecond'
export function describeMs(value) {
  value = Math.trunc(pyRound(value));
  return `${value} millisecond${Math.abs(value) === 1 ? '' : 's'}`;
}
