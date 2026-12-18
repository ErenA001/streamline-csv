import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BloomFilter } from '../src/bloom.js';

describe('BloomFilter', () => {
  test('has no false negatives', () => {
    const bloom = new BloomFilter({ expectedItems: 10_000, falsePositiveRate: 0.01 });
    for (let i = 0; i < 10_000; i++) bloom.add(`in-${i}`);
    for (let i = 0; i < 10_000; i++) assert.equal(bloom.has(`in-${i}`), true);
  });

  test('keeps the false positive rate near the configured value', () => {
    const bloom = new BloomFilter({ expectedItems: 10_000, falsePositiveRate: 0.01 });
    for (let i = 0; i < 10_000; i++) bloom.add(`in-${i}`);
    let falsePositives = 0;
    for (let i = 0; i < 10_000; i++) if (bloom.has(`out-${i}`)) falsePositives += 1;
    assert.ok(falsePositives / 10_000 < 0.03, `observed rate ${falsePositives / 10_000}`);
  });

  test('add reports whether the key was already present', () => {
    const bloom = new BloomFilter({ expectedItems: 100, falsePositiveRate: 0.001 });
    assert.equal(bloom.add('a'), false);
    assert.equal(bloom.add('a'), true);
    assert.equal(bloom.count, 1);
  });

  test('is sized with the textbook formulas', () => {
    const bloom = new BloomFilter({ expectedItems: 1_000_000, falsePositiveRate: 0.001 });
    assert.equal(bloom.hashCount, 10);
    assert.ok(bloom.sizeBytes > 1_700_000 && bloom.sizeBytes < 1_900_000, `size ${bloom.sizeBytes}`);
  });

  test('rejects invalid parameters', () => {
    assert.throws(() => new BloomFilter({ expectedItems: 0, falsePositiveRate: 0.01 }), RangeError);
    assert.throws(() => new BloomFilter({ expectedItems: 10, falsePositiveRate: 1 }), RangeError);
    assert.throws(() => new BloomFilter({ expectedItems: 10, falsePositiveRate: 0 }), RangeError);
  });
});
