import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { describe, test } from 'node:test';
import { runPipeline } from '../src/pipeline.js';
import { CsvWriter, NdjsonWriter } from '../src/writers.js';
import { captureStream, chunkBytes, withTempDir } from './helpers.js';
import path from 'node:path';

/**
 * @param {number} line
 * @param {Record<string, any>} data
 */
const row = (line, data) => ({ line, raw: '', data, errors: [] });

/**
 * @param {import('node:stream').Transform} writer
 * @param {object[]} rows
 */
async function write(writer, rows) {
  const sink = captureStream();
  await pipeline(Readable.from(rows), writer, sink.stream);
  return sink.text();
}

describe('CsvWriter column handling', () => {
  test('writes missing columns as empty fields', async () => {
    const text = await write(new CsvWriter(), [row(1, { a: 1, b: 2 }), row(2, { a: 3 })]);
    assert.equal(text, 'a,b\n1,2\n3,\n');
  });

  test('accepts the same columns in a different order', async () => {
    const text = await write(new CsvWriter(), [row(1, { a: 1, b: 2 }), row(2, { b: 4, a: 3 })]);
    assert.equal(text, 'a,b\n1,2\n3,4\n');
  });

  test('fails loudly instead of silently dropping a column that is not in the header', async () => {
    await assert.rejects(
      write(new CsvWriter(), [row(1, { a: 1 }), row(7, { a: 2, b: 3 })]),
      (err) => err.name === 'OutputFormatError' && /line 7/.test(err.message) && /"b"/.test(err.message),
    );
  });

  test('NDJSON output keeps rows with different columns', async () => {
    const text = await write(new NdjsonWriter(), [row(1, { a: 1 }), row(2, { a: 2, b: 3 })]);
    assert.equal(text, '{"a":1}\n{"a":2,"b":3}\n');
  });

  test('the pipeline surfaces the error when heterogeneous NDJSON is converted to CSV', async () => {
    await withTempDir(async (dir) => {
      await assert.rejects(
        runPipeline({
          input: Readable.from(chunkBytes('{"a":1}\n{"a":2,"b":3}\n')),
          output: captureStream().stream,
          inputFormat: 'ndjson',
          outputFormat: 'csv',
          quarantinePath: path.join(dir, 'q.ndjson'),
        }),
        { name: 'OutputFormatError' },
      );
    });
  });
});
