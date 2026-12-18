import { pipeline } from 'node:stream/promises';
import { CsvParser } from './csv-parser.js';
import { NdjsonParser } from './ndjson-parser.js';
import { Quarantine } from './quarantine.js';
import { Router } from './router.js';
import { StatsCollector } from './stats.js';
import { CsvWriter, NdjsonWriter } from './writers.js';

const FORMATS = ['csv', 'ndjson'];

/**
 * Wires parser -> steps -> router -> writer with `stream.pipeline`: backpressure flows from the
 * slowest consumer back to the source, and an error or abort in any stage destroys all stages.
 *
 * @param {{
 *   input: import('node:stream').Readable,
 *   output: import('node:stream').Writable,
 *   steps?: import('node:stream').Transform[],
 *   inputFormat?: 'csv' | 'ndjson',
 *   outputFormat?: 'csv' | 'ndjson',
 *   quarantinePath: string,
 *   signal?: AbortSignal,
 * }} options
 */
export async function runPipeline({
  input,
  output,
  steps = [],
  inputFormat = 'csv',
  outputFormat = 'csv',
  quarantinePath,
  signal,
}) {
  if (typeof quarantinePath !== 'string' || quarantinePath === '') {
    throw new TypeError('quarantinePath is required');
  }
  for (const [label, format] of [['inputFormat', inputFormat], ['outputFormat', outputFormat]]) {
    if (!FORMATS.includes(format)) throw new RangeError(`${label} must be one of: ${FORMATS.join(', ')}`);
  }

  const stats = new StatsCollector();
  const quarantine = new Quarantine(quarantinePath);
  const parser = inputFormat === 'csv' ? new CsvParser({ stats }) : new NdjsonParser({ stats });
  const router = new Router({ quarantine, stats });
  const writer = outputFormat === 'csv' ? new CsvWriter() : new NdjsonWriter();

  let failure = null;
  try {
    await pipeline([input, parser, ...steps, router, writer, output], signal ? { signal } : {});
  } catch (err) {
    failure = err;
  }
  // Always release the quarantine file, whether the run succeeded, failed or was aborted.
  try {
    await quarantine.close();
  } catch (err) {
    failure ??= err;
  }
  if (failure !== null) throw failure;

  return stats.report({
    steps: steps.map((step) => step.stats()),
    quarantineFile: quarantine.count > 0 ? quarantine.path : null,
  });
}
