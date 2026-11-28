// Python's random module, reproduced exactly (area 4: the port copies Python's
// Mersenne Twister and its calls, so a performance seeded on Windows and on the
// web gives the same notes). Covers what the players use: random(), choice(),
// randrange(n), uniform(), choices() for one pick, gauss(), and the integer seeding of random.Random(n).

const N = 624, M = 397;
const MATRIX_A = 0x9908b0df, UPPER = 0x80000000, LOWER = 0x7fffffff;

export class PyRandom {
  // seed: a non-negative integer, as a BigInt or a Number (whole, below 2^53).
  constructor(seed) {
    this.mt = new Uint32Array(N);
    this.mti = N + 1;
    this.gaussNext = null;
    this.seed(seed);
  }

  _initGenrand(s) {
    const mt = this.mt;
    mt[0] = s >>> 0;
    for (let i = 1; i < N; i++) {
      const prev = mt[i - 1] ^ (mt[i - 1] >>> 30);
      // 1812433253 * prev + i, in 32-bit arithmetic
      mt[i] = (((((prev & 0xffff0000) >>> 16) * 1812433253) << 16) + (prev & 0x0000ffff) * 1812433253 + i) >>> 0;
    }
    this.mti = N;
  }

  _initByArray(key) {
    const mt = this.mt;
    this._initGenrand(19650218);
    let i = 1, j = 0;
    let k = Math.max(N, key.length);
    for (; k; k--) {
      const prev = mt[i - 1] ^ (mt[i - 1] >>> 30);
      mt[i] = ((mt[i] ^ (((((prev & 0xffff0000) >>> 16) * 1664525) << 16) + (prev & 0x0000ffff) * 1664525)) + key[j] + j) >>> 0;
      i++; j++;
      if (i >= N) { mt[0] = mt[N - 1]; i = 1; }
      if (j >= key.length) j = 0;
    }
    for (k = N - 1; k; k--) {
      const prev = mt[i - 1] ^ (mt[i - 1] >>> 30);
      mt[i] = ((mt[i] ^ (((((prev & 0xffff0000) >>> 16) * 1566083941) << 16) + (prev & 0x0000ffff) * 1566083941)) - i) >>> 0;
      i++;
      if (i >= N) { mt[0] = mt[N - 1]; i = 1; }
    }
    mt[0] = 0x80000000;
  }

  // random.Random(n) for an int: abs(n) split into 32-bit words, least significant first.
  seed(seed) {
    let v = typeof seed === 'bigint' ? seed : BigInt(Math.trunc(seed));
    if (v < 0n) v = -v;
    const key = [];
    while (v > 0n) { key.push(Number(v & 0xffffffffn)); v >>= 32n; }
    if (!key.length) key.push(0);
    this._initByArray(key);
    this.gaussNext = null;
  }

  genrandInt32() {
    const mt = this.mt;
    let y;
    if (this.mti >= N) {
      let kk;
      for (kk = 0; kk < N - M; kk++) {
        y = (mt[kk] & UPPER) | (mt[kk + 1] & LOWER);
        mt[kk] = mt[kk + M] ^ (y >>> 1) ^ (y & 1 ? MATRIX_A : 0);
      }
      for (; kk < N - 1; kk++) {
        y = (mt[kk] & UPPER) | (mt[kk + 1] & LOWER);
        mt[kk] = mt[kk + (M - N)] ^ (y >>> 1) ^ (y & 1 ? MATRIX_A : 0);
      }
      y = (mt[N - 1] & UPPER) | (mt[0] & LOWER);
      mt[N - 1] = mt[M - 1] ^ (y >>> 1) ^ (y & 1 ? MATRIX_A : 0);
      this.mti = 0;
    }
    y = mt[this.mti++];
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }

  // random(): a float in [0, 1) with 53 bits, as Python's genrand_res53.
  random() {
    const a = this.genrandInt32() >>> 5, b = this.genrandInt32() >>> 6;
    return (a * 67108864 + b) / 9007199254740992;
  }

  getrandbits(k) {
    if (k <= 32) return this.genrandInt32() >>> (32 - k);
    // Wider values are built from 32-bit words, least significant first.
    let result = 0n, shift = 0n;
    let left = k;
    while (left > 0) {
      let r = this.genrandInt32();
      if (left < 32) r >>>= (32 - left);
      result |= BigInt(r) << shift;
      shift += 32n; left -= 32;
    }
    return Number(result);
  }

  // _randbelow(n): getrandbits(k) with rejection, k the bit length of n.
  randbelow(n) {
    if (n <= 0) throw new Error('randbelow needs a positive n');
    const k = n.toString(2).length;
    let r = this.getrandbits(k);
    while (r >= n) r = this.getrandbits(k);
    return r;
  }

  randrange(n) { return this.randbelow(n); }
  randint(a, b) { return a + this.randbelow(b - a + 1); }
  choice(seq) { if (!seq.length) throw new Error('choice from an empty sequence'); return seq[this.randbelow(seq.length)]; }
  uniform(a, b) { return a + (b - a) * this.random(); }
  // random.choices(population, weights)[0]: one pick, each item as likely as its weight.
  choices1(population, weights) {
    const cum = [];
    let total = 0;
    weights.forEach((w, i) => { total = i === 0 ? w : total + w; cum.push(total); });
    const x = this.random() * (total + 0.0);
    let lo = 0, hi = population.length - 1; // bisect_right(cum, x, 0, n - 1)
    while (lo < hi) { const mid = (lo + hi) >> 1; if (x < cum[mid]) hi = mid; else lo = mid + 1; }
    return population[lo];
  }
  shuffle(x) { for (let i = x.length - 1; i > 0; i--) { const j = this.randbelow(i + 1); [x[i], x[j]] = [x[j], x[i]]; } }

  gauss(mu = 0, sigma = 1) {
    let z = this.gaussNext;
    this.gaussNext = null;
    if (z === null) {
      const x2pi = this.random() * 2 * Math.PI;
      const g2rad = Math.sqrt(-2.0 * Math.log(1.0 - this.random()));
      z = Math.cos(x2pi) * g2rad;
      this.gaussNext = Math.sin(x2pi) * g2rad;
    }
    return mu + z * sigma;
  }
}

// Python's round(): halves go to the even neighbour.
export function pyRound(x) {
  const f = Math.floor(x), d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}
// Python's round(x, 3): the nearest thousandth of the number as it is really held, a tie going to the even
// neighbour. (A tie can only be an odd number of sixteenths: 0.0625, 0.1875 and so on.)
export function pyRound3(x) {
  const sixteenths = x * 16;
  if (Number.isInteger(sixteenths) && Math.abs(sixteenths) % 2 === 1) { const f = Math.floor(x * 1000); return (f % 2 === 0 ? f : f + 1) / 1000; }
  return Number(x.toFixed(3));
}
// Python's % and // on integers: the result takes the sign of the divisor.
export function pyMod(a, b) { return ((a % b) + b) % b; }
export function pyFloorDiv(a, b) { return Math.floor(a / b); }
