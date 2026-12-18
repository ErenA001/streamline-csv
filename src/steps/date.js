import { formatYmd, isValidYmd } from '../dates.js';
import { UsageError } from '../errors.js';
import { RowStep } from './row-step.js';

const TOKEN_RE = /YYYY|DD|MM|D|M/g;

/** @param {string} text */
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** @param {string} format e.g. "DD.MM.YYYY" */
function compileFormat(format) {
  const order = [];
  let source = '';
  let last = 0;
  for (const match of format.matchAll(TOKEN_RE)) {
    source += escapeRegExp(format.slice(last, match.index));
    const token = match[0];
    order.push(token[0]);
    source += token === 'YYYY' ? '(\\d{4})' : token.length === 2 ? '(\\d{2})' : '(\\d{1,2})';
    last = match.index + token.length;
  }
  source += escapeRegExp(format.slice(last));
  if (order.length !== 3 || new Set(order).size !== 3) {
    throw new UsageError(`date format "${format}" must contain YYYY, MM and DD exactly once`);
  }
  return { format, regex: new RegExp(`^${source}$`), order };
}

/**
 * Standardizes dates to `YYYY-MM-DD`. Formats are tried in order; a value that matches none (or
 * is not a real calendar day, like 31.02.2023) is rejected with `DATE_FORMAT`.
 */
export class DateStep extends RowStep {
  #columns;
  #formats;

  /** @param {{ columns: string[], formats?: string[] }} options */
  constructor({ columns, formats = ['YYYY-MM-DD'] } = {}) {
    super();
    if (!Array.isArray(columns) || columns.length === 0) throw new UsageError('date step requires at least one column');
    this.#columns = columns;
    this.#formats = formats.map(compileFormat);
  }

  /** @param {string} text */
  #parse(text) {
    for (const { regex, order } of this.#formats) {
      const match = regex.exec(text);
      if (match === null) continue;
      let year = 0;
      let month = 0;
      let day = 0;
      for (let i = 0; i < 3; i++) {
        const value = Number(match[i + 1]);
        if (order[i] === 'Y') year = value;
        else if (order[i] === 'M') month = value;
        else day = value;
      }
      if (isValidYmd(year, month, day)) return formatYmd(year, month, day);
    }
    return null;
  }

  apply(row) {
    this.requireColumns(row, this.#columns);
    const data = row.data;
    for (const column of this.#columns) {
      const value = data[column];
      if (value === undefined || value === null || value === '') continue;
      const iso = typeof value === 'string' ? this.#parse(value.trim()) : null;
      if (iso === null) {
        row.errors.push({
          column,
          code: 'DATE_FORMAT',
          message: `${JSON.stringify(value)} does not match any of: ${this.#formats.map((f) => f.format).join(', ')}`,
        });
      } else {
        data[column] = iso;
      }
    }
    return row;
  }
}
