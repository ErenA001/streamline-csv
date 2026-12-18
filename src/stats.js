const SAMPLE_EVERY_ROWS = 10_000;

/** @param {Map<string, number>} map */
const toPlainObject = (map) => Object.fromEntries(map);

/** Collects counters, error distributions and memory peaks while the pipeline runs. */
export class StatsCollector {
  #startedAt = performance.now();
  #errorsByColumn = new Map();
  #errorsByCode = new Map();
  #peakHeapUsedBytes = 0;
  #peakRssBytes = 0;
  rowsRead = 0;
  rowsWritten = 0;
  rowsRejected = 0;

  constructor() {
    this.sample();
  }

  /** Called by the parser for every data row (valid or not). Samples memory periodically. */
  rowRead() {
    this.rowsRead += 1;
    if (this.rowsRead % SAMPLE_EVERY_ROWS === 0) this.sample();
  }

  rowWritten() {
    this.rowsWritten += 1;
  }

  /** @param {{ column: string, code: string }[]} errors */
  rowRejected(errors) {
    this.rowsRejected += 1;
    for (const error of errors) {
      this.#errorsByColumn.set(error.column, (this.#errorsByColumn.get(error.column) ?? 0) + 1);
      this.#errorsByCode.set(error.code, (this.#errorsByCode.get(error.code) ?? 0) + 1);
    }
  }

  sample() {
    const usage = process.memoryUsage();
    if (usage.heapUsed > this.#peakHeapUsedBytes) this.#peakHeapUsedBytes = usage.heapUsed;
    if (usage.rss > this.#peakRssBytes) this.#peakRssBytes = usage.rss;
  }

  /**
   * @param {{ steps: Record<string, any>[], quarantineFile: string | null }} extra
   */
  report({ steps, quarantineFile }) {
    this.sample();
    const durationMs = performance.now() - this.#startedAt;
    const seconds = durationMs / 1000;
    return {
      rowsRead: this.rowsRead,
      rowsWritten: this.rowsWritten,
      rowsRejected: this.rowsRejected,
      duplicatesDropped: steps.reduce((sum, step) => sum + (step.duplicatesDropped ?? 0), 0),
      errorsByColumn: toPlainObject(this.#errorsByColumn),
      errorsByCode: toPlainObject(this.#errorsByCode),
      durationMs: Math.round(durationMs * 100) / 100,
      rowsPerSecond: seconds > 0 ? Math.round(this.rowsRead / seconds) : 0,
      peakHeapUsedBytes: this.#peakHeapUsedBytes,
      peakRssBytes: this.#peakRssBytes,
      quarantineFile,
      steps,
    };
  }
}
