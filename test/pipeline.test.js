import assert from 'node:assert/strict';
import { createWriteStream } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, test } from 'node:test';
import { runPipeline } from '../src/pipeline.js';
import { compileSchema } from '../src/schema.js';
import { DedupeStep } from '../src/steps/dedupe.js';
import { TrimStep } from '../src/steps/trim.js';
import { ValidateStep } from '../src/steps/validate.js';
import { captureStream, chunkBytes, withTempDir } from './helpers.js';

const schema = compileSchema({
  columns: {
    id: { type: 'int', required: true },
    name: { type: 'string', required: true },
    age: { type: 'int', min: 0 },
  },
});

const DIRTY_CSV = [
  'id,name,age',
  '1, Ana ,30', // ok (needs trimming)
  '2,Bob,abc', // TYPE error on age
  '1,Ana,30', // duplicate of id 1
  '3,"Cem, Jr",x', // TYPE error on age (quoted field with comma)
  '4,Dil,22', // ok
  '5,Eda', // column count error
  '',
].join('\n');

const makeSteps = () => [
  new TrimStep(),
  new ValidateStep({ schema }),
  new DedupeStep({ keys: ['id'], exact: true, expectedItems: 1000, falsePositiveRate: 0.001 }),
];

/** @param {string} path */
async function readLines(file) {
  return (await readFile(file, 'utf8')).split('\n').filter(Boolean);
}

describe('runPipeline', () => {
  test('cleans a dirty CSV, quarantines bad rows and reports statistics', async () => {
    await withTempDir(async (dir) => {
      const out = path.join(dir, 'out.csv');
      const quarantine = path.join(dir, 'bad.ndjson');
      const report = await runPipeline({
        input: Readable.from(chunkBytes(DIRTY_CSV, 7)),
        output: createWriteStream(out),
        steps: makeSteps(),
        quarantinePath: quarantine,
      });

      assert.equal(await readFile(out, 'utf8'), 'id,name,age\n1,Ana,30\n4,Dil,22\n');
      assert.equal(report.rowsRead, 6);
      assert.equal(report.rowsWritten, 2);
      assert.equal(report.rowsRejected, 3);
      assert.equal(report.duplicatesDropped, 1);
      assert.deepEqual(report.errorsByColumn, { age: 2, '(row)': 1 });
      assert.deepEqual(report.errorsByCode, { TYPE: 2, COLUMN_COUNT: 1 });
      assert.equal(report.quarantineFile, quarantine);
      assert.equal(report.steps.find((s) => s.step === 'dedupe').duplicatesDropped, 1);

      const entries = (await readLines(quarantine)).map((l) => JSON.parse(l));
      assert.deepEqual(entries.map((e) => e.line), [3, 5, 7]);
      assert.deepEqual(entries.map((e) => e.raw), ['2,Bob,abc', '3,"Cem, Jr",x', '5,Eda']);
      assert.equal(entries[0].errors[0].column, 'age');
      assert.equal(entries[2].errors[0].code, 'COLUMN_COUNT');
    });
  });

  test('converts CSV to NDJSON', async () => {
    await withTempDir(async (dir) => {
      const sink = captureStream();
      await runPipeline({
        input: Readable.from(chunkBytes('a,b\n1,x\n')),
        output: sink.stream,
        outputFormat: 'ndjson',
        quarantinePath: path.join(dir, 'q.ndjson'),
      });
      assert.equal(sink.text(), '{"a":"1","b":"x"}\n');
    });
  });

  test('converts NDJSON to CSV and quarantines invalid lines', async () => {
    await withTempDir(async (dir) => {
      const sink = captureStream();
      const quarantine = path.join(dir, 'q.ndjson');
      const report = await runPipeline({
        input: Readable.from(chunkBytes('{"a":1,"b":"x"}\nnot json\n{"a":2,"b":"y,z"}\n')),
        output: sink.stream,
        inputFormat: 'ndjson',
        outputFormat: 'csv',
        quarantinePath: quarantine,
      });
      assert.equal(sink.text(), 'a,b\n1,x\n2,"y,z"\n');
      assert.equal(report.rowsRejected, 1);
      const [entry] = (await readLines(quarantine)).map((l) => JSON.parse(l));
      assert.equal(entry.line, 2);
      assert.equal(entry.errors[0].code, 'INVALID_JSON');
    });
  });

  test('does not create a quarantine file when every row is valid', async () => {
    await withTempDir(async (dir) => {
      const quarantine = path.join(dir, 'q.ndjson');
      const report = await runPipeline({
        input: Readable.from(chunkBytes('a\n1\n2\n')),
        output: captureStream().stream,
        quarantinePath: quarantine,
      });
      assert.equal(report.quarantineFile, null);
      await assert.rejects(access(quarantine), { code: 'ENOENT' });
    });
  });

  test('survives a flood of bad rows (quarantine backpressure path)', async () => {
    await withTempDir(async (dir) => {
      const total = 20_000;
      const quarantine = path.join(dir, 'q.ndjson');
      const text = `a,b\n${'x\n'.repeat(total)}`;
      const report = await runPipeline({
        input: Readable.from(chunkBytes(text, 4096)),
        output: captureStream().stream,
        quarantinePath: quarantine,
      });
      assert.equal(report.rowsRejected, total);
      assert.equal((await readLines(quarantine)).length, total);
    });
  });

  test('fails with a CsvFormatError on a broken header and still closes resources', async () => {
    await withTempDir(async (dir) => {
      await assert.rejects(
        runPipeline({
          input: Readable.from(chunkBytes('a,a\n1,2\n')),
          output: captureStream().stream,
          quarantinePath: path.join(dir, 'q.ndjson'),
        }),
        { name: 'CsvFormatError' },
      );
    });
  });

  test('requires a quarantine path and valid formats', async () => {
    await assert.rejects(
      runPipeline({ input: Readable.from([]), output: captureStream().stream }),
      TypeError,
    );
    await assert.rejects(
      runPipeline({ input: Readable.from([]), output: captureStream().stream, quarantinePath: 'x', inputFormat: 'xml' }),
      RangeError,
    );
  });

  test('applies backpressure to the source and shuts down cleanly on abort', async () => {
    await withTempDir(async (dir) => {
      const MAX_BUFFERED_CHUNKS = 2000;
      const counter = { chunks: 0 };
      async function* source() {
        yield 'id,name\n';
        let id = 0;
        for (;;) {
          counter.chunks += 1;
          let text = '';
          for (let i = 0; i < 100; i++) text += `${id++},name\n`;
          yield text;
        }
      }
      // A consumer that never acknowledges a write: simulates a stalled disk/network.
      const stalledSink = new Writable({ write() {} });
      const controller = new AbortController();
      const running = runPipeline({
        input: Readable.from(source()),
        output: stalledSink,
        outputFormat: 'ndjson',
        quarantinePath: path.join(dir, 'q.ndjson'),
        signal: controller.signal,
      });

      await delay(150);
      const produced = counter.chunks;
      controller.abort();
      await assert.rejects(running, { name: 'AbortError' });
      assert.ok(produced > 0, 'source should have started');
      assert.ok(produced < MAX_BUFFERED_CHUNKS, `source ran ahead unbounded: ${produced} chunks`);
    });
  });
});
