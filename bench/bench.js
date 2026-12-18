/**
 * Streaming vs. "load everything into memory", each in its own process so that the
 * peak RSS numbers do not contaminate each other.
 *
 *   node bench/bench.js [--rows N]
 */
import { execFileSync } from 'node:child_process';
import { createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { runPipeline } from '../src/pipeline.js';
import { TrimStep } from '../src/steps/trim.js';

const SELF = fileURLToPath(import.meta.url);
const DEFAULT_ROWS = 300_000;

async function generate(file, rows) {
  const out = createWriteStream(file);
  out.write('id,name,email,age\n');
  let text = '';
  for (let i = 0; i < rows; i++) {
    text += `${i}, User ${i} ,user${i}@example.com,${18 + (i % 60)}\n`;
    if (i % 5000 === 4999) {
      if (!out.write(text)) await once(out, 'drain');
      text = '';
    }
  }
  out.end(text);
  await once(out, 'finish');
}

async function child(mode, file, dir) {
  const started = performance.now();
  let rows = 0;
  if (mode === 'stream') {
    const sink = new Writable({ write: (_chunk, _enc, cb) => cb() });
    const report = await runPipeline({
      input: createReadStream(file),
      output: sink,
      steps: [new TrimStep()],
      quarantinePath: path.join(dir, 'bench.quarantine.ndjson'),
    });
    rows = report.rowsRead;
  } else {
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const table = lines.map((line) => line.split(',').map((cell) => cell.trim()));
    rows = table.length - 1;
    const text = table.map((cells) => cells.join(',')).join('\n');
    if (text.length === 0) throw new Error('unexpected empty output');
  }
  const ms = performance.now() - started;
  process.stdout.write(`${JSON.stringify({ mode, rows, ms: Math.round(ms), maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024) })}\n`);
}

async function orchestrate() {
  const rowsArg = process.argv.indexOf('--rows');
  const rows = rowsArg !== -1 ? Number(process.argv[rowsArg + 1]) : DEFAULT_ROWS;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'streamline-bench-'));
  try {
    const file = path.join(dir, 'data.csv');
    console.log(`generating ${rows.toLocaleString('en-US')} rows...`);
    await generate(file, rows);
    console.log('mode     rows        ms   peak RSS (MiB)');
    for (const mode of ['stream', 'naive']) {
      const output = execFileSync(process.execPath, [SELF, '--child', mode, file, dir], { encoding: 'utf8' });
      const result = JSON.parse(output.trim());
      console.log(`${mode.padEnd(8)} ${String(result.rows).padStart(8)} ${String(result.ms).padStart(9)} ${String(result.maxRssMiB).padStart(10)}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--child') {
  await child(process.argv[3], process.argv[4], path.dirname(process.argv[4]));
} else {
  await orchestrate();
}
