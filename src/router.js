import { Transform } from 'node:stream';

/**
 * Splits the row stream: healthy rows continue to the writer, rejected rows go to the
 * quarantine file. The transform callback waits for the quarantine's `drain`, so the
 * dead-letter path takes part in backpressure too.
 */
export class Router extends Transform {
  #quarantine;
  #stats;

  /** @param {{ quarantine: import('./quarantine.js').Quarantine, stats: import('./stats.js').StatsCollector }} options */
  constructor({ quarantine, stats }) {
    super({ objectMode: true });
    this.#quarantine = quarantine;
    this.#stats = stats;
  }

  _transform(row, _encoding, callback) {
    if (row.errors.length === 0) {
      this.#stats.rowWritten();
      this.push(row);
      callback();
      return;
    }
    this.#stats.rowRejected(row.errors);
    let pending;
    try {
      pending = this.#quarantine.write({ line: row.line, raw: row.raw, errors: row.errors });
    } catch (err) {
      callback(err);
      return;
    }
    if (pending) pending.then(() => callback(), callback);
    else callback();
  }
}
