import { Transform } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { CsvFormatError } from './errors.js';

/** A record that is still unfinished after this many characters is treated as corrupt (unclosed quote). */
export const MAX_RECORD_CHARS = 4 * 1024 * 1024;

const CR = 13;
const LF = 10;
const QUOTE = 34;
const COMMA = 44;
const BOM = 0xfeff;

// Parser states. All of them live on the instance so that a chunk can end anywhere.
const START = 0; // at the beginning of a field
const UNQUOTED = 1; // inside a field without quotes
const QUOTED = 2; // inside a quoted field
const QUOTE_IN_QUOTED = 3; // saw a quote inside a quoted field: escaped quote or end of field

/**
 * RFC 4180 CSV parser as a state machine. Input: bytes. Output (object mode): row envelopes
 * `{ line, raw, data, errors }`, where `line` is the physical line the record starts on,
 * `raw` is the original text of the record and `data` is null for structurally bad rows.
 */
export class CsvParser extends Transform {
  #decoder = new StringDecoder('utf8');
  #stats;
  #maxRecordChars;
  #state = START;
  #field = '';
  #fields = [];
  #raw = '';
  #skipLf = false;
  #started = false;
  #header = null;
  #recordLine = 1;
  #extraLines = 0;

  /** @param {{ stats?: { rowRead(): void } | null, maxRecordChars?: number }} [options] */
  constructor({ stats = null, maxRecordChars = MAX_RECORD_CHARS } = {}) {
    super({ readableObjectMode: true });
    this.#stats = stats;
    this.#maxRecordChars = maxRecordChars;
  }

  get header() {
    return this.#header;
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
      this.#finish();
      callback();
    } catch (err) {
      callback(err);
    }
  }

  /** @param {string} text */
  #consume(text) {
    let s = text;
    if (!this.#started && s.length > 0) {
      this.#started = true;
      if (s.charCodeAt(0) === BOM) s = s.slice(1);
    }
    const n = s.length;
    if (n === 0) return;

    let i = 0;
    if (this.#skipLf) {
      // The previous chunk ended with CR: swallow the LF of a CRLF pair.
      this.#skipLf = false;
      if (s.charCodeAt(0) === LF) i = 1;
    }
    let recStart = i; // where the current record starts inside this chunk
    let seg = i; // start of the pending run of literal characters

    for (; i < n; i++) {
      const c = s.charCodeAt(i);
      switch (this.#state) {
        case START:
          if (c === QUOTE) {
            this.#state = QUOTED;
            seg = i + 1;
          } else if (c === COMMA) {
            this.#fields.push('');
            seg = i + 1;
          } else if (c === CR || c === LF) {
            this.#fields.push('');
            i = this.#endRecord(s, i, recStart, c);
            recStart = seg = i + 1;
          } else {
            this.#state = UNQUOTED;
            seg = i;
          }
          break;
        case UNQUOTED:
          if (c === COMMA) {
            this.#closeField(s.slice(seg, i));
            this.#state = START;
            seg = i + 1;
          } else if (c === CR || c === LF) {
            this.#closeField(s.slice(seg, i));
            i = this.#endRecord(s, i, recStart, c);
            recStart = seg = i + 1;
          }
          break;
        case QUOTED:
          if (c === QUOTE) {
            this.#field += s.slice(seg, i);
            this.#state = QUOTE_IN_QUOTED;
          } else if (c === LF) {
            this.#extraLines += 1;
          }
          break;
        default: // QUOTE_IN_QUOTED
          if (c === QUOTE) {
            this.#field += '"'; // "" is an escaped quote
            this.#state = QUOTED;
            seg = i + 1;
          } else if (c === COMMA) {
            this.#closeField('');
            this.#state = START;
            seg = i + 1;
          } else if (c === CR || c === LF) {
            this.#closeField('');
            i = this.#endRecord(s, i, recStart, c);
            recStart = seg = i + 1;
          } else {
            // Text after a closing quote is invalid CSV; be lenient and keep it.
            this.#state = UNQUOTED;
            seg = i;
          }
      }
    }

    // The chunk ended: keep whatever is pending so the next chunk continues seamlessly.
    if (this.#state === UNQUOTED || this.#state === QUOTED) this.#field += s.slice(seg);
    this.#raw += s.slice(recStart);
    if (this.#raw.length > this.#maxRecordChars) {
      throw new CsvFormatError(
        `record starting at line ${this.#recordLine} exceeds ${this.#maxRecordChars} characters (unterminated quote?)`,
      );
    }
  }

  /** @param {string} tail */
  #closeField(tail) {
    this.#fields.push(this.#field === '' ? tail : this.#field + tail);
    this.#field = '';
  }

  /**
   * Finishes the current record at index `i` (a CR or LF) and returns the index of the last
   * terminator character (CRLF is one terminator).
   * @param {string} s
   * @param {number} i
   * @param {number} recStart
   * @param {number} c
   */
  #endRecord(s, i, recStart, c) {
    const raw = this.#raw === '' ? s.slice(recStart, i) : this.#raw + s.slice(recStart, i);
    this.#raw = '';
    this.#state = START;
    let end = i;
    if (c === CR) {
      if (i + 1 < s.length) {
        if (s.charCodeAt(i + 1) === LF) end = i + 1;
      } else {
        this.#skipLf = true; // the LF (if any) arrives in the next chunk
      }
    }
    this.#emit(raw);
    return end;
  }

  #finish() {
    if (this.#state === QUOTED) {
      throw new CsvFormatError(`unterminated quoted field in the record starting at line ${this.#recordLine}`);
    }
    if (this.#state !== START || this.#fields.length > 0) {
      this.#closeField('');
      this.#state = START;
      const raw = this.#raw;
      this.#raw = '';
      this.#emit(raw);
    }
  }

  /**
   * @param {string[]} fields
   * @param {string} raw
   */
  #emit(raw) {
    const fields = this.#fields;
    this.#fields = [];
    const line = this.#recordLine;
    this.#recordLine += 1 + this.#extraLines;
    this.#extraLines = 0;

    if (fields.length === 1 && raw === '') return; // blank line

    if (this.#header === null) {
      this.#setHeader(fields, line);
      return;
    }
    const header = this.#header;
    this.#stats?.rowRead();
    if (fields.length !== header.length) {
      this.push({
        line,
        raw,
        data: null,
        errors: [{ column: '(row)', code: 'COLUMN_COUNT', message: `expected ${header.length} columns, got ${fields.length}` }],
      });
      return;
    }
    const data = {};
    for (let j = 0; j < header.length; j++) data[header[j]] = fields[j];
    this.push({ line, raw, data, errors: [] });
  }

  /**
   * @param {string[]} fields
   * @param {number} line
   */
  #setHeader(fields, line) {
    const names = fields.map((name) => name.trim());
    const seen = new Set();
    for (const name of names) {
      if (name === '') throw new CsvFormatError(`empty column name in header (line ${line})`);
      if (name === '__proto__') throw new CsvFormatError(`"__proto__" is not allowed as a column name (line ${line})`);
      if (seen.has(name)) throw new CsvFormatError(`duplicate column name "${name}" in header (line ${line})`);
      seen.add(name);
    }
    this.#header = names;
  }
}
