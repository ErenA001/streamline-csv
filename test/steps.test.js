import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { describe, test } from 'node:test';
import { CaseStep } from '../src/steps/case.js';
import { DateStep } from '../src/steps/date.js';
import { DedupeStep } from '../src/steps/dedupe.js';
import { DropStep } from '../src/steps/drop.js';
import { RenameStep } from '../src/steps/rename.js';
import { TrimStep } from '../src/steps/trim.js';

/** @param {Record<string, any>} data */
const makeRow = (data) => ({ line: 1, raw: '', data, errors: [] });

describe('steps', () => {
  test('trim removes surrounding whitespace from string values only', () => {
    const row = new TrimStep().apply(makeRow({ a: '  x ', b: 5 }));
    assert.deepEqual(row.data, { a: 'x', b: 5 });
  });

  test('case supports lower, upper and title case', () => {
    const step = new CaseStep({ lower: ['a'], upper: ['b'], title: ['c'] });
    const row = step.apply(makeRow({ a: 'HeLLo', b: 'hello', c: 'jean-luc PICARD' }));
    assert.deepEqual(row.data, { a: 'hello', b: 'HELLO', c: 'Jean-Luc Picard' });
  });

  test('case only uses locale rules when asked to', () => {
    assert.equal(new CaseStep({ lower: ['a'] }).apply(makeRow({ a: 'I' })).data.a, 'i');
    assert.equal(new CaseStep({ lower: ['a'], locale: 'tr' }).apply(makeRow({ a: 'I' })).data.a, 'ı');
  });

  test('date standardizes formats and rejects impossible dates', () => {
    const step = new DateStep({ columns: ['d'], formats: ['DD.MM.YYYY', 'MM/DD/YYYY'] });
    assert.equal(step.apply(makeRow({ d: '05.03.2024' })).data.d, '2024-03-05');
    assert.equal(step.apply(makeRow({ d: '12/31/2023' })).data.d, '2023-12-31');
    assert.equal(step.apply(makeRow({ d: '29.02.2024' })).data.d, '2024-02-29');
    for (const bad of ['31.02.2024', '29.02.2023', 'garbage']) {
      const row = step.apply(makeRow({ d: bad }));
      assert.equal(row.errors[0].code, 'DATE_FORMAT', bad);
    }
  });

  test('rename keeps column order and drop removes columns', () => {
    const renamed = new RenameStep({ map: { b: 'z' } }).apply(makeRow({ a: 1, b: 2, c: 3 }));
    assert.deepEqual(Object.keys(renamed.data), ['a', 'z', 'c']);
    const dropped = new DropStep({ columns: ['a'] }).apply(makeRow({ a: 1, b: 2 }));
    assert.deepEqual(dropped.data, { b: 2 });
  });

  test('a missing configured column is a loud usage error', () => {
    assert.throws(() => new DropStep({ columns: ['nope'] }).apply(makeRow({ a: 1 })), { name: 'UsageError' });
  });

  test('dedupe drops repeated keys in both modes and counts them', () => {
    for (const exact of [false, true]) {
      const step = new DedupeStep({ keys: ['k'], exact, expectedItems: 100, falsePositiveRate: 0.001 });
      assert.ok(step.apply(makeRow({ k: 'a' })));
      assert.equal(step.apply(makeRow({ k: 'a' })), null);
      assert.ok(step.apply(makeRow({ k: 'b' })));
      assert.equal(step.stats().duplicatesDropped, 1);
    }
  });

  test('rows that already carry errors pass through untouched', async () => {
    const bad = { line: 1, raw: ' x ', data: { a: ' x ' }, errors: [{ column: 'a', code: 'X', message: 'm' }] };
    const out = [];
    await pipeline(
      Readable.from([bad]),
      new TrimStep(),
      new Writable({
        objectMode: true,
        write(row, _encoding, callback) {
          out.push(row);
          callback();
        },
      }),
    );
    assert.equal(out.length, 1);
    assert.equal(out[0].data.a, ' x ');
  });
});
