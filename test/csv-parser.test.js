import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { describe, test } from 'node:test';
import { CsvParser } from '../src/csv-parser.js';
import { chunkBytes } from './helpers.js';

/**
 * @param {string} text
 * @param {number} [chunkSize]
 * @param {object} [options]
 */
async function parse(text, chunkSize, options) {
  const rows = [];
  await pipeline(
    Readable.from(chunkBytes(text, chunkSize)),
    new CsvParser(options),
    new Writable({
      objectMode: true,
      write(row, _encoding, callback) {
        rows.push(row);
        callback();
      },
    }),
  );
  return rows;
}

describe('CsvParser', () => {
  const TEXT = 'id,name\n1,"Smith, ""Bob"""\n2,"line1\nline2"\r\n3,\n4,Çağrı €\n';

  test('parses quotes, escaped quotes, embedded line breaks, CRLF and empty fields', async () => {
    const rows = await parse(TEXT);
    assert.deepEqual(rows.map((r) => r.data), [
      { id: '1', name: 'Smith, "Bob"' },
      { id: '2', name: 'line1\nline2' },
      { id: '3', name: '' },
      { id: '4', name: 'Çağrı €' },
    ]);
    assert.deepEqual(rows.map((r) => r.line), [2, 3, 5, 6]);
    assert.equal(rows[0].raw, '1,"Smith, ""Bob"""');
    assert.equal(rows[1].raw, '2,"line1\nline2"');
  });

  test('gives the same result for every chunk size (state survives chunk boundaries)', async () => {
    const expected = await parse(TEXT);
    const totalBytes = Buffer.byteLength(TEXT);
    for (let size = 1; size <= totalBytes; size++) {
      assert.deepEqual(await parse(TEXT, size), expected, `chunk size ${size}`);
    }
  });

  test('skips blank lines, strips the BOM and flags wrong column counts', async () => {
    for (const size of [undefined, 1, 2]) {
      const rows = await parse('\uFEFFa,b\n\n1,2\n3', size);
      assert.equal(rows.length, 2);
      assert.deepEqual(rows[0].data, { a: '1', b: '2' });
      assert.equal(rows[0].line, 3);
      assert.equal(rows[1].data, null);
      assert.equal(rows[1].raw, '3');
      assert.equal(rows[1].errors[0].code, 'COLUMN_COUNT');
    }
  });

  test('fails on duplicate header names and unterminated quotes', async () => {
    await assert.rejects(parse('a,a\n1,2\n'), { name: 'CsvFormatError' });
    await assert.rejects(parse('a\n"oops\n'), { name: 'CsvFormatError' });
  });

  test('refuses records that never end (bounded memory)', async () => {
    await assert.rejects(parse(`a\n"${'x'.repeat(100)}`, undefined, { maxRecordChars: 10 }), { name: 'CsvFormatError' });
  });
});
