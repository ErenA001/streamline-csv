# StreamLine

**A zero-dependency Node.js streaming pipeline that validates, cleans, transforms and deduplicates large CSV/NDJSON files with constant memory usage, backpressure handling and a quarantine file for bad rows.**

Process a 50 GB file with the same memory footprint as a 50 KB one: rows flow through small, independent `Transform` steps, and rejected rows are written to a quarantine file instead of stopping the run.

## Features

- Row-by-row processing with Node.js streams; memory does not depend on file size
- Hand-written RFC 4180 CSV parser (quotes, escaped quotes, line breaks inside fields, records split across chunk boundaries, BOM, CRLF)
- NDJSON reading/writing and CSV <-> NDJSON conversion
- Declarative JSON schema: `string`, `int`, `float`, `bool`, `date`, `enum`, `required`, `min`/`max`, `pattern`, `default`
- Cleaning steps: trim, case normalization (locale aware), date standardization, rename, drop
- Deduplication by key columns: Bloom filter (constant memory) or exact mode (Bloom pre-filter + Set)
- Quarantine (dead-letter) file with original line number, raw text and every error reason
- Report: rows read/written/rejected/duplicates, errors per column and code, duration, rows/s, peak memory
- Pluggable steps (each one is a testable `Transform`), ordered via CLI flags or a JSON config
- CLI with meaningful exit codes and graceful `SIGINT` shutdown

## Architecture

```mermaid
flowchart LR
  IN[(Input file / stdin)] --> P[CsvParser / NdjsonParser]
  P --> S1[trim] --> S2[case] --> S3[date] --> S4[validate] --> S5[dedupe] --> S6[rename / drop]
  S6 --> R{Router}
  R -- healthy rows --> W[CsvWriter / NdjsonWriter]
  W --> OUT[(Output file / stdout)]
  R -- rejected rows --> Q[(Quarantine NDJSON)]
  R -. counters .-> ST[StatsCollector -> report]
```

`stream.pipeline` connects all stages, so backpressure travels from the slowest consumer back to the file read, and an error or abort in one stage destroys every other stage.

## Requirements and installation

Node.js 20 or newer. There are no dependencies to install.

```bash
git clone <your-fork-url> streamline-csv
cd streamline-csv
npm test
```

## Usage

Run the bundled example (dirty customer data, see `examples/`):

```bash
node bin/streamline.js examples/customers.csv \
  --config examples/pipeline.json \
  -o /tmp/clean.csv
```

Convert CSV to NDJSON with a schema and exact deduplication:

```bash
node bin/streamline.js data.csv -o data.ndjson \
  --schema schema.json --keys email --exact
```

Pick and order steps explicitly, normalize dates and case:

```bash
node bin/streamline.js data.csv -o clean.csv \
  --steps trim,case,date,validate,dedupe,drop \
  --lower email --title name \
  --date-columns signup --date-formats DD.MM.YYYY,MM/DD/YYYY \
  --schema schema.json --keys email --drop internal_id
```

Use it in a shell pipeline (stdin/stdout, report on stderr):

```bash
cat data.csv | node bin/streamline.js --to ndjson --quiet | head
```

Programmatic API:

```js
import { createReadStream, createWriteStream } from 'node:fs';
import { runPipeline, TrimStep } from './src/index.js';

const report = await runPipeline({
  input: createReadStream('in.csv'),
  output: createWriteStream('out.csv'),
  steps: [new TrimStep()],
  quarantinePath: 'bad.ndjson',
});
console.log(report.rowsPerSecond);
```

### Schema example

```json
{
  "columns": {
    "id": { "type": "int", "required": true, "min": 1 },
    "email": { "type": "string", "required": true, "pattern": "^[^@\\s]+@[^@\\s]+$" },
    "age": { "type": "int", "min": 0, "max": 120, "default": 0 },
    "status": { "type": "enum", "values": ["active", "inactive"] }
  }
}
```

### CSV output columns

The CSV header is fixed by the first row that reaches the writer. Later rows may omit columns (written as empty fields) or list them in a different order. A row that carries a column **not in the header** (typical for NDJSON input whose objects have different keys) cannot be written without losing data, so the run stops with an `OutputFormatError` that names the line and the column (exit code 1). Use `--to ndjson`, or `--drop`/`--rename` to make the columns uniform.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success (rejected rows are reported, not fatal) |
| 1 | Runtime or fatal data error (I/O error, broken CSV header, a row with a column missing from the CSV header) |
| 2 | Usage, configuration or schema error |
| 3 | Finished, but rows were rejected and `--fail-on-reject` was given |
| 130 | Interrupted by `SIGINT` |

### Quarantine format

One JSON object per line: `{"line": 5, "raw": "3,\"Cem, Jr\",x", "errors": [{"column": "age", "code": "TYPE", "message": "..."}]}`. The file is only created if at least one row was rejected.

## Deduplication modes

| Mode | Memory | Unique rows lost? |
| --- | --- | --- |
| default (Bloom filter) | constant (about 1.8 MB for 1M keys at 0.1 %) | about `--fp-rate` of unique rows may be wrongly dropped; real duplicates are never missed |
| `--exact` | grows with distinct keys | never |

## Tests and benchmark

```bash
npm test                              # node --test, all unit and integration tests
STREAMLINE_BIG_ROWS=200000 npm test   # smaller large-file test for slow machines
npm run bench                         # streaming vs naive: time and peak RSS
```

## Roadmap (not implemented)

`worker_threads` parallel validation, gzip input/output, external merge sort for exact constant-memory dedupe, schema inference, SQLite target, `--watch` mode, HTML/Markdown reports, `--max-errors` threshold.

## License

MIT
