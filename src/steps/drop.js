import { UsageError } from '../errors.js';
import { RowStep } from './row-step.js';

/** Removes columns from every row. */
export class DropStep extends RowStep {
  #columns;

  /** @param {{ columns: string[] }} options */
  constructor({ columns } = {}) {
    super();
    if (!Array.isArray(columns) || columns.length === 0) throw new UsageError('drop step requires at least one column (--drop)');
    this.#columns = columns;
  }

  apply(row) {
    this.requireColumns(row, this.#columns);
    for (const column of this.#columns) delete row.data[column];
    return row;
  }
}
