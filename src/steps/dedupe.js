import { BloomFilter } from '../bloom.js';
import { UsageError } from '../errors.js';
import { RowStep } from './row-step.js';

/**
 * Drops rows whose key columns were already seen.
 *
 * - default: Bloom filter, constant memory. A small fraction (about `falsePositiveRate`) of
 *   unique rows may be dropped by mistake; real duplicates are never missed.
 * - `exact: true`: the Bloom filter is a pre-filter and a Set makes the answer exact; memory grows
 *   with the number of distinct keys.
 */
export class DedupeStep extends RowStep {
  #keys;
  #bloom;
  #seen;
  #dropped = 0;

  /** @param {{ keys: string[], exact?: boolean, expectedItems?: number, falsePositiveRate?: number }} options */
  constructor({ keys, exact = false, expectedItems = 1_000_000, falsePositiveRate = 0.001 } = {}) {
    super();
    if (!Array.isArray(keys) || keys.length === 0) throw new UsageError('dedupe step requires at least one key column (--keys)');
    this.#keys = keys;
    try {
      this.#bloom = new BloomFilter({ expectedItems, falsePositiveRate });
    } catch (err) {
      throw new UsageError(`dedupe step: ${err.message}`);
    }
    this.#seen = exact ? new Set() : null;
  }

  /** @param {Record<string, any>} data */
  #keyOf(data) {
    if (this.#keys.length === 1) return String(data[this.#keys[0]] ?? '');
    return this.#keys.map((key) => String(data[key] ?? '')).join('\u0000');
  }

  /** @param {string} key */
  #isDuplicate(key) {
    const maybeSeen = this.#bloom.add(key);
    if (this.#seen === null) return maybeSeen;
    if (maybeSeen && this.#seen.has(key)) return true;
    this.#seen.add(key);
    return false;
  }

  apply(row) {
    this.requireColumns(row, this.#keys);
    if (this.#isDuplicate(this.#keyOf(row.data))) {
      this.#dropped += 1;
      return null;
    }
    return row;
  }

  stats() {
    return {
      ...super.stats(),
      duplicatesDropped: this.#dropped,
      mode: this.#seen === null ? 'bloom' : 'exact',
      bloomSizeBytes: this.#bloom.sizeBytes,
      estimatedFalsePositiveRate: this.#bloom.estimatedFalsePositiveRate(),
    };
  }
}
