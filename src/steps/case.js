import { UsageError } from '../errors.js';
import { RowStep } from './row-step.js';

const TITLE_BOUNDARY = /(^|[\s\-(])(\p{L})/gu;

/**
 * Case normalization. Uses plain `toLowerCase`/`toUpperCase` unless a `locale` is given, so the
 * result never depends on the machine's locale by accident (Turkish `I` -> `ı`).
 */
export class CaseStep extends RowStep {
  #plan = [];
  #columns;
  #lower;
  #upper;

  /** @param {{ lower?: string[], upper?: string[], title?: string[], locale?: string }} [options] */
  constructor({ lower = [], upper = [], title = [], locale } = {}) {
    super();
    const seen = new Set();
    for (const [mode, columns] of [['lower', lower], ['upper', upper], ['title', title]]) {
      for (const column of columns) {
        if (seen.has(column)) throw new UsageError(`case step: column "${column}" is listed more than once`);
        seen.add(column);
        this.#plan.push([column, mode]);
      }
    }
    if (this.#plan.length === 0) throw new UsageError('case step requires columns (--lower, --upper or --title)');
    if (locale !== undefined) {
      try {
        'a'.toLocaleLowerCase(locale);
      } catch {
        throw new UsageError(`case step: invalid locale "${locale}"`);
      }
    }
    this.#columns = [...seen];
    this.#lower = locale ? (s) => s.toLocaleLowerCase(locale) : (s) => s.toLowerCase();
    this.#upper = locale ? (s) => s.toLocaleUpperCase(locale) : (s) => s.toUpperCase();
  }

  apply(row) {
    this.requireColumns(row, this.#columns);
    const data = row.data;
    for (const [column, mode] of this.#plan) {
      const value = data[column];
      if (typeof value !== 'string') continue;
      if (mode === 'lower') data[column] = this.#lower(value);
      else if (mode === 'upper') data[column] = this.#upper(value);
      else data[column] = this.#lower(value).replace(TITLE_BOUNDARY, (_m, prefix, letter) => prefix + this.#upper(letter));
    }
    return row;
  }
}
