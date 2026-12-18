/** Usage, configuration and schema problems. The CLI maps these to exit code 2. */
export class UsageError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

/** The schema definition itself is invalid (a configuration problem, so exit code 2). */
export class SchemaError extends UsageError {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'SchemaError';
  }
}

/** Structural CSV problem that makes continuing pointless (bad header, unterminated quote...). */
export class CsvFormatError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'CsvFormatError';
  }
}

/** Structural NDJSON problem (e.g. a single line grows without bound). */
export class NdjsonFormatError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'NdjsonFormatError';
  }
}

/** A row cannot be represented in the chosen output format without losing data (e.g. a new CSV column). */
export class OutputFormatError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'OutputFormatError';
  }
}
