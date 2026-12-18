import { RowStep } from './row-step.js';

/** Trims leading/trailing whitespace of string values (all columns, or only the listed ones). */
export class TrimStep extends RowStep {
  #columns;

  /** @param {{ columns?: string[] | null }} [options] */
  constructor({ columns = null } = {}) {
    super();
    this.#columns = columns && columns.length > 0 ? columns : null;
  }

  apply(row) {
    const data = row.data;
    if (this.#columns === null) {
      for (const key of Object.keys(data)) {
        const value = data[key];
        if (typeof value === 'string') {
          const trimmed = value.trim();
          if (trimmed !== value) data[key] = trimmed;
        }
      }
    } else {
      this.requireColumns(row, this.#columns);
      for (const key of this.#columns) {
        const value = data[key];
        if (typeof value === 'string') data[key] = value.trim();
      }
    }
    return row;
  }
}
