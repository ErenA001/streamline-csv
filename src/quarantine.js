import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { finished } from 'node:stream/promises';

/**
 * Dead-letter file: rejected rows are appended as NDJSON `{line, raw, errors}`.
 * The file is opened lazily, so a clean run leaves no empty file behind.
 */
export class Quarantine {
  #path;
  #stream = null;
  #error = null;
  #count = 0;

  /** @param {string} filePath */
  constructor(filePath) {
    this.#path = filePath;
  }

  get path() {
    return this.#path;
  }

  /** Number of rows written so far. */
  get count() {
    return this.#count;
  }

  /**
   * @param {{ line: number, raw: string, errors: object[] }} entry
   * @returns {Promise<unknown> | undefined} a promise to wait for when the file is saturated (backpressure)
   */
  write(entry) {
    if (this.#error !== null) throw this.#error;
    if (this.#stream === null) {
      this.#stream = createWriteStream(this.#path);
      // Errors are rethrown from write()/close(); without a listener they would crash the process.
      this.#stream.on('error', (err) => {
        this.#error = err;
      });
    }
    const ok = this.#stream.write(`${JSON.stringify(entry)}\n`);
    this.#count += 1;
    return ok ? undefined : once(this.#stream, 'drain');
  }

  /** Flushes and closes the file (no-op when nothing was quarantined). */
  async close() {
    if (this.#stream === null) return;
    if (this.#error !== null) throw this.#error;
    this.#stream.end();
    await finished(this.#stream);
  }
}
