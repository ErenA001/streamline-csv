import { Transform } from 'node:stream';

const DEFAULT_BATCH_CHARS = 64 * 1024;

/**
 * Base class for output writers. Rows come in (object mode), text goes out in ~64K batches:
 * many tiny `write` calls are far slower than a few big ones. Backpressure is handled by
 * `Transform`: while the readable side is full, the write callback is withheld.
 */
export class BatchedWriter extends Transform {
  #buffer = '';
  #batchChars;

  /** @param {{ batchChars?: number }} [options] */
  constructor({ batchChars = DEFAULT_BATCH_CHARS } = {}) {
    super({ writableObjectMode: true });
    this.#batchChars = batchChars;
  }

  /**
   * Serializes one row. Subclasses implement this.
   * @param {{ data: Record<string, any> }} _row
   * @returns {string}
   */
  format(_row) {
    throw new Error('format() must be implemented by a subclass');
  }

  _transform(row, _encoding, callback) {
    let text;
    try {
      text = this.format(row);
    } catch (err) {
      callback(err);
      return;
    }
    this.#buffer += text;
    if (this.#buffer.length >= this.#batchChars) {
      const batch = this.#buffer;
      this.#buffer = '';
      this.push(batch);
    }
    callback();
  }

  _flush(callback) {
    if (this.#buffer !== '') {
      const rest = this.#buffer;
      this.#buffer = '';
      this.push(rest);
    }
    callback();
  }
}
