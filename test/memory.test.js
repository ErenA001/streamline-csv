/**
 * Large-file test: proves that memory stays flat regardless of input size.
 * The input is *generated lazily* (never materialized), pushed through
 * trim -> validate -> dedupe and discarded. Override the size with STREAMLINE_BIG_ROWS.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { describe, test } from 'node:test';
import { runPipeline } from '../src/pipeline.js';
import { compileSchema } from '../src/schema.js';
import { DedupeStep } from '../src/steps/dedupe.js';
import { TrimStep } from '../src/steps/trim.js';
import { ValidateStep } from '../src/steps/validate.js';
import { withTempDir } from './helpers.js';

const ROWS = Number(process.env.STREAMLINE_BIG_ROWS ?? 1_000_000);
const ROWS_PER_CHUNK = 1000;
const INVALID_EVERY = 1000;
const INVALID_REMAINDER = 7;
const UNIQUE_EMAIL_RATIO = 0.9;
const BYTES_PER_MIB = 1024 * 1024;
/** Naively loading 1M rows needs several hundred MiB; streaming stays far below this. */
const MAX_HEAP_GROWTH_MIB = 200;

/** @param {number} rows */
function* generate(rows) {
  const uniqueEmails = Math.max(1, Math.floor(rows * UNIQUE_EMAIL_RATIO));
  yield 'id,name,email,age\n';
  let text = '';
  for (let i = 0; i < rows; i++) {
    const age = i % INVALID_EVERY === INVALID_REMAINDER ? 'abc' : String(18 + (i % 60));
    text += `${i},User ${i},user${i % uniqueEmails}@example.com,${age}\n`;
    if ((i + 1) % ROWS_PER_CHUNK === 0) {
      yield text;
      text = '';
    }
  }
  if (text !== '') yield text;
}

describe('large input', () => {
  test(`processes ${ROWS.toLocaleString('en-US')} rows with bounded memory`, async () => {
    await withTempDir(async (dir) => {
      const schema = compileSchema({
        columns: {
          id: { type: 'int', required: true },
          name: { type: 'string', required: true },
          email: { type: 'string', required: true },
          age: { type: 'int', min: 18, max: 120 },
        },
      });
      let outputBytes = 0;
      const sink = new Writable({
        write(chunk, _encoding, callback) {
          outputBytes += chunk.length;
          callback();
        },
      });

      const baselineHeap = process.memoryUsage().heapUsed;
      const report = await runPipeline({
        input: Readable.from(generate(ROWS)),
        output: sink,
        steps: [
          new TrimStep(),
          new ValidateStep({ schema }),
          new DedupeStep({ keys: ['email'], expectedItems: ROWS, falsePositiveRate: 0.001 }),
        ],
        quarantinePath: path.join(dir, 'bad.ndjson'),
      });

      const expectedInvalid = ROWS > INVALID_REMAINDER ? Math.floor((ROWS - INVALID_REMAINDER - 1) / INVALID_EVERY) + 1 : 0;
      assert.equal(report.rowsRead, ROWS);
      assert.equal(report.rowsRejected, expectedInvalid);
      assert.equal(report.rowsWritten + report.rowsRejected + report.duplicatesDropped, ROWS);
      assert.ok(outputBytes > 0);
      assert.ok(report.rowsPerSecond > 0);

      const growthMiB = (report.peakHeapUsedBytes - baselineHeap) / BYTES_PER_MIB;
      assert.ok(growthMiB < MAX_HEAP_GROWTH_MIB, `heap grew by ${growthMiB.toFixed(1)} MiB`);
    });
  });
});
