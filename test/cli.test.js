import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { main, parseArgs } from '../src/cli.js';
import { captureStream, withTempDir } from './helpers.js';

const execFileAsync = promisify(execFile);
const EXAMPLES = fileURLToPath(new URL('../examples/', import.meta.url));
const BIN = fileURLToPath(new URL('../bin/streamline.js', import.meta.url));

/** Builds injectable I/O for `main`. */
function makeIo(dir, stdinText = '') {
  const out = captureStream();
  const err = captureStream();
  return {
    out,
    err,
    io: {
      cwd: dir,
      stdin: Readable.from(stdinText === '' ? [] : [Buffer.from(stdinText)]),
      stdout: out.stream,
      stderr: err.stream,
    },
  };
}

describe('parseArgs', () => {
  test('parses long, short, inline and boolean options plus the positional input', () => {
    const { input, flags } = parseArgs(['in.csv', '-o', 'out.csv', '--steps', 'trim,validate', '--schema=s.json', '--exact', '-q']);
    assert.equal(input, 'in.csv');
    assert.deepEqual(flags, { output: 'out.csv', steps: 'trim,validate', schema: 's.json', exact: true, quiet: true });
  });

  test('rejects unknown options, missing values and extra positionals', () => {
    assert.throws(() => parseArgs(['--bogus']), { name: 'UsageError' });
    assert.throws(() => parseArgs(['--output']), { name: 'UsageError' });
    assert.throws(() => parseArgs(['a.csv', 'b.csv']), { name: 'UsageError' });
    assert.throws(() => parseArgs(['--exact=yes']), { name: 'UsageError' });
  });
});

describe('main', () => {
  test('prints help and exits 0', async () => {
    const { io, out } = makeIo('.');
    assert.equal(await main(['--help'], io), 0);
    assert.match(out.text(), /Usage:/);
  });

  test('exits 2 on usage errors', async () => {
    const { io, err } = makeIo('.');
    assert.equal(await main(['--bogus'], io), 2);
    assert.match(err.text(), /unknown option/);
  });

  test('exits 2 when a step lacks its required option', async () => {
    await withTempDir(async (dir) => {
      await writeFile(path.join(dir, 'in.csv'), 'a\n1\n');
      const { io } = makeIo(dir);
      assert.equal(await main(['in.csv', '--steps', 'validate'], io), 2);
    });
  });

  test('exits 1 when the input file does not exist', async () => {
    await withTempDir(async (dir) => {
      const { io, err } = makeIo(dir);
      assert.equal(await main(['missing.csv'], io), 1);
      assert.match(err.text(), /ENOENT/);
    });
  });

  test('converts a file to NDJSON on stdout', async () => {
    await withTempDir(async (dir) => {
      await writeFile(path.join(dir, 'in.csv'), 'a,b\n1,x\n');
      const { io, out } = makeIo(dir);
      assert.equal(await main(['in.csv', '--to', 'ndjson', '--quiet'], io), 0);
      assert.equal(out.text(), '{"a":"1","b":"x"}\n');
    });
  });

  test('reads stdin when no input file is given', async () => {
    await withTempDir(async (dir) => {
      const { io, out } = makeIo(dir, 'a,b\n1,2\n');
      assert.equal(await main(['--to', 'ndjson', '-q'], io), 0);
      assert.equal(out.text(), '{"a":"1","b":"2"}\n');
    });
  });

  test('--fail-on-reject turns rejected rows into exit code 3', async () => {
    await withTempDir(async (dir) => {
      await writeFile(path.join(dir, 'in.csv'), 'a,b\n1\n');
      assert.equal(await main(['in.csv', '-q'], makeIo(dir).io), 0);
      assert.equal(await main(['in.csv', '-q', '--fail-on-reject'], makeIo(dir).io), 3);
    });
  });

  test('refuses to overwrite its own input', async () => {
    await withTempDir(async (dir) => {
      await writeFile(path.join(dir, 'in.csv'), 'a\n1\n');
      assert.equal(await main(['in.csv', '-o', 'in.csv'], makeIo(dir).io), 2);
    });
  });

  test('runs the bundled example end to end', async () => {
    await withTempDir(async (dir) => {
      const output = path.join(dir, 'out.csv');
      const reportFile = path.join(dir, 'report.json');
      const { io } = makeIo(dir);
      const code = await main(
        [path.join(EXAMPLES, 'customers.csv'), '--config', path.join(EXAMPLES, 'pipeline.json'), '-o', output, '--report', reportFile, '-q'],
        io,
      );
      assert.equal(code, 0);
      assert.equal(
        await readFile(output, 'utf8'),
        [
          'id,name,email,age,signup_date,status',
          '1,Ayşe Yilmaz,ayse@example.com,34,2023-03-15,active',
          '2,Mehmet Demir,mehmet@example.com,29,2022-11-02,inactive',
          '8,"Şahin, Elif",elif@example.com,28,2022-12-12,active',
          '',
        ].join('\n'),
      );

      const report = JSON.parse(await readFile(reportFile, 'utf8'));
      assert.equal(report.rowsRead, 8);
      assert.equal(report.rowsWritten, 3);
      assert.equal(report.rowsRejected, 4);
      assert.equal(report.duplicatesDropped, 1);
      assert.deepEqual(report.errorsByCode, { TYPE: 1, DATE_FORMAT: 1, REQUIRED: 1, ENUM: 1 });

      const quarantined = (await readFile(`${output}.quarantine.ndjson`, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      assert.deepEqual(quarantined.map((e) => e.line), [4, 5, 7, 8]);
      assert.deepEqual(quarantined.map((e) => e.errors[0].code), ['TYPE', 'DATE_FORMAT', 'REQUIRED', 'ENUM']);
    });
  });
});

describe('bin/streamline.js', () => {
  test('runs as a real process and prints the package version', async () => {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    const { stdout } = await execFileAsync(process.execPath, [BIN, '--version']);
    assert.equal(stdout.trim(), pkg.version);
  });

  test('exits with code 2 on a usage error', async () => {
    await assert.rejects(execFileAsync(process.execPath, [BIN, '--bogus']), (err) => err.code === 2);
  });
});
