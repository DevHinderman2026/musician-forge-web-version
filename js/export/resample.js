// Changing a recording's sample rate (for an export at 44.1 kHz and for
// measuring loud tracks at half rate): a windowed-sinc filter, 32 taps each
// side, with one row of weights for each place between two input samples.

function gcd(a, b) { while (b) { [a, b] = [b, a % b]; } return a; }
function bessel0(x) { let sum = 1, term = 1; for (let k = 1; k < 40; k++) { term *= (x / (2 * k)) * (x / (2 * k)); sum += term; if (term < 1e-12 * sum) break; } return sum; }

const tables = new Map();
function tableFor(p, q, half) {
  const key = `${p}/${q}`;
  let t = tables.get(key);
  if (t) return t;
  const cutoff = Math.min(1, p / q) * 0.94, beta = 9, width = 2 * half, i0 = bessel0(beta);
  t = new Float32Array(p * width);
  for (let phase = 0; phase < p; phase++) {
    const frac = ((phase * q) % p) / p;
    let sum = 0;
    for (let k = 0; k < width; k++) {
      const x = k - half + 1 - frac, r = x / half;
      const window = Math.abs(r) >= 1 ? 0 : bessel0(beta * Math.sqrt(1 - r * r)) / i0;
      const s = (x === 0 ? 1 : Math.sin(Math.PI * x * cutoff) / (Math.PI * x * cutoff)) * cutoff * window;
      t[phase * width + k] = s; sum += s;
    }
    for (let k = 0; k < width; k++) t[phase * width + k] /= sum;
  }
  tables.set(key, t);
  return t;
}

export function resample(input, from, to) {
  if (from === to || !input.length) return input;
  const g = gcd(from, to), p = to / g, q = from / g, half = 32, width = 2 * half;
  const table = tableFor(p, q, half);
  const frames = Math.round(input.length * to / from), out = new Float32Array(frames), n = input.length;
  for (let i = 0; i < frames; i++) {
    const pos = i * q, first = Math.floor(pos / p) - half + 1, row = (pos % p) * width;
    let acc = 0;
    const a = first < 0 ? -first : 0, b = first + width > n ? n - first : width;
    for (let k = a; k < b; k++) acc += input[first + k] * table[row + k];
    out[i] = acc;
  }
  return out;
}
