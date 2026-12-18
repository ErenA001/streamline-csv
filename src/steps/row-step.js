import { Transform } from 'node:stream';
import { UsageError } from '../errors.js';

/**
 * Base class of every cleaning step. A step is an independent object-mode Transform with a pure
 * `apply(row)` method: return the row (possibly mutated) to keep it, or `null` to drop it.
 * Rows that already carry errors skip the step, so they reach quarantine with their original data.
 */
export class RowStep extends Transform {
  #processed = 0;
  #columnsChecked = false;

  constructor() {
    super({ objectMode: true });
  }

  /** Short step name used in reports, derived from the class name (TrimStep -> "trim"). */
  get stepName() {
    return this.constructor.name.replace(/Step$/, '').toLowerCase();
  }

  /**
   * @param {{ line: number, raw: string, data: Record<string, any>, errors: object[] }} _row
   * @returns {object | null}
   */
  apply(_row) {
    throw new Error('apply() must be implemented by a subclass');
  }

  _transform(row, _encoding, callback) {
    if (row.errors.length > 0) {
      this.push(row);
      callback();
      return;
    }
    let result;
    try {
      this.#processed += 1;
      result = this.apply(row);
    } catch (err) {
      callback(err);
      return;
    }
    if (result) this.push(result);
    callback();
  }

  /**
   * Verifies once, on the first healthy row, that configured columns exist. A typo should fail
   * loudly instead of silently doing nothing (or silently dropping data).
   * @param {{ data: Record<string, any> }} row
   * @param {string[]} columns
   */
  requireColumns(row, columns) {
    if (this.#columnsChecked) return;
    this.#columnsChecked = true;
    for (const column of columns) {
      if (!Object.hasOwn(row.data, column)) {
        throw new UsageError(
          `${this.stepName} step: column "${column}" not found (available: ${Object.keys(row.data).join(', ')})`,
        );
      }
    }
  }

  stats() {
    return { step: this.stepName, rowsProcessed: this.#processed };
  }
}
