import { BatchedWriter } from './batched-writer.js';
import { OutputFormatError } from './errors.js';

const NEEDS_QUOTES = /[",\r\n]|^\s|\s$/;

/** @param {unknown} value */
function toText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * @param {unknown} value
 * @param {boolean} singleColumn an empty value in a one-column file must be quoted, otherwise
 *   the line would look blank (and blank lines are skipped by the parser)
 */
function csvField(value, singleColumn) {
  const text = toText(value);
  if (text === '') return singleColumn ? '""' : '';
  return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * CSV writer. Columns are fixed by the first row it receives. A later row may omit columns
 * (written as empty fields) or list them in another order, but a column that is not in the
 * header cannot be written without losing data, so it fails loudly with an `OutputFormatError`.
 */
export class CsvWriter extends BatchedWriter {
  #columns = null;
  #known = null;

  format(row) {
    const data = row.data;
    let out = '';
    if (this.#columns === null) {
      this.#columns = Object.keys(data);
      this.#known = new Set(this.#columns);
      out = `${this.#columns.map((name) => csvField(name, false)).join(',')}\n`;
    } else {
      for (const key in data) {
        if (!this.#known.has(key)) {
          throw new OutputFormatError(
            `row at line ${row.line}: column "${key}" is not in the CSV header (${this.#columns.join(', ')}); ` +
              'the header is fixed by the first row. Use --to ndjson, or drop/rename the column',
          );
        }
      }
    }
    const columns = this.#columns;
    const single = columns.length === 1;
    let line = '';
    for (let i = 0; i < columns.length; i++) {
      if (i > 0) line += ',';
      line += csvField(data[columns[i]], single);
    }
    return `${out}${line}\n`;
  }
}

/** NDJSON writer: one JSON object per line. */
export class NdjsonWriter extends BatchedWriter {
  format(row) {
    return `${JSON.stringify(row.data)}\n`;
  }
}
