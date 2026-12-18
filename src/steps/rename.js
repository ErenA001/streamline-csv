import { UsageError } from '../errors.js';
import { RowStep } from './row-step.js';

/** Renames columns, keeping their position. */
export class RenameStep extends RowStep {
  #map;
  #sources;

  /** @param {{ map: Record<string, string> }} options */
  constructor({ map } = {}) {
    super();
    const entries = map && typeof map === 'object' ? Object.entries(map) : [];
    if (entries.length === 0) throw new UsageError('rename step requires at least one mapping (--rename old:new)');
    for (const [from, to] of entries) {
      if (typeof to !== 'string' || to === '' || to === '__proto__') {
        throw new UsageError(`rename step: invalid new name for column "${from}"`);
      }
    }
    this.#map = new Map(entries);
    this.#sources = entries.map(([from]) => from);
  }

  apply(row) {
    this.requireColumns(row, this.#sources);
    const renamed = {};
    for (const key of Object.keys(row.data)) {
      const target = this.#map.get(key) ?? key;
      if (Object.hasOwn(renamed, target)) throw new UsageError(`rename step: would create duplicate column "${target}"`);
      renamed[target] = row.data[key];
    }
    row.data = renamed;
    return row;
  }
}
