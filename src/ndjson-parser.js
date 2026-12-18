import { Transform } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { NdjsonFormatError } from './errors.js';
import { MAX_RECORD_CHARS } from './csv-parser.js';

/**
 * NDJSON parser: one JSON object per line. Lines that are not valid JSON objects become
 * rejected rows (`INVALID_JSON`) instead of stopping the run.
 */
export class NdjsonParser extends Transform {
  #decoder = new StringDecoder('utf8');
  #stats;
  #maxLineChars;
  #tail = '';
  #lineNumber = 0;
  #started = false;

  /** @param {{ stats?: { rowRead(): void } | null, maxRecordChars?: number }} [options] */
  constructor({ stats = null, maxRecordChars = MAX_RECORD_CHARS } = {}) {
    super({ readableObjectMode: true });
    this.#stats = stats;
    this.#maxLineChars = maxRecordChars;
  }

  _transform(chunk, _encoding, callback) {
    try {
      this.#consume(typeof chunk === 'string' ? chunk : this.#decoder.write(chunk));
      callback();
    } catch (err) {
      callback(err);
    }
  }

  _flush(callback) {
    try {
      this.#consume(this.#decoder.end());
      if (this.#tail !== '') {
        const last = this.#tail;
        this.#tail = '';
        this.#handleLine(last);
      }
      callback();
    } catch (err) {
      callback(err);
    }
  }

  /** @param {string} text */
  #consume(text) {
    let chunk = text;
    if (!this.#started && chunk.length > 0) {
      this.#started = true;
      if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1);
    }
    if (chunk === '') return;
    const s = this.#tail === '' ? chunk : this.#tail + chunk;
    let start = 0;
    let newline = s.indexOf('\n', start);
    while (newline !== -1) {
      this.#handleLine(s.slice(start, newline));
      start = newline + 1;
      newline = s.indexOf('\n', start);
    }
    this.#tail = s.slice(start);
    if (this.#tail.length > this.#maxLineChars) {
      throw new NdjsonFormatError(`line ${this.#lineNumber + 1} exceeds ${this.#maxLineChars} characters`);
    }
  }

  /** @param {string} rawLine */
  #handleLine(rawLine) {
    const raw = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    this.#lineNumber += 1;
    if (raw.trim() === '') return;
    this.#stats?.rowRead();
    const line = this.#lineNumber;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      this.push({ line, raw, data: null, errors: [{ column: '(row)', code: 'INVALID_JSON', message: err.message }] });
      return;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.push({ line, raw, data: null, errors: [{ column: '(row)', code: 'INVALID_JSON', message: 'expected a JSON object' }] });
      return;
    }
    this.push({ line, raw, data: parsed, errors: [] });
  }
}
