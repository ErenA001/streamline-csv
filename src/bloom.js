/**
 * Bloom filter: answers "was this key seen before?" in constant memory.
 * No false negatives; false positives happen at roughly `falsePositiveRate`.
 *
 *   m = -n ln(p) / (ln 2)^2      (bits)
 *   k = (m / n) ln 2             (hash functions)
 *
 * The k indexes come from double hashing: index_i = (h1 + i * h2) mod m.
 */

const MAX_BITS = 2 ** 32 - 1;

/** @param {number} h */
function fmix32(h) {
  let x = h;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return x >>> 0;
}

let hash1 = 0;
let hash2 = 0;

/** Computes both hashes into module-level slots (avoids allocating per key). */
function hashKey(key) {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
    b ^= b >>> 15;
  }
  hash1 = fmix32(a);
  hash2 = (fmix32(b) | 1) >>> 0; // odd, never zero
}

export class BloomFilter {
  #bits;
  #bitCount;
  #hashCount;
  #count = 0;

  /** @param {{ expectedItems: number, falsePositiveRate: number }} options */
  constructor({ expectedItems, falsePositiveRate }) {
    if (!Number.isInteger(expectedItems) || expectedItems < 1) {
      throw new RangeError('expectedItems must be a positive integer');
    }
    if (!(falsePositiveRate > 0 && falsePositiveRate < 1)) {
      throw new RangeError('falsePositiveRate must be between 0 and 1 (exclusive)');
    }
    const bitCount = Math.ceil((-expectedItems * Math.log(falsePositiveRate)) / Math.LN2 ** 2);
    if (bitCount > MAX_BITS) {
      throw new RangeError('requested Bloom filter is too large; lower expectedItems or raise the false positive rate');
    }
    this.#bitCount = bitCount;
    this.#hashCount = Math.max(1, Math.round((bitCount / expectedItems) * Math.LN2));
    this.#bits = new Uint8Array(Math.ceil(bitCount / 8));
  }

  /** Memory used by the bit array. */
  get sizeBytes() {
    return this.#bits.length;
  }

  get hashCount() {
    return this.#hashCount;
  }

  /** Number of keys that were newly added (keys wrongly reported as present are not counted). */
  get count() {
    return this.#count;
  }

  /**
   * Adds a key.
   * @param {string} key
   * @returns {boolean} true if the key was (possibly) already present
   */
  add(key) {
    hashKey(key);
    const h1 = hash1;
    const h2 = hash2;
    const m = this.#bitCount;
    const bits = this.#bits;
    let present = true;
    for (let i = 0; i < this.#hashCount; i++) {
      const index = (h1 + i * h2) % m;
      const byte = index >>> 3;
      const mask = 1 << (index & 7);
      if ((bits[byte] & mask) === 0) {
        present = false;
        bits[byte] |= mask;
      }
    }
    if (!present) this.#count++;
    return present;
  }

  /**
   * @param {string} key
   * @returns {boolean} false means "definitely not seen"; true means "probably seen"
   */
  has(key) {
    hashKey(key);
    const h1 = hash1;
    const h2 = hash2;
    const m = this.#bitCount;
    for (let i = 0; i < this.#hashCount; i++) {
      const index = (h1 + i * h2) % m;
      if ((this.#bits[index >>> 3] & (1 << (index & 7))) === 0) return false;
    }
    return true;
  }

  /** Expected false positive probability given how many keys were inserted so far. */
  estimatedFalsePositiveRate() {
    const k = this.#hashCount;
    return (1 - Math.exp((-k * this.#count) / this.#bitCount)) ** k;
  }
}
