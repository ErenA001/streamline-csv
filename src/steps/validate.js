import { UsageError } from '../errors.js';
import { RowStep } from './row-step.js';

/** Validates and coerces values against a compiled schema, collecting every error of the row. */
export class ValidateStep extends RowStep {
  #schema;

  /** @param {{ schema: import('../schema.js').CompiledSchema }} options */
  constructor({ schema } = {}) {
    super();
    if (!schema || typeof schema.validate !== 'function') {
      throw new UsageError('validate step requires a compiled schema (--schema)');
    }
    this.#schema = schema;
  }

  apply(row) {
    const errors = this.#schema.validate(row.data);
    for (const error of errors) row.errors.push(error);
    return row;
  }
}
