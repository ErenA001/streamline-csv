import { createReadStream, createWriteStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { UsageError } from './errors.js';
import { runPipeline } from './pipeline.js';
import { compileSchema } from './schema.js';
import { createStep, STEP_NAMES } from './steps/index.js';

const VERSION = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;

const HELP = `StreamLine - streaming CSV/NDJSON cleaning pipeline

Usage:
  streamline [input] [options]      (reads stdin when no input file is given)

Input/output:
  -o, --output <file>       output file (default: stdout)
      --from <csv|ndjson>   input format (default: from the file extension, else csv)
      --to <csv|ndjson>     output format (default: from the output extension, else same as input)
      --quarantine <file>   file for rejected rows (default: <output>.quarantine.ndjson)
      --report <file>       write the JSON report to a file
  -q, --quiet               do not print the summary on stderr
      --fail-on-reject      exit with code 3 when rows were rejected

Steps:
      --config <file>       JSON file with "steps" and an optional "schema"
      --steps <list>        comma separated, in order: ${STEP_NAMES.join(', ')}
      --schema <file>       JSON schema file (used by the validate step)
      --lower <cols>        case step: lower-case these columns
      --upper <cols>        case step: upper-case these columns
      --title <cols>        case step: Title Case these columns
      --locale <tag>        case step: locale for case conversion (e.g. tr)
      --date-columns <cols> date step: columns to standardize to YYYY-MM-DD
      --date-formats <list> date step: accepted formats, e.g. DD.MM.YYYY,MM/DD/YYYY
      --keys <cols>         dedupe step: key columns
      --exact               dedupe step: exact mode (memory grows with distinct keys)
      --fp-rate <p>         dedupe step: Bloom false positive rate (default 0.001)
      --expected-items <n>  dedupe step: expected number of distinct keys (default 1000000)
      --rename <a:b,...>    rename step mapping
      --drop <cols>         drop step: columns to remove

  -h, --help                show this help
  -v, --version             show the version

Exit codes: 0 ok, 1 runtime error, 2 usage/config error, 3 rejected rows with --fail-on-reject, 130 interrupted
`;

/** @type {Record<string, { short?: string, value?: boolean }>} */
const OPTIONS = {
  output: { short: 'o', value: true },
  from: { value: true },
  to: { value: true },
  quarantine: { value: true },
  report: { value: true },
  quiet: { short: 'q' },
  'fail-on-reject': {},
  config: { value: true },
  steps: { value: true },
  schema: { value: true },
  lower: { value: true },
  upper: { value: true },
  title: { value: true },
  locale: { value: true },
  'date-columns': { value: true },
  'date-formats': { value: true },
  keys: { value: true },
  exact: {},
  'fp-rate': { value: true },
  'expected-items': { value: true },
  rename: { value: true },
  drop: { value: true },
  help: { short: 'h' },
  version: { short: 'v' },
};

const SHORT_NAMES = new Map(Object.entries(OPTIONS).filter(([, spec]) => spec.short).map(([name, spec]) => [spec.short, name]));

/**
 * Hand-written argument parser. Returns the positional input (or null) and the flags actually given.
 * @param {string[]} argv
 * @returns {{ input: string | null, flags: Record<string, string | boolean> }}
 */
export function parseArgs(argv) {
  /** @type {Record<string, string | boolean>} */
  const flags = {};
  let input = null;
  let positionalOnly = false;

  const takePositional = (value) => {
    if (input !== null) throw new UsageError(`unexpected extra argument "${value}"`);
    input = value;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (positionalOnly || arg === '-' || !arg.startsWith('-')) {
      takePositional(arg);
      continue;
    }
    if (arg === '--') {
      positionalOnly = true;
      continue;
    }
    let name;
    let inline;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      inline = eq === -1 ? undefined : arg.slice(eq + 1);
    } else {
      name = arg.length === 2 ? SHORT_NAMES.get(arg[1]) : undefined;
    }
    const spec = name !== undefined && Object.hasOwn(OPTIONS, name) ? OPTIONS[name] : undefined;
    if (spec === undefined) throw new UsageError(`unknown option "${arg}"`);

    if (spec.value) {
      let value = inline;
      if (value === undefined) {
        if (i + 1 >= argv.length) throw new UsageError(`option "${arg}" requires a value`);
        i += 1;
        value = argv[i];
      }
      flags[name] = value;
    } else {
      if (inline !== undefined) throw new UsageError(`option "--${name}" does not take a value`);
      flags[name] = true;
    }
  }
  return { input, flags };
}

/** @param {string | undefined | null} file */
function inferFormat(file) {
  if (!file) return null;
  if (/\.(?:ndjson|jsonl)$/i.test(file)) return 'ndjson';
  if (/\.csv$/i.test(file)) return 'csv';
  return null;
}

/**
 * @param {string} file
 * @param {string} label
 */
async function readJsonFile(file, label) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    throw new UsageError(`cannot read ${label} "${file}": ${err.code ?? err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new UsageError(`${label} "${file}" is not valid JSON: ${err.message}`);
  }
}

/**
 * Builds the step spec for `--steps name` from the individual flags.
 * @param {string} name
 * @param {Record<string, string | boolean>} flags
 */
function specFromFlags(name, flags) {
  switch (name) {
    case 'case':
      return { step: 'case', lower: flags.lower, upper: flags.upper, title: flags.title, locale: flags.locale };
    case 'date':
      return { step: 'date', columns: flags['date-columns'], formats: flags['date-formats'] };
    case 'dedupe':
      return {
        step: 'dedupe',
        keys: flags.keys,
        exact: flags.exact === true,
        falsePositiveRate: flags['fp-rate'],
        expectedItems: flags['expected-items'],
      };
    case 'rename':
      return { step: 'rename', map: flags.rename };
    case 'drop':
      return { step: 'drop', columns: flags.drop };
    default:
      return { step: name };
  }
}

/**
 * @param {Record<string, string | boolean>} flags
 * @param {Record<string, any> | null} config
 */
function resolveStepSpecs(flags, config) {
  if (typeof flags.steps === 'string') {
    return flags.steps
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
      .map((name) => specFromFlags(name, flags));
  }
  if (config?.steps !== undefined) {
    if (!Array.isArray(config.steps)) throw new UsageError('"steps" in the config must be an array');
    return config.steps;
  }
  const names = [];
  if (flags.schema || flags.keys) names.push('trim');
  if (flags.schema) names.push('validate');
  if (flags.keys) names.push('dedupe');
  return names.map((name) => specFromFlags(name, flags));
}

/** @param {import('./stats.js').StatsCollector extends never ? never : Record<string, any>} report */
function formatReport(report) {
  const n = (value) => value.toLocaleString('en-US');
  const lines = [
    'StreamLine report',
    `  rows read        : ${n(report.rowsRead)}`,
    `  rows written     : ${n(report.rowsWritten)}`,
    `  rows rejected    : ${n(report.rowsRejected)}`,
    `  duplicates       : ${n(report.duplicatesDropped)}`,
    `  duration         : ${report.durationMs} ms (${n(report.rowsPerSecond)} rows/s)`,
    `  peak heap / rss  : ${(report.peakHeapUsedBytes / 1048576).toFixed(1)} MiB / ${(report.peakRssBytes / 1048576).toFixed(1)} MiB`,
  ];
  const codes = Object.entries(report.errorsByCode);
  if (codes.length > 0) {
    lines.push(`  errors by code   : ${codes.map(([code, count]) => `${code}=${count}`).join(' ')}`);
    lines.push(`  errors by column : ${Object.entries(report.errorsByColumn).map(([c, count]) => `${c}=${count}`).join(' ')}`);
  }
  if (report.quarantineFile) lines.push(`  quarantine file  : ${report.quarantineFile}`);
  return `${lines.join('\n')}\n`;
}

/**
 * CLI entry point. All I/O is injected so it can be tested without spawning a process.
 * @param {string[]} argv
 * @param {{ stdin?: any, stdout?: any, stderr?: any, cwd?: string, signal?: AbortSignal }} [io]
 * @returns {Promise<number>} exit code
 */
export async function main(argv, io = {}) {
  const { stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, cwd = process.cwd(), signal } = io;
  const resolve = (file) => path.resolve(cwd, file);

  try {
    const { input, flags } = parseArgs(argv);
    if (flags.help) {
      stdout.write(HELP);
      return 0;
    }
    if (flags.version) {
      stdout.write(`${VERSION}\n`);
      return 0;
    }

    const inputPath = input === null || input === '-' ? null : resolve(input);
    const outputPath = typeof flags.output === 'string' ? resolve(flags.output) : null;

    const inputFormat = flags.from ?? inferFormat(inputPath) ?? 'csv';
    const outputFormat = flags.to ?? inferFormat(outputPath) ?? inputFormat;
    for (const [label, format] of [['--from', inputFormat], ['--to', outputFormat]]) {
      if (format !== 'csv' && format !== 'ndjson') throw new UsageError(`${label} must be "csv" or "ndjson"`);
    }

    const quarantinePath =
      typeof flags.quarantine === 'string'
        ? resolve(flags.quarantine)
        : outputPath
          ? `${outputPath}.quarantine.ndjson`
          : inputPath
            ? `${inputPath}.quarantine.ndjson`
            : resolve('streamline.quarantine.ndjson');

    if (inputPath !== null && (inputPath === outputPath || inputPath === quarantinePath)) {
      throw new UsageError('the output and quarantine files must differ from the input file');
    }
    if (outputPath !== null && outputPath === quarantinePath) {
      throw new UsageError('the quarantine file must differ from the output file');
    }
    if (inputPath === null && stdin.isTTY) {
      throw new UsageError('no input file given and stdin is a terminal (see --help)');
    }

    // Configuration: config file first, flags override.
    let config = null;
    let configDir = cwd;
    if (typeof flags.config === 'string') {
      const configPath = resolve(flags.config);
      configDir = path.dirname(configPath);
      config = await readJsonFile(configPath, 'config file');
      if (config === null || typeof config !== 'object' || Array.isArray(config)) {
        throw new UsageError('the config file must contain a JSON object');
      }
    }
    let schema = null;
    if (typeof flags.schema === 'string') {
      schema = compileSchema(await readJsonFile(resolve(flags.schema), 'schema file'));
    } else if (config?.schema !== undefined) {
      const definition =
        typeof config.schema === 'string'
          ? await readJsonFile(path.resolve(configDir, config.schema), 'schema file')
          : config.schema;
      schema = compileSchema(definition);
    }

    const steps = resolveStepSpecs(flags, config).map((spec) => createStep(spec, { schema }));

    if (inputPath !== null) await stat(inputPath); // fail with ENOENT before touching the output

    const report = await runPipeline({
      input: inputPath !== null ? createReadStream(inputPath) : stdin,
      output: outputPath !== null ? createWriteStream(outputPath) : stdout,
      steps,
      inputFormat,
      outputFormat,
      quarantinePath,
      signal,
    });

    if (typeof flags.report === 'string') {
      await writeFile(resolve(flags.report), `${JSON.stringify(report, null, 2)}\n`);
    }
    if (flags.quiet !== true) stderr.write(formatReport(report));
    return flags['fail-on-reject'] === true && report.rowsRejected > 0 ? 3 : 0;
  } catch (err) {
    if (err instanceof UsageError) {
      stderr.write(`streamline: ${err.message}\nTry "streamline --help".\n`);
      return 2;
    }
    if (signal?.aborted || err?.name === 'AbortError') {
      stderr.write('streamline: interrupted\n');
      return 130;
    }
    if (err?.code === 'EPIPE') return 0; // the reader of our stdout went away (e.g. `| head`)
    stderr.write(`streamline: ${err?.message ?? err}\n`);
    return 1;
  }
}
